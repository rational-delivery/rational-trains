// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

import { settingsHash, stateFolder } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { allViews, redOf } from '../../train/ops/core/model.mjs';
import { countsOf, hubOf, productOf, restartStale, serve } from '../../train/ops/hub.mjs';
import { mcpClient, SETTINGS_MOVED_HERE } from '../../train/ops/node/mcp-client.mjs';
import { SETTINGS_MOVED } from '../../train/status/mcp-server.mjs';

const ROOT = systemRoot();
const NOW = Date.parse('2026-12-05T16:40:00.000Z');
const tmp = (/** @type {string} */ name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `hub-red-2093-${name}-`)));
const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
const noSchedule = () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null });
const gone = (/** @type {import('node:child_process').ChildProcess} */ p) => p.exitCode !== null || p.signalCode !== null;

/** @param {() => boolean | Promise<boolean>} done @param {string} what */
async function until(done, what, ms = 30_000) {
  for (const end = Date.now() + ms; !(await done()); await new Promise((r) => setTimeout(r, 100))) if (Date.now() > end) throw new Error(`not in ${ms / 1000} s: ${what}`);
}

/** @param {number} port @param {string} pathname @returns {Promise<string>} */
const get = (port, pathname) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve(body));
  }).on('error', reject);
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

