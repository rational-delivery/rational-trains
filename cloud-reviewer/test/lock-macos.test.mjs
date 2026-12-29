import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { isWsl, jobEnv, kernelOf, platformOf, PlatformError } from '../../lib/platform.mjs';
import { hold, lockCommand, O_EXLOCK, O_SHLOCK, probe, tryHold } from '../../lib/lock.mjs';
import { whatRuns } from '../../lib/files.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';

const LOCK = path.join(systemRoot(), 'lib/lock.mjs');
const PLATFORM = path.join(systemRoot(), 'lib/platform.mjs');
const REAL_FLOCK = spawnSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).stdout.trim();
const LOCKS_HERE = kernelOf() !== 'darwin' && !REAL_FLOCK && 'no flock here';
const DARWIN = { skip: kernelOf() !== 'darwin' && 'macOS only' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-188-'));
const lockRun = (...args) => spawnSync(process.execPath, [LOCK, ...args], { encoding: 'utf8', timeout: 30_000 });

/** @param {number} pid */
function killGone(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ESRCH') throw e; // #558: already gone is the state wanted
  }
}

async function until(check, what, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await sleep(50);
  }
  assert.fail(`never: ${what}`);
}

/** @param {string} file @param {Promise<unknown>} exited @param {() => string} why @returns {Promise<void>} */
async function appears(file, exited, why) {
  let gone = false;
  exited.then(() => (gone = true));
  while (!fs.existsSync(file)) {
    if (gone) assert.fail(why());
    await sleep(50);
  }
}

/** @template T @param {Promise<T>} promise @param {string} what @returns {Promise<T>} */
async function within(promise, what, ms = 20_000) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`never within ${ms} ms: ${what}`)), ms)));
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** @param {import('node:child_process').ChildProcess} child @param {string} word @returns {Promise<void>} */
function printed(child, word) {
  let out = '';
  return new Promise((resolve) => child.stdout?.on('data', (d) => (out += d).includes(word) && resolve()));
}

// lock.mjs's run() adds its SIGTERM handler, then tries the lock in the same tick: the microtask prints after both. #875
const READY_HOOK = `const on = process.on.bind(process);
process.on = (event, fn) => {
  if (event === 'SIGTERM') queueMicrotask(() => process.stdout.write('ready\\n'));
  return on(event, fn);
};
`;

// Each try of the lock opens its file, on Linux and on macOS: a line per try is the wait seen, never timed.
const TRIES_HOOK = `import fs from 'node:fs';
const open = fs.openSync;
fs.openSync = (file, ...rest) => {
  if (file === process.env.LOCK_FILE) fs.appendFileSync(process.env.LOCK_TRIES, 'try\\n');
  return open(file, ...rest);
};
`;

/** A detached `lock.mjs <file> <command>`, once it holds the file. */
async function holder(file, ...command) {
  const child = spawn(process.execPath, [LOCK, file, ...command], { stdio: 'ignore', detached: true });
  const exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  await until(() => !probe(file), `${file} held`);
  return { child, exited };
}

test('platformOf maps linux and darwin, and refuses any other platform by name', () => {
  assert.equal(platformOf('linux'), 'linux');
  assert.equal(platformOf('darwin'), 'darwin');
  for (const p of ['win32', 'freebsd']) {
    assert.throws(() => platformOf(p), (e) => e instanceof PlatformError && e.message === `Rational Trains runs on Linux (WSL counts) and macOS, not on ${p}; on Windows, use WSL`);
  }
  assert.equal(isWsl({ read: () => '5.15.167.4-microsoft-standard-WSL2\n' }), true);
  assert.equal(isWsl({ read: () => { throw new Error('no /proc'); } }), false);
});

test('the stand-in says it is stood in each time, and a refused one exits 3', () => {
  const name = (standIn) => spawnSync(process.execPath, [PLATFORM, '--name'], { encoding: 'utf8', env: { ...process.env, RT_PLATFORM_STANDIN: standIn } });
  const darwin = name('darwin');
  assert.equal(darwin.status, 0);
  assert.equal(darwin.stdout, 'darwin\n');
  assert.equal(darwin.stderr, 'darwin (RT_PLATFORM_STANDIN: stood in)\n');
  const freebsd = name('freebsd');
  assert.equal(freebsd.status, 3);
  assert.match(freebsd.stderr, /not on freebsd; on Windows, use WSL\n$/);
});

