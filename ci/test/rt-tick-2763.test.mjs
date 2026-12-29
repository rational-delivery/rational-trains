// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copySystem } from './fixtures/product.mjs';
import { stubbedPath } from './fixtures/stubs.mjs';
import { markObsolete } from '../../lib/deployment-obsolete.mjs';
import { stateDir, tickLock } from '../../lib/files.mjs';
import { laidCheck, sha256 } from '../../lib/laid.mjs';
import { layWorktree } from '../../lib/lay-worktree.mjs';
import { probe, tryHold } from '../../lib/lock.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { runner } from '../../lib/command-result.mjs';
import { config, kick } from '../../train/dispatch-kick.mjs';
import { main, rtTick } from '../../train/rt-tick.mjs';

/** @typedef {import('../../lib/pin.mjs').Pin} Pin */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-tick-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const own = (/** @type {string} */ rel) => path.join(systemRoot(), rel);
const read = (/** @type {string} */ file) => fs.readFileSync(file, 'utf8');
/** @param {string} file @param {string} text @param {number} [mode] */
function put(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A release's tick that says whose it is, in what environment it ran, and exits as the test asks. @param {string} version */
const standIn = (version) => `#!/bin/sh
echo "${version} $*" >> "$HOME/ticks"
env > "$HOME/tick-env"
mkdir -p "$HOME/.rational-trains" && echo '{}' > "$HOME/.rational-trains/go-config.json"
echo "the tick of ${version}"
exit "$(cat "$HOME/exit" 2>/dev/null || echo 0)"
`;

/** A release as bin/install.sh lays it, no more in it than a lay and a tick need. @param {string} home @param {string} version @returns {Pin} */
function install(home, version) {
  const at = path.join(releasesDir(home), version);
  const files = { [`${SYSTEM_FOLDER}/VERSION`]: `${version}\n`, [`${SYSTEM_FOLDER}/train/dispatch.sh`]: standIn(version) };
  for (const [rel, text] of Object.entries(files)) put(path.join(at, rel), text, rel.endsWith('.sh') ? 0o755 : 0o644);
  const manifest = `${JSON.stringify({ name: SYSTEM_FOLDER, version, commit: 'c0ffee1234567', files: Object.fromEntries(Object.entries(files).map(([rel, text]) => [rel, sha256(text)])) }, null, 2)}\n`;
  put(path.join(at, 'manifest.json'), manifest);
  return { release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE };
}

/** A pinned product and its dispatcher's worktree, neither laid, on a machine where the pin's release is installed. @param {{ deployment?: string }} [o] */
function world({ deployment } = {}) {
  const tmp = fs.mkdtempSync(path.join(dir, 'world-'));
  const home = path.join(tmp, 'home');
  const pin = install(home, '0.9.1');
  const primary = path.join(tmp, 'solution', 'product');
  const wt = path.join(tmp, 'solution', `rt-dispatcher${deployment ? `-${deployment}` : ''}`);
  put(path.join(primary, '.gitignore'), `${IGNORE_LINE}\nrational-trains.env\n`);
  put(path.join(primary, PIN_FILE), pinText(pin));
  if (deployment) put(path.join(primary, 'rational-trains.env'), `RT_DEPLOYMENT=${deployment}\n`);
  git(primary, 'init', '-q', '-b', 'main');
  git(primary, 'add', '.');
  git(primary, 'commit', '-qm', 'the pin');
  git(primary, 'worktree', 'add', '-q', '--detach', wt);
  const name = deployment ?? null;
  const logFile = path.join(home, '.claude/logs', `dispatcher${deployment ? `-${deployment}` : ''}.log`);
  /** @type {{ script: string, env: NodeJS.ProcessEnv }[]} */
  const started = [];
  const env = /** @type {NodeJS.ProcessEnv} */ ({ HOME: home, PATH: process.env.PATH });
  return {
    home,
    pin,
    primary,
    wt,
    env,
    started,
    state: stateDir(home, name),
    log: () => (fs.existsSync(logFile) ? read(logFile).trimEnd().split('\n') : []),
    laidIn: (/** @type {string} */ root) => laidCheck(root, pin).state,
    /** @param {{ at?: string, env?: NodeJS.ProcessEnv, status?: number | null, seen?: () => void }} [o] */
    tick: ({ at = wt, env: more = {}, status = 0, seen = () => {} } = {}) => rtTick(at, { env: { ...env, ...more }, start: (script, given) => (seen(), started.push({ script, env: given }), { status, signal: status === null ? 'SIGKILL' : null }) }),
  };
}

const quiet = (/** @type {import('node:test').TestContext} */ t) => ({ out: t.mock.method(console, 'log', () => {}).mock, err: t.mock.method(console, 'error', () => {}).mock });
const FAILED = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ \| - \| - \| - \| FAILED: rt tick: /;

/** This system as the machine's newest release, one copy for the file, with the launcher and its Node laid. @type {string | undefined} */
let newest;
/** @param {string} home */
function withNewest(home) {
  if (!newest) {
    newest = path.join(releasesDir(path.join(dir, 'installed')), '0.9.2');
    copySystem(path.join(newest, SYSTEM_FOLDER), { tests: false });
    put(path.join(newest, SYSTEM_FOLDER, 'VERSION'), '0.9.2\n');
    put(path.join(newest, 'manifest.json'), '{}\n');
  }
  fs.symlinkSync(newest, path.join(releasesDir(home), '0.9.2'));
  const node = path.join(home, `.local/share/rational-trains/runtimes/node-${JSON.parse(read(own('lib/node-release.json'))).version}/bin/node`);
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.symlinkSync(process.execPath, node);
  put(path.join(home, '.local/bin/rt'), read(own('bin/rt')), 0o755);
  return path.dirname(node);
}

/** Cron's own, and the release's test trace (ci/reach-trace.mjs) kept out: it adds its variables to a child not given RT_TEST_REACH. @param {string} home */
const cronEnv = (home) => ({ HOME: home, LOGNAME: 'test', SHELL: '/bin/sh', PATH: stubbedPath('/usr/bin:/bin'), RT_TEST_REACH: '' });

/** As cron runs it: from HOME, by a shell, in cron's own environment. @param {string} home @param {string[]} args @param {string} [launcher] @param {NodeJS.ProcessEnv} [more] */
function cron(home, args, launcher = path.join(home, '.local/bin/rt'), more = {}) {
  const r = spawnSync('/bin/sh', [launcher, ...args], { cwd: home, env: { ...cronEnv(home), ...more }, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

/** @param {string} home @returns {Record<string, string>} */
const tickEnv = (home) => Object.fromEntries(read(path.join(home, 'tick-env')).trimEnd().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));

/** @param {string} home @param {string} node */
function assertCronEnv(home, node) {
  const given = tickEnv(home);
  for (const added of ['PWD', 'OLDPWD', 'SHLVL', '_', 'NODE_V8_COVERAGE']) delete given[added];
  assert.deepEqual(given, { ...cronEnv(home), PATH: `${node}:${stubbedPath('/usr/bin:/bin')}` });
}

// protects: [2763-8efc3c] a schedule that finds no command once the laid folder is gone, or that ticks by the newest release's logic (process)
test("[2763-c46c07] from HOME in cron's environment, rt tick lays the pinned release, runs its own dispatch.sh and exits as it does", () => {
  const w = world();
  const node = withNewest(w.home);
  put(path.join(w.home, 'exit'), '7\n');
  const first = cron(w.home, ['tick', '--checkout', w.wt]);
  assert.deepEqual([first.status, first.out], [7, 'the tick of 0.9.1\n'], first.err);
  assert.equal(read(path.join(w.home, 'ticks')), '0.9.1 --tick\n');
  assert.deepEqual([w.wt, w.primary].map(w.laidIn), ['ok', 'ok']);
  assertCronEnv(w.home, node);

  fs.rmSync(path.join(w.home, 'exit'));
  for (const launcher of [undefined, own('ci/test/fixtures/rt-launcher-1.sh')]) assert.deepEqual(cron(w.home, ['tick', '--checkout', w.wt], launcher), { status: 0, out: 'the tick of 0.9.1\n', err: '' });

  const none = cron(w.home, ['tick']);
  assert.deepEqual([none.status, none.out, none.err], [2, '', "usage: rt tick --checkout <dir>, the dispatcher's worktree\n"]);
});

// protects: [2794-e767a8] a coverage build red on Node's own variable, or a comparison so loose that it passes a stray one (process)
test("[2794-f8f9cc] in a coverage build the tick's environment is cron's and NODE_V8_COVERAGE alone, and a stray variable is refused", (t) => {
  const w = world();
  const node = withNewest(w.home);
  const was = process.env.NODE_V8_COVERAGE;
  t.after(() => {
    if (was === undefined) delete process.env.NODE_V8_COVERAGE;
    else process.env.NODE_V8_COVERAGE = was;
  });
  const coverage = path.join(w.home, 'coverage');
  process.env.NODE_V8_COVERAGE = coverage;
  const tick = (/** @type {NodeJS.ProcessEnv} */ more = {}) => cron(w.home, ['tick', '--checkout', w.wt], undefined, more);

  const first = tick();
  assert.deepEqual([first.status, first.out], [0, 'the tick of 0.9.1\n'], first.err);
  assert.equal(tickEnv(w.home).NODE_V8_COVERAGE, coverage);
  assertCronEnv(w.home, node);

  assert.equal(tick({ NODE_V8_COVERAGE_STRAY: 'x' }).status, 0);
  assert.equal(tickEnv(w.home).NODE_V8_COVERAGE_STRAY, 'x');
  assert.throws(() => assertCronEnv(w.home, node), { code: 'ERR_ASSERTION' });
});

// protects: a tick run from a folder nobody checked, or a folder that is right written every 20 minutes (integration)
test('[2763-231e0f] a missing or changed folder is laid before the tick starts, and one that matches is not written', (t) => {
  quiet(t);
  const w = world();
  const laid = () => assert.deepEqual([w.laidIn(w.wt), probe(tickLock(w.state))], ['ok', true], 'laid, and the lock free again for the tick');
  assert.equal(w.tick({ seen: laid }), 0);
  const script = path.join(w.wt, SYSTEM_FOLDER, 'train/dispatch.sh');
  fs.writeFileSync(script, '#!/bin/sh\necho edited\n');
  assert.equal(w.tick({ seen: laid }), 0);
  assert.equal(read(script), standIn('0.9.1'));
  assert.deepEqual(w.started, [{ script, env: w.env }, { script, env: w.env }]);

  fs.rmSync(w.state, { recursive: true });
  const stamps = () => /** @type {string[]} */ (fs.readdirSync(path.join(w.wt, SYSTEM_FOLDER), { recursive: true })).sort().map((rel) => `${rel} ${fs.statSync(path.join(w.wt, SYSTEM_FOLDER, rel)).mtimeMs}`);
  const was = stamps();
  assert.equal(w.tick({ status: 3 }), 3);
  assert.deepEqual([stamps(), fs.existsSync(w.state), w.log()], [was, false, []], 'no lock was taken');
});

// protects: the code of a running tick replaced under it (integration)
test('[2763-8bb795] while a tick holds its lock no folder is laid: a scheduled one is skipped, a kicked one waits first', (t) => {
  quiet(t);
  const w = world({ deployment: 'shop' });
  fs.mkdirSync(w.state, { recursive: true });
  const fd = tryHold(tickLock(w.state));
  assert.notEqual(fd, null);
  assert.equal(w.tick(), 0);
  assert.equal(w.tick({ env: { DISPATCH_TICK_WAIT: '1', DISPATCH_KICK: 'kicked by hand' } }), 0);
  const [skipped, waited, ...more] = w.log().map((l) => l.split(' | ').at(-1));
  assert.deepEqual([skipped, waited, more], ['skipped: the previous tick still runs', 'skipped: the previous tick still runs after 1 s of waiting (kicked by hand)', []]);
  assert.deepEqual([w.laidIn(w.wt), w.started], ['missing', []]);
  fs.closeSync(/** @type {number} */ (fd));
  assert.equal(w.tick(), 0);
  assert.deepEqual([w.laidIn(w.wt), w.started.length], ['ok', 1]);
});

// protects: a schedule that fails every 20 minutes and says so where nobody looks, or in another deployment's log (integration)
test('[2763-f84c85] what stops a tick before its own line is one FAILED line in its deployment\'s log and exit 1, and the next one tries again', (t) => {
  quiet(t);
  const w = world({ deployment: 'shop' });
  const release = path.join(releasesDir(w.home), '0.9.1', SYSTEM_FOLDER, 'VERSION');
  fs.writeFileSync(release, 'damaged\n');
  const fails = (/** @type {RegExp} */ why, o = {}) => {
    const before = w.log().length;
    assert.equal(w.tick(o), 1);
    const lines = w.log().slice(before);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0], FAILED);
    assert.match(lines[0], why);
  };
  fails(/release 0\.9\.1 is not laid in .*\/VERSION is not as its release has it/);
  assert.deepEqual([w.laidIn(w.wt), w.started], ['missing', []]);
  fs.writeFileSync(release, '0.9.1\n');
  assert.equal(w.tick(), 0);
  assert.equal(w.started.length, 1);

  fails(/did not end by itself \(SIGKILL\)/, { status: null });
  fs.writeFileSync(path.join(w.wt, PIN_FILE), 'RT_PIN_RELEASE=latest\n');
  fails(/RT_PIN_RELEASE is not v<x\.y\.z>/);
  fs.writeFileSync(path.join(w.primary, 'rational-trains.env'), 'RT_DEPLOYMENT=Not A Name\n');
  fails(/RT_PIN_RELEASE is not v<x\.y\.z>/);
  fs.rmSync(w.wt, { recursive: true });
  fails(/rt-dispatcher-shop is no git checkout: --checkout names the dispatcher's worktree/);
});

// protects: a committed copy laid over, or a deployment that moved to another machine kept laid here (integration)
test('a committed copy is ticked as it is, and an obsolete deployment is neither laid nor ticked', (t) => {
  const { out } = quiet(t);
  const w = world();
  fs.rmSync(path.join(w.wt, PIN_FILE));
  put(path.join(w.wt, COPY_FILE), '{}\n');
  assert.equal(w.tick(), 1);
  assert.match(w.log()[0], /FAILED: rt tick: .*\/rational-trains\/train\/dispatch\.sh is not there to run$/);
  put(path.join(w.wt, SYSTEM_FOLDER, 'train/dispatch.sh'), 'its own\n');
  assert.equal(w.tick({ status: 5 }), 5);
  assert.deepEqual([fs.readdirSync(path.join(w.wt, SYSTEM_FOLDER)), w.started.length], [['train'], 1]);

  const moved = world();
  markObsolete(moved.state, { to: 'the other machine' });
  assert.equal(moved.tick(), 0);
  assert.match(moved.log()[0], / \| tick: skipped, this deployment is obsolete: it moved to the other machine/);
  layWorktree(moved.wt, { home: moved.home, env: moved.env });
  assert.equal(moved.tick(), 0);
  assert.deepEqual([moved.laidIn(moved.primary), moved.started, moved.log().length], ['missing', [], 2], 'nor its primary, where the worktree is laid already');

  fs.rmSync(path.join(moved.home, '.claude'), { recursive: true });
  put(path.join(moved.home, '.claude'), 'no folder\n');
  assert.equal(moved.tick(), 0, 'a log that cannot be written stops nothing');
  assert.match(String(out.calls.at(-1)?.arguments[0]), /tick: skipped/);
  assert.equal(main([]), 2);
  assert.equal(main(['--root', moved.wt]), 2);
  assert.equal(main(['--checkout', moved.wt], { env: moved.env }), 0);
});

// protects: a conductor's kick that starts nothing once the laid folder is gone, or that runs another program named rt (process)
test("[2763-2e4864] a kick in a pinned product runs the launcher with the folder deleted, and falls back to the script where no launcher is", () => {
  const w = world();
  withNewest(w.home);
  const crontab = `4-59/20 * * * * ${w.home}/.local/bin/rt tick --checkout ${w.wt} >> ${w.home}/.claude/logs/dispatcher.cron.log 2>&1  # #706 train dispatcher\n`;
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (cmd === 'CRONTAB' ? { status: 0, stdout: crontab, stderr: '' } : cmd.startsWith(`${w.home}/.local/bin/`) ? runner(cmd, args, o) : assert.fail(`unexpected ${cmd}`));
  const c = config({ HOME: w.home, USER: 'test', DISPATCH_CHECKOUT: w.primary, DISPATCH_CRONTAB: 'CRONTAB' });
  const waited = kick(c, { run, wait: true });
  assert.equal(waited.text, "ticked: the dispatcher's tick ran now, as cron's does, and ended: the tick of 0.9.1");
  assert.deepEqual([waited.ok, w.laidIn(w.wt)], [true, 'ok']);

  /** @type {string[][]} */
  const words = [];
  const kicked = () => kick(c, { run, start: (/** @type {string[]} */ given) => (words.push(given), 4242) });
  const [rt, long] = ['rt', 'rational-trains'].map((name) => path.join(w.home, '.local/bin', name));
  const script = path.join(w.wt, `${systemPrefix()}train/dispatch.sh`);
  kicked();
  fs.renameSync(rt, long);
  put(rt, '#!/usr/bin/perl\n', 0o755);
  kicked();
  fs.rmSync(long);
  fs.rmSync(script, { force: true });
  const none = kicked();
  assert.equal(none.kicked, false);
  assert.match(none.text, /^no tick kicked: \S+\/train\/dispatch\.sh is not there to run, nor can the launcher that lays it: the launcher is not in \S+\. Install it: curl /);
  put(script, '', 0o755);
  kicked();
  assert.deepEqual(words, [[rt, 'tick', '--checkout', w.wt], [long, 'tick', '--checkout', w.wt], [script, '--tick']]);
});

// protects: a primary checkout left on an older release than its pin, or a tick failed by it (integration)
test("[2763-4929a1] after a tick the primary's folder is its pin's, and one that cannot be laid is one line that changes no exit", (t) => {
  const { err } = quiet(t);
  const w = world();
  assert.equal(w.tick({ status: 7, seen: () => assert.equal(w.laidIn(w.primary), 'missing', 'after the tick, never before it') }), 7);
  assert.equal(w.laidIn(w.primary), 'ok');

  fs.writeFileSync(path.join(w.primary, PIN_FILE), pinText({ ...w.pin, release: '0.9.3', manifest: sha256('another'), source: 'someone/else' }));
  err.resetCalls();
  assert.equal(w.tick(), 0);
  const said = err.calls.map((c) => String(c.arguments[0]));
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /^rt tick: the primary checkout: release 0\.9\.3 is not laid in .*\/product /);
  assert.deepEqual([w.laidIn(w.primary), w.log()], ['ok', []], 'the folder and the log as they were');
  assert.equal(w.tick({ at: w.primary }), 1, 'the primary itself is ticked as any worktree');
});
