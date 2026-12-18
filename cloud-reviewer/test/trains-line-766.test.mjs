// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemRoot } from '../../lib/system-root.mjs';
import { unlessReal } from '../../ci/test/fixtures/stubs.mjs';
import { DEPLOYMENT_NAME, DEPLOYMENTS_DIR, ENV_FILE, LEGACY_HOME, LEGACY_MARKS, parseEnvFile, PRODUCT_FILE, STATE_HOME, stateRoot, SYSTEM_NAME } from '../../lib/settings.mjs';
import { FILE } from '../../train/snapshot.mjs';
import { SNAPSHOT_STALE_MIN } from '../../train/watch/train-follow.mjs';
import { BUDGET, barOf, cellsOf, linesOf, machineRoot, MARK, productName, SAME, shortName, snapshotsOn, widthOf } from '../../train/watch/trains-line.mjs';
import { EVERY_MS, register, shownAt, TICK_MS, TURN_TICKS } from '../../hooks/trains-status.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';

// protects: [1854-f38744] these lines expect the platform's own standing mark, Linux's fallback on Linux
const m = (/** @type {string} */ line) => line.replace('⏥', MARK);

const READER = path.join(systemRoot(), 'train/watch/trains-line.mjs');
const NOW = new Date('2026-11-09T12:00:00Z');
const at = (minutesAgo) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
const CLOSE_OUT = ['checks', 'review', 'triage', 'release', 'stats', 'retro', 'arrived'];
const train = ({ n = 16, state = 'running', kind = 'standard', version = '0.1.3', go = 'xxxxxx', cars = [7, 16], done = [], current = 'cars', gate = null, manual = 0 } = {}) => ({
  train: n, state, kind, version, go, gate,
  manual: manual ? { state: 'open', open: Array.from({ length: manual }, (_, i) => ({ step_id: `${n}:m${i + 1}` })) } : null,
  progress: { current, stages: [{ name: 'go', dots: '●' }, { name: 'cars', dots: '●', count: `${cars[0]}/${cars[1]}` }, ...CLOSE_OUT.map((name) => ({ name, dots: done.includes(name) ? '●' : '○' }))] },
});
const snap = (trains, { name = 'Shop', age = 1, dispatch = [], journal } = {}) => ({ at: at(age), status: { deployment: { system_name: name }, trains, dispatch, sources: { journal } } });
const lines = (...snaps) => linesOf(snaps, NOW).map((r) => r.line);

const TRAP = `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import cp from 'node:child_process'; import dns from 'node:dns'; import http from 'node:http'; import https from 'node:https'; import net from 'node:net'; import tls from 'node:tls';
const trap = (what) => (...args) => { fs.appendFileSync(process.env.TRAP_LOG, what + ' ' + String(args[0]).slice(0, 80) + '\\n'); throw new Error('the trap: ' + what); };
globalThis.fetch = trap('fetch');
for (const [mod, names] of [[net, ['connect', 'createConnection']], [tls, ['connect']], [http, ['request', 'get']], [https, ['request', 'get']], [dns, ['lookup', 'resolve']], [cp, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']]]) for (const n of names) mod[n] = trap(n);
net.Socket.prototype.connect = trap('socket');
syncBuiltinESMExports();
`;

function home(snapshots) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trains-line-'));
  for (const [deployment, snap] of Object.entries(snapshots)) {
    const folder = deployment === '-' ? path.join(dir, '.rational-trains') : path.join(dir, '.rational-trains', 'deployments', deployment);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'snapshot.json'), typeof snap === 'string' ? snap : JSON.stringify(snap));
  }
  return dir;
}