test("jobEnv gives Linux's PATH and LANG byte for byte, and darwin's with node's folder and Homebrew only where it is", () => {
  assert.deepEqual(jobEnv({ home: '/home/a', platform: 'linux', node: '/opt/homebrew/bin/node', exists: (d) => d === '/opt/homebrew/bin' }), { PATH: '/home/a/.local/bin:/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' });
  assert.deepEqual(jobEnv({ home: '/Users/a', platform: 'darwin', node: '/opt/homebrew/bin/node', exists: (d) => d === '/opt/homebrew/bin' }), { PATH: '/Users/a/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' });
  assert.equal(jobEnv({ home: '/Users/a', platform: 'darwin', node: '/Users/a/.nvm/versions/node/v24.11.0/bin/node', exists: () => false }).PATH, '/Users/a/.local/bin:/Users/a/.nvm/versions/node/v24.11.0/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin');
});

test("tryHold's darwin primitive opens with O_EXLOCK and reads EAGAIN as held", () => {
  const asked = [];
  const open = (file, flags) => {
    asked.push(flags);
    throw Object.assign(new Error('EAGAIN: resource temporarily unavailable'), { code: 'EAGAIN' });
  };
  assert.equal(tryHold('/scratch/x.lock', { kernel: 'darwin', open }), null);
  assert.equal(asked[0] & (O_EXLOCK | fs.constants.O_CREAT | fs.constants.O_NONBLOCK), O_EXLOCK | fs.constants.O_CREAT | fs.constants.O_NONBLOCK);
  const missing = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  assert.throws(() => tryHold('/scratch/x.lock', { kernel: 'darwin', open: missing }), /ENOENT/);
  assert.deepEqual(lockCommand('linux'), ['flock']);
  assert.deepEqual(lockCommand('darwin'), [process.execPath, LOCK]);
});

// protects: [2824-5a1a06] a shared hold that keeps its like out, or lets an exclusive one in (integration)
test('[2824-5a1a06] a shared hold lets a second shared one in and keeps an exclusive one out', { skip: LOCKS_HERE }, () => {
  const file = path.join(scratch(), 'x.lock');
  const [one, two] = [tryHold(file, { shared: true }), tryHold(file, { shared: true })];
  assert.ok(one != null && two != null, 'two shared holds stand together');
  assert.equal(lockRun('-n', '-s', file, 'true').status, 0, "the command's -s joins them");
  fs.closeSync(one);
  assert.equal(tryHold(file), null, 'one shared hold left keeps an exclusive one out');
  assert.equal(lockRun('-n', '-E', '75', file, 'true').status, 75);
  fs.closeSync(two);
  const alone = tryHold(file);
  assert.notEqual(alone, null);
  assert.equal(tryHold(file, { shared: true }), null, 'an exclusive hold keeps a shared one out');
  assert.equal(lockRun('-n', '-s', '-E', '75', file, 'true').status, 75);
  fs.closeSync(/** @type {number} */ (alone));
});

