import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, filesOf, HAND, kick, startedOn } from '../../train/dispatch.mjs';
import { waitedTick } from '../../train/kick-tick.mjs';
import { kickGo } from '../../train/plan-digest.mjs';
import { NEVER_PAST, pastRedComment, startByHand } from '../../train/conductor-start.mjs';
import { MAKE_UP } from '../../train/plan-check.mjs';
import { ROLES_ASKED, rolesOf } from '../../train/snapshot.mjs';
import { EXIT, signal, summaryOf, trainOf } from '../../train/signal.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { stubsInto } from '../../ci/test/fixtures/stubs.mjs';
import { COMMENTED, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const NOW = new Date('2026-10-29T09:00:00Z');
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };

const vehicle = (n, { state = 'ready', version = '0.1.0', ticked = true, extra = '' } = {}) =>
  trainOf({ number: n, title: `Autopilot ${n}`, state: 'OPEN', body: [`**Short name:** T${n}`, `**Version:** ${version}`, `**State:** ${state}`, extra, '', '## Before the start: the go', '', `- [${ticked ? 'x' : ' '}] **Box 1**`].join('\n'), projectItems: { nodes: [] }, subIssues: { nodes: [] } });
const signalOf = (trains, over = {}) => {
  const r = summaryOf(signal({ trains, blockers: [], comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }), ...over }));
  return [EXIT[r.outcome], `${JSON.stringify(r)}\n`];
};
const RED_901 = signalOf([vehicle(901)], { blockers: [{ number: 950 }], gate: () => ({ go: false, text: 'WAIT (<10% of the weekly window left)' }) });

const TWO = 'main=~/.claude,family=~/.claude-family';
const signIn = (home, folder) => {
  fs.mkdirSync(path.join(home, folder), { recursive: true });
  fs.writeFileSync(path.join(home, folder, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `stand-in-${folder}` } }));
};