// protects: #1644 cells 1–4 the cars (none at the go, the first at one merged, all four at all), 5 the checks to triage, 6 the rest; never full before the arrival
test('#1644 the bar has six cells, 4 + 2, never full while anything is undone', () => {
  const cells = (o) => cellsOf(train(o));
  assert.deepEqual([[0, 16], [1, 16], [7, 16], [8, 16], [12, 16], [15, 16], [16, 16], [0, 0]].map((c) => cells({ cars: c })), [0, 1, 1, 2, 3, 3, 4, 0]);
  assert.equal(cells({ cars: [16, 16], done: ['checks', 'review'] }), 4, 'cell 5 waits for the triage');
  assert.equal(cells({ cars: [16, 16], done: ['checks', 'review', 'triage'] }), 5);
  assert.equal(cells({ cars: [15, 16], done: CLOSE_OUT }), 3, 'a close-out stage never fills a cell past an unmerged car');
  assert.equal(cells({ cars: [16, 16], done: CLOSE_OUT }), 5, 'a train still riding is at most 5 of 6');
  assert.equal(cells({ state: 'arrived', cars: [16, 16], done: CLOSE_OUT }), 6);
  assert.equal(cellsOf({ train: 3, state: 'arrived', cars: [{ state: 'merged' }, { state: 'closed' }] }), 6, 'a snapshot without progress: the cars and the state');
  assert.deepEqual([barOf(0), barOf(2), barOf(2, 'blink'), barOf(1, 'mark'), barOf(6, 'mark'), barOf(6)], ['▱▱▱▱▱▱', '▰▰▱▱▱▱', '▰▰▰▱▱▱', m('▰⏥▱▱▱▱'), m('▰▰▰▰▰⏥'), '▰▰▰▰▰▰']);
});

// protects: #1644 each state of the design's table from fixture snapshots, its one mark where it stands, and no line where nothing rides or waits
test('#1644 a line per state: riding, the close-out, a failure, the go, the manual steps', () => {
  assert.deepEqual(lines(snap([train({ cars: [12, 16] })])), ['🚅 #16 v0.1.3 ▰▰▰▱▱▱ 12/16']);
  assert.deepEqual(lines(snap([train({ cars: [16, 16], current: 'review', done: ['checks'] })])), ['🚅 #16 v0.1.3 ▰▰▰▰▱▱ review']);
  assert.deepEqual(lines(snap([train({ cars: [1, 16], gate: { verdict: 'STOP', car: 15 } })])), [m('🚅 #16 ▰⏥▱▱▱▱ ❌ FAIL #15')]);
  assert.deepEqual(lines(snap([train({ cars: [1, 16], gate: { verdict: 'WAIT', car: 15 } })])), [m('🚅 #16 ▰⏥▱▱▱▱ ⏳ WAIT #15')]);
  const refused = snap([train({ cars: [1, 16] })]);
  refused.status.waiting = [{ kind: 'manual', train: 16, car: null }, { kind: 'refused', train: 16, car: 14 }];
  assert.deepEqual(linesOf([refused], NOW).map((r) => [r.line, r.holds]), [[m('🚅 #16 ▰⏥▱▱▱▱ ❌ #14'), true]], 'a car a refusal stopped');
  refused.status.trains[0].gate = { verdict: 'WAIT', car: 15 };
  assert.deepEqual(lines(refused), [m('🚅 #16 ▰⏥▱▱▱▱ ❌ #14')], 'C1: a stopped car over a gate WAIT');
  const closed = train({ cars: [2, 16], gate: { verdict: 'STOP', car: 15 } });
  closed.cars = [{ car: 15, state: 'closed' }];
  assert.deepEqual(linesOf([snap([closed])], NOW).map((r) => [r.line, r.holds]), [['🚅 #16 v0.1.3 ▰▱▱▱▱▱ 2/16', false]], 'S2: a STOP of a car closed by hand holds nothing');
  assert.deepEqual(lines(snap([train({ n: 22, state: 'ready', go: 'xx-', cars: [0, 5] })])), [m('🚅 #22 ⏥▱▱▱▱▱ 👉 your go')]);
  const arrived = train({ state: 'arrived', cars: [16, 16], done: CLOSE_OUT, manual: 3 });
  assert.deepEqual(lines(snap([arrived], { dispatch: [{ train: 22, holds: [{ train: 16 }] }] })), [m('🚅 #16 ▰▰▰▰▰⏥ 🔨 3 · ⛔ #22')]);
  assert.deepEqual(lines(snap([arrived], { dispatch: [{ train: null, holds: [{ train: 16 }] }] })), [m('🚅 #16 ▰▰▰▰▰⏥ 🔨 3 · ⛔ next')]);
  assert.deepEqual(lines(snap([arrived], { dispatch: [{ train: 22, holds: [{ train: 9 }] }] })), ['🚅 #16 ▰▰▰▰▰▰ 🔨 3 manual']);
  assert.deepEqual(lines(snap([train({ state: 'arrived', cars: [3, 3], done: CLOSE_OUT })]), snap([]), {}), [], 'arrived with nothing open, long ago: no line');
  assert.deepEqual(lines(snap([train({ n: 30, state: 'running', version: '0.1.5' }), train({ n: 31, state: 'draft', go: '', version: '0.1.6' })])), ['🚅 #30 v0.1.5 ▰▱▱▱▱▱ 7/16'], 'the riding train first');
});

