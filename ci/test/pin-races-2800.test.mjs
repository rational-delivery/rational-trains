import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { lay } from '../../lib/lay.mjs';
import { laidCheck, sha256 } from '../../lib/laid.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';

const LIMIT = 90_000;
const modules = Object.fromEntries(['lay', 'lay-worktree', 'session-hook'].map((name) => [name, new URL(`../../lib/${name}.mjs`, import.meta.url).href]));
modules.back = new URL('../../train/activate-lay.mjs', import.meta.url).href;

function put(root, rel, bytes) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), bytes);
}

function world(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-races-2800-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'product');
  const home = path.join(dir, 'home');
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const pins = ['0.9.0', '0.9.1'].map((version) => {
    const installed = path.join(releasesDir(home), version);
    const files = { [`${SYSTEM_FOLDER}/VERSION`]: `${version}\n`, [`${SYSTEM_FOLDER}/lib/release.mjs`]: `export const version = '${version}';\n` };
    const manifest = JSON.stringify({ version, commit: 'fixture', files: Object.fromEntries(Object.entries(files).map(([rel, bytes]) => [rel, sha256(bytes)])) });
    for (const [rel, bytes] of Object.entries(files)) put(installed, rel, bytes);
    put(installed, 'manifest.json', manifest);
    return { release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE };
  });
  const commit = (name) => {
    git('add', '.');
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  put(root, '.gitignore', '/rational-trains/\n');
  put(root, PIN_FILE, pinText(pins[0]));
  put(root, 'rational-trains.product.conf', 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRIMARY_AFTER_MOVE_COMMAND=none\n');
  const original = commit('pinned');
  git('checkout', '-qb', 'copy');
  fs.rmSync(path.join(root, PIN_FILE));
  put(root, '.gitignore', '');
  put(root, `${SYSTEM_FOLDER}/VERSION`, '0.8.12\n');
  put(root, `${SYSTEM_FOLDER}/committed.txt`, 'keep every committed byte\n');
  put(root, `${SYSTEM_FOLDER}/lib/system-root.mjs`, '');
  put(root, `${SYSTEM_FOLDER}/train/activate.mjs`, '');
  const copy = commit('committed copy');
  put(root, PIN_FILE, pinText(pins[0]));
  const both = commit('a copy beside a pin');
  git('checkout', '-q', 'main');
  git('checkout', '-qb', 'next');
  put(root, PIN_FILE, pinText(pins[1]));
  const next = commit('the next pin');
  git('checkout', '-q', 'main');
  put(root, `${SYSTEM_FOLDER}/local.txt`, 'unchanged unless a lay succeeds\n');
  return { dir, root, home, env, git, pins, original, copy, both, next, lock: path.join(root, '.git/rt-lay.lock') };
}

function folder(root) {
  const at = path.join(root, SYSTEM_FOLDER);
  if (!fs.existsSync(at)) return null;
  return fs.readdirSync(at, { recursive: true }).sort().filter((rel) => fs.statSync(path.join(at, rel)).isFile()).map((rel) => [rel, sha256(fs.readFileSync(path.join(at, rel)))]);
}

const WORKER = `
import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const p = JSON.parse(process.argv[1]);
const signal = (line) => fs.writeSync(1, line + '\\n');
const gate = (line) => { signal(line); if (fs.readSync(0, Buffer.alloc(1), 0, 1, null) !== 1) throw Error('gate closed'); };
const spawnSync = cp.spawnSync;
let waiting = false;
const lockWait = () => { if (!waiting) { waiting = true; signal('LOCK-WAIT'); } };
const openSync = fs.openSync;
fs.openSync = (file, ...args) => {
  try { return openSync(file, ...args); }
  catch (error) {
    if (String(file) === p.lock && error.code === 'EAGAIN') lockWait();
    throw error;
  }
};
cp.spawnSync = (file, args, o) => {
  if (p.download && file === 'sh' && args.includes('--release-only')) {
    gate('DOWNLOAD');
    return { status: 0, stdout: '', stderr: '' };
  }
  const r = spawnSync(file, args, o);
  if (file === 'flock' && r.status !== 0) lockWait();
  return r;
};
if (p.writing) {
  const rename = fs.renameSync;
  let paused = false;
  fs.renameSync = (from, to) => {
    const r = rename(from, to);
    if (!paused && String(to).startsWith(p.root + '/rational-trains/')) { paused = true; gate('WRITING'); }
    return r;
  };
}
syncBuiltinESMExports();
const git = (args) => cp.spawnSync('git', ['-C', p.root, ...args], { env: process.env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
try {
  let result;
  const o = { home: p.home, env: process.env, log: () => {} };
  if (p.action === 'move') {
    const { moveLaid } = await import(p.modules['lay-worktree']);
    moveLaid(p.root, p.target, git, o);
    result = { moved: true };
  } else if (p.action === 'back') {
    const { moveBack } = await import(p.modules.back);
    result = moveBack({ wt: p.root, head: p.target, pinned: false, laid: true, git, ...o });
  } else if (p.action === 'hook') {
    const { moveCheckout, gitRunner } = await import(p.modules['session-hook']);
    const realRun = gitRunner(process.env);
    const run = (file, args, options) => file === 'git' && args.includes('fetch') ? { status: 0, stdout: '', stderr: '' } : realRun(file, args, options);
    result = moveCheckout({ primary: p.root, env: process.env, state: p.state, settings: { busyCommand: 'none', versionFile: null, deployment: null },
      run, busy: () => { throw Error('no busy command configured'); }, start: () => {}, refresh: () => {},
      follow: () => { throw Error('the installed release must be laid before returning'); }, deadline: Date.now() + 60000 });
  } else {
    const { lay } = await import(p.modules.lay);
    result = lay(p.root, undefined, o);
  }
  signal('RESULT ' + JSON.stringify({ ok: true, result }));
} catch (error) { signal('RESULT ' + JSON.stringify({ ok: false, why: error.message })); }
`;

function worker(t, w, options = {}) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', WORKER, JSON.stringify({ root: w.root, home: w.home, lock: w.lock, modules, ...options })], { env: w.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (bytes) => { out += bytes; });
  child.stderr.on('data', (bytes) => { err += bytes; });
  const ended = once(child, 'close').then(([code]) => ({ code, out, err }));
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    await ended;
  });
  const event = async (name) => {
    const signal = AbortSignal.timeout(LIMIT);
    while (!out.split('\n').includes(name)) {
      assert.equal(child.exitCode, null, `worker ended before ${name}: ${out}${err}`);
      await Promise.race([once(child.stdout, 'data', { signal }), ended.then((r) => { throw Error(`worker ended before ${name}: ${r.out}${r.err}`); })]);
    }
  };
  const result = async () => {
    const r = await ended;
    assert.equal(r.code, 0, r.out + r.err);
    const line = r.out.split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(line, r.out + r.err);
    return JSON.parse(line.slice(7));
  };
  return { child, event, result, ended, resume: () => child.stdin.end('x') };
}