function world({ sig = RED_901, states = { 901: 'ready' }, body = '', env = {}, gate = 'GATE: GO', usage = '', lint = null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'start-1873-'));
  const w = { home, sig, states: { ...states }, body, gate, usage, lint, calls: [], comments: [], notices: [], sessions: new Set() };
  w.c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_START_CHECK_MS: '0', ...env });
  w.f = filesOf(w.c);
  const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  w.run = (cmd, args, opts = {}) => {
    w.calls.push({ call: [cmd, ...args], env: opts.env });
    if (cmd === 'SIGNAL' && args[0] === '--weekly-window') return r(0, 'default\n');
    if (cmd === 'SIGNAL' && args[0] === '--set-state') {
      w.states[args[1]] = args[2];
      return r(0, '== moved\n');
    }
    if (cmd === 'SIGNAL') return r(w.sig[0], w.sig[1]);
    if (cmd === process.execPath && args[0] === MAKE_UP) return w.lint ? r(...w.lint) : r(0, `${JSON.stringify({ ready: true, line: 'ready for the go' })}\n`);
    if (cmd === process.execPath && args[0].endsWith('/usage.mjs') && args[1] === '--best') return r(0, w.usage);
    if (cmd === 'GH' && args[1] === 'view') return r(0, issueSaid(`**Short name:** T\n**State:** ${w.states[args[2]]}\n${w.body}`));
    if (cmd === 'GH' && args[1] === 'comment') {
      w.comments.push([Number(args[2]), opts.input]);
      return r(0, COMMENTED);
    }
    if (cmd === 'GATE') return r(w.gate === 'GATE: GO' ? 0 : 2, `${w.gate}\n`);
    if (cmd === 'TMUX' && args[2] === 'has-session') return r(w.sessions.has(args[4].replace(/^=/, '')) ? 0 : 1, '', 'no server running\n');
    if (cmd === 'TMUX' && args[2] === 'new-session') {
      w.sessions.add(args[args.indexOf('-s') + 1]);
      return r(0);
    }
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  w.start = (n = 901) => startByHand(w.c, n, HAND, { run: w.run, now: NOW, notify: (m) => (w.notices.push(m), true), sleep: () => {}, repo: NO_REPO });
  w.log = () => (fs.existsSync(w.c.log) ? fs.readFileSync(w.c.log, 'utf8').trim().split('\n') : []);
  w.signalCalls = () => w.calls.filter((x) => x.call[0] === 'SIGNAL' && x.call[1] !== '--set-state' && x.call[1] !== '--weekly-window');
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

test('#1873 --start starts a ready train past a red signal, through start(), and names the red on the train', () => {
  const w = world();
  try {
    const r = w.start();
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /^STARTED #901 on 🔴: tmux train-901, the lock taken, #901 running; .*; past the red: 3, 6$/);
    assert.deepEqual(w.signalCalls().map((x) => x.call.slice(1)), [['--json']], 'read once, writing nothing');
    assert.equal(w.states[901], 'running');
    const lock = JSON.parse(fs.readFileSync(w.f.lock, 'utf8'));
    assert.deepEqual([lock.train, lock.light], [901, '🔴']);
    const made = w.calls.find((x) => x.call[3] === 'new-session').call;
    assert.match(made.at(-1), /^стартуй #901\. Started by the dispatcher on 🔴 .*"#901 started on red, by hand"/);
    assert.match(w.notices[0], /^#901 started on red, by hand: the dispatcher started its conductor/);
    assert.deepEqual(w.comments.map(([n]) => n), [901, 901], "start()'s own comment, then the one naming the red");
    assert.match(w.comments[0][1], /^🚦 \*\*Started by the dispatcher\*\* at 2026-10-29 09:00 UTC on 🔴/);
    assert.equal(w.comments[1][1], pastRedComment(901, JSON.parse(RED_901[1]).failing, NOW));
    assert.match(w.comments[1][1], /^🚦 \*\*Started by hand past a red signal\*\* at 2026-10-29 09:00 UTC: `dispatch\.sh --start 901`/);
    assert.match(w.comments[1][1], /\n- 3\. open `blocks-trains`: #950\n- 6\. the gate says WAIT \(<10% of the weekly window left\)\n/);
    assert.equal(w.log().length, 1);
    assert.match(w.log()[0], /^2026-10-29T09:00:00Z \| #901 \| 🔴 \| by hand \(--start\) \| STARTED #901 on 🔴/);
    const again = w.start();
    assert.equal(again.ok, false);
    assert.match(again.text, /^not started: the lock .*dispatch-lock\.json is held, and one train runs at a time/);
    assert.equal(w.signalCalls().length, 1);
  } finally {
    w.done();
  }
});

test('#1873 --start takes a red Ambulance beside a red train', () => {
  const wait = { gate: () => ({ go: false, text: 'WAIT (<10% of the weekly window left)' }) };
  const both = signalOf([vehicle(900, { version: '0.1.0' }), vehicle(901, { version: '0.1.1', extra: '**Kind:** ambulance' })], wait);
  assert.deepEqual(JSON.parse(both[1]).also, { train: 901, failing: [{ id: 'A3', text: 'an empty decision list: #901 (T901 0.1.1) has no open car (sub-issue), so there is nothing to run' }, { id: '6', text: 'the gate says WAIT (<10% of the weekly window left)' }] });
  const w = world({ sig: both });
  const ahead = world({ sig: both, states: { 900: 'ready' } });
  try {
    const r = w.start(901);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /^STARTED #901 on 🔴: .*; past the red: A3, 6$/);
    assert.match(w.comments[1][1], /\n- A3\. an empty decision list: .*\n- 6\. the gate says WAIT/);
    assert.match(ahead.start(900).text, /^STARTED #900 on 🔴: .*; past the red: 6$/);
  } finally {
    w.done();
    ahead.done();
  }
});

test('#1873 --start refuses a draft, an unticked go, a running train, a red make-up, the pause and the lock', () => {
  assert.deepEqual(NEVER_PAST, ['G', '1']);
  const cases = [
    ['a draft: no ready train', { sig: signalOf([vehicle(901, { state: 'draft' })]) }, /^not started: the signal judges no ready train, not #901 \(idle: no ready train\)/],
    ['the fresh read says draft', { states: { 901: 'draft' } }, /^not started: #901 reads draft, not ready/],
    ['the go not ticked', { sig: signalOf([vehicle(901, { ticked: false })]) }, /^not started: G\. .*box 1 of 1 unticked \(never started past\)/],
    ['a train running', { sig: signalOf([vehicle(901), vehicle(900, { state: 'running', version: '0.0.9' })]) }, /^not started: 1\. #900 \(T900 0\.0\.9\) is running .*\(never started past\)/],
    ['another ready train first', { sig: signalOf([vehicle(901), vehicle(900, { version: '0.0.9' })], { gate: () => ({ go: false, text: 'WAIT' }) }) }, /^not started: the signal judges #900, not #901 \(#900 🔴 red: 6\./],
    ['green', { sig: signalOf([vehicle(901)]) }, /^not started: the signal is green for #901, so a tick starts it/],
    ['unreadable', { sig: [EXIT.error, `${JSON.stringify({ outcome: 'error', signal: null, train: null, line: 'signal unreadable: HTTP 502' })}\n`] }, /^not started: the signal could not be read \(signal unreadable: HTTP 502\)/],
    ['no answer', { sig: [1, ''] }, /^not started: the signal could not be read \(exit 1\)/],
    ['a red make-up', { lint: [1, `${JSON.stringify({ ready: false, line: 'not ready: 2 items (#901 has no What’s new section)' })}\n`] }, /^not started: not ready: 2 items .*plan-lint\.mjs --train 901 --post/],
  ];
  for (const [what, o, why] of cases) {
    const w = world(o);
    try {
      const r = w.start();
      assert.equal(r.ok, false, what);
      assert.match(r.text, why, what);
      assert.equal(fs.existsSync(w.f.lock), false, `${what}: no lock`);
      assert.equal(w.calls.some((x) => x.call[1] === '--set-state' || x.call[3] === 'new-session'), false, `${what}: no state, no session`);
      assert.deepEqual(w.comments, [], `${what}: no comment`);
      assert.match(w.log().join('\n'), /^\S+ \| #901 \| \S+ \| by hand \(--start\) \| not started: /, what);
      if (what === 'a red make-up') assert.deepEqual(w.calls.find((x) => x.call[1] === MAKE_UP).call.slice(2), ['--train', '901', '--json'], 'the lint of the go, run again');
    } finally {
      w.done();
    }
  }
  const paused = world();
  const locked = world();
  try {
    fs.mkdirSync(paused.c.stateDir, { recursive: true });
    fs.writeFileSync(paused.f.paused, '{}\n');
    assert.match(paused.start().text, /^not started: the dispatcher is paused/);
    fs.mkdirSync(locked.c.stateDir, { recursive: true });
    fs.writeFileSync(locked.f.lock, `${JSON.stringify({ train: 900, startedAt: NOW.toISOString() })}\n`);
    assert.match(locked.start().text, /^not started: the lock .* is held/);
    assert.equal(paused.calls.length + locked.calls.length, 0, 'refused before anything is read');
  } finally {
    paused.done();
    locked.done();
  }
});

test("#1873 --start keeps the account's gate", () => {
  const w = world({ env: { RT_CLAUDE_ACCOUNTS: TWO }, body: '**Claude account:** main\n', gate: 'GATE: WAIT (<10% of the weekly window left)', usage: 'family\nmain: 5-hour 50% left, weekly 5% left\nfamily: 5-hour 50% left, weekly 70% left\n' });
  try {
    signIn(w.home, '.claude');
    signIn(w.home, '.claude-family');
    const r = w.start();
    assert.equal(r.ok, false);
    assert.match(r.text, /^not started: the gate for #901's account `main` says GATE: WAIT/);
    assert.equal(w.signalCalls()[0].env.CLAUDE_CONFIG_DIR, `${w.home}/.claude-family`);
    assert.equal(fs.existsSync(w.f.lock), false);
    w.gate = 'GATE: GO';
    assert.match(w.start().text, /^STARTED #901 on 🔴: .*on the Claude account main/);
  } finally {
    w.done();
  }
});

test('#1873 the words, the command line and the pages', () => {
  assert.deepEqual([startedOn('🟢'), startedOn('🚑'), startedOn('🔴')], ['green', '🚑', 'red, by hand']);
  const cli = (...args) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/dispatch.mjs'), ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: os.tmpdir() } });
  for (const args of [['--start'], ['--start', '0'], ['--start', '901', '902'], ['--start', '901', '--tick'], ['--start', '901', '--note', 'x']]) {
    const r = cli(...args);
    assert.equal(r.status, 64, args.join(' '));
    assert.match(r.stderr, /--start <train>/);
  }
  const dispatcher = fs.readFileSync(path.join(root, 'docs/designs/train-dispatcher.md'), 'utf8');
  assert.match(dispatcher, /no earlier train: the first train\s+of this deployment/);
  assert.match(dispatcher, /dispatch\.sh --start <train>/);
  const second = fs.readFileSync(path.join(root, 'docs/designs/second-deployment.md'), 'utf8');
  assert.match(second, /first train/i);
  assert.match(second, /trust/i);
});

test('#1963 dispatch.sh --start holds the tick lock through the start, and refuses while a tick holds it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'start-1963-'));
  const state = path.join(tmp, 'state');
  const lockFile = path.join(state, 'dispatch-tick.lock');
  const calls = path.join(tmp, 'calls');
  const recorder = path.join(tmp, 'recorder');
  stubsInto(path.join(tmp, 'home/.local/bin'));
  // Each call notes 1 when the tick lock is held (flock -n cannot take it), 0 when it is free, then fails.
  fs.writeFileSync(recorder, `#!/bin/bash\nflock -n ${JSON.stringify(lockFile)} true; echo "$? $*" >> ${JSON.stringify(calls)}\nexit 1\n`, { mode: 0o755 });
  const env = { HOME: path.join(tmp, 'home'), PATH: process.env.PATH, DISPATCH_STATE_DIR: state, DISPATCH_LOG: path.join(tmp, 'dispatcher.log'), DISPATCH_CHECKOUT: tmp, DISPATCH_SIGNAL: recorder, DISPATCH_GH: recorder, DISPATCH_TMUX: recorder, DISPATCH_GATE: recorder, DISPATCH_CLAUDE: recorder, DISPATCH_START_CHECK_MS: '0' };
  const script = () => spawnSync(path.join(systemRoot(), 'train/dispatch.sh'), ['--start', '901'], { env, encoding: 'utf8', timeout: 60_000 });
  const recorded = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : []);
  let holder = null;
  try {
    const r = script();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^not started: /, 'refused by the stand-ins, after it read');
    assert.ok(recorded().length > 0, 'it called a stand-in');
    assert.deepEqual(recorded().filter((l) => !l.startsWith('1 ')), [], 'every call ran under the tick lock');
    assert.equal(spawnSync('flock', ['-n', lockFile, 'true']).status, 0, 'the lock is free once the start ends');
    assert.equal(fs.existsSync(path.join(state, 'dispatch-lock.json')), false);

    assert.match(fs.readFileSync(env.DISPATCH_LOG, 'utf8'), /^\S+ \| #901 \| \S+ \| by hand \(--start\) \| not started: /);
    fs.rmSync(calls);
    fs.rmSync(env.DISPATCH_LOG);
    holder = spawn('flock', ['-x', '-o', lockFile, 'sleep', '20'], { stdio: 'ignore', detached: true });
    for (let i = 0; i < 100 && spawnSync('flock', ['-n', lockFile, 'true']).status === 0; i++) spawnSync('sleep', ['0.05']);
    const held = script();
    assert.equal(held.status, 75, held.stdout + held.stderr);
    assert.equal(held.stdout, `not started: a tick holds ${lockFile}; run --start again once it ends\n`);
    assert.deepEqual(recorded(), [], 'nothing read, nothing run');
    assert.equal(fs.existsSync(env.DISPATCH_LOG), false, 'no log line: dispatch.mjs never ran');
  } finally {
    if (holder) {
      try {
        process.kill(-holder.pid);
      } catch {
        // It ended by itself.
      }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const page = fs.readFileSync(path.join(root, 'docs/designs/train-dispatcher.md'), 'utf8');
  const section = page.slice(page.indexOf('### A start by hand past a red signal'), page.indexOf('### The Claude account a conductor starts on'));
  assert.match(section, /holds the\s+tick's lock/);
  assert.match(section, /dispatch-tick\.lock/);
});

// protects: the header's asked-for roles never reaching the snapshot, or a start that did not happen recording them (#1106)
test('#1106 a start records the roles it asked for, as the snapshot reads them; a refused start records none', () => {
  const w = world({ states: { 901: 'ready', 902: 'draft' } });
  try {
    const rows = [];
    const start = (n) => HAND.start(w.c, w.run, () => true, n, '🟢', { dry: false, now: NOW, sleep: () => {}, repo: () => NO_REPO, journal: (r) => rows.push(r) });
    assert.match(start(902), /^not started: #902 reads draft/);
    assert.deepEqual(rows, []);
    assert.match(start(901), /^STARTED #901/);
    assert.deepEqual(rows.map((r) => [r.train_issue, r.stage, r.source, r.ts]), [[901, ROLES_ASKED, 'dispatcher', NOW.toISOString()]]);
    const r = w.c.roles;
    assert.deepEqual(rolesOf(rows), { at: NOW.toISOString(), conductor: { model: r.conductorModel, effort: r.conductorEffort }, developers: { model: r.subagentModel, effort: r.developerEffort }, executor: 'claude', helpers: r.subagentModel });
  } finally {
    w.done();
  }
});

// protects: [1855-90e562] a kick whose tick reads the journal's old go; a waited tick taken as done with no configuration run saved (PR #1924 C1)
test('[1855-90e562] --kick <train> reads a forming train from GitHub into the journal first, as the tick does; --wait runs the tick and waits for it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kick-1855-'));
  try {
    const wt = path.join(home, 'solution', 'rt-dispatcher');
    const script = path.join(wt, `${systemPrefix()}train/dispatch.sh`);
    const c = config({ HOME: home, USER: 'test', DISPATCH_CHECKOUT: path.join(home, 'solution', 'primary'), DISPATCH_CRONTAB: 'CRONTAB' });
    const crontab = `4-59/20 * * * * ${script} --tick >> ${home}/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher\n`;
    const run = (cmd, args) => (cmd === 'CRONTAB' && args[0] === '-l' ? { status: 0, stdout: crontab, stderr: '' } : assert.fail(`unexpected ${cmd}`));
    fs.mkdirSync(path.dirname(script), { recursive: true });
    const run1 = path.join(c.beatDir, 'go-config.json');
    fs.writeFileSync(script, `#!/bin/sh\n[ -n "$NO_RUN" ] || { mkdir -p '${c.beatDir}' && echo '{}' > '${run1}'; }\necho "activation: current"\necho "2026-11-29T13:59:40Z | - | idle | no ready train"\nexit "\${TICK_EXIT:-0}"\n`, { mode: 0o755 });
    const order = [];
    const asked = [];
    const index = (state) => (sql) => (asked.push(sql), [{ state }]);
    const on = { env: { HOME: home }, go: (n) => (order.push(`go #${n}`), 'given by @owner at 2026-11-29T13:57:32Z (edit E), plan digest 0123456789abcdef, unchanged since') };
    const kicked = kickGo(3, () => kick(c, { run, start: () => (order.push('tick'), 4242), train: 3 }), { ...on, read: index('ready') });
    assert.deepEqual(order, ['go #3', 'tick'], 'the go read before the tick starts');
    assert.match(kicked.text, /^kicked: the dispatcher's tick runs now in the background \(pid 4242\), as cron's does, for #3; it waits up to 15 min .*; #3's go, read from GitHub into the journal first: given by @owner at 2026-11-29T13:57:32Z \(edit E\), plan digest 0123456789abcdef, unchanged since$/);
    assert.match(asked[0], /^SELECT state FROM `\{\{project\}\}\.\{\{dataset\}\}\.trains_latest` WHERE train_issue = 3 AND /);
    const plain = { ok: true, text: 'kicked' };
    assert.equal(kickGo(3, () => plain, { ...on, read: index('draft') }).text, `kicked; #3's go, read from GitHub into the journal first: ${on.go(3)}`);
    for (const state of ['running', 'arrived', 'closed']) assert.equal(kickGo(3, () => plain, { ...on, read: index(state), go: () => assert.fail(`no read for a train ${state}`) }), plain, state);
    assert.equal(kickGo(null, () => plain, { ...on, read: () => assert.fail('no train, no read') }), plain);
    assert.equal(kickGo(3, () => plain, { env: { HOME: home, RT_QUALITY_OFF: '1' }, read: () => assert.fail('no journal read'), go: () => assert.fail('no refresh') }), plain, 'the journal off: the boxes alone decide');
    const down = () => {
      throw new Error('the journal could not be read: busy');
    };
    assert.equal(kickGo(3, () => plain, { ...on, read: down, go: () => assert.fail('no refresh') }).text, "kicked; #3's go, read from GitHub into the journal first: not read: the journal's trains could not be read (the journal could not be read: busy)");

    const env = { ...process.env, HOME: home };
    const waited = kick(c, { run, start: () => assert.fail('never in the background'), wait: true });
    assert.deepEqual([waited.ok, waited.kicked, waited.text], [true, true, "ticked: the dispatcher's tick ran now, as cron's does, and ended: 2026-11-29T13:59:40Z | - | idle | no ready train"]);
    assert.match(fs.readFileSync(c.cronLog, 'utf8'), /^activation: current\n2026-11-29T13:59:40Z \| - \| idle/, 'its output in the cron log, as a background tick leaves it');
    const failed = waitedTick([script, '--tick'], { ...env, TICK_EXIT: '70' }, c, 'the crontab names another worktree');
    assert.deepEqual([failed.ok, failed.text], [false, "ticked: the dispatcher's tick ran now, as cron's does, and stopped (exit 70): 2026-11-29T13:59:40Z | - | idle | no ready train. But the crontab names another worktree"]);
    fs.rmSync(run1);
    const unread = waitedTick([script, '--tick'], { ...env, NO_RUN: '1' }, c, null);
    assert.deepEqual([unread.ok, unread.text], [false, "ticked: the dispatcher's tick ran now, as cron's does, and ended with no configuration run saved, so its ingestion did not read the configuration (a skipped tick, or GitHub or the journal unread): 2026-11-29T13:59:40Z | - | idle | no ready train"]);
    fs.writeFileSync(run1, '{}');
    fs.utimesSync(run1, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    assert.equal(waitedTick([script, '--tick'], { ...env, NO_RUN: '1' }, c, null).ok, false, "a run saved before the wait is no proof this tick read the configuration");
    fs.mkdirSync(path.dirname(filesOf(c).paused), { recursive: true });
    fs.writeFileSync(filesOf(c).paused, JSON.stringify({ at: '2026-11-29T13:00:00.000Z' }));
    const paused = kick(c, { run, wait: true });
    assert.deepEqual([paused.ok, paused.kicked], [false, false], 'a waited kick that ran no tick is no success');
    assert.equal(kick(c, { run }).ok, true, 'a kick in the background is answered as before');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
