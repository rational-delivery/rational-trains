// protects: the Components line saying ✓ while a component runs another copy, a component this installation lacks counted against it, or the restart reaching another project's server (#1865)
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { COPY_FILE, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { pluginOfPointers } from './fixtures/plugin-of-pointers.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { trainPane, linksView } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { components, liveReadings, serverGap, STAYS_MS, stripOf, withLive } from '../../train/ops/core/components.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { hubOf, productOf, serve } from '../../train/ops/hub.mjs';
import { WATCHDOG_FILES, watchdogPlaces } from '../../train/machine.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { build, gather } from '../../train/snapshot.mjs';
import { FACTORY_CLIENT, forgetSession, openSessions, recordSession, sessionsFolder, startOf } from '../../train/status/mcp-sessions.mjs';
import { main, MODERN, VERSION_KEY } from '../../train/status/mcp-server.mjs';
import { viewLines } from '../../train/watch/train-follow.mjs';
import { formatLine, pluginReadings, readComponents, readVersions } from '../../train/watch/rt-version.mjs';

const ROOT = systemRoot();
const PAGE = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
const tmp = (/** @type {string} */ name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `components-1865-${name}-`)));
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
/** @param {string} name @param {string | null} version @param {Partial<import('../../train/ops/core/components.mjs').Reading>} [more] */
const R = (name, version, more = {}) => ({ name, label: `the ${name}`, version, applies: true, ...more });
const ALL = ['copy', 'checkout', 'dispatcher', 'server', 'hub', 'watchdog'].map((n) => R(n, '0.7.46'));

