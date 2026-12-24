// protects: the hub's address file follows the hub's life, and its one reader never hands out a dead link (#1643)
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { stateRoot } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ADDRESS_FILE, addressFile, claimAddress, deploymentArg, hubAddress, linkOf, removeAddress, writeAddress } from '../../train/ops/hub-address.mjs';

const ROOT = systemRoot();
const HUB = path.join(ROOT, 'train', 'ops', 'hub.mjs');
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `hub-address-${name}-`));
const HOME = tmp('home');
const BIN = tmp('bin');
const REAL_HOME = fs.realpathSync(os.userInfo().homedir);
for (const dir of [HOME, BIN]) assert.ok(path.relative(REAL_HOME, fs.realpathSync(dir)).startsWith('..'), `#1348: a temp folder, never under ${REAL_HOME}: ${dir}`);
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
const FILE = path.join(HOME, '.rational-trains', ADDRESS_FILE);
fs.mkdirSync(path.dirname(FILE), { recursive: true });
fs.writeFileSync(path.join(HOME, '.rational-trains', 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), status: { trains: [], sources: {} } }));
const ENV = { ...process.env, HOME, DISPATCH_CRONTAB: path.join(BIN, 'crontab'), DISPATCH_TMUX: path.join(BIN, 'no-tmux') };

const read = (file = FILE) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

/** @param {() => boolean} done @param {string} what */
async function until(done, what, ms = 30_000) {
  for (const end = Date.now() + ms; !done(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error(`not in ${ms / 1000} s: ${what}`);
}

/** @param {string[]} args */
function start(args) {
  const child = spawn(process.execPath, [HUB, ...args], { cwd: BIN, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  const hub = { child, out: '', code: /** @type {number | null | undefined} */ (undefined), signal: /** @type {string | null} */ (null) };
  child.stdout.on('data', (d) => (hub.out += d));
  child.stderr.on('data', (d) => (hub.out += d));
  child.on('exit', (code, signal) => Object.assign(hub, { code, signal }));
  return hub;
}

/** @param {ReturnType<typeof start>} hub */
const portOf = async (hub) => {
  await until(() => /hub on http:\/\/127\.0\.0\.1:\d+\//.test(hub.out), `the hub's address in its log: ${hub.out}`);
  return Number(/hub on http:\/\/127\.0\.0\.1:(\d+)\//.exec(hub.out)?.[1]);
};

/** @param {ReturnType<typeof start>} hub @param {NodeJS.Signals} signal */
async function stop(hub, signal) {
  if (hub.code === undefined) hub.child.kill(signal);
  await until(() => hub.code !== undefined, `the hub's exit: ${hub.out}`);
}

/**
 * A stand-in hub: /hub.json names the pid, /deployments.json lists the rows after `slow` ms; 404 for what it lacks.
 * @param {{ rows?: any[] | null, pid?: number | null, slow?: number }} o @returns {Promise<{ server: http.Server, port: number }>}
 */
function standIn({ rows = null, pid = null, slow = 0 }) {
  const server = http.createServer((req, res) => {
    const body = req.url === '/hub.json' && pid ? { pid } : req.url === '/deployments.json' && rows ? { deployments: rows, legacy: null } : null;
    setTimeout(() => {
      res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body ?? {}));
    }, req.url === '/deployments.json' ? slow : 0);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: /** @type {import('node:net').AddressInfo} */ (server.address()).port })));
}

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

test('[#1643] the reader finds the state root as lib/settings.mjs does, the legacy one too', () => {
  const fresh = tmp('fresh');
  assert.equal(addressFile(fresh), path.join(stateRoot(fresh), ADDRESS_FILE));
  fs.mkdirSync(path.join(fresh, '.gstack'));
  fs.writeFileSync(path.join(fresh, '.gstack', 'release.lock'), '');
  assert.equal(addressFile(fresh), path.join(stateRoot(fresh), ADDRESS_FILE));
  assert.equal(addressFile(fresh), path.join(fresh, '.gstack', ADDRESS_FILE));
  fs.rmSync(fresh, { recursive: true, force: true });
});

test('[#1643] a started hub leaves the file, a stopped one removes it, and the unnamed deployment reads as first', async () => {
  const hub = start(['--port', '0']);
  try {
    const port = await portOf(hub);
    await until(() => read()?.pid === hub.child.pid, `the address file: ${hub.out}`);
    assert.deepEqual({ ...read(), started_at: 'at' }, { url: `http://127.0.0.1:${port}/`, port, pid: hub.child.pid, started_at: 'at' });
    assert.equal((await hubAddress({ file: FILE }))?.url, `http://127.0.0.1:${port}/`);
    const first = await linkOf({ file: FILE, deployment: null });
    assert.equal(first.state, 'unavailable', 'the snapshot at the state root lists the first deployment, with no checkout');
    assert.match(String(first.why), /checkout is not known/);
    assert.deepEqual(await linkOf({ file: FILE, deployment: '' }), first);
    assert.equal((await linkOf({ file: FILE, deployment: 'nowhere' })).state, 'unknown-project');
  } finally {
    await stop(hub, 'SIGTERM');
  }
  assert.equal(hub.code, 0);
  assert.equal(fs.existsSync(FILE), false, 'a stopped hub removes its address');
  assert.equal((await linkOf({ file: FILE })).state, 'no-hub');
});

test('[#1643] a killed hub leaves a file the reader reads as null', async () => {
  const hub = start(['--port', '0']);
  await portOf(hub);
  await until(() => read()?.pid === hub.child.pid, `the address file: ${hub.out}`);
  await stop(hub, 'SIGKILL');
  assert.equal(read()?.pid, hub.child.pid, 'nothing ran to remove it');
  assert.equal(await hubAddress({ file: FILE }), null);
  assert.deepEqual(await linkOf({ file: FILE }), { state: 'no-hub', url: null, why: 'no Factory Center hub runs on this machine', hub: null });
  fs.rmSync(FILE);
});

test('[#1643] a second hub, refused on a busy port or on a free one, leaves the first hub its file', async () => {
  const first = start(['--port', '0']);
  try {
    const port = await portOf(first);
    await until(() => read()?.pid === first.child.pid, `the address file: ${first.out}`);
    const refused = start(['--port', String(port)]);
    await until(() => refused.code !== undefined, `the refused hub's exit: ${refused.out}`);
    assert.equal(refused.code, 0);
    assert.match(refused.out, /a hub already serves/);
    const beside = start(['--port', '0']);
    await until(() => /left as it is/.test(beside.out), `the second hub's word on the file: ${beside.out}`);
    await stop(beside, 'SIGTERM');
    assert.equal(read()?.pid, first.child.pid, "neither the refused hub nor the one beside touched the first's file");
  } finally {
    await stop(first, 'SIGTERM');
  }
  assert.equal(fs.existsSync(FILE), false);
});

/** A port nothing listens on. @returns {Promise<number>} */
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = /** @type {net.AddressInfo} */ (s.address());
    s.close(() => resolve(port));
  });
});