/** A stand-in Factory Center in the checkout's rational-trains/, for the hub to start and restart. @param {string} checkout @param {string} id @param {string} [version] */
function standIn(checkout, id, version = '0.1.0') {
  const system = path.join(checkout, 'rational-trains');
  fs.mkdirSync(path.join(system, 'train', 'ops'), { recursive: true });
  fs.mkdirSync(path.join(system, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(system, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(system, 'train', 'ops', 'server.mjs'), STAND_IN);
  fs.writeFileSync(path.join(system, 'train', 'ops', 'index.html'), "<title>Factory Center</title><script>fetch('view.json')</script>");
  fs.writeFileSync(path.join(system, 'lib', 'files.mjs'), `console.log(${JSON.stringify(id)});\n`);
}

/** @param {import('node:test').TestContext} t @param {string} product */
function statusServer(t, product) {
  const child = spawn(process.execPath, [path.join(product, 'train', 'status', 'mcp-server.mjs'), '--product', product], { env: { ...process.env, RT_GCP_PROJECT: 'none' }, cwd: product, stdio: ['pipe', 'pipe', 'ignore'] });
  /** @type {Map<number, (reply: any) => void>} */
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
  });
  let id = 0;
  t.after(() => (child.exitCode === null ? new Promise((done) => { child.once('close', done); child.stdin.end(); }) : undefined));
  return (/** @type {string} */ name) =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, (reply) => resolve(String(reply.result?.content?.[0]?.text ?? reply.error?.message)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })}\n`);
    });
}

// protects: [2093-68e113] [2093-1b2fea] the status MCP refusing journal tools for good after a rewrite of the same bytes (dispatch.sh --install, JN5), and the hub and the MCP disagreeing on what a change is
test('[2093-68e113] one settings file: a rewrite of the same bytes is no change to the status MCP nor to the hub, new bytes are a change to both', { timeout: 180_000 }, async (t) => {
  const product = tmp('shared');
  const home = tmp('shared-home');
  fs.mkdirSync(path.join(product, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(product, part), { recursive: true });
  standIn(product, 'shared-2093', '0.8.1');
  const env = path.join(product, 'rational-trains.env');
  fs.writeFileSync(env, '# written by setup\n');
  const ask = statusServer(t, product);
  const hub = hubOf({ home, env: {}, run: noSchedule, asked: [await productOf(product)] });
  const served = await serve(hub, 0);
  assert.ok('server' in served, JSON.stringify(served));
  try {
    await get(served.port, '/d/shared-2093/who');
    assert.notEqual(await ask('size_effect'), SETTINGS_MOVED, 'the first journal call reads the settings as they are');
    assert.deepEqual(await restartStale(hub), []);

    const before = settingsHash(product);
    fs.writeFileSync(env, '# written by setup\n');
    fs.utimesSync(env, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
    assert.equal(settingsHash(product), before, 'the same bytes, a later time');
    assert.deepEqual([await ask('size_effect') === SETTINGS_MOVED, (await restartStale(hub)).length], [false, 0], 'no change to either');

    fs.writeFileSync(env, '# written by setup\nRT_TODO_LIST=none\n');
    const said = await restartStale(hub);
    assert.deepEqual([await ask('size_effect') === SETTINGS_MOVED, said.length], [false, 1], 'a change to both: the hub restarts its server, and the status MCP reads the settings again (#2212)');
    assert.equal(said[0], `shared-2093: restarting its Factory Center: its settings changed (${env})`);
  } finally {
    for (const { proc } of hub.kids.values()) proc.kill('SIGKILL');
    await new Promise((r) => served.server.close(() => r(null)));
    for (const d of [product, home]) fs.rmSync(d, { recursive: true, force: true });
  }
});

const STATUS_STAND_IN = `import fs from 'node:fs';
import readline from 'node:readline';
const conf = JSON.parse(fs.readFileSync('conf.json', 'utf8'));
const spawns = fs.existsSync('spawns') ? fs.readFileSync('spawns', 'utf8').split('\\n').filter(Boolean) : [];
const before = spawns.at(-1);
if (before) try { process.kill(Number(before), 0); fs.appendFileSync('overlaps', before + '\\n'); } catch {}
fs.appendFileSync('spawns', process.pid + '\\n');
const gen = spawns.length + 1;
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
process.on('SIGTERM', () => setTimeout(() => process.exit(0), conf.exitMs));
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return reply(m.id, { serverInfo: { name: 'stand-in', version: String(gen) } });
  const answer = () => reply(m.id, conf.refuse.includes(gen) ? { isError: true, content: [{ type: 'text', text: conf.moved }] } : { structuredContent: { gen, findings: [] } });
  if (m.params.name === 'slow') setTimeout(answer, conf.slowMs); else answer();
});
`;

/** @param {{ refuse: number[] }} o */
function standInStatus({ refuse }) {
  const dir = tmp('mcp');
  fs.writeFileSync(path.join(dir, 'server.mjs'), STATUS_STAND_IN);
  fs.writeFileSync(path.join(dir, 'conf.json'), JSON.stringify({ refuse, moved: SETTINGS_MOVED, exitMs: 400, slowMs: 150 }));
  const lines = /** @type {string[]} */ ([]);
  const client = mcpClient({ product: dir, server: path.join(dir, 'server.mjs'), log: (l) => lines.push(l), timeoutMs: 10_000 });
  const spawns = () => fs.readFileSync(path.join(dir, 'spawns'), 'utf8').split('\n').filter(Boolean).length;
  return { dir, client, lines, spawns, overlaps: () => fs.existsSync(path.join(dir, 'overlaps')) };
}

// protects: [2093-930acb] the Factory Center's own MCP refusing for the life of the server after the settings moved, two replacements for one refusal, or a replacement started beside a child still ending
test('[2093-930acb] on SETTINGS_MOVED the server restarts its MCP once, after the old child has exited, and asks each refused call again once; a late refusal from the old child never ends its replacement', { timeout: 60_000 }, async () => {
  const one = standInStatus({ refuse: [1] });
  try {
    const answers = await Promise.all([one.client.call('health'), one.client.call('slow'), one.client.call('board')]);
    assert.deepEqual(answers.map((a) => [a.ok, a.data?.gen]), [[true, 2], [true, 2], [true, 2]], JSON.stringify(answers));
    assert.equal(one.spawns(), 2, 'one replacement for every refusal of the first child, its late one included');
    assert.equal(one.overlaps(), false, 'the replacement started only after the first child had exited (it took 400 ms)');
    assert.equal(one.lines.filter((l) => l.startsWith('mcp server restarted:')).length, 1, one.lines.join('\n'));
    assert.deepEqual([(await one.client.call('health')).data.gen, one.spawns()], [2, 2], 'the next health read succeeds on the same child');
  } finally {
    one.client.stop();
    fs.rmSync(one.dir, { recursive: true, force: true });
  }
  const twice = standInStatus({ refuse: [1, 2] });
  try {
    const answer = await twice.client.call('health');
    assert.deepEqual([answer.ok, answer.error, twice.spawns()], [false, SETTINGS_MOVED_HERE, 2], 'a second refusal stays the answer, worded for the server');
  } finally {
    twice.client.stop();
    fs.rmSync(twice.dir, { recursive: true, force: true });
  }
});

// protects: [2093-bc7bf9] [2093-21f79a] a refusal kept in ops-center.json from an MCP since replaced reading `? red` on the list for good, its reason hidden
test('[2093-bc7bf9] a health failure older than 30 minutes reads on the hub as old, with its time and reason, beside the `?` on the list', { timeout: 60_000 }, async () => {
  const failed = (/** @type {string} */ at) => ({ calls: { health: { ok: false, error: SETTINGS_MOVED } }, health_at: at });
  const snapshot = { at: new Date(NOW).toISOString(), status: { trains: [] } };
  const old = countsOf({ snapshot, record: failed(ago(40)) }, NOW);
  assert.deepEqual([old.red, old.red_why], [null, `health could not be read at ${ago(40)} (${SETTINGS_MOVED}): open the project to read it again`]);
  const fresh = countsOf({ snapshot, record: failed(ago(5)) }, NOW);
  assert.deepEqual([fresh.red, fresh.red_why], [null, `health could not be read at ${ago(5)} (${SETTINGS_MOVED})`], 'a fresh failure keeps its reason with its time');

  const home = tmp('list-home');
  const checkout = tmp('list-checkout');
  standIn(checkout, 'list-2093');
  const folder = stateFolder(home, 'list-2093');
  fs.mkdirSync(folder, { recursive: true });
  const at = new Date(Date.now() - 40 * 60_000).toISOString();
  fs.writeFileSync(path.join(folder, 'ops-center.json'), JSON.stringify(failed(at)));
  const hub = hubOf({ home, env: {}, run: noSchedule, asked: [await productOf(checkout)] });
  const served = await serve(hub, 0);
  assert.ok('server' in served, JSON.stringify(served));
  try {
    const [row] = JSON.parse(await get(served.port, '/deployments.json')).deployments;
    assert.deepEqual([row.id, row.red, row.red_why, row.running, row.running_why], ['list-2093', null, `health could not be read at ${at} (${SETTINGS_MOVED}): open the project to read it again`, null, 'no snapshot']);
    const page = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'hub.html'), 'utf8');
    const lines = ['esc', 'count', 'rowOf'].map((name) => page.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0] ?? assert.fail(`hub.html's ${name}`));
    const drawn = new Function(`${lines.join('\n')} return rowOf;`)()(row);
    assert.ok(drawn.includes(`? red</span><span class="why">health could not be read at ${at} (`) && drawn.includes('? running</span><span class="why">no snapshot</span>'), drawn);
  } finally {
    await new Promise((r) => served.server.close(() => r(null)));
    for (const d of [home, checkout]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: [2093-c4f0e0] a project's row on the list and its own page's health strip saying different things about the same record
test("[2093-c4f0e0] the hub's red count and the page's health strip come from redOf and agree for the same record", () => {
  const ok = (/** @type {string[]} */ severities) => ({ ok: true, data: { findings: severities.map((severity, i) => ({ id: `f${i}`, signal: 'version', severity, what: 'x' })), checked: [] } });
  const records = {
    'fresh, two red': { calls: { health: ok(['red', 'amber', 'red']) }, health_at: new Date(Date.now() - 60_000).toISOString() },
    'old, one red': { calls: { health: ok(['red']) }, health_at: new Date(Date.now() - 31 * 60_000).toISOString() },
    'fresh failure': { calls: { health: { ok: false, error: 'the journal is down' } }, health_at: new Date(Date.now() - 60_000).toISOString() },
    'old failure': { calls: { health: { ok: false, error: SETTINGS_MOVED } }, health_at: new Date(Date.now() - 45 * 60_000).toISOString() },
    pending: { calls: { health: { ok: false, pending: true } }, health_at: null },
  };
  for (const [what, record] of Object.entries(records)) {
    const hub = countsOf({ snapshot: null, record });
    const page = allViews(record);
    assert.deepEqual([hub.red, hub.red_why], [page.red.red, page.red.why], what);
    assert.deepEqual(page.red, redOf(record), what);
    if (page.red.red != null) assert.equal(page.health.findings.length, page.red.red, `${what}: the strip shows the findings the hub counts`);
  }
  assert.deepEqual([allViews(records['old, one red']).red.old, allViews(records['fresh, two red']).red.old], [true, false]);
  const html = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'index.html'), 'utf8');
  assert.match(html, /const read = `read \$\{hm\(V\.red\?\.at \?\? H\?\.read_at\)\}\$\{V\.red\?\.old \? ', older than 30 minutes' : ''\}`;/, 'the strip says when it was read, and past 30 minutes that it is old, from redOf');
  assert.match(html, /\[d\.running == null && d\.running_why, d\.red == null && d\.red_why\]\.filter\(Boolean\)\.map\(\(w\) => `<span class="pwhy">/, 'the picker shows why under its row');
});

// protects: [2093-c460c9] a Factory Center on its own keeping the to-do place it read at its start after rational-trains.env changed, until restarted by hand, or writing a new deployment's answers into the old one's record
test('[2093-c460c9] a standalone Factory Center reads its to-do place again when rational-trains.env changes, with no restart', { timeout: 120_000 }, async () => {
  const dir = tmp('standalone');
  const home = tmp('standalone-home');
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const place = (/** @type {string} */ name) => `git ${path.join(dir, name)} rt/todo TODO.md`;
  const settings = path.join(dir, 'rational-trains.env');
  fs.writeFileSync(settings, `RT_TODO_LIST="${place('first')}"\n`);
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` };
  delete env.RT_TODO_LIST;
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const destination = async (/** @type {number} */ port) => JSON.parse(await get(port, '/view.json')).views?.todo?.destination ?? null;
  try {
    await until(() => /Factory Center on http:\/\/127\.0\.0\.1:\d+\//.test(out), `the server's address: ${out}`);
    const port = Number(/Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//.exec(out)?.[1]);
    await until(async () => (await destination(port).catch(() => null)) === place('first'), `the first place on the To-do tab: ${out}`, 60_000);
    fs.writeFileSync(settings, `RT_TODO_LIST="${place('second')}"\n`);
    await until(async () => (await destination(port)) === place('second'), `the second place on the To-do tab: ${out}`, 30_000);
    assert.match(out, /its settings changed \(.*rational-trains\.env\): the status MCP restarts, the to-do place and the direction are read again/);

    const record = (/** @type {string | null} */ deployment) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(stateFolder(home, deployment), 'ops-center.json'), 'utf8'));
      } catch {
        return null;
      }
    };
    fs.writeFileSync(settings, `RT_DEPLOYMENT=beta-2093\nRT_TODO_LIST="${place('third')}"\n`);
    await until(() => record('beta-2093')?.todo?.destination === place('third'), `the new deployment's record: ${out}`, 60_000);
    assert.equal(record(null)?.todo?.destination, place('second'), "the first deployment's record keeps its own to-do place, never the new deployment's (C1)");
  } finally {
    child.kill();
    await until(() => gone(child), 'the server stops');
    for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
  }
});
