// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { writeLedger, ledgerFile } from '../../lib/update-migrations.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { activate } from '../../train/activate.mjs';
import { hubOf, productOf, restartStale, serve } from '../../train/ops/hub.mjs';
import { runCommand } from '../../train/update-trial.mjs';
import { copySystem } from './fixtures/product.mjs';

const ROOT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-rewrite-2285-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const OK = (/** @type {string} */ stdout) => ({ status: 0, stdout, stderr: '' });
const HEALTH_OK = OK(`${JSON.stringify({ verdict: 'health_passed', line: 'health: passed', paused: null })}\n`);
const PAST = new Date('2026-01-01T00:00:00Z');

/** A product with the system nested, at 0.9.0 then 0.9.1, deployed at 0.9.0: its primary checkout, the dispatcher's worktree and a HOME. @param {string} name */
function deployed(name) {
  const repo = path.join(dir, name, 'repo');
  fs.cpSync(fileURLToPath(new URL('fixtures/blank-product', import.meta.url)), repo, { recursive: true });
  copySystem(path.join(repo, 'rational-trains'), { tests: false });
  git(dir, 'init', '-q', '-b', 'main', repo);
  fs.writeFileSync(path.join(repo, 'rational-trains', 'VERSION'), '0.9.0\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', '0.9.0');
  const c0 = git(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'rational-trains', 'VERSION'), '0.9.1\n');
  git(repo, 'commit', '-qam', '0.9.1');
  const [origin, primary, wt, home] = ['origin.git', 'primary', 'rt-dispatcher', 'home'].map((n) => path.join(dir, name, n));
  git(dir, 'clone', '-q', '--bare', repo, origin);
  git(dir, 'clone', '-q', origin, primary);
  const envFile = path.join(primary, 'rational-trains.env');
  fs.writeFileSync(envFile, '# this machine runs this deployment\nRT_TODO_LIST=none\n');
  fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  git(primary, 'worktree', 'add', '-q', '--detach', wt, c0);
  const dispatchFile = path.join(home, '.config', 'rt-train', 'dispatch.env');
  fs.mkdirSync(path.dirname(dispatchFile), { recursive: true });
  fs.writeFileSync(dispatchFile, "# the machine's own\n");
  writeLedger(ledgerFile(home, null), (x) => Object.assign(x, { migrated: '0.9.0', applied: {} }));
  for (const f of [envFile, dispatchFile]) fs.utimesSync(f, PAST, PAST);
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: primary, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { home, env, envFile, dispatchFile };
}

/** The activation with its deployment check, smoke and health stood in; `staged` edits the staging's copies after it ran. @param {ReturnType<typeof deployed>} m @param {(files: { live: string, staged: string }[]) => void} [staged] */
function go(m, staged) {
  /** @type {(cmd: string, args: string[], options?: any) => any} */
  const run = (cmd, args, options = {}) => {
    const tool = String(args[0] ?? '');
    if (tool.endsWith('train/deployment.mjs')) return OK('  ✅ the settings load\n');
    if (tool.endsWith('ci/system-smoke.mjs')) return OK('system smoke: ok, 7 checks\n');
    if (tool.endsWith('train/update-health.mjs')) return HEALTH_OK;
    const r = runCommand(cmd, args, options);
    if (args.includes('--prepare') && r.status === 0) staged?.(JSON.parse(r.stdout.trim().split('\n').at(-1)).files);
    return r;
  };
  return activate({ caller: 'check', run, env: m.env, home: m.home, deployment: null, now: () => new Date('2026-12-12T10:00:00Z') });
}

const times = (/** @type {string[]} */ files) => files.map((f) => fs.statSync(f).mtimeMs);

// protects: [2285-6d844a] an activation that changes no value rewriting every live settings file, whose new time a guard older than #2093 takes for a change
test('[2285-6d844a] an activation over unchanged settings files leaves their times as they were, and one over a changed file writes it', { timeout: 120_000 }, () => {
  const same = deployed('same');
  const before = times([same.envFile, same.dispatchFile]);
  const r = go(same);
  assert.deepEqual([r.code, r.state], [0, 'activated'], r.lines.join('\n'));
  assert.deepEqual(times([same.envFile, same.dispatchFile]), before, 'the same bytes keep their times');

  const changed = deployed('changed');
  const added = 'RT_CAR_REVIEWERS=sonnet\n';
  const r2 = go(changed, (files) => fs.appendFileSync(/** @type {{ staged: string }} */ (files.find((f) => f.live === changed.envFile)).staged, added));
  assert.deepEqual([r2.code, r2.state], [0, 'activated'], r2.lines.join('\n'));
  assert.ok(fs.readFileSync(changed.envFile, 'utf8').endsWith(added), 'the changed file is written');
  assert.notEqual(fs.statSync(changed.envFile).mtimeMs, PAST.getTime(), 'with a new time');
  assert.equal(fs.statSync(changed.dispatchFile).mtimeMs, PAST.getTime(), 'the unchanged one beside it keeps its time');
});

