import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { config, conductorCommand, HAND } from '../../train/dispatch.mjs';
import { build } from '../../train/snapshot.mjs';
import { localFacts } from '../../train/status/local-facts.mjs';
import { healthOf, journalUnread, snapshotReads } from '../../train/status/health-view.mjs';
import { indexOf, trainSummary } from '../../train/ops/core/base.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const NOW = new Date('2026-12-16T10:00:00Z');
const EMAIL = 'owner@example.com';
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };

function machine({ access = null, email = EMAIL } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-2256-'));
  if (email) fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email } }));
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_START_CHECK_MS: '0', ...(access ? { RT_CLAUDE_ACCESS: access } : {}) });
  const w = { home, c, comments: /** @type {string[]} */ ([]), up: false };
  const r = (status, stdout = '') => ({ status, stdout, stderr: '', error: null });
  w.run = (cmd, args, opts = {}) => {
    if (cmd === 'GH' && args[1] === 'view') return r(0, issueSaid(`**Short name:** T\n**State:** ${w.state ?? 'ready'}\n`));
    if (cmd === 'GH' && args[1] === 'comment') return w.comments.push(opts.input), r(0, COMMENTED);
    if (cmd === 'SIGNAL' && args.includes('--set-state')) return (w.state = 'running'), r(0);
    if (cmd === 'TMUX' && args[2] === 'has-session') return r(w.up ? 0 : 1);
    if (cmd === 'TMUX' && args[2] === 'new-session') return (w.up = true), r(0);
    if (cmd === 'TMUX' && args[2] === 'capture-pane') return r(0, '');
    if (cmd === 'GATE') return r(0, 'GATE: GO\n');
    return r(1);
  };
  w.start = () => HAND.start(c, w.run, () => true, 708, '🟢', { dry: false, now: NOW, sleep: () => {}, repo: () => NO_REPO, go: null });
  w.lock = () => JSON.parse(fs.readFileSync(path.join(c.stateDir, 'dispatch-lock.json'), 'utf8'));
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

const conductor = (remote) => ({ train: 708, active_at: null, attached: null, active_why: 'not here', spend: null, spend_why: 'not here', remote, remote_why: remote ? null : 'no lock here' });

function snapshotWith(conductors) {
  const trains = [{ train_issue: 708, state: 'running', state_at: NOW.toISOString(), arrived_at: null, kind: 'standard', short_name: 'T', version: '0.9.0' }];
  return build({ trains }, { by: 'dispatcher', at: NOW.toISOString(), repo: REPO, deployment: null, rowsAt: NOW.toISOString(), journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, inputsReadAt: null, previous: null, machine: { windows: null, windows_why: 'x', reserves: null, reserves_why: 'x', conductors }, status: { error: null, rows: { trains, inputs: [], cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], roles: [], events: [] } } });
}

const summary = (snap) => {
  const ix = indexOf({ fetched_at: NOW.toISOString(), calls: { status: { ok: true, data: { status: snap.status, snapshot: snap } } } });
  return trainSummary(ix, ix.trainOf.get(708));
};

/** The page's own trainCard, as #1990's test draws it. */
async function drawnCard(t) {
  const at = new URL('../../train/ops/index.html', import.meta.url);
  const page = fs.readFileSync(at, 'utf8');
  const helpers = page.slice(page.indexOf('const esc ='), page.indexOf("// ---------- this browser's own state"));
  const cards = page.slice(page.indexOf('const stateTag ='), page.indexOf('const until ='));
  const bindings = {};
  for (const [, names, specifier] of page.matchAll(/^import \{([^}]+)\} from '([^']+)';$/gm)) {
    const module = await import(new URL(specifier, at));
    for (const name of names.split(',')) {
      const [exported, local = exported] = name.trim().split(/\s+as\s+/);
      bindings[local] = module[exported];
    }
  }
  const context = vm.createContext({ ...bindings, t, store: { open: { [t.n]: false }, moved: {} }, V: { details: {} }, saidHtml: () => '' });
  return vm.runInContext(`${helpers}\n${cards}\ntrainCard(t, 'running')`, context).replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
}

function conductorFindings(snap, train = null) {
  const not = { from: 'here', why: 'not read in this test' };
  const o = { now: NOW, clock: null, train, health: not, versions: not, lastTick: null, beats: { from: '/s', value: [] }, log: not, paused: not, journal: not, pull: not, lastGood: null, ...journalUnread('not read'), ...snapshotReads(snap, 'snapshot.json', null) };
  return healthOf(/** @type {any} */ (o)).findings.filter((f) => f.signal === 'conductor');
}

