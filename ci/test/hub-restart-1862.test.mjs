// protects: a project's server runs its checkout's copy after an update without a person's restart, never cutting a request of its page, and the hub running before the update hands its address over once (#1862)
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { pollUntil } from '../../lib/supervise.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { codeOf } from '../../train/ops/code.mjs';
import { addressFile, handOver, hubAddress, productsOf } from '../../train/ops/hub-address.mjs';
import { HELD, hubOf, NEW_CODE, productOf, restartSelf, restartStale, SELF_CHECK_MS, serve, serveOwn } from '../../train/ops/hub.mjs';

const ROOT = systemRoot();
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `hub-restart-${name}-`));
const REAL_HOME = fs.realpathSync(os.userInfo().homedir);
const outside = (/** @type {string} */ dir) => assert.ok(path.relative(REAL_HOME, fs.realpathSync(dir)).startsWith('..'), `#1348: a temp folder, never under ${REAL_HOME}: ${dir}`);
const HUB_ADDRESS = pathToFileURL(path.join(ROOT, 'train', 'ops', 'hub-address.mjs')).href;

const server = (/** @type {boolean} */ reports) => `import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeOf } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'train', 'ops', 'code.mjs')).href)};
const loaded = codeOf(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const hub = Number(process.argv[process.argv.indexOf('--hub') + 1]);
let busy = false;
const held = [];
const s = http.createServer((req, res) => {
  if (req.url === '/code.json' && ${reports}) return res.end(JSON.stringify({ ...loaded, busy }));
  if (req.url === '/code.json') return void res.writeHead(404).end('not here');
  if (req.url === '/busy') return res.end(String((busy = !busy)));
  if (req.url === '/refresh' && req.method === 'POST') return void ((busy = true), res.writeHead(202).end('{}'));
  if (req.url === '/done') return res.end(String((busy = false)));
  if (req.url === '/events') return void res.writeHead(200, { 'content-type': 'text/event-stream' }).write('retry: 3000\\n\\n');
  if (req.url === '/slow') return void held.push(res);
  if (req.url === '/release') for (const r of held.splice(0)) r.end('slow done');
  res.end(JSON.stringify({ version: loaded.version, pid: process.pid }));
});
s.listen(0, '127.0.0.1', () => console.log('12:00:00 Factory Center on http://127.0.0.1:' + s.address().port + '/'));
setInterval(() => { try { process.kill(hub, 0); } catch { process.exit(0); } }, 500);
`;

/** @param {string} dir @param {string} deployment @param {boolean} reports */
function copyAt(dir, deployment, reports) {
  fs.mkdirSync(path.join(dir, 'train', 'ops'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'VERSION'), '0.1.0\n');
  fs.writeFileSync(path.join(dir, 'train', 'ops', 'server.mjs'), server(reports));
  fs.writeFileSync(path.join(dir, 'train', 'ops', 'index.html'), "<title>Factory Center</title><script>fetch('view.json')</script>");
  fs.writeFileSync(path.join(dir, 'lib', 'files.mjs'), `console.log(${JSON.stringify(deployment)});\n`);
  return dir;
}

/** @param {number} port @param {string} pathname @returns {Promise<string>} */
const get = (port, pathname) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve(body));
    res.on('error', reject);
  }).on('error', reject);
});