test('[1865-355b66] ✓ all on the copy when every component runs it, ⚠ N behind otherwise, one line per component and its version', () => {
  const ok = components(ALL);
  assert.equal(ok.mark, '✓ all on 0.7.46');
  assert.deepEqual(ok.lines, ALL.map((r) => `✓ ${r.label}: 0.7.46`));
  const two = components(withLive(ALL, [R('server', '0.7.45'), R('hub', '0.7.44')]));
  assert.equal(two.mark, '⚠ 2 behind');
  assert.deepEqual(two.lines, ['✓ the copy: 0.7.46', '✓ the checkout: 0.7.46', '✓ the dispatcher: 0.7.46', '⚠ the server: 0.7.45', '⚠ the hub: 0.7.44', '✓ the watchdog: 0.7.46'], 'a live reading takes its place in the list');
  assert.equal(components([R('copy', null), R('hub', '0.7.46')]).mark, '⚠ the copy on main not read');
  assert.deepEqual(liveReadings({ version: '0.7.45', code: 'a' }, { pid: 1, version: '0.7.46' }, true).map((r) => [r.name, r.version, r.applies]), [['server', '0.7.45', true], ['hub', '0.7.46', true]]);
  assert.deepEqual(liveReadings({ version: '0.7.46' }, null, false).map((r) => [r.name, r.applies, r.why ?? null]), [['server', true, null], ['hub', false, 'this page is served by its own server']]);
  assert.match(PAGE, /import \{ components, liveReadings, serverGap, stripOf, withLive \} from '\.\/core\/components\.mjs';/);
  assert.match(PAGE, /const C = vv\?\.components \? components\(withLive\(vv\.components, liveReadings\(LIVE\.served, LIVE\.hub, PID != null\)\)\) : null;/, "the header judges the snapshot's components with what its server and the hub say now");
  assert.match(PAGE, /<span class="comp \$\{C\.behind \|\| C\.reference == null \? 'warn' : 'ok'\}">\$\{esc\(C\.mark\)\}<\/span>/);
  assert.match(PAGE, /const about = C \? C\.lines\.join\('\\n'\) : vv\?\.line \?\? '';\n\s+\$\('#meta'\)\.innerHTML = `<div class="prodline" title="\$\{esc\(about\)\}/, 'one line per component on hover');
});

test('[1865-d7657b] a component this installation lacks is not counted; an applicable one whose read fails is ⚠; the plugin comes from the host adapter', async () => {
  const lacking = components([R('copy', '0.7.46'), R('dispatcher', null, { applies: false, why: 'no dispatcher installed' }), R('plugin', null, { applies: false, why: 'no Claude Code on this machine' })]);
  assert.deepEqual([lacking.mark, lacking.lines[1]], ['✓ all on 0.7.46', '– the dispatcher: not applicable (no dispatcher installed)']);
  const failed = components([R('copy', '0.7.46'), R('plugin', null, { why: 'its manifest is missing' })]);
  assert.deepEqual([failed.mark, failed.lines[1]], ['⚠ 1 behind', '⚠ the plugin: not read (its manifest is missing)'], 'never ✓');

  const product = tmp('product');
  const home = tmp('home');
  try {
    fs.writeFileSync(path.join(product, COPY_FILE), 'x\n');
    fs.mkdirSync(path.join(product, SYSTEM_FOLDER));
    fs.writeFileSync(path.join(product, SYSTEM_FOLDER, 'VERSION'), '0.7.46\n');
    const env = { HOME: home };
    const key = catalog().key;
    const off = await pluginReadings({ root: product, env, list: () => assert.fail('no listing where nothing enables the plugin') });
    assert.deepEqual(off.map((r) => [r.applies, r.why]), [[false, `no settings scope enables ${key} for this product`]]);
    assert.equal((await pluginReadings({ root: ROOT, env, list: () => assert.fail('the system never loads its own plugin') }))[0].applies, false);
    fs.mkdirSync(path.join(product, '.claude'));
    fs.writeFileSync(path.join(product, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [key]: true } }));
    const absent = await pluginReadings({ root: product, env, list: () => ({ status: null, stdout: '', error: 'spawnSync claude ENOENT' }) });
    assert.deepEqual(absent, [{ name: 'plugin', label: 'the plugin', version: null, applies: false, why: 'no Claude Code on this machine' }], 'a host this machine lacks is not applicable, not unreadable');
    const installed = path.join(home, 'plugin');
    const listing = JSON.stringify([{ id: key, scope: 'project', enabled: true, projectPath: product, installPath: installed }]);
    const failing = await pluginReadings({ root: product, env, list: () => ({ status: 0, stdout: listing }) });
    assert.deepEqual([failing[0].applies, failing[0].version], [true, null], 'installed, its version not read: ⚠');
    assert.match(String(failing[0].why), /the plugin's version is not read/);
    fs.mkdirSync(path.join(installed, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(installed, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '0.7.45' }));
    const found = await pluginReadings({ root: product, env, list: () => ({ status: 0, stdout: listing }) });
    assert.deepEqual(found, [{ name: 'plugin', label: 'the plugin', version: '0.7.45', applies: true, why: null }]);
    pluginOfPointers(installed, '0.9.0');
    const pointers = await pluginReadings({ root: product, env, list: () => ({ status: 0, stdout: listing }) });
    assert.deepEqual(pointers, [{ name: 'plugin', label: 'the plugin', version: null, applies: false, why: '0.9.0 holds pointers, which serve every release' }], '#2867: another release is no lag');
    for (const r of [...found, ...ALL]) assert.deepEqual(Object.keys(r).filter((k) => !['name', 'label', 'version', 'applies', 'why', 'differs'].includes(k)), [], 'the shared fields name no host');
  } finally {
    for (const d of [product, home]) fs.rmSync(d, { recursive: true, force: true });
  }
});

/** A product on its release 9.9.9 holding the system at 0.7.46, cloned for its primary checkout and its dispatcher. */
function product() {
  const base = tmp('world');
  const origin = path.join(base, 'origin.git');
  const seed = path.join(base, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'VERSION'), '9.9.9\n');
  fs.mkdirSync(path.join(seed, SYSTEM_FOLDER, 'train'), { recursive: true });
  fs.writeFileSync(path.join(seed, SYSTEM_FOLDER, 'VERSION'), '0.7.46\n');
  for (const f of WATCHDOG_FILES) fs.writeFileSync(path.join(seed, SYSTEM_FOLDER, 'train', f.name), `${f.name} of 0.7.46\n`);
  git(seed, 'add', '-A');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'seed');
  git(seed, 'push', '-q', origin, 'main');
  const primary = path.join(base, 'primary');
  const dispatcher = path.join(base, 'dispatcher');
  for (const d of [primary, dispatcher]) execFileSync('git', ['clone', '-q', origin, d]);
  return { base, primary, dispatcher, system: { root: primary, prefix: `${SYSTEM_FOLDER}/` } };
}

test("[1865-90d7f7] each component is judged by its system folder's VERSION: a product on another release is not behind", { timeout: 60_000 }, async () => {
  const w = product();
  const home = tmp('watch-home');
  const dir = tmp('state');
  try {
    const v = readVersions({ root: w.primary, system: w.system, versionFile: 'VERSION', crontabText: '', deployment: null, reading: null });
    assert.deepEqual([v.rt, v.main?.version], ['0.7.46', '9.9.9'], "the product's release beside the system's");
    const read = () => readComponents({ rt: v.rt, system: w.system, wt: w.dispatcher, dir, home, deployment: null, hub: async () => null });
    const first = components(await read());
    assert.equal(first.mark, '✓ all on 0.7.46', first.lines.join('\n'));
    assert.deepEqual(first.list.filter((c) => c.state === 'n/a').map((c) => c.name), ['server', 'hub', 'watchdog', 'mcp'], 'no hub, no watchdog, no session: nothing to count');

    const wd = watchdogPlaces({ home, deployment: null }).dir;
    fs.mkdirSync(wd, { recursive: true });
    for (const f of WATCHDOG_FILES) fs.writeFileSync(path.join(wd, f.name), `${f.name} of 0.7.46\n`);
    const sessions = sessionsFolder(home);
    recordSession(sessions, { pid: process.pid, version: '0.7.45', client: 'claude-code', state: dir });
    recordSession(sessions, { pid: process.ppid, version: '0.7.40', client: FACTORY_CLIENT, state: dir });
    recordSession(sessions, { pid: 2 ** 22 + 1234, version: '0.7.30', client: 'claude-code', state: dir });
    recordSession(sessions, { pid: 1, version: '0.7.20', client: 'claude-code', state: path.join(home, 'another-deployment') });
    fs.writeFileSync(path.join(w.dispatcher, SYSTEM_FOLDER, 'VERSION'), '0.7.45\n');
    const second = components(await read());
    assert.equal(second.mark, '⚠ 2 behind', second.lines.join('\n'));
    assert.deepEqual(second.lines.filter((l) => l.startsWith('⚠')), ["⚠ the dispatcher's worktree: 0.7.45", '⚠ the status MCP of 1 open session: 0.7.45'], "the Factory Center's own client and a gone process are no session");
    assert.ok(second.lines.includes('✓ the watchdog: 0.7.46'));
    fs.appendFileSync(path.join(wd, WATCHDOG_FILES[1].name), 'edited\n');
    forgetSession(sessions, process.pid);
    assert.deepEqual(components(await read()).lines.filter((l) => l.startsWith('⚠')), ["⚠ the dispatcher's worktree: 0.7.45", '⚠ the watchdog: its files differ from the copy on main']);
    assert.deepEqual(fs.readdirSync(sessions).sort(), [`${process.ppid}.json`, '1.json'].sort(), "a gone process's record is removed once read");
    fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, start: 'another process', version: '0.7.10', client: null, state: dir }));
    assert.deepEqual(openSessions(sessions, dir), [], 'a pid another process holds now is no session');
    assert.ok(!fs.existsSync(path.join(sessions, `${process.pid}.json`)), 'and its record goes');
    assert.ok(!fs.readdirSync(dir).length, 'nothing written into the state folder');
  } finally {
    for (const d of [w.base, home, dir]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('[1865-a8947e] tw and the pane show the mark the page header computes, from the same function', async () => {
  const versions = { rt: '0.7.46', main: { version: '0.7.46', sha: 'd3c67d7e' }, dispatcher: { installed: true, version: '0.7.46', behind: 0, sha: 'd3c67d7e', movedAt: null, endedAt: null, minutes: null }, train: null };
  const readings = withLive(ALL, [R('hub', '0.7.45')]);
  const dir = tmp('snap');
  try {
    const { rows, state } = await gather({ by: 'reader', dir, queryImpl: async () => { throw new Error('down'); }, now: () => new Date('2026-12-01T12:00:00.000Z'), versionsImpl: () => versions, componentsImpl: async () => readings, closeoutImpl: () => null, cfg: () => ({ repo: 'example-owner/example-repo', deployment: null }), inboxImpl: async () => [], labelImpl: () => null, machineImpl: async () => null });
    const snap = build(rows, state);
    assert.deepEqual(validateSnapshot(snap), []);
    const mark = components(snap.status.deployment.versions.components).mark;
    assert.equal(mark, '⚠ 1 behind');
    assert.equal(formatLine({ ...versions, components: readings }, false, { waits: null }), `RT 0.7.46 · ${mark} · main 0.7.46 @d3c67d7e · dispatcher 0.7.46 ✓ · no train running`);
    assert.ok(viewLines(snap, path.join(dir, 'snapshot.json'), null).includes(`VERSIONS\t${snap.versions.line}`), 'tw prints the line');
    assert.ok(snap.versions.line.includes(mark));
    const raw = { fetched_at: snap.at, calls: { status: { ok: true, data: { status: snap.status, snapshot: { at: snap.at } } } } };
    const views = allViews(raw);
    assert.equal(components(views.line.meta.versions.components).mark, mark, "the page header's mark");
    const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
    const pane = JSON.stringify(trainPane({ plugin: { root: '/p' } }, E, { views, cols: 100, now: Date.parse(snap.at), error: null, hub: hubView(), links: linksView() }));
    assert.ok(pane.includes(JSON.stringify(snap.versions.line)), "the pane's foot");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[1865-52adb7] the strip comes once per pair of versions: after the hub had its minute, never again once shown, dismissed or reloaded', () => {
  const gap = serverGap({ version: '0.7.45', code: 'aaaaaaaaaaaaaaaa', copy: { version: '0.7.46', code: 'bbbbbbbbbbbbbbbb' } });
  assert.deepEqual(gap, { running: '0.7.45', copy: '0.7.46', version: '0.7.46' });
  assert.equal(serverGap({ version: '0.7.46', code: 'b', copy: { version: '0.7.46', code: 'b' } }), null);
  assert.deepEqual(serverGap({ version: '0.7.46', code: 'aaaaaaaaaaaa', copy: { version: '0.7.46', code: 'bbbbbbbbbbbb' } }), { running: '0.7.46 (aaaaaaaa)', copy: '0.7.46 (bbbbbbbb)', version: '0.7.46' }, 'the same version with other code');
  const seen = new Set();
  const at = (/** @type {number} */ now) => stripOf({ gap, since: 0, now, hub: true, list: [], reference: '0.7.46', seen: (k) => seen.has(k) });
  assert.equal(at(STAYS_MS - 1), null, "the hub's own restart first");
  const s = at(STAYS_MS);
  assert.ok(s);
  seen.add(s.key);
  assert.equal(at(STAYS_MS * 3), null, 'not again for the same pair');
  const next = stripOf({ gap: serverGap({ version: '0.7.46', code: 'b', copy: { version: '0.7.47', code: 'c' } }), since: 0, now: STAYS_MS, hub: true, list: [], reference: '0.7.47', seen: (k) => seen.has(k) });
  assert.equal(next?.button, 'Restart on 0.7.47', 'a new pair is a new strip');
  assert.match(PAGE, /seen: \(k\) => k !== LIVE\.strip\?\.key && seen\.has\(mine\(k\)\)/, 'the strip on screen stays until dismissed');
  assert.match(PAGE, /if \(s && s\.key !== LIVE\.strip\?\.key\) try \{ LS\?\.setItem\(STRIPS_KEY, JSON\.stringify\(\[\.\.\.seen, mine\(s\.key\)\]/, "kept in the browser, each project's own, so a reload does not show it again");
  assert.match(PAGE, /if \(e\.target\.closest\('#compClose'\)\) \{ LIVE\.strip = null;/);
});

test('[1865-f4e564] a session\'s status MCP behind gets what helps and no button', () => {
  const C = components([R('copy', '0.7.46'), R('mcp', '0.7.45', { label: 'the status MCP of 2 open sessions' })]);
  assert.deepEqual(stripOf({ gap: null, since: null, now: 0, hub: true, list: C.list, reference: C.reference, seen: () => false }), { key: 'mcp:0.7.45>0.7.46', text: 'The status MCP of 2 open sessions runs 0.7.45, the copy is 0.7.46: the upgrade screen says what each session behind needs, a reconnect that keeps the conversation.', button: null, upgrade: true });
  assert.equal(stripOf({ gap: null, since: null, now: 0, hub: true, list: C.list, reference: C.reference, seen: () => true }), null);
  const fixture = tmp('mcp');
  try {
    recordSession(fixture, { pid: process.pid, version: '0.7.45', client: null, state: '/state' });
    assert.deepEqual(openSessions(fixture, '/state'), [{ pid: process.pid, version: '0.7.45' }]);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('[1865-f4e564] a status server the copy runs records its version from its first request, a 2026-07-28 discovery too, and removes it when its session ends', { timeout: 60_000 }, async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const served = main({ argv: ['--product', ROOT], env: { ...process.env }, input, output, warn: () => {} });
  const answered = new Promise((resolve) => output.once('data', resolve));
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: { [VERSION_KEY]: MODERN[0] } } })}\n`);
  await answered;
  const file = path.join(sessionsFolder(os.homedir()), `${process.pid}.json`);
  const mine = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([mine.version, mine.client, mine.start], [fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(), null, startOf(process.pid)]);
  input.end();
  assert.equal(await served, 0);
  assert.ok(!fs.existsSync(file), 'removed when the session ends');
});