// protects: #2680 a hub just started or handed over read as none, its address not written yet when it said it listens (process)
test('#2680 a hub says it listens only once its address can be read, and still says so where the file cannot be written', async () => {
  const port = await freePort();
  // A file, so what the hub has said by the time it answers is all there.
  const log = path.join(tmp('log'), 'hub.log');
  const out = fs.openSync(log, 'a');
  const listens = () => /hub on http:/.test(fs.readFileSync(log, 'utf8'));
  // Another hub's claim, of a live process, holds the address back.
  fs.writeFileSync(`${FILE}.lock`, String(process.pid));
  const child = spawn(process.execPath, [HUB, '--port', String(port)], { cwd: BIN, env: ENV, stdio: ['ignore', out, out] });
  const ended = new Promise((resolve) => child.once('exit', resolve));
  fs.closeSync(out);
  try {
    const answers = () => fetch(`http://127.0.0.1:${port}/hub.json`).then((r) => r.ok, () => false);
    for (const end = Date.now() + 30_000; !(await answers()); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, fs.readFileSync(log, 'utf8'));
    const early = listens();
    assert.ok(!early || read()?.pid === child.pid, `it said it listens with no address to read: ${fs.readFileSync(log, 'utf8')}`);
    fs.rmSync(`${FILE}.lock`, { force: true });
    await until(listens, 'the listening line');
    assert.equal((await hubAddress({ file: FILE }))?.pid, child.pid);
  } finally {
    child.kill('SIGTERM');
    await ended;
    fs.rmSync(`${FILE}.lock`, { force: true });
  }

  fs.mkdirSync(FILE);
  const beside = start(['--port', '0']);
  try {
    await portOf(beside);
    await until(() => /factory-hub-address\.json not written: /.test(beside.out), `its word on the file: ${beside.out}`);
  } finally {
    await stop(beside, 'SIGTERM');
    fs.rmSync(FILE, { recursive: true, force: true });
  }
});

