import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { config, filesOf, pause, resume } from '../../train/dispatch.mjs';
import { activate, checkHealth } from '../../train/activate.mjs';
import { classify, healthCheck, RETRY_ENV, RETRY_MS, retryMs, VERDICTS } from '../../train/update-health.mjs';
import { activations, standInActivation } from './fixtures/activation.mjs';
import { copySystem } from './fixtures/product.mjs';
import { stubsInto } from './fixtures/stubs.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-health-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const SHA = 'a'.repeat(40);
const OK = { status: 0, stdout: 'ok\n', stderr: '' };
const SMOKE_RED = { status: 1, stdout: 'FAILED the settings loader reads every setting\nsystem smoke: FAILED, 1 of 7 checks\n', stderr: '' };
const OFFLINE = { status: 1, stdout: '', stderr: 'TypeError: fetch failed (getaddrinfo ENOTFOUND api.github.com)\n' };
const WAIT = { status: 2, stdout: 'GATE: WAIT (usage unreadable)\n', stderr: '' };
const STOP = { status: 3, stdout: 'GATE: STOP (settings: a line is not allowed)\n', stderr: '' };

let n = 0;
/** A deployment's HOME, its worktree at v0.9.1, the dispatcher's places read from it. */
function place() {
  const home = path.join(dir, `home-${++n}`);
  const wt = path.join(dir, `wt-${n}`);
  fs.mkdirSync(path.join(wt, 'rational-trains'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'rational-trains/VERSION'), '0.9.1\n');
  const env = { ...process.env, HOME: home, RT_QUALITY_OFF: '1' };
  for (const k of ['RT_DEPLOYMENT', 'DISPATCH_STATE_DIR', 'DISPATCH_LOG', 'DISPATCH_GATE', RETRY_ENV]) delete env[k];
  const c = config(env);
  const paused = () => (fs.existsSync(filesOf(c).paused) ? JSON.parse(fs.readFileSync(filesOf(c).paused, 'utf8')) : null);
  return { home, wt, env, c, paused };
}

/** Each check answers its own queue, its last answer for ever; `during[check]` runs as that check runs. */
function checks(answers, during = {}) {
  /** @type {string[]} */
  const ran = [];
  /** @type {number[]} */
  const slept = [];
  /** @type {string[]} */
  const pushed = [];
  /** @type {Record<string, unknown>[]} */
  const rows = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    if (cmd === 'git') return { status: 0, stdout: `${SHA}\n`, stderr: '' };
    const name = args[0]?.endsWith('ci/system-smoke.mjs') ? 'smoke' : args[0]?.endsWith('train/dispatch.mjs') ? 'dry-run' : 'gate';
    ran.push(name);
    during[name]?.();
    const queue = answers[name] ?? [OK];
    return queue.length > 1 ? queue.shift() : queue[0];
  };
  const o = {
    run,
    sleep: (/** @type {number} */ ms) => slept.push(ms),
    notify: (/** @type {string} */ m) => pushed.push(m) > 0,
    recordImpl: async (/** @type {Record<string, any[]>} */ t) => (rows.push(...t.deployment_health), { ok: true, written: {} }),
    now: () => new Date('2026-11-12T10:00:00Z'),
  };
  return { o, ran, slept, pushed, rows };
}

// protects: a broken release that the next tick starts trains on, or one that pushes on every tick
test('#948 a smoke that fails twice pauses with a health: reason, and two runs for one version push once', async () => {
  const p = place();
  const f = checks({ smoke: [SMOKE_RED] });
  const first = await healthCheck({ wt: p.wt, env: p.env, ...f.o });
  assert.equal(first.verdict, VERDICTS.failed);
  assert.deepEqual(f.slept, [RETRY_MS]);
  assert.deepEqual(f.ran, ['smoke', 'smoke', 'dry-run', 'gate']);
  assert.equal(p.paused().reason, 'health: smoke after v0.9.1');
  assert.equal(p.paused().owner, 'health');
  assert.match(first.line, /^health: FAILED at smoke after v0\.9\.1; the dispatcher is paused/);
  const second = await healthCheck({ wt: p.wt, env: p.env, ...f.o });
  assert.equal(second.verdict, VERDICTS.failed);
  assert.equal(f.pushed.length, 1, f.pushed.join('\n'));
  assert.match(f.pushed[0], /v0\.9\.1 failed its health check twice: smoke \(FAILED the settings loader reads every setting\)/);
  assert.deepEqual([second.pushed, f.rows.map((r) => r.pushed), f.rows.map((r) => r.paused)], [null, [true, null], ['held', 'held']], "the schema's own words");
  assert.equal(p.paused().owner, 'health', 'still held');
});