const fakeServer = `import http from 'node:http';
const s = http.createServer((req, res) => res.end(JSON.stringify({ pid: process.pid })));
s.listen(0, '127.0.0.1', () => console.log('12:00:00 Factory Center on http://127.0.0.1:' + s.address().port + '/'));
const hub = Number(process.argv[process.argv.indexOf('--hub') + 1]);
setInterval(() => { try { process.kill(hub, 0); } catch { process.exit(0); } }, 500);
`;

/** @param {number} port @param {string} at @param {string} [method] @returns {Promise<{ status: number, body: string }>} */
const ask = (port, at, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: at, method }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
  });
  req.on('error', reject);
  req.end();
});

test('[1865-8f0e53] Restart on the strip restarts that project\'s server alone, and the hub reports what it and each server run', { timeout: 60_000 }, async () => {
  const home = tmp('hub-home');
  const copies = tmp('copies');
  const dirs = ['one', 'two'].map((id) => {
    const dir = path.join(copies, id);
    fs.mkdirSync(path.join(dir, 'train', 'ops'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'VERSION'), '0.7.45\n');
    fs.writeFileSync(path.join(dir, 'train', 'ops', 'server.mjs'), fakeServer);
    fs.writeFileSync(path.join(dir, 'train', 'ops', 'index.html'), "<title>Factory Center</title><script>fetch('view.json')</script>");
    fs.writeFileSync(path.join(dir, 'lib', 'files.mjs'), `console.log(${JSON.stringify(id)});\n`);
    return dir;
  });
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked: await Promise.all(dirs.map((d) => productOf(d))) });
  /** @type {http.Server | null} */
  let listening = null;
  try {
    const served = await serve(hub, 0);
    assert.ok('server' in served, JSON.stringify(served));
    listening = served.server;
    const pidOf = async (/** @type {string} */ id) => JSON.parse((await ask(served.port, `/d/${id}/x`)).body).pid;
    const [one, two] = [await pidOf('one'), await pidOf('two')];
    const report = JSON.parse((await ask(served.port, '/hub.json')).body);
    assert.equal(report.version, fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim());
    assert.deepEqual(Object.fromEntries(Object.entries(report.servers).map(([id, c]) => [id, /** @type {any} */ (c).version])), { one: '0.7.45', two: '0.7.45' });
    const r = await ask(served.port, '/d/one/restart', 'POST');
    assert.deepEqual([r.status, JSON.parse(r.body)], [202, { restarted: true }]);
    assert.notEqual(await pidOf('one'), one, 'the next request starts that server again');
    assert.equal(await pidOf('two'), two, "another project's server runs on");
    assert.match(PAGE, /const p = await posted\(\(u, i\) => fetch\(u, i\), 'restart'\);/, 'the button asks the hub for its own project, its answer read (#2091)');
  } finally {
    for (const { proc } of hub.kids.values()) proc.kill('SIGKILL');
    if (listening) await new Promise((r) => /** @type {http.Server} */ (listening).close(() => r(null)));
    for (const d of [home, copies]) fs.rmSync(d, { recursive: true, force: true });
  }
});