// protects: [2824-5a1a06] macOS asked for an exclusive lock where a shared one is meant (unit)
test('[2824-5a1a06] with a stood-in darwin the shared hold opens with O_SHLOCK alone, and EAGAIN is held', () => {
  const asked = [];
  const open = (answer) => (file, flags) => {
    asked.push(flags & (O_SHLOCK | O_EXLOCK | fs.constants.O_NONBLOCK));
    return answer();
  };
  const refused = () => { throw Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' }); };
  assert.equal(tryHold('/scratch/x.lock', { shared: true, kernel: 'darwin', open: open(() => 7) }), 7);
  assert.equal(tryHold('/scratch/x.lock', { shared: true, kernel: 'darwin', open: open(refused) }), null);
  assert.equal(tryHold('/scratch/x.lock', { kernel: 'darwin', open: open(() => 8) }), 8);
  assert.deepEqual(asked, [O_SHLOCK, O_SHLOCK, O_EXLOCK].map((f) => f | fs.constants.O_NONBLOCK));
});

test('the CLI: -n exits with -E while another holds the file, -w waits and wins after the holder ends', { skip: LOCKS_HERE }, async () => {
  const dir = scratch();
  const [file, release, tries, hook] = ['x.lock', 'release', 'tries', 'tries.mjs'].map((n) => path.join(dir, n));
  const held = await holder(file, 'sh', '-c', `until [ -e ${release} ]; do sleep 0.05; done`);
  assert.equal(lockRun('-n', '-o', '-E', '75', file, 'true').status, 75);
  assert.equal(lockRun('-n', file, 'true').status, 1, "flock's default -E");
  fs.writeFileSync(hook, TRIES_HOOK);
  const waiter = spawn(process.execPath, ['--import', pathToFileURL(hook).href, LOCK, '-w', '60', '-E', '75', file, 'sh', '-c', 'exit 5'], { stdio: 'ignore', env: { ...process.env, LOCK_FILE: file, LOCK_TRIES: tries } });
  const waited = new Promise((r) => waiter.on('exit', (code) => r(code)));
  await until(() => fs.existsSync(tries) && fs.readFileSync(tries, 'utf8').split('\n').length > 2, 'the waiter tried the held file twice', 1200);
  assert.equal(waiter.exitCode, null, 'it waits for the holder, its command not run');
  fs.writeFileSync(release, '');
  assert.equal(await within(waited, 'the waiter wins once the holder ends', 60_000), 5);
  assert.deepEqual(await held.exited, { code: 0, signal: null });
  assert.equal(lockRun('-x', file, 'true').status, 64);
});

// protects: a wall clock that jumps forward (WSL2 steps it 3.6 s every 36 s) never cuts a -w wait short
test("hold's wait runs its full length on the monotonic clock while the wall clock jumps", { skip: LOCKS_HERE }, async (t) => {
  const file = path.join(scratch(), 'x.lock');
  const held = await holder(file, 'sleep', '20');
  const wall = Date.now();
  let reads = 0;
  t.mock.method(Date, 'now', () => wall + (reads++ ? 60_000 : 0));
  try {
    const began = performance.now();
    assert.equal(await hold(file, { waitS: 1 }), null);
    assert.ok(performance.now() - began >= 900, 'it waited its second');
  } finally {
    t.mock.restoreAll();
    held.child.kill('SIGTERM');
    await held.exited;
  }
});

test('the CLI forwards SIGTERM to its command and exits 128+15, ends at once on one in its wait, and frees the lock', { skip: LOCKS_HERE }, async () => {
  const file = path.join(scratch(), 'x.lock');
  const wrapper = spawn(process.execPath, [LOCK, '-n', file, 'sh', '-c', 'echo held; exec sleep 20'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const exited = new Promise((r) => wrapper.on('exit', (code, signal) => r({ code, signal })));
  await within(printed(wrapper, 'held'), 'the holder runs its command');
  assert.equal(probe(file), false, 'the holder holds the file');
  const marker = path.join(path.dirname(file), 'ran');
  const readyHook = path.join(path.dirname(file), 'ready.mjs');
  fs.writeFileSync(readyHook, READY_HOOK);
  const waiter = spawn(process.execPath, ['--import', pathToFileURL(readyHook).href, LOCK, '-w', '30', file, 'touch', marker], { stdio: ['ignore', 'pipe', 'ignore'] });
  const gaveUp = new Promise((r) => waiter.on('exit', (code, signal) => r({ code, signal })));
  await within(printed(waiter, 'ready'), 'the waiter has its SIGTERM handler and was refused the lock');
  waiter.kill('SIGTERM');
  assert.deepEqual(await within(gaveUp, 'the waiter exits on SIGTERM'), { code: 143, signal: null }, 'a signal in the wait ends it at once');
  wrapper.kill('SIGTERM');
  assert.deepEqual(await within(exited, 'the holder exits on SIGTERM'), { code: 143, signal: null });
  assert.equal(probe(file), true);
  assert.equal(fs.existsSync(marker), false, 'the waiter never ran its command');
});

test('a background sleep its command left behind never holds the lock', { skip: LOCKS_HERE }, () => {
  const dir = scratch();
  const file = path.join(dir, 'x.lock');
  const pidFile = path.join(dir, 'pid');
  assert.equal(lockRun('-n', '-o', file, 'sh', '-c', `sleep 20 >/dev/null 2>&1 </dev/null & echo $! > ${pidFile}`).status, 0);
  try {
    assert.equal(probe(file), true);
  } finally {
    killGone(Number(fs.readFileSync(pidFile, 'utf8')));
  }
});

/** A copy of the system in a scratch checkout, its tick paused, a `node` that holds a tick until `go` exists. */
function tickWorld() {
  const top = scratch();
  const [repo, home, bin] = ['repo', 'home', 'home/.local/bin'].map((d) => path.join(top, d));
  fs.mkdirSync(bin, { recursive: true });
  copySystem(path.join(repo, 'rational-trains'), { tests: false });
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), `${Object.entries(NAMES_ENV).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n')}\n`);
  execFileSync('git', ['init', '-q', repo]);
  const state = path.join(home, '.rational-trains');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'dispatch-paused.json'), '{"at":"2026-11-03T10:00:00Z","reason":"rt-188"}\n');
  const [go, ticking, calls] = [path.join(top, 'go'), path.join(top, 'ticking'), path.join(top, 'flock.calls')];
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\ncase "$*" in *"dispatch.mjs --tick"*) : > '${ticking}'; while [ ! -e '${go}' ]; do sleep 0.05; done;; esac\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'flock'), `#!/bin/sh\necho "$*" >> '${calls}'\nexec '${REAL_FLOCK}' "$@"\n`, { mode: 0o755 });
  const env = { HOME: home, PATH: `${bin}:${process.env.PATH}`, RT_QUALITY_OFF: '1', DISPATCH_WORKTREE: repo, RT_PLATFORM_STANDIN: 'darwin' };
  const sh = path.join(repo, 'rational-trains/train/dispatch.sh');
  const log = () => fs.readFileSync(path.join(home, '.claude/logs/dispatcher.log'), 'utf8').trim().split('\n');
  return { home, env, sh, go, ticking, log, lock: path.join(state, 'dispatch-tick.lock'), calls: () => fs.readFileSync(calls, 'utf8').trim().split('\n') };
}