const STAND_IN = `import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeOf } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'train', 'ops', 'code.mjs')).href)};
const loaded = codeOf(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const hub = Number(process.argv[process.argv.indexOf('--hub') + 1]);
const s = http.createServer((req, res) => res.end(JSON.stringify(req.url === '/code.json' ? { ...loaded, busy: false } : { pid: process.pid })));
s.listen(0, '127.0.0.1', () => console.log('12:00:00 Factory Center on http://127.0.0.1:' + s.address().port + '/'));
setInterval(() => { try { process.kill(hub, 0); } catch { process.exit(0); } }, 500);
`;

/** A checkout whose copy is at `version`, with its stand-in Factory Center. @param {string} id @param {string} version */
function checkoutAt(id, version) {
  const checkout = path.join(dir, id);
  const system = path.join(checkout, 'rational-trains');
  fs.mkdirSync(path.join(system, 'train', 'ops'), { recursive: true });
  fs.mkdirSync(path.join(system, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(system, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(system, 'train', 'ops', 'server.mjs'), STAND_IN);
  fs.writeFileSync(path.join(system, 'train', 'ops', 'index.html'), "<title>Factory Center</title><script>fetch('view.json')</script>");
  fs.writeFileSync(path.join(system, 'lib', 'files.mjs'), `console.log(${JSON.stringify(id)});\n`);
  fs.writeFileSync(path.join(checkout, 'rational-trains.env'), 'RT_TODO_LIST=none\n');
  return checkout;
}

/** @param {number} port @param {string} pathname @returns {Promise<string>} */
const get = (port, pathname) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve(body));
  }).on('error', reject);
});

// protects: [2285-76b590] a server on a copy older than 0.8.1 refusing every status call after a rewrite of the same bytes while the hub restarts nothing, or a newer copy restarted for a time alone
test('[2285-76b590] the hub restarts a server on a copy older than 0.8.1 when its settings file\'s time moves, naming the update; one on 0.8.1 or newer it leaves running', { timeout: 120_000 }, async () => {
  const old = checkoutAt('old-copy', '0.7.47');
  const current = checkoutAt('new-copy', '0.8.1');
  const looped = checkoutAt('loop-copy', '0.7.47');
  fs.rmSync(path.join(looped, 'rational-trains.env'));
  fs.symlinkSync('rational-trains.env', path.join(looped, 'rational-trains.env'));
  const home = path.join(dir, 'hub-home');
  fs.mkdirSync(home);
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked: [await productOf(old), await productOf(current), await productOf(looped)] });
  const served = await serve(hub, 0);
  assert.ok('server' in served, JSON.stringify(served));
  try {
    for (const id of ['old-copy', 'new-copy', 'loop-copy']) await get(served.port, `/d/${id}/who`);
    assert.ok(hub.kids.has('loop-copy'), 'a settings file whose time cannot be read starts its server and keeps the hub up');
    assert.deepEqual(await restartStale(hub), [], 'nothing moved, nothing restarted');
    const later = new Date(Date.now() + 60_000);
    for (const c of [old, current]) fs.utimesSync(path.join(c, 'rational-trains.env'), later, later);
    const said = await restartStale(hub);
    const env = path.join(old, 'rational-trains.env');
    assert.deepEqual(said, [`old-copy: restarting its Factory Center: its settings file's time moved (${env}); its copy 0.7.47 takes a settings file's time for a change: update the copy to 0.8.1 or newer`]);
    assert.deepEqual([hub.kids.has('old-copy'), hub.kids.has('new-copy')], [false, true], 'the newer copy keeps running');
    await get(served.port, '/d/old-copy/who');
    assert.deepEqual(await restartStale(hub), [], 'once: the restarted server read the time it was started on');
  } finally {
    for (const { proc } of hub.kids.values()) proc.kill('SIGKILL');
    await new Promise((r) => served.server.close(() => r(null)));
  }
});
