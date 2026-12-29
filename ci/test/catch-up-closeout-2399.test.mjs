import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { formatRecord } from '../copy-integrity.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { HUB_UNIT, installHub } from '../../train/machine.mjs';
import { addressFile, writeAddress } from '../../train/ops/hub-address.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = systemRoot();
const FROM = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const SYSTEM = 'example-owner/example-system';
const ID = ['-c', 'user.name=Stand In', '-c', 'user.email=stand-in@example.com'];
const children = /** @type {import('node:child_process').ChildProcess[]} */ ([]);
const dirs = /** @type {string[]} */ ([]);
after(async () => {
  await Promise.all(children.map(stop));
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const tmp = (/** @type {string} */ name) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-2399-`)));
  dirs.push(d);
  return d;
};
/** @param {string} dir */
const copySystem = (dir) => {
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  fs.cpSync(path.join(ROOT, 'ci'), path.join(dir, 'ci'), { recursive: true, filter: (src) => src === path.join(ROOT, 'ci') || (path.dirname(src) === path.join(ROOT, 'ci') && src.endsWith('.mjs')) });
};
const envOf = (/** @type {string} */ base, /** @type {string} */ home, /** @type {string[]} */ bins = []) => {
  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(base, 'cache'), RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', GIT_CEILING_DIRECTORIES: base, PATH: [...bins, path.join(here, 'fixtures/no-gh'), process.env.PATH].join(path.delimiter) };
  delete env.RT_PRODUCT_ROOT;
  delete env.RT_DEPLOYMENT;
  return env;
};

/** @param {import('node:child_process').ChildProcess} child */
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await gone;
}

/** The Factory Center server of `product`, from the copy `script`, and its address once it listens. @param {string} script @param {string} product @param {NodeJS.ProcessEnv} env */
async function serve(script, product, env) {
  const child = spawn(process.execPath, [script, '--product', product, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const at = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no address in 20 s: ${out}`)), 20_000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.stderr.on('data', (d) => (out += d));
  });
  return { child, at: String(at), origin: new URL(String(at)).origin };
}

/** @param {string} at @param {string} id @param {(run: any) => boolean} until */
async function runOf(at, id, until) {
  let run = null;
  for (let i = 0; i < 300 && !until(run); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    run = (await (await fetch(`${at}upgrade.json`)).json()).runs?.[id] ?? null;
  }
  return run;
}

const post = (/** @type {{ at: string, origin: string }} */ s, /** @type {string} */ id) => fetch(`${s.at}upgrade`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.origin }, body: JSON.stringify({ id }) });
const busyOf = async (/** @type {string} */ at) => (await (await fetch(`${at}code.json`)).json()).busy;

