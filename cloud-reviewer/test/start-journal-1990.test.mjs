import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, filesOf, tick } from '../../train/dispatch.mjs';
import { record } from '../../quality/record.mjs';
import { journalState } from '../../train/signal-journal.mjs';
import { moveAnswer } from '../../train/signal.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const NO_REPO = { head: () => 'a'.repeat(40), files: () => [], resolve: () => null, version: () => null };

for (const board of ['no board', 'on the board']) {
  test(`[1990-e08963] a running move with ${board} reports a failed journal result and succeeds only after its retry writes`, async (t) => {
    const previousOff = process.env.RT_QUALITY_OFF;
    process.env.RT_QUALITY_OFF = '0';
    t.after(() => {
      if (previousOff === undefined) delete process.env.RT_QUALITY_OFF;
      else process.env.RT_QUALITY_OFF = previousOff;
    });
    let attempts = 0;
    const rows = [];
    const warnings = [];
    const write = async (tables) => {
      attempts++;
      if (attempts === 1) return { ok: false, error: 'injected trains write failure', written: {} };
      rows.push(...tables.trains);
      return { ok: true, written: { trains: tables.trains.length } };
    };
    const move = () => ({ from: rows.length ? 'running' : 'ready', to: 'running', line: true, board,
      journal: journalState(1942, 'running', { state: 'ready' }, { write, warn: (s) => warnings.push(s) }) });
    const first = await moveAnswer(1942, move);
    assert.notEqual(first.code, 0, `the running row is absent: ${first.line}`);
    assert.match([first.line, ...warnings].join('\n'), /journal|trains/i);
    assert.deepEqual(rows, []);
    const second = await moveAnswer(1942, move);
    assert.equal(second.code, 0, second.line);
    assert.deepEqual(rows.map((r) => [r.train_issue, r.state]), [[1942, 'running']]);
    assert.equal(attempts, 2);
  });
}

test('[1990-e08963] an explicitly disabled journal permits a move and names why no row exists', async () => {
  const result = await moveAnswer(1942, () => ({ from: 'ready', to: 'running', line: true, board: 'no board',
    journal: journalState(1942, 'running', { state: 'ready' }, {
      write: (tables) => record(tables, { env: { RT_QUALITY_OFF: '1' },
        fetchImpl: () => assert.fail('disabled journaling must not reach a store') }),
      warn: () => assert.fail('disabled journaling is not a write failure'),
    }) }));
  assert.equal(result.code, 0, result.line);
  assert.match(result.line, /journal.*(?:off|disabled).*RT_QUALITY_OFF/i);
});