// protects: the owner looking for the conductor in apps signed in to another account, with nothing saying which one
test('[2256-fd35c7] the start comment and the lock name the Remote Control name and its Claude account', () => {
  const w = machine();
  try {
    assert.match(String(w.start()), /^STARTED #708/);
    const remote = w.lock().remote;
    assert.deepEqual(remote, { host: 'claude', applicable: true, state: 'on', label: 'Remote Control "🚅 #708"', account: EMAIL, account_why: null, remedy: "`/remote-control` in the conductor's pane", since: NOW.toISOString() });
    assert.equal(w.comments.length, 1);
    assert.ok(w.comments[0].includes(`Remote Control "🚅 #708" on account \`${EMAIL}\``), w.comments[0]);
  } finally {
    w.done();
  }
  const none = machine({ email: null });
  try {
    none.start();
    assert.equal(none.lock().remote.account, null);
    assert.match(none.comments[0], /Remote Control "🚅 #708" on account not read \(~\/\.claude\.json names no signed-in account\)/, 'the start made the profile with its first-run choices alone (#2308)');
  } finally {
    none.done();
  }
});

// protects: a conductor started without the flag, or with another train's name, so it is not in the owner's apps
test('[2256-8b4513] conductorCommand passes --remote-control "<name>" on every start but an API key\'s', () => {
  const w = machine({ access: 'subscription' });
  const key = machine({ access: 'api-key' });
  try {
    for (const n of [708, 2263]) {
      const args = conductorCommand(w.c, n, '🟢');
      assert.equal(args[args.indexOf('--remote-control') + 1], `🚅 #${n}`);
      assert.equal(args.filter((a) => a === '--remote-control').length, 1);
      assert.equal(conductorCommand(key.c, n, '🟢').includes('--remote-control'), false);
    }
  } finally {
    w.done();
    key.done();
  }
});

// protects: the Factory Center's running card without the line, or a fact the snapshot's contract refuses
test('[2256-2521cd] the Factory Center train card shows the Remote Control line from the lock the snapshot reads', async () => {
  const w = machine();
  try {
    w.start();
    const facts = await localFacts({ trains: [708], dir: w.c.stateDir, env: { HOME: w.home, DISPATCH_TMUX: path.join(w.home, 'no-tmux') }, cacheFile: path.join(w.home, 'spend.json'), now: NOW });
    const snap = snapshotWith(facts.conductors);
    assert.deepEqual(validateSnapshot(snap), []);
    assert.deepEqual(summary(snap).remote, { state: 'on', md: `Remote Control "🚅 #708" on account \`${EMAIL}\`` });
    assert.match(await drawnCard(summary(snap)), /Remote Control "🚅 #708 ?" on account owner@example\.com/, 'the drawn card shows the line, #708 as its link');
    const old = await localFacts({ trains: [709], dir: w.c.stateDir, env: { HOME: w.home, DISPATCH_TMUX: path.join(w.home, 'no-tmux') }, cacheFile: path.join(w.home, 'spend.json'), now: NOW });
    assert.deepEqual([old.conductors[0].remote, /no dispatcher's lock of #709/.test(String(old.conductors[0].remote_why))], [null, true]);
    assert.equal(summary(snapshotWith([conductor(null)])).remote, null, 'unknown: no line');
    assert.doesNotMatch(await drawnCard(summary(snapshotWith([conductor(null)]))), /Remote Control/, 'unknown: nothing drawn');
  } finally {
    w.done();
  }
});

// protects: a conductor without remote access going unnoticed, or an unknown or unsupported host read as broken
test('[2256-551b1d] a conductor started without Remote Control raises a health finding that names the fix', async () => {
  const key = machine({ access: 'api-key' });
  try {
    key.start();
    assert.match(key.comments[0], /no Remote Control "🚅 #708" \(an API key's session starts without it; the fix: `\/remote-control` in the conductor's pane\)/);
    const facts = await localFacts({ trains: [708], dir: key.c.stateDir, env: { HOME: key.home, DISPATCH_TMUX: path.join(key.home, 'no-tmux') }, cacheFile: path.join(key.home, 'spend.json'), now: NOW });
    const snap = snapshotWith(facts.conductors);
    assert.deepEqual(validateSnapshot(snap), []);
    const found = conductorFindings(snap);
    assert.equal(found.length, 1);
    assert.equal(found[0].severity, 'amber');
    assert.match(found[0].what, /^train #708's conductor was started without Remote Control "🚅 #708" \(account owner@example\.com\).*the fix: `\/remote-control` in the conductor's pane \(the start's record: it stays until the next start, after the fix too\)$/);
    assert.deepEqual([conductorFindings(snap, 708).length, conductorFindings(snap, 709)], [1, []], "the health tool's train narrows it to that train's conductor");
    assert.deepEqual(summary(snap).remote, { state: 'missing', md: "started without Remote Control \"🚅 #708\"; the fix: `/remote-control` in the conductor's pane" });
  } finally {
    key.done();
  }
  const unsupported = { host: 'other', applicable: false, state: 'unsupported', label: null, account: null, remedy: null, since: null };
  const unknown = { host: 'claude', applicable: true, state: 'unknown', label: 'Remote Control "🚅 #708"', account: null, remedy: 'x', since: null };
  for (const remote of [null, unsupported, unknown]) assert.deepEqual(conductorFindings(snapshotWith([conductor(remote)])), [], JSON.stringify(remote));
});