// protects: #1644 Desktop's budget: a long name, number or four-part version drops the version, then shortens the name and the phrase, keeping the mark
test('#1644 every line fits the budget, by the first variant that fits', () => {
  const rows = linesOf([
    snap([train({ n: 2341, version: '1.8.0', cars: [16, 16], current: 'review', done: ['checks'] })], { name: 'ACME' }),
    snap([train()], { name: 'Rational Trains' }),
    snap([train({ n: 12345, kind: 'cart', version: '0.5.2.1', gate: { verdict: 'STOP', car: 12346 } })], { name: 'rational-delivery' }),
    snap([train({ kind: 'ambulance', state: 'draft', go: '', cars: [0, 4] })], { name: 'A very long product name' }),
  ], NOW);
  assert.deepEqual(rows.map((r) => [r.line, r.variant, r.holds]), [
    ['ACME 🚅 #2341 ▰▰▰▰▱▱ review', 'no version', false],
    ['RT 🚅 #16 ▰▱▱▱▱▱ 7/16', 'short name', false],
    [m('RD 🛒 ▰⏥▱▱▱▱ ❌ FAIL #12346'), 'no number', true],
    [m('AVL 🚑💉 #16 ⏥▱▱▱▱▱ 👉 your go'), 'short phrase', true],
  ]);
  for (const r of rows) assert.ok(widthOf(r.line) <= BUDGET, r.line);
  const [cut] = linesOf([snap([train({ n: 1234567890123, gate: { verdict: 'STOP', car: 1234567890124 } })], { name: 'x' }), snap([train()])], NOW);
  assert.deepEqual([cut.variant, widthOf(cut.line) <= BUDGET, cut.line.endsWith('…')], ['cut', true, true]);
  assert.deepEqual(['Rational Trains', 'rational-delivery', 'ACME', 'Analysers', 'a b c d'].map(shortName), ['RT', 'RD', 'ACME', 'Analy…', 'ABC']);
  assert.deepEqual(['🚅 #1', '🚑💉', '⚠️ x', '▰⏥'].map(widthOf), [5, 4, 4, 2]);
});

// protects: #1644 only a riding train blinks its active cell; a train that stands, or a reading too old to be live, never does
test('#1644 the riding cell blinks; a standing train and an old reading do not', () => {
  const [riding] = linesOf([snap([train()])], NOW);
  assert.deepEqual([riding.line, riding.blink], ['🚅 #16 v0.1.3 ▰▱▱▱▱▱ 7/16', '🚅 #16 v0.1.3 ▰▰▱▱▱▱ 7/16']);
  assert.equal(linesOf([snap([train({ gate: { verdict: 'STOP', car: 15 } })])], NOW)[0].blink, null);
  const old = linesOf([snap([train()], { age: SAME.SNAPSHOT_STALE_MIN + 1 })], NOW)[0];
  assert.deepEqual([old.line, old.blink], ['⚠ 🚅 #16 v0.1.3 ▰▱▱▱▱▱ 7/16', null]);
  const unread = linesOf([snap([train()], { journal: { ok: false, read_at: at(60) } })], NOW)[0];
  assert.deepEqual([unread.line.startsWith('⚠ '), unread.blink], [true, null], '#824: a failed journal read is as old as its read');
  const copy = linesOf([snap([train()], { journal: { ok: true, stale: true, read_at: at(1) } })], NOW)[0];
  assert.deepEqual([copy.line.startsWith('⚠ '), copy.blink], [true, null], 'C3: a read of an old journal copy (#1336)');
  const waits = linesOf([snap([train({ state: 'draft', go: '', cars: [0, 3] })], { age: 600 }), snap([train()])], NOW);
  assert.deepEqual(waits.map((r) => r.holds), [false, false], 'S1: an old reading never holds the line');
});