test("with a stood-in darwin, a tick holds the tick lock through lock.mjs, a second one skips, and whatRuns sees the tick", { skip: !REAL_FLOCK && 'no flock here' }, async () => {
  const w = tickWorld();
  const first = spawn(w.sh, ['--tick'], { env: w.env, stdio: 'ignore' });
  const ended = new Promise((r) => first.on('exit', (code) => r(code)));
  try {
    // #1070: a probe polled while the tick takes its -n lock makes the tick skip, so the wait is on the tick's own mark
    await within(appears(w.ticking, ended, () => `the first tick ended before its dispatch.mjs: ${w.log().at(-1)}`), 'the first tick runs inside its lock', 120_000);
    assert.equal(probe(w.lock), false, 'the first tick holds the lock');
    assert.deepEqual(whatRuns({ home: w.home, env: {}, deployment: null }), [`a dispatcher's tick runs: it holds ${w.lock}`]);
    const second = spawnSync(w.sh, ['--tick'], { env: w.env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(second.status, 0, second.stderr);
    assert.match(w.log().at(-1), /\| skipped: the previous tick still runs$/);
    assert.match(second.stderr, /darwin \(RT_PLATFORM_STANDIN: stood in\)/);
  } finally {
    fs.writeFileSync(w.go, '');
  }
  assert.equal(await ended, 0);
  assert.match(w.log().at(-1), /paused since 2026-11-03T10:00:00Z \(rt-188\): nothing done$/);
  assert.ok(w.calls().every((c) => c === '-n 3'), `only lock.mjs's primitive ran flock: ${w.calls().join(' / ')}`);
  assert.equal(probe(w.lock), true);
});

test('darwin: two processes contend for one file through the real O_EXLOCK', DARWIN, async () => {
  const file = path.join(scratch(), 'x.lock');
  const held = await holder(file, 'sleep', '20');
  assert.equal(tryHold(file), null);
  assert.equal(lockRun('-n', '-E', '75', file, 'true').status, 75);
  held.child.kill('SIGTERM');
  await held.exited;
});

test("darwin: the holder's kill -9 frees the lock", DARWIN, async () => {
  const file = path.join(scratch(), 'x.lock');
  const held = await holder(file, 'sleep', '20');
  held.child.kill('SIGKILL');
  await held.exited;
  try {
    await until(() => probe(file), 'freed');
  } finally {
    killGone(-(/** @type {number} */ (held.child.pid)));
  }
});

test('darwin: a child its command forked never holds the lock', DARWIN, () => {
  const dir = scratch();
  const file = path.join(dir, 'x.lock');
  const pidFile = path.join(dir, 'pid');
  assert.equal(lockRun('-n', file, 'sh', '-c', `sleep 20 >/dev/null 2>&1 </dev/null & echo $! > ${pidFile}`).status, 0);
  try {
    const fd = tryHold(file);
    assert.notEqual(fd, null);
    fs.closeSync(/** @type {number} */ (fd));
  } finally {
    killGone(Number(fs.readFileSync(pidFile, 'utf8')));
  }
});
