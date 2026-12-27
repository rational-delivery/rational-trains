// protects: [2092-425ad8] [2092-bfd541] [2092-24802a] [2092-c3dc28] [2092-da0b53]
import '../../lib/test-names.mjs';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough, Readable, Writable } from 'node:stream';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { cronLine } from '../../train/dispatch-cron.mjs';
import { runner } from '../../lib/command-result.mjs';
import { codeOf } from '../../train/ops/code.mjs';
import { discover, hubOf, listed, restartStale, serve } from '../../train/ops/hub.mjs';

const result = (stdout = '', status = 0) => ({ status, stdout, stderr: '', error: null });
const noSchedule = () => result();

function copyAt(checkout, id) {
  const system = path.join(checkout, 'rational-trains');
  fs.mkdirSync(path.join(system, 'train/ops'), { recursive: true });
  fs.mkdirSync(path.join(system, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(system, 'VERSION'), '0.1.0\n');
  fs.writeFileSync(path.join(system, 'train/ops/server.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(system, 'train/ops/index.html'), '<title>Factory Center</title>');
  fs.writeFileSync(path.join(system, 'lib/files.mjs'), `console.log(${JSON.stringify(id)});\n`);
  fs.writeFileSync(path.join(system, 'lib/config.mjs'), `console.log('example-owner/example-product');\n`);
  fs.writeFileSync(path.join(system, 'lib/product.mjs'), `console.log('Example Product');\n`);
  return system;
}

const handlers = new Map();
const get = (port, pathname) => new Promise((resolve, reject) => {
  const req = new PassThrough();
  Object.assign(req, { url: pathname, method: 'GET', headers: { host: `127.0.0.1:${port}` }, socket: { localPort: port } });
  let body = '';
  const res = new Writable({ write(chunk, encoding, done) { body += chunk; done(); } });
  res.writeHead = () => res;
  res.on('close', () => resolve(body));
  res.on('error', reject);
  handlers.get(port)(req, res);
  req.end();
});

async function until(done, what) {
  for (const end = Date.now() + 10_000; !done(); await new Promise((r) => setTimeout(r, 10))) {
    assert.ok(Date.now() < end, what);
  }
}

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-hub-2092-'));
  const checkout = path.join(dir, 'product');
  const system = copyAt(checkout, 'shop');
  const hub = hubOf({ home: path.join(dir, 'home'), env: {}, run: noSchedule, asked: [listed({ id: 'shop', deployment: 'shop', checkout, from: '--product' })] });
  const children = new Map();
  let serial = 30000;
  const patches = [];
  t.after(() => {
    for (const patch of patches.reverse()) patch.mock.restore();
    syncBuiltinESMExports();
    handlers.clear();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  patches.push(mock.method(http, 'createServer', (handler) => {
    const server = new EventEmitter();
    const port = ++serial;
    server.listen = (asked, host, ready) => { handlers.set(port, handler); ready(); };
    server.address = () => ({ port });
    return server;
  }));
  patches.push(mock.method(childProcess, 'spawn', () => {
    const proc = new EventEmitter();
    const port = ++serial;
    Object.assign(proc, { stdout: new PassThrough(), stderr: new PassThrough(), pid: port, exitCode: null, signalCode: null });
    const state = { proc, loaded: codeOf(system), busy: false, broken: null, held: [] };
    children.set(port, state);
    proc.kill = (signal) => { proc.signalCode = signal; queueMicrotask(() => proc.emit('exit', null)); return true; };
    queueMicrotask(() => proc.stdout.write(`12:00:00 Factory Center on http://127.0.0.1:${port}/\n`));
    return proc;
  }));
  patches.push(mock.method(childProcess, 'execFile', (command, args, opts, done) => {
    queueMicrotask(() => done(null, args[0].endsWith('files.mjs') ? 'shop\n' : 'Example Product\n'));
  }));
  patches.push(mock.method(globalThis, 'fetch', async (url) => {
    const state = children.get(Number(new URL(url).port));
    assert.ok(state, `the hub probes a child it started: ${url}`);
    return { ok: true, json: async () => ({ ...state.loaded, busy: state.busy, broken: state.broken }) };
  }));
  patches.push(mock.method(http, 'request', (opts, received) => {
    const upstream = new Writable({ write(chunk, encoding, done) { done(); } });
    upstream.on('finish', () => {
      const state = children.get(opts.port);
      const url = new URL(opts.path, 'http://localhost');
      const answer = (body) => {
        const reply = Readable.from([body]);
        Object.assign(reply, { statusCode: 200, headers: {}, complete: true });
        received(reply);
      };
      if (url.pathname === '/busy') state.busy = url.searchParams.get('yes') === '1';
      if (url.pathname === '/broken') state.broken = url.searchParams.get('why');
      if (url.pathname === '/slow') return void state.held.push(answer);
      if (url.pathname === '/release') for (const done of state.held.splice(0)) done('whole response');
      answer(JSON.stringify({ pid: state.proc.pid, ...state.loaded }));
    });
    return upstream;
  }));
  syncBuiltinESMExports();
  const served = await serve(hub, 0);
  assert.ok('server' in served, JSON.stringify(served));
  const read = async (url) => JSON.parse(await get(served.port, url));
  const who = async () => read('/d/shop/who');
  const first = await who();
  const kid = hub.kids.get('shop');
  await until(() => kid.open === 0, 'the first request ended');
  return { dir, checkout, system, hub, port: served.port, read, who, first, kid };
}

function replaceFolder(f) {
  const before = fs.statSync(f.system);
  const old = path.join(f.dir, `retired-${fs.readdirSync(f.dir).length}`);
  fs.renameSync(f.system, old);
  fs.cpSync(old, f.system, { recursive: true });
  const after = fs.statSync(f.system);
  assert.notDeepEqual([before.dev, before.ino, before.birthtimeMs], [after.dev, after.ino, after.birthtimeMs]);
}

test('[2092-425ad8] identical code in a recreated system folder restarts the server after busy work and a page request end', { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await restartStale(f.hub), [], 'an unchanged folder and code stay running');
  const loaded = codeOf(f.system);
  await get(f.port, '/d/shop/busy?yes=1');
  replaceFolder(f);
  assert.deepEqual(codeOf(f.system), loaded, 'the recreated folder carries exactly the same code and version');
  assert.deepEqual(await restartStale(f.hub), [], 'work continuing after an HTTP response holds the restart');
  await get(f.port, '/d/shop/busy?yes=0');
  const slow = get(f.port, '/d/shop/slow');
  await until(() => f.kid.open === 1, 'a page request is in flight');
  assert.deepEqual(await restartStale(f.hub), [], 'a page loading holds the restart');
  await get(f.port, '/d/shop/release');
  assert.equal(await slow, 'whole response');
  await until(() => f.kid.open === 0, 'all page requests ended');
  const lines = await restartStale(f.hub);
  assert.equal(lines.length, 1, 'the identical hash must not hide a different folder identity');
  assert.match(lines[0], /shop:.*code folder was removed and made again/);
  assert.ok(lines[0].includes(f.system), 'the log names the system folder');
  const next = await f.who();
  assert.notEqual(next.pid, f.first.pid);
  assert.deepEqual([next.version, next.code], [f.first.version, f.first.code]);
  assert.deepEqual(await restartStale(f.hub), [], 'the new child has the new folder identity');
});

test('[2092-24802a] a missing system folder never restarts its still-running server; its return with the same code does', { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const saved = path.join(f.dir, 'saved');
  fs.renameSync(f.system, saved);
  assert.deepEqual(await restartStale(f.hub), []);
  assert.equal(f.hub.kids.get('shop'), f.kid);
  assert.equal((await f.who()).pid, f.first.pid);
  fs.cpSync(saved, f.system, { recursive: true });
  assert.equal((await restartStale(f.hub)).length, 1, 'the recovered path has a new identity even with the original code');
});

test('[2092-bfd541] a broken MCP restarts a matching server only once it is idle, with the tool failure as the cause', { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const broken = 'board: Cannot find module /example/board-view.mjs';
  await get(f.port, `/d/shop/broken?why=${encodeURIComponent(broken)}`);
  await get(f.port, '/d/shop/busy?yes=1');
  assert.deepEqual(await restartStale(f.hub), []);
  await get(f.port, '/d/shop/busy?yes=0');
  const lines = await restartStale(f.hub);
  assert.equal(lines.length, 1, 'a broken status MCP is a restart cause without a code change');
  assert.match(lines[0], /status MCP fails to import its tools/);
  assert.ok(lines[0].includes(broken));
  assert.notEqual((await f.who()).pid, f.first.pid);
});

test('[2092-24802a] repeated import failures are held for ten minutes per project and cause, then a second restart is named', { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const fail = () => get(f.port, '/d/shop/broken?why=board%3A%20Cannot%20find%20module%20%2Fexample%2Fmissing.mjs');
  await fail();
  assert.equal((await restartStale(f.hub)).length, 1);
  await f.who();
  await fail();
  const held = f.hub.kids.get('shop');
  now += 10 * 60_000 - 1;
  t.mock.timers.setTime(now);
  assert.deepEqual(await restartStale(f.hub), [], 'one millisecond before the ten-minute boundary');
  assert.equal(f.hub.kids.get('shop'), held);
  replaceFolder(f);
  await get(f.port, '/d/shop/broken');
  assert.equal((await restartStale(f.hub)).length, 1, 'a folder replacement is independent of the import-failure cooldown');
  await f.who();
  await fail();
  assert.deepEqual(await restartStale(f.hub), [], 'the folder restart did not clear the import cooldown');
  now += 1;
  t.mock.timers.setTime(now);
  const second = await restartStale(f.hub);
  assert.equal(second.length, 1);
  assert.match(second[0], /second|\b2(?:nd)?\b/i, 'the log says this is the second restart for that cause');
});

test('[2092-c3dc28] the last automatic restart is reported beside servers and on the deployment row', { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(path.join(f.system, 'VERSION'), '0.2.0\n');
  assert.equal((await restartStale(f.hub)).length, 1, 'the existing version restart path runs');
  await f.who();
  const info = await f.read('/hub.json');
  const last = info.restarted?.shop;
  assert.ok(last && Number.isFinite(Date.parse(last.at)), 'hub.json keeps the last restart time for this project');
  assert.equal(typeof last.why, 'string');
  assert.ok(last.why.length > 0);
  const row = (await f.read('/deployments.json')).deployments.find((p) => p.id === 'shop');
  assert.deepEqual(row.restarted, last, 'the list and project page read the same cause and time');
  assert.ok(info.servers.shop, 'the server code remains alongside the restart record');
});

test('[2092-da0b53] a gone scheduled worktree names --install and becomes ready on the next schedule read', { skip: os.platform() !== 'linux' && 'Linux crontab fixture' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-discover-2092-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const checkout = path.join(dir, 'dispatcher');
  const system = path.join(checkout, 'rational-trains');
  const line = cronLine({ worktree: checkout, cronLog: '/dev/null', deployment: 'shop' }).replace(`${checkout}/train/dispatch.sh`, `${system}/train/dispatch.sh`);
  const run = (cmd, args, opts) => {
    if (cmd === 'fixture-crontab') return result(`${line}\n`);
    return runner(cmd, args, opts);
  };
  const env = { DISPATCH_CRONTAB: 'fixture-crontab' };
  const read = () => discover({ home, env, run }).projects.map(listed);
  const missing = read().find((p) => p.id === 'shop');
  assert.equal(missing.state, 'no-worktree');
  assert.equal(missing.system, system);
  assert.ok(missing.why.includes(system));
  assert.match(missing.why, /every tick fails/);
  assert.match(missing.why, /dispatch\.sh --install/);
  assert.match(missing.why, /manual mode/);
  assert.doesNotMatch(missing.why, /--product/);
  copyAt(checkout, 'shop');
  assert.equal(runner('git', ['init', '-q', checkout]).status, 0);
  assert.equal(read().find((p) => p.id === 'shop').state, 'ready');
  fs.rmSync(path.join(checkout, '.git'), { recursive: true, force: true });
  assert.equal(read().find((p) => p.id === 'shop').state, 'no-checkout', 'an existing folder unreadable by git keeps the old diagnosis');
  assert.equal(listed({ id: 'state-only', deployment: 'state-only', checkout: null, from: 'state' }).state, 'no-checkout');
});