/** @param {() => boolean} done @param {string} what */
async function until(done, what, ms = 20_000) {
  for (const end = Date.now() + ms; !done(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error(`not in ${ms / 1000} s: ${what}`);
}

const gone = (/** @type {import('node:child_process').ChildProcess} */ p) => p.exitCode !== null || p.signalCode !== null;

// protects: [1862-9d8931] [1862-0edcb0] a request in flight or a busy server holds the restart, an open event stream does not; one log line names both versions, and a matching server is never restarted
test('[1862-e5d681] a server behind its copy is restarted once nothing of its page is in flight, an unchanged one never, and the next load runs the new code', { timeout: 120_000 }, async () => {
  const home = tmp('home');
  const copies = tmp('copies');
  for (const d of [home, copies]) outside(d);
  const fresh = copyAt(path.join(copies, 'fresh'), 'fresh', true);
  const older = copyAt(path.join(copies, 'older'), 'older', false);
  const edited = copyAt(path.join(copies, 'edited'), 'edited', true);
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked: await Promise.all([fresh, older, edited].map((d) => productOf(d))) });
  /** @type {http.Server | null} */
  let listening = null;
  /** @type {http.ClientRequest | null} */
  let stream = null;
  try {
    const served = await serve(hub, 0);
    assert.ok('server' in served, JSON.stringify(served));
    listening = served.server;
    const port = served.port;
    const who = async (/** @type {string} */ id) => JSON.parse(await get(port, `/d/${id}/who`));
    const first = await who('fresh');
    assert.equal(first.version, '0.1.0');
    await Promise.all(['older', 'edited'].map(who));
    assert.deepEqual(await restartStale(hub), [], 'a server whose code matches its copy is never restarted');

    stream = http.get({ host: '127.0.0.1', port, path: '/d/fresh/events' });
    stream.on('error', () => {});
    const slow = get(port, '/d/fresh/slow');
    const kid = /** @type {NonNullable<ReturnType<typeof hub.kids.get>>} */ (hub.kids.get('fresh'));
    await until(() => kid.open === 1, `one request in flight, the event stream not counted: ${kid.open}`);
    for (const dir of [fresh, older]) fs.writeFileSync(path.join(dir, 'VERSION'), '0.2.0\n');
    fs.writeFileSync(path.join(edited, 'train', 'ops', 'index.html'), "<title>Factory Center</title><script>fetch('view.json?v=2')</script>");

    const held = await restartStale(hub);
    assert.equal(held.length, 2, held.join('\n'));
    assert.match(held[0], /^older: restarting its Factory Center: it runs 0\.1\.0 \([0-9a-f]{16}\), its copy is 0\.2\.0 \([0-9a-f]{16}\)$/, 'a copy older than /code.json reads as it was at the spawn');
    assert.match(held[1], /^edited: restarting its Factory Center: it runs 0\.1\.0 \(([0-9a-f]{16})\), its copy is 0\.1\.0 \((?!\1)[0-9a-f]{16}\)$/, 'the same version with other code is behind too');
    assert.equal(hub.kids.get('fresh'), kid, 'a request in flight holds the restart');

    await get(port, '/d/fresh/release');
    assert.equal(await slow, 'slow done', 'the request in flight ends whole');
    assert.equal(await get(port, '/d/fresh/busy'), 'true');
    assert.deepEqual(await restartStale(hub), [], 'a server busy with a refresh is not restarted');
    assert.equal(await get(port, '/d/fresh/busy'), 'false');

    const said = await restartStale(hub);
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0], /^fresh: restarting its Factory Center: it runs 0\.1\.0 \([0-9a-f]{16}\), its copy is 0\.2\.0 \([0-9a-f]{16}\)$/, 'one line naming the project and both versions');
    await until(() => gone(kid.proc), 'the stale server ends');
    const next = await who('fresh');
    assert.deepEqual([next.version, next.pid === first.pid], ['0.2.0', false], 'the next load is served by the new code');
    assert.equal((await who('older')).version, '0.2.0');
    assert.deepEqual(await restartStale(hub), [], 'once current, never restarted again');
  } finally {
    stream?.destroy();
    for (const { proc } of hub.kids.values()) proc.kill('SIGKILL');
    if (listening) await new Promise((r) => /** @type {http.Server} */ (listening).close(() => r(null)));
    for (const d of [home, copies]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: [2093-6140e7] [2093-b7e0f8] a server under the hub left on the settings it started with (JN5, 2026-12-04 and -05), restarted by a rewrite of the same bytes, or by a file it cannot read
test('[2093-6140e7] a server whose settings changed is restarted once, an unchanged rewrite never, an unreadable file never', { timeout: 120_000 }, async () => {
  const home = tmp('settings-home');
  const copies = tmp('settings-copies');
  for (const d of [home, copies]) outside(d);
  const dir = copyAt(path.join(copies, 'set'), 'set', true);
  fs.writeFileSync(path.join(dir, 'VERSION'), '0.8.1\n');
  const env = path.join(dir, 'rational-trains.env');
  fs.writeFileSync(env, 'RT_TODO_LIST=none\n');
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked: [await productOf(dir)] });
  /** @type {http.Server | null} */
  let listening = null;
  try {
    const served = await serve(hub, 0);
    assert.ok('server' in served, JSON.stringify(served));
    listening = served.server;
    const port = served.port;
    const first = JSON.parse(await get(port, '/d/set/who')).pid;
    fs.writeFileSync(env, 'RT_TODO_LIST=none\n');
    fs.utimesSync(env, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
    assert.deepEqual(await restartStale(hub), [], 'the same bytes rewritten restart nothing');

    fs.rmSync(env);
    fs.mkdirSync(env);
    assert.deepEqual(await restartStale(hub), [], 'a settings file that cannot be read is never a reason');
    fs.rmSync(env, { recursive: true });

    fs.writeFileSync(env, 'RT_TODO_LIST="git origin rt/todo TODO.md"\n');
    const kid = /** @type {NonNullable<ReturnType<typeof hub.kids.get>>} */ (hub.kids.get('set'));
    assert.deepEqual(await restartStale(hub), [`set: restarting its Factory Center: its settings changed (${env})`]);
    await until(() => gone(kid.proc), 'the server on the old settings ends');
    const why = 'its settings changed';
    assert.ok(JSON.parse(await get(port, '/hub.json')).restarted.set.why.startsWith(why), 'the page header reads it from /hub.json');
    assert.ok(JSON.parse(await get(port, '/deployments.json')).deployments[0].restarted.why.startsWith(why), "the project's row");
    assert.notEqual(JSON.parse(await get(port, '/d/set/who')).pid, first, 'the next request starts it on the new settings');
    assert.deepEqual(await restartStale(hub), [], 'once, never again for the same settings');
  } finally {
    for (const { proc } of hub.kids.values()) proc.kill('SIGKILL');
    if (listening) await new Promise((r) => /** @type {http.Server} */ (listening).close(() => r(null)));
    for (const d of [home, copies]) fs.rmSync(d, { recursive: true, force: true });
  }
});

/** @param {number} port @param {string} pathname @returns {Promise<number>} */
const post = (port, pathname) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST' }, (res) => {
    res.resume();
    res.on('end', () => resolve(res.statusCode ?? 0));
  }).on('error', reject).end();
});