async function waited(t, mutate) {
  const w = world(t);
  let fd = tryHold(w.lock);
  assert.notEqual(fd, null);
  const job = worker(t, w);
  try {
    await job.event('LOCK-WAIT');
    mutate(w);
    const before = folder(w.root);
    fs.closeSync(fd);
    fd = null;
    const r = await job.result();
    assert.deepEqual(folder(w.root), before, `a stale lay wrote files: ${JSON.stringify(r)}`);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.why, /pin|track|ignore|checkout/i);
    assert.match(r.why, /run|lay|again|remove|add/i);
  } finally { if (fd !== null) fs.closeSync(fd); }
}

// protects: [2800-45cecd] a lay resuming on a checkout whose pin changed (process)
test('[2800-45cecd] a pin that moves while the lay waits for its lock leaves the folder untouched', { timeout: LIMIT }, async (t) => {
  await waited(t, (w) => put(w.root, PIN_FILE, pinText(w.pins[1])));
});

test('[2800-5775c4] a checkout that moves to a tracked copy while the lay waits keeps every tracked file', { timeout: LIMIT }, async (t) => {
  await waited(t, (w) => w.git('checkout', '-q', '--detach', w.both));
});

test('[2800-5775c4] removing the ignore rule during the wait leaves the folder untouched even with the same pin', { timeout: LIMIT }, async (t) => {
  await waited(t, (w) => put(w.root, '.gitignore', ''));
});

test('[2800-855c52] uninstalling while the lay waits does not resurrect its folder', { timeout: LIMIT }, async (t) => {
  await waited(t, (w) => {
    fs.rmSync(path.join(w.root, PIN_FILE));
    fs.rmSync(path.join(w.root, SYSTEM_FOLDER), { recursive: true });
    fs.rmSync(w.lock);
  });
});

test('[2800-45cecd] a pin that moves during the download leaves the existing folder untouched', { timeout: LIMIT }, async (t) => {
  const w = world(t);
  const installed = path.join(releasesDir(w.home), w.pins[0].release);
  const staged = path.join(w.dir, 'download');
  fs.renameSync(installed, staged);
  const before = folder(w.root);
  const job = worker(t, w, { download: true });
  await job.event('DOWNLOAD');
  put(w.root, PIN_FILE, pinText(w.pins[1]));
  fs.renameSync(staged, installed);
  job.resume();
  const r = await job.result();
  assert.deepEqual(folder(w.root), before, JSON.stringify(r));
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(r.why, /pin|checkout/i);
  assert.match(r.why, /run|lay|again/i);
});