test("[#1643] only a ready row with a url is a link, resolved on the hub's address; anything else says why", async () => {
  const rows = [{ id: 'first', state: 'ready', url: '/d/first/' }, { id: 'beta', state: 'older', url: null, why: 'its copy is older than the hub' }, { id: 'gamma', state: 'ready', url: null }];
  const hub = await standIn({ rows, pid: process.pid });
  const other = await standIn({ rows });
  const file = path.join(tmp('stand-in'), ADDRESS_FILE);
  try {
    writeAddress(file, { port: hub.port, pid: process.pid });
    const at = `http://127.0.0.1:${hub.port}/`;
    assert.deepEqual(await linkOf({ file, deployment: null }), { state: 'ready', url: `${at}d/first/`, why: null, hub: at });
    assert.deepEqual(await linkOf({ file, deployment: 'beta' }), { state: 'unavailable', url: null, why: 'its copy is older than the hub', hub: at });
    assert.equal((await linkOf({ file, deployment: 'gamma' })).state, 'unavailable');
    assert.equal((await linkOf({ file, deployment: 'delta' })).state, 'unknown-project');
    writeAddress(file, { port: other.port, pid: process.pid });
    assert.equal(await hubAddress({ file }), null, 'a live pid whose port lists projects but answers no /hub.json');
    writeAddress(file, { port: hub.port, pid: process.ppid });
    assert.equal(await hubAddress({ file }), null, 'a live pid that is not the hub answering there');
    fs.writeFileSync(file, '{"port":"x"');
    assert.equal(await hubAddress({ file }), null, 'a torn file');
    writeAddress(file, { port: hub.port, pid: process.pid + 1_000_000 });
    removeAddress(file, process.pid);
    assert.ok(fs.existsSync(file), "a hub never removes another's address");
  } finally {
    hub.server.close();
    other.server.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test("[#1643] a hub slow to list its projects still holds its file, and its link is still read", async () => {
  const hub = await standIn({ rows: [{ id: 'first', state: 'ready', url: '/d/first/' }], pid: process.pid, slow: 4000 });
  const file = path.join(tmp('slow'), ADDRESS_FILE);
  try {
    writeAddress(file, { port: hub.port, pid: process.pid });
    fs.writeFileSync(`${file}.lock`, '999999999');
    const asked = Date.now();
    const held = await claimAddress(file, { port: 1, pid: process.pid + 1_000_000 });
    assert.ok(Date.now() - asked < 2000, 'the claim reads /hub.json, never the project list, and a dead holder frees the lock');
    assert.equal(held?.pid, process.pid);
    assert.equal(read(file)?.port, hub.port, 'the live hub keeps its file');
    assert.equal(fs.existsSync(`${file}.lock`), false);
    assert.equal((await linkOf({ file })).state, 'ready');
  } finally {
    hub.server.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('[#1643] two hubs started at once: one claims the file, the other leaves it', async () => {
  const both = [start(['--port', '0']), start(['--port', '0'])];
  try {
    await Promise.all(both.map(portOf));
    await until(() => both.some((h) => /left as it is/.test(h.out)) && both.some((h) => read()?.pid === h.child.pid), `one claim and one left: ${both.map((h) => h.out).join('\n')}`);
    const [owner, beside] = read()?.pid === both[0].child.pid ? both : [both[1], both[0]];
    assert.match(beside.out, /left as it is/);
    assert.doesNotMatch(owner.out, /left as it is/);
    assert.equal(fs.existsSync(`${FILE}.lock`), false);
  } finally {
    for (const h of both) await stop(h, 'SIGTERM');
  }
  assert.equal(fs.existsSync(FILE), false);
});

test('[#1643] the command takes --deployment, else RT_DEPLOYMENT, and prints one JSON line', () => {
  assert.equal(deploymentArg(['--deployment', 'beta'], {}), 'beta');
  assert.equal(deploymentArg([], { RT_DEPLOYMENT: 'gamma' }), 'gamma');
  assert.equal(deploymentArg([], {}), null);
  assert.throws(() => deploymentArg(['--port', '1'], {}), /usage/);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'train', 'ops', 'hub-address.mjs')], { cwd: BIN, env: { ...ENV, RT_DEPLOYMENT: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).state, 'no-hub');
});