// protects: [2011-ca4765] a supervised hub exiting under a page that loads (a request in flight, a 202 refresh's work), twice for one change, or a hub with no service manager exiting at all
test('[2011-ca4765] a supervised hub on new code waits while a page loads or a refresh works, then ends its servers and exits once; an unsupervised one never exits', { timeout: 120_000 }, async () => {
  const home = tmp('self-home');
  const copies = tmp('self-copies');
  for (const d of [home, copies]) outside(d);
  const checkout = copyAt(path.join(copies, 'hub'), 'hub', true);
  const page = copyAt(path.join(copies, 'page'), 'page', true);
  const exits = /** @type {number[]} */ ([]);
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked: [await productOf(page)], supervised: true, root: checkout, code: codeOf(checkout) });
  const loose = hubOf({ home, env: {}, asked: [], root: checkout, code: codeOf(checkout) });
  /** @type {http.Server | null} */
  let listening = null;
  try {
    const served = await serve(hub, 0);
    assert.ok('server' in served, JSON.stringify(served));
    listening = served.server;
    const port = served.port;
    await get(port, '/d/page/who');
    const kid = /** @type {NonNullable<ReturnType<typeof hub.kids.get>>} */ (hub.kids.get('page'));
    const exit = (/** @type {number} */ code) => void exits.push(code);
    assert.equal(await restartSelf(hub, exit), null, 'the code it started with: nothing to do');

    fs.writeFileSync(path.join(checkout, 'VERSION'), '0.2.0\n');
    const slow = get(port, '/d/page/slow');
    await until(() => kid.open === 1, 'the page has a request in flight');
    assert.equal(await restartSelf(hub, exit), null, 'a request in flight holds it');
    await get(port, '/d/page/release');
    await slow;

    assert.equal(await post(port, '/d/page/refresh'), 202);
    assert.equal(await restartSelf(hub, exit), null, "a refresh's work after its 202 holds it");
    assert.equal(await get(port, '/d/page/done'), 'false');
    assert.equal(await restartSelf(loose, exit), null, 'a hub with no service manager keeps running');
    assert.deepEqual(exits, []);

    const both = await Promise.all([restartSelf(hub, exit), restartSelf(hub, exit)]);
    assert.deepEqual(exits, [NEW_CODE], 'one exit, non-zero');
    assert.deepEqual(both.filter(Boolean), [`restarting the hub: it runs 0.1.0 (${codeOf(checkout).code}), its checkout is 0.2.0 (${codeOf(checkout).code})`]);
    await until(() => gone(kid.proc), 'its servers end with it');
    assert.equal(await restartSelf(hub, exit), null, 'never twice for one change');
  } finally {
    for (const { proc } of hub.kids.values()) proc.kill('SIGKILL');
    if (listening) await new Promise((r) => /** @type {http.Server} */ (listening).close(() => r(null)));
    for (const d of [home, copies]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: [2011-e1dc38] a hub its service manager runs staying on the code it started with after its checkout moved
test('[2011-e1dc38] the supervised hub exits non-zero within a minute of its checkout\'s new code; one started by hand keeps serving', { timeout: 120_000 }, async () => {
  assert.ok(SELF_CHECK_MS <= 30_000, 'checked at least twice a minute');
  const dir = tmp('self-product');
  const home = tmp('self-process-home');
  for (const d of [dir, home]) outside(d);
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const copy = path.join(dir, 'rational-trains');
  fs.writeFileSync(path.join(home, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, DISPATCH_CRONTAB: path.join(home, 'crontab') };
  const start = (/** @type {NodeJS.ProcessEnv} */ e) => {
    const child = spawn(process.execPath, [path.join(copy, 'train', 'ops', 'hub.mjs'), '--port', '0'], { env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = { text: '' };
    child.stdout.on('data', (d) => (out.text += d));
    child.stderr.on('data', (d) => (out.text += d));
    return { child, out };
  };
  const managed = start({ ...env, RT_HUB_SUPERVISED: '1' });
  const byHand = start(env);
  try {
    for (const h of [managed, byHand]) await until(() => /Factory Center hub on http:\/\/127\.0\.0\.1:\d+\//.test(h.out.text), `the hub listens: ${h.out.text}`);
    const port = Number(/hub on http:\/\/127\.0\.0\.1:(\d+)\//.exec(byHand.out.text)?.[1]);
    fs.writeFileSync(path.join(copy, 'VERSION'), '99.0.0\n');
    const changed = Date.now();
    await until(() => gone(managed.child), `the supervised hub exits: ${managed.out.text}`, 60_000);
    assert.ok(Date.now() - changed < 60_000);
    assert.equal(managed.child.exitCode, NEW_CODE, managed.out.text);
    assert.match(managed.out.text, /restarting the hub: it runs \S+ \([0-9a-f]{16}\), its checkout is 99\.0\.0 \([0-9a-f]{16}\)/);
    assert.equal(gone(byHand.child), false, 'the hub started by hand still runs');
    assert.equal(JSON.parse(await get(port, '/hub.json')).supervised, false);
  } finally {
    for (const h of [managed, byHand]) if (!gone(h.child)) h.child.kill('SIGKILL');
    for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
  }
});

const HOLDER = `import http from 'node:http';
const s = http.createServer((req, res) => res.end(JSON.stringify(req.url === '/hub.json' ? { pid: process.pid, supervised: process.argv[3] === 'true' } : { deployments: [] })));
s.listen(Number(process.argv[2]), '127.0.0.1', () => console.log('up ' + s.address().port));
`;

// protects: [2011-e1dc38] a hub started by hand on the service's port, which never restarts on new code, keeping the service's hub in an exit-0 restart loop
test('[2011-e1dc38] a supervised hub takes its port from a hub started by hand; another supervised hub keeps it, and this one exits HELD, which its unit does not restart', { timeout: 60_000 }, async () => {
  const home = tmp('own-port-home');
  outside(home);
  const file = path.join(home, 'holder.mjs');
  fs.writeFileSync(file, HOLDER);
  const hold = async (/** @type {boolean} */ supervised) => {
    const child = spawn(process.execPath, [file, '0', String(supervised)], { stdio: ['ignore', 'pipe', 'inherit'] });
    const out = { text: '' };
    child.stdout.on('data', (d) => (out.text += d));
    await until(() => /up \d+/.test(out.text), 'the holder listens on a port of its own');
    const port = Number(/up (\d+)/.exec(out.text)?.[1]);
    assert.deepEqual(JSON.parse(await get(port, '/hub.json')), { pid: child.pid, supervised }, 'the holder answers as a hub before the supervised one starts');
    return { child, port };
  };
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked: [], supervised: true });
  const { child: byHand, port } = await hold(false);
  const other = { child: /** @type {import('node:child_process').ChildProcess | null} */ (null) };
  try {
    const served = await serveOwn(hub, port);
    assert.ok('server' in served, JSON.stringify(served));
    await until(() => gone(byHand), 'the hub started by hand stopped');
    assert.equal(JSON.parse(await get(port, '/hub.json')).supervised, true);
    await new Promise((resolve) => served.server.close(resolve));

    const held = await hold(true);
    other.child = held.child;
    const r = await serveOwn(hub, held.port);
    assert.deepEqual(['code' in r && r.code, gone(other.child)], [HELD, false], JSON.stringify(r));
    assert.match(fs.readFileSync(path.join(ROOT, 'train', 'systemd', 'rt-factory-center.service'), 'utf8'), new RegExp(`^RestartPreventExitStatus=${HELD}$`, 'm'));
  } finally {
    for (const c of [byHand, other.child]) if (c && !gone(c)) c.kill('SIGKILL');
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('#1862 the handover reads a hub\'s --product checkouts from its arguments, a relative one from its folder', () => {
  assert.deepEqual(productsOf(['node', '/x/train/ops/hub.mjs', '--product', '.', '--port', '0', '--product', '/abs/b'], '/work/a'), ['/work/a', '/abs/b']);
  assert.deepEqual(productsOf(['/usr/bin/node', 'hub.mjs'], null), []);
  assert.throws(() => productsOf(['node', 'hub.mjs', '--product', 'rel'], null), /its folder is not readable/);
});

test('[1862-355d7d] the one handover: an old hub running before the update is stopped, and the new hub takes its address with its --product checkouts', { timeout: 120_000 }, async () => {
  const home = tmp('handover-home');
  const work = tmp('handover-work');
  for (const d of [home, work]) outside(d);
  for (const d of ['a', 'b', 'bin']) fs.mkdirSync(path.join(work, d));
  fs.writeFileSync(path.join(work, 'bin', 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, DISPATCH_CRONTAB: path.join(work, 'bin', 'crontab'), DISPATCH_TMUX: path.join(work, 'bin', 'no-tmux') };
  const oldHub = path.join(work, 'old-hub.mjs');
  fs.writeFileSync(oldHub, `import http from 'node:http';
import { addressFile, removeAddress, writeAddress } from ${JSON.stringify(HUB_ADDRESS)};
const s = http.createServer((req, res) => res.end(JSON.stringify(req.url === '/hub.json' ? { pid: process.pid } : { deployments: [] })));
s.listen(0, '127.0.0.1', () => writeAddress(addressFile(), { port: s.address().port, pid: process.pid }));
process.on('SIGTERM', () => { removeAddress(addressFile(), process.pid); process.exit(0); });
`);
  const old = spawn(process.execPath, [oldHub, '--product', 'a', '--port', '0', '--product', path.join(work, 'b')], { cwd: work, env, stdio: 'ignore' });
  /** @type {number | null} */
  let next = null;
  try {
    await until(() => fs.existsSync(addressFile(home)), 'the old hub writes its address');
    const was = /** @type {NonNullable<Awaited<ReturnType<typeof hubAddress>>>} */ (await hubAddress({ home }));
    assert.equal(was.pid, old.pid);

    const r = await handOver({ home, env, waitMs: 30_000 });
    assert.deepEqual(r, { started: true, url: was.url, products: [path.join(work, 'a'), path.join(work, 'b')], why: null }, JSON.stringify(r));
    await until(() => gone(old), 'the old hub stopped');
    const newHub = async () => {
      const at = await hubAddress({ home });
      return at && at.pid !== old.pid ? at : null;
    };
    const answered = await pollUntil(newHub, { timeoutMs: 30_000, everyMs: 100 });
    const now = answered.value;
    next = now?.pid ?? null;
    assert.deepEqual([now?.port, answered.timedOut], [was.port, false], 'the new hub answers on the old address');
    const rows = JSON.parse(await get(was.port, '/deployments.json')).deployments;
    assert.deepEqual(rows.map((/** @type {any} */ row) => row.checkout).sort(), [path.join(work, 'a'), path.join(work, 'b')], 'with the old --product checkouts');
    assert.deepEqual(await handOver({ home: path.join(work, 'no-home'), env }), { started: false, url: null, products: [], why: 'no hub answers at the address file: start one with --start, nothing to hand over' });
  } finally {
    if (!gone(old)) old.kill('SIGKILL');
    if (next) process.kill(next, 'SIGTERM');
    if (next) await until(() => !fs.existsSync(addressFile(home)), 'the new hub stops');
    for (const d of [home, work]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('[1862-e5d681] the Factory Center reports the code it loaded, which a copy updated under it no longer matches', { timeout: 60_000 }, async () => {
  const dir = tmp('product');
  const home = tmp('server-home');
  for (const d of [dir, home]) outside(d);
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const copy = path.join(dir, 'rational-trains');
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` };
  const child = spawn(process.execPath, [path.join(copy, 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  try {
    await until(() => /Factory Center on http:\/\/127\.0\.0\.1:\d+\//.test(out), `the server's address: ${out}`);
    const port = Number(/Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//.exec(out)?.[1]);
    const loaded = JSON.parse(await get(port, '/code.json'));
    assert.deepEqual({ ...loaded, busy: typeof loaded.busy }, { ...codeOf(copy), busy: 'boolean', broken: null, copy: codeOf(copy) }, 'no import has failed: not broken (#2092)');
    fs.writeFileSync(path.join(copy, 'VERSION'), '99.0.0\n');
    const now = JSON.parse(await get(port, '/code.json'));
    assert.deepEqual([now.version, now.copy.version], [loaded.version, '99.0.0'], 'the running server keeps what it loaded, and says its copy beside it (#1865)');
  } finally {
    child.kill();
    await until(() => gone(child), 'the server stops');
    for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
  }
});