for (const [name, action, target] of [['forward move', 'move', 'copy'], ['rollback through moveLaid', 'back', 'copy'], ['direct rollback to a pin beside a copy', 'back', 'both']]) {
  // protects: [2800-169a3b] checkout and cleanup racing a lay past its last recheck (process)
  test(`[2800-169a3b] ${name} changes nothing until a writing lay releases its lock`, { timeout: LIMIT }, async (t) => {
    const w = world(t);
    const laying = worker(t, w, { writing: true });
    await laying.event('WRITING');
    const before = { head: w.git('rev-parse', 'HEAD'), files: folder(w.root) };
    const moving = worker(t, w, { action, target: w[target] });
    await Promise.race([moving.event('LOCK-WAIT'), moving.ended]);
    const during = { head: w.git('rev-parse', 'HEAD'), files: folder(w.root) };
    laying.resume();
    const [laid, moved] = await Promise.all([laying.result(), moving.result()]);
    assert.deepEqual(during, before, `the move ran while the lay wrote: ${JSON.stringify(moved)}`);
    assert.equal(laid.ok, true, JSON.stringify(laid));
    if (w.git('rev-parse', 'HEAD') !== w[target]) {
      assert.equal(w.git('rev-parse', 'HEAD'), w.original, 'a refusal leaves the checkout at its old commit');
    }
  });
}

test('[2800-45cecd] an explicit candidate pin still works when the checkout pin stays unchanged', (t) => {
  const w = world(t);
  lay(w.root, w.pins[1], { home: w.home, fetch: false });
  assert.equal(laidCheck(w.root, w.pins[1]).state, 'ok');
  assert.equal(fs.readFileSync(path.join(w.root, PIN_FILE), 'utf8'), pinText(w.pins[0]));
});

test('[2800-5775c4] an intentional lay over a copy retains its overCopy exemption', (t) => {
  const w = world(t);
  w.git('checkout', '-q', '--detach', w.both);
  put(w.root, '.gitignore', '/rational-trains/\n');
  lay(w.root, w.pins[1], { home: w.home, fetch: false, overCopy: true });
  assert.equal(laidCheck(w.root, w.pins[1]).state, 'ok');
});

function hookWorld(t) {
  const w = world(t);
  w.git('update-ref', 'refs/remotes/origin/main', w.next);
  const state = path.join(w.dir, 'state');
  put(state, 'activation.json', JSON.stringify({ sha: w.next }));
  const log = path.join(w.dir, 'launcher.log');
  const tool = new URL('../../lib/lay.mjs', import.meta.url).pathname;
  put(w.home, '.local/bin/rt', `#!/bin/sh\n# @rt-launcher@\n[ "$1" = lay ] || exit 2\nshift\nprintf 'lay\\n' >> '${log}'\nexec '${process.execPath}' '${tool}' "$@"\n`);
  return { ...w, state, log };
}

test('[2800-a91fc3] a free checkout merges and finishes its own lay before the hook returns', { timeout: LIMIT }, async (t) => {
  const w = hookWorld(t);
  const r = await worker(t, w, { action: 'hook', state: w.state }).result();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.result.state, r.result.laid], ['moved', true], JSON.stringify(r));
  assert.equal(w.git('rev-parse', 'HEAD'), w.next);
  assert.equal(laidCheck(w.root, w.pins[1]).state, 'ok');
  assert.equal(fs.readFileSync(w.log, 'utf8'), 'lay\n');
});

test('[2800-a91fc3] the hook refuses a merge under the lay lock, then merges and performs its own lay after release', { timeout: LIMIT }, async (t) => {
  const w = hookWorld(t);
  const laying = worker(t, w, { writing: true });
  await laying.event('WRITING');
  const before = { head: w.git('rev-parse', 'HEAD'), files: folder(w.root) };
  const hook = worker(t, w, { action: 'hook', state: w.state });
  let busy, during, laid;
  try {
    busy = await hook.result();
    during = { head: w.git('rev-parse', 'HEAD'), files: folder(w.root) };
  } finally {
    laying.resume();
    laid = await laying.result();
  }
  assert.deepEqual(during, before, JSON.stringify(busy));
  assert.equal(laid.ok, true, JSON.stringify(laid));
  assert.equal(busy.ok, true, JSON.stringify(busy));
  assert.equal(busy.result.state, 'refused', JSON.stringify(busy));
  assert.match(busy.result.why, /lay|lock|busy|another/i);
  assert.equal(fs.existsSync(w.log), false, 'the refused merge never starts its own lay');
  const next = await worker(t, w, { action: 'hook', state: w.state }).result();
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.result.state, 'moved', JSON.stringify(next));
  assert.equal(next.result.laid, true, JSON.stringify(next));
  assert.equal(w.git('rev-parse', 'HEAD'), w.next);
  assert.equal(laidCheck(w.root, w.pins[1]).state, 'ok');
  assert.equal(fs.readFileSync(w.log, 'utf8'), 'lay\n');
});