// protects: [2399-3c3f58] the page's catch-up crashing at its import where the hub serves the dispatcher's linked worktree and the primary checkout is elsewhere
test('[2399-3c3f58] the catch-up button runs to its end when the server serves a linked worktree whose primary checkout is elsewhere', { timeout: 120_000 }, async () => {
  const base = tmp('linked');
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const primary = path.join(base, 'product');
  execFileSync('git', ['clone', '-q', origin, primary], { stdio: 'ignore' });
  write(path.join(primary, 'rational-trains.product.conf'), 'RT_VERSION_FILE=VERSION\n');
  write(path.join(primary, 'VERSION'), '1.0.0\n');
  write(path.join(primary, 'rational-trains', 'VERSION'), `${FROM}\n`);
  git(primary, 'add', '-A');
  git(primary, 'commit', '-q', '-m', 'one');
  git(primary, 'push', '-q', 'origin', 'HEAD:main');
  write(path.join(primary, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=no\n');
  fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  const linked = path.join(base, 'rt-dispatcher');
  git(primary, 'worktree', 'add', '-q', '--detach', linked);
  copySystem(path.join(linked, 'rational-trains'));
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(home, '.rational-trains'), { recursive: true });

  const s = await serve(path.join(linked, 'rational-trains', 'train', 'ops', 'server.mjs'), linked, envOf(base, home));
  assert.equal((await post(s, 'catch-up')).status, 202);
  const run = await runOf(s.at, 'catch-up', (r) => Boolean(r) && r.state !== 'running');
  assert.equal(run?.state, 'done', String(run?.why));
  assert.doesNotMatch(String(run.why), /is not inside the product's root/);
  assert.match(String(run.why), new RegExp(`^the primary checkout ${primary}: holds origin/main already$`, 'm'), 'it acts on the primary checkout, not the worktree it runs from');
  assert.match(String(run.why), /^the sessions: /m);
});

// protects: [2399-3c3f58] the busy check, the after-move command or the plugin's refresh run as the wrong product, or this copy's after-move helper as the primary's, each crashing at its import unseen
test('[2399-3c3f58] what the catch-up starts in the primary checkout runs as that checkout\'s product, whichever copy the catch-up runs from', { timeout: 60_000 }, async () => {
  const base = tmp('children');
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const up = path.join(base, 'up');
  execFileSync('git', ['clone', '-q', origin, up], { stdio: 'ignore' });
  const commit = (/** @type {string} */ pin) => {
    write(path.join(up, '.claude', 'settings.json'), JSON.stringify({ extraKnownMarketplaces: { rt: { source: { ref: pin } } } }));
    git(up, 'add', '-A');
    git(up, 'commit', '-q', '-m', pin);
    git(up, 'push', '-q', 'origin', 'HEAD:main');
  };
  for (const [f, text] of Object.entries({ 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n', VERSION: '1.0.0\n', 'rational-trains/VERSION': `${FROM}\n`, 'rational-trains/lib/plugin-refresh.mjs': '', 'rational-trains/.claude-plugin/marketplace.json': '{"name":"rt"}' })) write(path.join(up, f), text);
  commit('v0.8.4');
  const primary = path.join(base, 'product');
  execFileSync('git', ['clone', '-q', origin, primary], { stdio: 'ignore' });
  commit('v0.8.5');
  const said = (/** @type {string} */ name) => path.join(base, `${name}-root`);
  for (const [name, code] of [['busy', 1], ['after', 0]]) write(path.join(base, 'bin', `${name}.cjs`), `const fs = require('node:fs');\nconst said = ${JSON.stringify(said(name))};\nfs.writeFileSync(said + '.next', process.env.RT_PRODUCT_ROOT ?? '');\nfs.renameSync(said + '.next', said);\nprocess.exit(${code});\n`);
  write(path.join(primary, 'rational-trains.env'), `RT_PRIMARY_FOLLOWS_MAIN=no\nRT_PRIMARY_BUSY_COMMAND=${process.execPath} ${path.join(base, 'bin', 'busy.cjs')}\nRT_PRIMARY_AFTER_MOVE_COMMAND=${process.execPath} ${path.join(base, 'bin', 'after.cjs')}\n`);
  fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });

  const { catchUp } = await import('../../train/catch-up.mjs');
  const refreshed = /** @type {unknown[]} */ ([]);
  const env = { PATH: process.env.PATH, HOME: home, XDG_CACHE_HOME: path.join(base, 'cache'), GIT_CEILING_DIRECTORIES: base, RT_PRODUCT_ROOT: ROOT };
  const r = await catchUp({ env, cwd: primary, refresh: (o) => refreshed.push(o.env.RT_PRODUCT_ROOT), hub: async () => null, alive: () => null, where: () => null });
  assert.match(r.lines[0], /: moved to origin\/main: 1 commit\(s\)/, r.lines.join('\n'));
  for (let i = 0; i < 200 && !fs.existsSync(said('after')); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual([fs.readFileSync(said('busy'), 'utf8'), fs.readFileSync(said('after'), 'utf8'), refreshed], [primary, primary, [primary]], "this copy's own after-move helper ran, and started the command as the primary's");
});

/** A product with its own copy, a gh that answers its hop to 9.0.0, and an update.mjs that ends once `go` is in its folder. */
function product() {
  const dir = tmp('runs');
  fs.mkdirSync(path.join(dir, '.git'));
  copySystem(path.join(dir, 'rational-trains'));
  write(path.join(dir, 'rational-trains', 'train', 'update.mjs'), "const fs = process.getBuiltinModule('node:fs');\nconst end = Date.now() + 60_000;\nconst t = setInterval(() => {\n  if (!fs.existsSync('go') && Date.now() < end) return;\n  clearInterval(t);\n  console.log('What is left for you:');\n  console.log('  merge PR #7');\n  console.log('  the sessions behind: pid 41, reconnect it');\n}, 50);\n");
  fs.writeFileSync(path.join(dir, 'rational-trains.copy'), formatRecord({ source: SYSTEM, commit: 'c0ffee0', files: new Map([['rational-trains/VERSION', 'a'.repeat(64)]]) }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.rational-trains'), { recursive: true });
  const bin = path.join(dir, 'bin');
  write(path.join(bin, 'changelog.md'), ['# Changelog', '', '## 9.0.0 — 2026-12-12', '', '- **A faster queue** (#10).', '', `## ${FROM} — 2026-12-10`, '', '- **Before** (#1).', ''].join('\n'));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node\nconst a = process.argv.slice(2).join(' ');\nif (a.includes('repos/${SYSTEM}/git/matching-refs')) console.log('refs/tags/v${FROM}\\nrefs/tags/v9.0.0');\nelse if (a.includes('repos/${SYSTEM}/contents/CHANGELOG.md?ref=v9.0.0')) process.stdout.write(require('fs').readFileSync(${JSON.stringify(path.join(bin, 'changelog.md'))}, 'utf8'));\nelse { console.error('HTTP 404 ' + a); process.exit(1); }\n`, { mode: 0o755 });
  return { dir, script: path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), env: envOf(dir, home, [bin]) };
}

// protects: [2399-886c35] a step's result lost to the restart it causes, or the hub free to restart the server while a step runs
test("[2399-886c35] a running step keeps the server busy, and its result survives the server's restart; a step the restart cut reads so", { timeout: 120_000 }, async () => {
  const p = product();
  let s = await serve(p.script, p.dir, p.env);
  assert.equal((await post(s, 'update')).status, 202);
  assert.equal((await runOf(s.at, 'update', (r) => r?.state === 'running'))?.state, 'running');
  assert.equal(await busyOf(s.at), true, 'the hub never restarts it while the step runs');
  fs.writeFileSync(path.join(p.dir, 'go'), '');
  const ran = await runOf(s.at, 'update', (r) => r?.state === 'waiting');
  assert.deepEqual([ran?.state, ran?.why], ['waiting', 'What is left for you:\nmerge PR #7\nthe sessions behind: pid 41, reconnect it']);
  assert.equal(await busyOf(s.at), false);

  await stop(s.child);
  s = await serve(p.script, p.dir, p.env);
  assert.deepEqual((await (await fetch(`${s.at}upgrade.json`)).json()).runs.update, ran, 'the same result, the sessions behind with it, after the restart');

  fs.rmSync(path.join(p.dir, 'go'));
  assert.equal((await post(s, 'update')).status, 202);
  await runOf(s.at, 'update', (r) => r?.state === 'running');
  await stop(s.child);
  s = await serve(p.script, p.dir, p.env);
  const cut = (await (await fetch(`${s.at}upgrade.json`)).json()).runs.update;
  assert.equal(cut.state, 'refused', 'a step its server stopped under never reads as running forever');
  assert.match(cut.why, /stopped while the step ran/);
  fs.writeFileSync(path.join(p.dir, 'go'), '');
});

/** A hub stand-in on its own port, its /hub.json saying `version` where given, run from `script`. @param {string} script @param {string | null} version */
async function fakeHub(script, version) {
  write(script, `const http = require('node:http');\nconst s = http.createServer((req, res) => res.end(JSON.stringify(req.url === '/hub.json' ? { pid: process.pid, supervised: true, service: ${JSON.stringify(HUB_UNIT)}, ...(${JSON.stringify(version)} ? { version: ${JSON.stringify(version)}, code: 'x' } : {}) } : { deployments: [] })));\ns.listen(0, '127.0.0.1', () => console.log(s.address().port));\n`);
  fs.renameSync(script, `${script}.cjs`);
  fs.symlinkSync(`${script}.cjs`, script);
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  const port = await new Promise((resolve) => child.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
  return { child, port: Number(port), pid: Number(child.pid) };
}

/** A dispatcher copy at 0.8.4 whose own hub-address.mjs is older than versions: it never says one, and marks that it ran. @param {string} base @param {string} address */
function olderCopy(base, address) {
  const from = path.join(base, 'old', 'rational-trains');
  write(path.join(from, 'VERSION'), '0.8.4\n');
  fs.mkdirSync(path.join(from, 'train', 'systemd'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'train', 'systemd', HUB_UNIT), path.join(from, 'train', 'systemd', HUB_UNIT));
  const mark = path.join(base, 'old-helper-ran');
  write(path.join(from, 'train', 'ops', 'hub-address.mjs'), `require('node:fs').writeFileSync(${JSON.stringify(mark)}, '');\nconst a = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(address)}, 'utf8'));\nconsole.log(JSON.stringify({ port: a.port, pid: a.pid, products: [], supervised: true, service: ${JSON.stringify(HUB_UNIT)} }));\n`);
  return { from, mark };
}

// protects: [2399-148af1] an older dispatcher copy's install replacing a newer hub because its own helper reports no version, or an unknown version passing the guard
test('[2399-148af1] the hub guard reads the running hub through this copy: a newer hub is kept whatever the older copy says, an unknown one is kept, a known older one is replaced', { timeout: 60_000, skip: process.platform !== 'linux' && 'reads the hub process through /proc' }, async () => {
  const base = tmp('guard');
  const home = path.join(base, 'home');
  const { from, mark } = olderCopy(base, addressFile(home));
  const install = async (/** @type {string} */ script, /** @type {string | null} */ version) => {
    const hub = await fakeHub(script, version);
    writeAddress(addressFile(home), { port: hub.port, pid: hub.pid });
    const r = installHub({ from, home, platform: 'linux', dry: true });
    await stop(hub.child);
    return r;
  };

  const newer = await install(path.join(base, 'lone', 'newer-server.js'), '0.8.6');
  assert.deepEqual([newer.left, newer.lines], [true, [`the hub runs 0.8.6, newer than 0.8.4 in ${from}: kept, never replaced with an older copy`]]);
  assert.equal(fs.existsSync(mark), false, "the older copy's helper is never asked");

  const unknown = await install(path.join(base, 'lone', 'quiet-server.js'), null);
  assert.equal(unknown.left, true);
  assert.match(unknown.lines.join('\n'), /says no version, nor does its checkout: kept/);

  const sys = path.join(base, 'newer', 'rational-trains');
  write(path.join(sys, 'VERSION'), '0.8.6\n');
  const byCheckout = await install(path.join(sys, 'train', 'ops', 'hub.mjs'), null);
  assert.deepEqual([byCheckout.left, byCheckout.lines], [true, [`the hub runs 0.8.6, newer than 0.8.4 in ${from}: kept, never replaced with an older copy`]], "a hub that says no version is read by its checkout's");

  const older = await install(path.join(base, 'lone', 'older-server.js'), '0.8.3');
  assert.equal(older.ok, true);
  assert.equal(older.left, undefined);
  assert.match(older.lines.at(-1) ?? '', new RegExp(`would be installed, the hub from ${from}`));
  assert.equal(fs.existsSync(mark), false);
});