// protects: the real 60 s retry back in every update test, or a deployment's retry shortened or made longer
test("#1226 the retry waits 60 s unset, the lanes' shorter delay when set, and 60 s for a bad value", async () => {
  assert.equal(process.env[RETRY_ENV], '0', "lib/test-names.mjs, the lanes' --import, sets the delay");
  assert.equal(retryMs({}), RETRY_MS);
  assert.equal(retryMs({ [RETRY_ENV]: '250' }), 250);
  for (const bad of ['', 'soon', '-1', '1.5', '1e3', '120000', '99999999']) assert.equal(retryMs({ [RETRY_ENV]: bad }), RETRY_MS, bad);
  const p = place();
  const f = checks({ smoke: [SMOKE_RED] });
  assert.equal((await healthCheck({ wt: p.wt, env: { ...p.env, [RETRY_ENV]: '0' }, ...f.o })).verdict, VERDICTS.failed);
  assert.deepEqual([f.slept, f.ran], [[0], ['smoke', 'smoke', 'dry-run', 'gate']]);
});

// protects: a factory paused by a network blip, or a gate that waits on the usage window read as a broken release
test('#948 a network error is unknown and pauses nothing; a gate WAIT passes; a gate STOP twice pauses', async () => {
  const p = place();
  const offline = checks({ 'dry-run': [OFFLINE] });
  const r = await healthCheck({ wt: p.wt, env: p.env, ...offline.o });
  assert.deepEqual([r.verdict, r.paused, offline.pushed.length, offline.slept.length, p.paused()], [VERDICTS.unknown, null, 0, 0, null]);
  assert.match(r.line, /^health: unknown after v0\.9\.1 \(dry-run: TypeError: fetch failed/);
  assert.equal(classify({ name: 'gate', cmd: 'x', args: [], passes: [0, 2] }, { status: null, stdout: '', stderr: 'spawnSync x ETIMEDOUT', timedOut: true }).state, 'unknown');

  const wait = checks({ gate: [WAIT] });
  assert.equal((await healthCheck({ wt: p.wt, env: p.env, ...wait.o })).verdict, VERDICTS.passed);
  assert.equal(p.paused(), null);

  const stop = checks({ gate: [STOP] });
  const stopped = await healthCheck({ wt: p.wt, env: p.env, ...stop.o });
  assert.deepEqual([stopped.verdict, stopped.failed, p.paused().reason, stop.pushed.length], [VERDICTS.failed, 'gate', 'health: gate after v0.9.1', 1]);
  assert.equal(stop.rows[0].failed_check, 'gate');
  assert.equal(stop.rows[0].detail, 'GATE: STOP (settings: a line is not allowed)');
});

// protects: the health check overwriting or lifting the owner's own pause (G2), before, during and after its run
test("#948 an owner's pause survives two failures and a passing check, and one set during the check holds too", async () => {
  const p = place();
  pause(p.c, 'night');
  const owner = p.paused();
  const failing = checks({ smoke: [SMOKE_RED] });
  for (let i = 0; i < 2; i++) assert.equal((await healthCheck({ wt: p.wt, env: p.env, ...failing.o })).paused, 'owner');
  assert.deepEqual(p.paused(), owner, "the owner's pause, byte for byte");
  assert.equal(failing.pushed.length, 1);
  assert.match(failing.pushed[0], /the owner's pause holds/);
  assert.deepEqual(failing.rows.map((r) => [r.verdict, r.paused]), [[VERDICTS.failed, 'owner'], [VERDICTS.failed, 'owner']]);
  const passed = await healthCheck({ wt: p.wt, env: p.env, ...checks({}).o });
  assert.equal(passed.verdict, VERDICTS.passed);
  assert.deepEqual(p.paused(), owner);
  assert.equal(resume(p.c).endsWith('RESUMED'), true);

  const q = place();
  await healthCheck({ wt: q.wt, env: q.env, ...checks({ smoke: [SMOKE_RED] }).o });
  assert.equal(q.paused().owner, 'health');
  const during = checks({}, { gate: () => pause(q.c, 'by hand, mid-check') });
  const cleared = await healthCheck({ wt: q.wt, env: q.env, ...during.o });
  assert.deepEqual([cleared.verdict, cleared.paused, q.paused().reason, q.paused().owner], [VERDICTS.passed, 'kept', 'by hand, mid-check', undefined]);

  const r = place();
  const mid = checks({ smoke: [SMOKE_RED] }, { 'dry-run': () => pause(r.c, 'mid-failure') });
  assert.equal((await healthCheck({ wt: r.wt, env: r.env, ...mid.o })).paused, 'owner');
  assert.equal(r.paused().reason, 'mid-failure');
});

// protects: a health hold that never lifts once a fixed release has activated and passed
test('#948 the next passing check clears its own hold, and the row names the activation with no train', async () => {
  const p = place();
  await healthCheck({ wt: p.wt, env: p.env, ...checks({ smoke: [SMOKE_RED] }).o });
  assert.equal(p.paused().owner, 'health');
  fs.writeFileSync(path.join(stateDir(p.home, null), 'activation.json'), `${JSON.stringify({ version: '0.9.1', sha: SHA, at: '2026-11-12T09:59:00.000Z', caller: 'tick' })}\n`);
  const f = checks({});
  const r = await healthCheck({ wt: p.wt, env: p.env, ...f.o });
  assert.deepEqual([r.verdict, r.paused, p.paused()], [VERDICTS.passed, 'cleared', null]);
  assert.match(r.line, /the health check's own pause is cleared$/);
  const { check_id: id, ...row } = f.rows[0];
  assert.equal(id, `first:${SHA}:2026-11-12T10:00:00.000Z`);
  assert.deepEqual(row, { recorded_at: '2026-11-12T10:00:00.000Z', deployment: null, release_version: '0.9.1', release_sha: SHA, activated_at: '2026-11-12T09:59:00.000Z', activation_caller: 'tick', verdict: VERDICTS.passed, failed_check: null, detail: null, paused: 'cleared', pushed: null, train_issue: null });
});

// protects: an activation whose health verdict is lost, or a missing tool read as a failure
test('#948 activate.mjs reads the release tool\'s verdict, and a release without the tool has no check', () => {
  const p = place();
  assert.equal(checkHealth({ wt: p.wt, env: p.env }), null);
  fs.mkdirSync(path.join(p.wt, 'rational-trains/train'), { recursive: true });
  fs.writeFileSync(path.join(p.wt, 'rational-trains/train/update-health.mjs'), '');
  const said = (stdout) => checkHealth({ wt: p.wt, env: p.env, run: () => ({ status: 1, stdout, stderr: '' }) });
  assert.deepEqual(said(`health: smoke FAILED\n${JSON.stringify({ verdict: VERDICTS.failed, line: 'health: FAILED at smoke', paused: 'held' })}\n`), { verdict: VERDICTS.failed, line: 'health: FAILED at smoke', paused: 'held', lines: ['health: smoke FAILED'] });
  assert.equal(said('Error: boom\n').verdict, VERDICTS.unknown);
});

// protects: the deployment_health row reaching the SQLite journal of a machine with no Google Cloud
test('#948 the verdict lands in the SQLite journal', () => {
  const p = place();
  const script = path.join(dir, 'write.mjs');
  const health = path.join(systemRoot(), 'train/update-health.mjs');
  fs.writeFileSync(script, `import { healthCheck } from ${JSON.stringify(health)};\nconst run = (cmd) => (cmd === 'git' ? { status: 0, stdout: '${SHA}\\n', stderr: '' } : { status: 0, stdout: 'ok\\n', stderr: '' });\nconst r = await healthCheck({ wt: process.argv[2], run, sleep: () => {}, notify: () => false });\nconsole.log(r.verdict);\n`);
  const r = spawnSync(process.execPath, [script, p.wt], { env: { ...p.env, RT_QUALITY_OFF: '', RT_GCP_PROJECT: 'none' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const db = path.join(stateDir(p.home, null), 'journal.db');
  const rows = spawnSync(process.execPath, ['-e', `const { DatabaseSync } = require('node:sqlite'); console.log(JSON.stringify(new DatabaseSync(${JSON.stringify(db)}).prepare('SELECT verdict, release_version, release_sha, deployment FROM deployment_health').all()));`], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(rows.stdout), [{ verdict: VERDICTS.passed, release_version: '0.9.1', release_sha: SHA, deployment: null }], rows.stderr);
});

/** The dry run is the real dispatch.mjs, its signal a script that prints `said` and exits `code`. */
function realDryRun(p, said, code) {
  const signal = path.join(p.home, 'signal.sh');
  fs.mkdirSync(p.home, { recursive: true });
  fs.writeFileSync(signal, `#!/bin/sh\necho '${said}'\nexit ${code}\n`, { mode: 0o755 });
  const f = checks({});
  const fake = f.o.run;
  const real = (cmd, args, { env: { RT_PRODUCT_ROOT, ...env }, ...o }) => spawnSync(cmd, [path.join(systemRoot(), 'train/dispatch.mjs'), ...args.slice(1)], { ...o, env: { ...env, DISPATCH_SIGNAL: signal }, encoding: 'utf8' });
  f.o.run = (cmd, args, o) => (String(args[0]).endsWith('train/dispatch.mjs') ? (fake(cmd, args), real(cmd, args, o)) : fake(cmd, args));
  return f;
}

// protects: a factory whose signal cannot be read recorded as healthy and its hold lifted
test('#1046 C4 an unread signal is no pass, and a network one is unknown', async () => {
  const p = place();
  const offline = await healthCheck({ wt: p.wt, env: p.env, ...realDryRun(p, 'signal unreadable: fetch failed (getaddrinfo ENOTFOUND api.github.com)', 1).o });
  assert.deepEqual([offline.verdict, offline.failed], [VERDICTS.unknown, null], offline.lines.join('\n'));
  const broken = realDryRun(p, 'signal unreadable: the board reads no Status field', 1);
  const red = await healthCheck({ wt: p.wt, env: p.env, ...broken.o });
  assert.deepEqual([red.verdict, red.failed, broken.ran], [VERDICTS.failed, 'dry-run', ['smoke', 'dry-run', 'dry-run', 'gate']], red.lines.join('\n'));
});

// protects: a broken dispatcher recorded as healthy because the owner paused it for the update
test("#1046 L5 under an owner's pause the dry run still checks", async () => {
  const q = place();
  pause(q.c, 'updating');
  const paused = await healthCheck({ wt: q.wt, env: q.env, ...realDryRun(q, 'a line the signal never prints', 4).o });
  assert.deepEqual([paused.verdict, paused.failed, paused.paused, q.paused().reason], [VERDICTS.failed, 'dry-run', 'owner', 'updating'], paused.lines.join('\n'));
  assert.equal((await healthCheck({ wt: q.wt, env: q.env, ...realDryRun(q, 'idle: nothing ready', 5).o })).verdict, VERDICTS.passed);
});

// protects: a check that started on one release lifting the hold a newer release's failure took while it ran
test('#1046 C5 a release activated during the check, with its own hold, drops the older result', async () => {
  const p = place();
  const health = path.join(p.c.stateDir, 'health.json');
  const newer = () => {
    fs.writeFileSync(path.join(p.wt, 'rational-trains/VERSION'), '0.9.2\n');
    fs.mkdirSync(p.c.stateDir, { recursive: true });
    fs.writeFileSync(filesOf(p.c).paused, `${JSON.stringify({ owner: 'health', token: 'b', at: '2026-11-12T10:00:30.000Z', reason: 'health: smoke after v0.9.2' })}\n`);
    fs.writeFileSync(health, `${JSON.stringify({ version: '0.9.2', sha: SHA, verdict: VERDICTS.failed, check: 'smoke', token: 'b' })}\n`);
  };
  const f = checks({}, { gate: newer });
  const r = await healthCheck({ wt: p.wt, env: p.env, ...f.o });
  assert.deepEqual([r.verdict, r.row, f.rows.length, p.paused().token], [VERDICTS.unknown, null, 0, 'b'], r.lines.join('\n'));
  assert.match(r.line, /^health: dropped, .* check of v0\.9\.1 ran \(now v0\.9\.2\); its result is not applied$/);
  assert.equal(JSON.parse(fs.readFileSync(health, 'utf8')).token, 'b', "the newer release's record stands");
});

// protects: a fixed release left paused for good because its one check met a network blip
test('#1046 L4 an unknown check under the earlier hold says so, and the next current activation checks again', async () => {
  const p = place();
  await healthCheck({ wt: p.wt, env: p.env, ...checks({ smoke: [SMOKE_RED] }).o });
  const blip = await healthCheck({ wt: p.wt, env: p.env, ...checks({ gate: [OFFLINE] }).o });
  assert.match(blip.line, /; the health check's earlier hold stands, the next tick checks again, nothing pushed$/);
  assert.equal(p.paused().owner, 'health');
  fs.mkdirSync(path.join(p.wt, 'rational-trains/train'), { recursive: true });
  fs.writeFileSync(path.join(p.wt, 'rational-trains/train/update-health.mjs'), '');
  const env = { ...p.env, DISPATCH_WORKTREE: p.wt };
  /** @type {string[]} */
  const checked = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    if (String(args[0]).endsWith('train/update-health.mjs')) return (checked.push(args[2]), { status: 0, stdout: `${JSON.stringify({ verdict: VERDICTS.passed, line: 'health: passed after v0.9.1', paused: 'cleared' })}\n`, stderr: '' });
    const git = args.slice(2).join(' ');
    if (git.startsWith('symbolic-ref') || git.endsWith(':rational-trains.pin')) return { status: 1, stdout: '', stderr: '' };
    if (git.startsWith('show ')) return { status: 0, stdout: '0.9.1\n', stderr: '' };
    return { status: 0, stdout: git.startsWith('rev-parse') ? `${SHA}\n` : '', stderr: '' };
  };
  const tick = () => activate({ caller: 'tick', inTick: true, run, env, home: p.home, deployment: null });
  const again = tick();
  assert.deepEqual([again.state, again.health?.verdict, checked], ['current', VERDICTS.passed, [p.wt]], again.lines.join('\n'));
  fs.writeFileSync(path.join(p.c.stateDir, 'health.json'), `${JSON.stringify({ version: '0.9.1', sha: SHA, verdict: VERDICTS.passed, token: null })}\n`);
  assert.deepEqual([tick().health, checked.length], [undefined, 1], 'a current release with no hold to lift is not checked');
});

// protects: a health hold that also stops the tick from activating the fixed release (the fork of #948)
test("#948 the tick activates a newer release under the health check's hold, never under an owner's pause", () => {
  const top = path.join(dir, 'tick');
  const [home, primary, wt, origin] = [path.join(top, 'home'), path.join(top, 'solution/primary'), path.join(top, 'solution/rt-dispatcher'), path.join(top, 'origin.git')];
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  fs.mkdirSync(primary, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', origin]);
  git(primary, 'init', '-q', '-b', 'main');
  copySystem(path.join(primary, 'rational-trains'), { tests: false });
  standInActivation(path.join(primary, 'rational-trains'));
  fs.chmodSync(path.join(primary, 'rational-trains/train/dispatch.sh'), 0o755);
  fs.writeFileSync(path.join(primary, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(primary, 'rational-trains.env'), `${Object.entries(NAMES_ENV).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n')}\n`);
  git(primary, 'add', '-A');
  git(primary, 'commit', '-qm', 'base');
  git(primary, 'remote', 'add', 'origin', origin);
  git(primary, 'push', '-q', 'origin', 'main');
  git(primary, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
  stubsInto(path.join(home, '.local/bin'));
  const env = { HOME: home, LOGNAME: 'test', SHELL: '/bin/sh', PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, RT_QUALITY_OFF: '1', DISPATCH_SIGNAL: '/bin/false', DISPATCH_START_CHECK_MS: '0' };
  const later = (/** @type {string} */ what) => {
    fs.writeFileSync(path.join(primary, 'rational-trains/train/later.txt'), `${what}\n`);
    git(primary, 'add', '-A');
    git(primary, 'commit', '-qm', what);
    git(primary, 'push', '-q', 'origin', 'main');
    return git(primary, 'rev-parse', 'HEAD');
  };
  const paused = path.join(stateDir(home, null), 'dispatch-paused.json');
  const tick = () => spawnSync(path.join(wt, 'rational-trains/train/dispatch.sh'), ['--tick'], { env, encoding: 'utf8', timeout: 60_000 });
  fs.mkdirSync(path.dirname(paused), { recursive: true });

  fs.writeFileSync(paused, `${JSON.stringify({ owner: 'health', token: 't-1', at: '2026-11-12T10:00:00.000Z', reason: 'health: smoke after v0.9.1' })}\n`);
  const fixed = later('the fixed release');
  const held = tick();
  assert.deepEqual(activations(home).map((a) => a.caller), ['tick'], held.stdout + held.stderr);
  assert.equal(git(wt, 'rev-parse', 'HEAD'), fixed, 'activated under the health hold');

  fs.writeFileSync(paused, `${JSON.stringify({ at: '2026-11-12T10:00:00.000Z', reason: 'night' })}\n`);
  later('another release');
  tick();
  assert.equal(activations(home).length, 1, "an owner's pause activates nothing");
  assert.equal(git(wt, 'rev-parse', 'HEAD'), fixed);
});