function world({ off = false, legacyLock = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'start-journal-1990-'));
  const previousOff = process.env.RT_QUALITY_OFF;
  process.env.RT_QUALITY_OFF = off ? '1' : '0';
  const c = config({ HOME: home, RT_QUALITY_OFF: off ? '1' : '0', DISPATCH_CHECKOUT: '/repo/primary',
    DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE',
    DISPATCH_CLAUDE: '/fixture/claude', DISPATCH_START_CHECK_MS: '0' });
  const f = filesOf(c);
  const w = { c, f, state: legacyLock ? 'running' : 'ready', rows: [], attempts: 0, launches: [], notices: [], comments: [] };
  const result = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  const writeRunning = () => {
    if (off) return true;
    w.attempts++;
    if (w.attempts === 1) return false;
    w.rows.push({ train_issue: 1942, state: 'running' });
    return true;
  };
  const sessions = new Set();
  let signals = 0;
  w.run = (cmd, args, opts = {}) => {
    if (cmd === 'SIGNAL' && args[0] === '--set-state') {
      w.state = args[2];
      const ok = writeRunning();
      return result(ok ? 0 : 1, ok ? `== #1942: ready -> running (the journal ${off ? 'off (RT_QUALITY_OFF)' : 'written'})\n`
        : '== #1942: the State line moved; the journal did not record running: injected trains write failure\n');
    }
    if (cmd === 'SIGNAL' && args[0] === '--weekly-window') return result(0, 'default\n');
    if (cmd === 'SIGNAL') {
      signals++;
      // signal --post catches up an ahead State line on the next tick.
      if (!legacyLock && signals > 1 && w.state === 'running' && !w.rows.length) writeRunning();
      return w.state === 'ready' ? result(0, '#1942 🟢 green: may start\n')
        : result(4, '#1942 🔴 red: 1. #1942 is running\n');
    }
    if (cmd === 'GH' && args[1] === 'view') return result(0, issueSaid(`**Short name:** Journal\n**State:** ${w.state}\n`));
    if (cmd === 'GH' && args[1] === 'comment') { w.comments.push(opts.input); return result(0, COMMENTED); }
    if (cmd === 'GATE') return result(0, 'GATE: GO\n');
    if (cmd === 'TMUX' && args[2] === 'has-session') return result(sessions.has(args[4].replace(/^=/, '')) ? 0 : 1, '', 'no server running');
    if (cmd === 'TMUX' && args[2] === 'list-sessions') return result(1, '', 'no server running');
    if (cmd === 'TMUX' && args[2] === 'new-session') {
      w.launches.push({ rows: structuredClone(w.rows), signal: signals });
      sessions.add(args[args.indexOf('-s') + 1]);
      return result(0);
    }
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  w.tick = (now = NOW) => tick({ c, run: w.run, now, sleep: () => {}, repo: () => NO_REPO,
    notify: (text) => (w.notices.push({ text, rows: structuredClone(w.rows) }), true) });
  w.done = () => {
    if (previousOff === undefined) delete process.env.RT_QUALITY_OFF;
    else process.env.RT_QUALITY_OFF = previousOff;
    fs.rmSync(home, { recursive: true, force: true });
  };
  if (legacyLock) {
    fs.mkdirSync(c.stateDir, { recursive: true });
    fs.writeFileSync(f.lock, JSON.stringify({ train: 1942, session: 'train-1942', socket: c.socket,
      light: '🟢', startedAt: '2026-12-03T09:00:00.000Z' }));
  }
  return w;
}

test('[1990-e08963] two ticks recover a failed journal write before launch, without stranding the start lock', () => {
  const w = world();
  try {
    const first = w.tick();
    const launchesAfterFailure = w.launches.length;
    const noticesAfterFailure = w.notices.filter((n) => /started on/.test(n.text));
    const second = w.tick(new Date('2026-12-03T10:02:00.000Z'));
    assert.equal(launchesAfterFailure, 0, `no conductor before the running row exists: ${first}`);
    assert.doesNotMatch(first, /STARTED #1942/);
    assert.match(first, /journal.*(?:fail|not.*record|not.*writ)|injected trains write failure/i);
    assert.deepEqual(noticesAfterFailure, []);
    assert.match(second, /STARTED #1942/);
    assert.equal(w.launches.length, 1, 'recovery launches exactly one conductor');
    assert.deepEqual(w.launches[0].rows.map((r) => r.state), ['running'], 'the row exists before launch');
    assert.ok(w.notices.filter((n) => /started on/.test(n.text)).every((n) => n.rows.some((r) => r.state === 'running')));
    assert.equal(w.attempts, 2, 'the writer fails once, then recovers');
    assert.equal(JSON.parse(fs.readFileSync(w.f.lock, 'utf8')).train, 1942, 'the live conductor owns the lock');
  } finally { w.done(); }
});

test('[1990-e08963] the dispatcher starts with RT_QUALITY_OFF=1 and explicitly reports disabled journaling', () => {
  const w = world({ off: true });
  try {
    const line = w.tick();
    assert.match(line, /STARTED #1942/);
    assert.equal(w.launches.length, 1);
    assert.deepEqual(w.rows, []);
    assert.equal(w.attempts, 0);
    assert.match(line, /journal.*(?:off|disabled)|RT_QUALITY_OFF/i);
  } finally { w.done(); }
});

test('[1990-e08963] a running train with an older unmarked lock and a vanished conductor still requires manual recovery', () => {
  const w = world({ legacyLock: true });
  try {
    const before = fs.readFileSync(w.f.lock, 'utf8');
    const line = w.tick();
    assert.match(line, /STALE lock #1942/);
    assert.doesNotMatch(line, /STARTED #1942/);
    assert.equal(w.launches.length, 0);
    assert.equal(fs.readFileSync(w.f.lock, 'utf8'), before);
  } finally { w.done(); }
});