// protects: #1644 the turning order: each deployment in turn every TURN_TICKS, the blink on odd ticks, and a deployment that waits for the person holding the line
test('#1644 the line turns between deployments, and one that waits holds it', () => {
  const a = { line: 'A', blink: 'a', holds: false };
  const b = { line: 'B', blink: null, holds: false };
  const w = { line: 'W', blink: null, holds: true };
  const seen = (rows) => Array.from({ length: TURN_TICKS * 3 }, (_, tick) => shownAt(rows, tick)).join('');
  assert.equal(seen([a, b]), 'AaAaABBBBBAaAaA');
  assert.equal(seen([a, w, b]), 'WWWWWWWWWWWWWWW');
  assert.equal(seen([w, a, { ...b, holds: true }]), 'WWWWWBBBBBWWWWW');
  assert.equal(shownAt([], 3), undefined);
});

// protects: #1645 the setting: auto quiet once the last arrival is a day old, always the idle line, off nothing at all
test('#1645 auto, always and off when nothing rides', () => {
  const idle = (arrivedAgo) => snap([{ ...train({ state: 'arrived', cars: [3, 3], done: CLOSE_OUT }), arrived_at: arrivedAgo == null ? null : at(arrivedAgo) }]);
  const twoDays = idle(2 * 24 * 60);
  assert.deepEqual(linesOf([twoDays], NOW, 'auto'), [], 'auto: an idle fixture whose last train arrived two days ago');
  assert.deepEqual(linesOf([idle(null)], NOW, 'auto'), [], 'auto: an arrival with no moment is old');
  assert.deepEqual(lines(idle(120)), ['🚅 idle · last #16 v0.1.3'], 'auto: arrived less than a day ago');
  const closed = { ...train({ n: 22, state: 'closed', version: '0.1.4' }), arrived_at: null };
  const both = snap([{ ...train({ state: 'arrived', cars: [3, 3], done: CLOSE_OUT }), arrived_at: at(60) }, closed]);
  assert.deepEqual(lines(both), ['🚅 idle · last #16 v0.1.3'], 'C3: a later train closed with no arrival hides no recent one');
  assert.deepEqual(linesOf([twoDays, snap([])], NOW, 'always').map((r) => [r.line, r.holds, r.blink]), [['Shop 🚅 idle · last #16 v0.1.3', false, null], ['Shop 🚅 idle', false, null]]);
  assert.deepEqual(linesOf([snap([train()]), snap([train({ state: 'draft', go: '', cars: [0, 3] })])], NOW, 'off'), [], 'off: not even a riding train or a go');
});

// protects: the reader's copies (it imports no lib/settings.mjs) never drift from the names the writers use.
test('#766 the reader\'s copies of the state folder\'s names are the originals', () => {
  assert.deepEqual(SAME, { STATE_HOME, LEGACY_HOME, LEGACY_MARKS: [...LEGACY_MARKS], DEPLOYMENTS_DIR, DEPLOYMENT_NAME, FILE, SNAPSHOT_STALE_MIN, ENV_FILE, PRODUCT_FILE, SYSTEM_NAME });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trains-line-root-'));
  try {
    assert.equal(machineRoot(dir), stateRoot(dir));
    fs.mkdirSync(path.join(dir, LEGACY_HOME, 'deployments'), { recursive: true });
    assert.equal(machineRoot(dir), stateRoot(dir), 'an older system\'s root, until --move-state');
    assert.equal(machineRoot(dir), path.join(dir, LEGACY_HOME));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the first deployment sits at the state root and each named one under deployments/; a broken file or a stray folder is skipped.
test('#766 the snapshots are read from every deployment of the machine', () => {
  const dir = home({ '-': { at: at(1), trains: [] }, 'rational-trains': { at: at(1), status: { trains: [train({ n: 9 })] } }, 'Not A Name': { at: at(1) }, broken: '{' });
  try {
    const got = snapshotsOn(dir);
    assert.equal(got.length, 2);
    assert.deepEqual(got[1].status.trains, [train({ n: 9 })]);
    assert.deepEqual(snapshotsOn(fs.mkdtempSync(path.join(os.tmpdir(), 'trains-line-empty-'))), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the line costs nothing per prompt: the reader opens no socket, resolves no name and starts no process (gh, git, gcloud).
test('#766 the reader prints from local files only, with the network and every child process trapped', () => {
  const dir = home({ '-': { at: new Date().toISOString(), status: { trains: [train({ n: 5 })] } }, shop: { at: new Date().toISOString(), status: { deployment: { system_name: 'Shop' }, trains: [train({ n: 6, state: 'draft', go: '', cars: [0, 3] })] } } });
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'trains-line-none-'));
  try {
    const trap = path.join(dir, 'trap.mjs');
    const log = path.join(dir, 'trap.log');
    fs.writeFileSync(trap, TRAP);
    const run = (h, ...args) => spawnSync(process.execPath, ['--import', trap, READER, ...args], { encoding: 'utf8', env: { ...process.env, HOME: h, TRAP_LOG: log } });
    const some = run(dir);
    assert.equal(some.status, 0, some.stderr);
    assert.equal(some.stdout, m('🚅 #5 v0.1.3 ▰▱▱▱▱▱ 7/16\nShop 🚅 #6 ⏥▱▱▱▱▱ 👉 your go\n'));
    assert.deepEqual(JSON.parse(run(dir, '--json').stdout).map((r) => r.holds), [false, true]);
    const none = run(empty);
    assert.equal(none.status, 0, none.stderr);
    assert.equal(none.stdout, '', 'nothing when no deployment is on this machine');
    writeUi({ status_line: 'always' }, empty);
    assert.equal(run(empty, '--json').stdout, '[]\n', '#1645: nor in always');
    writeUi({ status_line: 'off' }, dir);
    assert.equal(run(dir, '--json').stdout, '[]\n', '#1645: the setting, read from the machine\'s file');
    fs.writeFileSync(path.join(dir, ENV_FILE), 'RT_SYSTEM_NAME=Shop\n');
    fs.mkdirSync(path.join(dir, '.git'));
    assert.equal(run(empty, '--name', dir).stdout, 'Shop\n');
    assert.equal(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', '', 'no network call and no child process');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

function session(run) {
  const hooks = {};
  const calls = { status: [], argv: [], every: [] };
  const timers = [];
  register((event, hook) => {
    hooks[event] = hook;
  });
  const $ = {
    plugin: { root: '/plugin' },
    process: { run: async (argv) => (calls.argv.push(argv), run(argv)) },
    ui: { status: (text) => calls.status.push(text), invalidate: () => undefined },
    clock: { every: (ms, fn) => (calls.every.push(ms), timers.push({ fn }), { cancel() {} }) },
  };
  return { hooks, calls, timers, $ };
}

// protects: the plugin's hooks module reads the rows once at the start and each minute, turns them each tick with no process, and clears the line on a failure.
test('#766 the hooks module puts the reader\'s line in the status line', async () => {
  const rows = [{ line: '🚅 #5 ▰▱▱▱▱▱ 7/16', blink: '🚅 #5 ▰▰▱▱▱▱ 7/16', holds: false }];
  const ok = session(async () => ({ exitCode: 0, stdout: `${JSON.stringify(rows)}\n`, stderr: '' }));
  assert.deepEqual(Object.keys(ok.hooks), ['command.run', 'ui.render', 'ui.close', 'session.start']);
  assert.equal(await ok.hooks['session.start'](ok.$, { cwd: '/work/shop' }, async () => 'started'), 'started');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ok.calls.argv, [['node', '/plugin/train/watch/trains-line.mjs', '--json', '--folder', '/work/shop'], ['node', '/plugin/train/watch/trains-line.mjs', '--band', '/work/shop'], ['node', '/plugin/train/watch/trains-line.mjs', '--arrivals', '/work/shop']]);
  assert.deepEqual(ok.calls.every, [EVERY_MS, TICK_MS]);
  for (const t of ok.timers) t.fn();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ok.calls.status, [rows[0].line, rows[0].blink]);
  assert.equal(ok.calls.argv.filter((argv) => argv.includes('--json')).length, 2, 'a process a minute, none a tick');

  for (const run of [async () => ({ exitCode: 1, stdout: 'x', stderr: '' }), async () => ({ exitCode: 0, stdout: 'not json', stderr: '' }), async () => ({ exitCode: 0, stdout: '{}', stderr: '' }), async () => Promise.reject(new Error('no process here'))]) {
    const s = session(run);
    await s.hooks['session.start'](s.$, {}, async () => undefined);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(s.calls.status, [undefined]);
  }
});

// protects: #1184 the product's name read from its checkout's rational-trains.env (a worktree's primary's too), no process started
test('#1184 the reader names the product whose checkout holds the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trains-line-name-'));
  try {
    const primary = path.join(dir, 'shop');
    fs.mkdirSync(path.join(primary, '.git', 'worktrees', 'wt'), { recursive: true });
    fs.mkdirSync(path.join(primary, 'src'));
    fs.writeFileSync(path.join(primary, ENV_FILE), 'RT_REPO_NAME=shop\nRT_DEPLOYMENT=shop-d\nexport RT_SYSTEM_NAME="The Shop"\n');
    const wt = path.join(dir, 'shop-wt');
    fs.mkdirSync(wt);
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(primary, '.git', 'worktrees', 'wt')}\n`);
    fs.writeFileSync(path.join(primary, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
    assert.equal(productName(path.join(primary, 'src')), 'The Shop');
    assert.equal(productName(wt), 'The Shop');
    fs.writeFileSync(path.join(wt, ENV_FILE), 'RT_SYSTEM_NAME=\nRT_REPO_NAME=shop\n');
    assert.equal(productName(wt), 'shop', 'the worktree\'s own file wins, an empty name falls through');
    assert.equal(productName(dir), null);
    for (const value of ['"The Shop"  # shown in pushes', 'Shop # note', "  'Shop'", 'Shop#1', '   # none', 'Shop  ']) {
      const text = `RT_REPO_NAME=fallback\nRT_SYSTEM_NAME =${value}\n`;
      fs.writeFileSync(path.join(wt, ENV_FILE), text);
      assert.equal(productName(wt), parseEnvFile(text).RT_SYSTEM_NAME || 'fallback', `as the settings read ${value}`);
    }
    fs.writeFileSync(path.join(wt, PRODUCT_FILE), "RT_SYSTEM_NAME='Shop in git'\n");
    fs.writeFileSync(path.join(wt, ENV_FILE), 'RT_REPO_NAME=shop\n');
    assert.equal(productName(wt), 'Shop in git', "#1415: the product file's name, over the deployment's and the repository's");
    fs.writeFileSync(path.join(wt, ENV_FILE), 'RT_SYSTEM_NAME=Shop here\n');
    assert.equal(productName(wt), 'Shop here', "#1415: this machine's own name over the product's");
    fs.rmSync(path.join(wt, ENV_FILE));
    fs.rmSync(path.join(primary, ENV_FILE));
    assert.equal(productName(wt), 'Shop in git', '#1415: a checkout with no rational-trains.env still names its product');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #1644 the render test (cloud-reviewer/test/plugin-ui/trains-status.test.ts) under the engine's own kit: the line turns on the mocked clock and a waiting deployment holds it
test('#1644 claude plugin test passes the status line\'s render test', { timeout: 300_000, skip: unlessReal('claude') }, () => {
  const run = spawnSync('claude', ['plugin', 'test', systemRoot()], { encoding: 'utf8', timeout: 280_000 });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout + run.stderr, /trains-status\.test\.ts[\s\S]* 0 fail/);
});
