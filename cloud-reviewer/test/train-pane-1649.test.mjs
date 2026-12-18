import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerOf, FRESH_MS, PANE, releaseBox, TELEMETRY, TICK_MS } from '../../hooks/train-pane.mjs';
import { register } from '../../hooks/trains-status.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, '../../ci/test/fixtures/ops/raw.json'), 'utf8'));
const TABLE = Object.freeze(Object.fromEntries(['Box', 'Text', 'Markdown', 'Link', 'Code', 'Button'].map((type) => [type, (props) => ({ type, props })])));
const DESKTOP = { ...TABLE, Svg: (props) => ({ type: 'Svg', props }) };
const textsOf = (n) => (n == null || typeof n !== 'object' ? (n == null ? [] : [String(n)]) : Array.isArray(n) ? n.flatMap(textsOf) : [...(n.props?.text != null ? [n.props.text] : []), ...textsOf(n.props?.children)]);
const nodesOf = (n) => (n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodesOf) : [n, ...nodesOf(n.props?.children)]);
const tabsOf = (tree) => nodesOf(tree).filter((n) => /^tab-/.test(String(n.props?.key ?? '')));

/** The fixture deployment's status MCP as `$.mcp.call` answers: each tool's recorded answer, a per-train one by its train. */
function fixtureCall(name, args = {}) {
  const c = raw.calls[name];
  const r = c && args.train != null && !('ok' in c) ? c[args.train] : c;
  if (!r?.ok) return { isError: true, content: [{ type: 'text', text: r?.error ?? `no ${name} in the fixture` }] };
  return { isError: false, content: [{ type: 'text', text: JSON.stringify(r.data) }] };
}

/** `kept` is what `$.store` holds from the process before; `seen.now` is the fake clock and `seen.order` what was drawn or read first. */
function session({ panes = [{ id: PANE, isPlaced: true }], connected = true, hold = null, kept = {}, cwd = '/work/shop', release = null } = {}) {
  const hooks = new Map();
  register((event, ...rest) => hooks.set(`${event}${rest.length > 1 ? JSON.stringify(rest[0]) : ''}`, rest.at(-1)));
  const seen = { calls: [], every: [], opened: [], closed: [], invalidated: 0, commands: [], cancelled: 0, now: Date.parse(raw.fetched_at), order: [], store: new Map(Object.entries(kept)) };
  const $ = {
    plugin: { root: '/plugin' },
    process: { run: async (argv) => (seen.order.push(argv.includes('--band') ? 'band' : argv.includes('--arrivals') ? 'arrivals' : argv.includes('--events') ? 'events' : argv.some((a) => a.endsWith('release-check.mjs')) ? 'release' : 'line'), release && argv.some((a) => a.endsWith('release-check.mjs')) ? { exitCode: 0, stdout: JSON.stringify(release), stderr: '' } : { exitCode: 1, stdout: '', stderr: '' }) },
    fs: { exists: async () => false },
    session: { cwd: async () => cwd },
    store: { get: async (k) => seen.store.get(k), set: async (k, v) => void seen.store.set(k, v), delete: async (k) => void seen.store.delete(k) },
    command: { register: async (c) => void seen.commands.push(c.name) },
    clock: { now: async () => seen.now, every: (ms, fn) => (seen.every.push(ms), ms === TICK_MS && (seen.tick = fn), { cancel: () => void (seen.cancelled += 1) }) },
    mcp: {
      connect: async (key) => (connected ? { isConnected: true, server: `plugin:rational-trains:${key}` } : { isConnected: false, reason: 'failed', message: 'the trains server failed to start' }),
      call: async (server, name, args) => (seen.calls.push([server, name]), seen.order.push('mcp'), name === 'board' && hold ? hold.then(() => fixtureCall(name, args)) : fixtureCall(name, args)),
    },
    ui: { status: () => void seen.order.push('status'), log() {}, open: async (p) => (seen.opened.push(p.id), { isPlaced: true }), close: async (p) => void seen.closed.push(p.id), panes: async () => panes, invalidate: () => void (seen.invalidated += 1), resolve: () => TABLE },
  };
  const settle = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  };
  const render = (cols, id = PANE) => hooks.get(`ui.render${JSON.stringify({ component: 'Pane', requestId: id })}`)($, { surface: 'terminal', requestId: id, props: { bodyColumns: cols } });
  const run = (command = PANE, args = '') => hooks.get(`command.run${JSON.stringify({ command })}`)($, { command, args });
  return { hooks, seen, $, settle, render, run };
}

// protects: #1277 #1647 /trains-dispatcher opens the train pane on the fixture deployment: the running train, what waits (the other train's manual tail too), the queue, health
test('#1647 the train pane draws the fixture deployment', async () => {
  const s = session();
  await s.hooks.get('session.start')(s.$, { cwd: '/work/shop' }, async () => 'started');
  await s.settle();
  assert.deepEqual(s.seen.commands, [PANE]);
  assert.deepEqual(s.seen.calls, [], 'nothing is read before the pane opens');
  assert.deepEqual(await s.run(), { text: 'The Train pane is open.' });
  await s.settle();
  assert.deepEqual(s.seen.opened, [PANE]);
  assert.deepEqual([s.seen.every.includes(TICK_MS), s.seen.every.includes(FRESH_MS)], [true, true]);
  assert.ok(s.seen.calls.every(([server]) => server === 'plugin:rational-trains:trains'));
  for (const tool of ['status', 'depot', 'health', 'board']) assert.ok(s.seen.calls.some(([, n]) => n === tool), tool);
  assert.ok(s.seen.invalidated >= 2, 'drawn after the quick read and again after the journal');
  const tree = await s.render(200);
  const text = textsOf(tree).join('\n');
  for (const want of ['🚅 #9103 Quiet Harbor Express', ' RUNNING ', 'Waits for you', '#9102: **9112:7.1** Device check', 'no red · checked', '🟠 1 amber, 1 info', 'Then #9104: waits for its go boxes, then for #9103', 'read ', 'cars ●◐○']) assert.ok(text.includes(want), want);
  assert.deepEqual(tabsOf(tree), []);
  assert.ok(!JSON.stringify(tree).includes('<div'), 'no HTML');
});

// protects: #1649 #2422 a Telemetry pane left open from before closes and opens Train, never an orphan pane
test('#1649 the old Telemetry pane is retired into the Train pane', async () => {
  const s = session();
  const tree = await s.render(120, TELEMETRY);
  await s.settle();
  assert.match(textsOf(tree).join('\n'), /the Train pane opens in this pane's place/);
  assert.deepEqual([s.seen.closed, s.seen.opened], [[TELEMETRY], [PANE]]);
  await s.render(120, TELEMETRY);
  await s.settle();
  assert.deepEqual(s.seen.closed, [TELEMETRY], 'retired once');
  assert.deepEqual(tabsOf(await s.render(120)), []);
});

// protects: [1812-d5dec9] a refused close of the old Telemetry pane left marked retired, its failure hidden
test('[1812-d5dec9] a refused close keeps the old pane unretired and says why', async () => {
  const s = session();
  s.$.ui.close = async (p) => {
    s.seen.closed.push(p.id);
    throw new Error('the pane is pinned');
  };
  await s.render(120, TELEMETRY);
  await s.settle();
  const said = textsOf(await s.render(120, TELEMETRY)).join('\n');
  assert.match(said, /could not be closed \(the pane is pinned\): close it, and open \/trains-dispatcher/);
  assert.deepEqual([s.seen.closed, s.seen.opened], [[TELEMETRY], []], 'tried once, and no pane opened over it');
});

// protects: [1812-fafcbe] a -p run of /trains-dispatcher remembering a pane the next interactive session opens
test('[1812-fafcbe] a non-interactive run keeps no pane for the next session', async () => {
  const s = session();
  await start(s, false);
  await s.settle();
  await s.run(PANE);
  await s.render(120);
  await s.settle();
  assert.equal(s.seen.store.has(KEY), false);
  const live = session();
  await start(live, true);
  await live.run(PANE);
  await live.settle();
  assert.deepEqual(live.seen.store.get(KEY), { tab: 'train' });
});

// protects: #1277 a closed pane reads nothing and stops its timers; a server that cannot start is said in the pane
test('#1277 the pane reads the MCP only while it is open', async () => {
  const closed = session({ panes: [] });
  await closed.run();
  await closed.settle();
  assert.deepEqual(closed.seen.calls, []);
  assert.equal(closed.seen.cancelled, 2);

  const waiting = session({ panes: [{ id: PANE, isPlaced: false }] });
  await waiting.run();
  await waiting.settle();
  assert.deepEqual([waiting.seen.calls, waiting.seen.cancelled], [[], 0]);

  const down = session({ connected: false });
  await down.run();
  await down.settle();
  assert.match(textsOf(await down.render(120)).join('\n'), /could not be read: the trains server failed to start/);
});

// protects: #1277 a slow journal read never holds the snapshot's refresh: the next tick reads the status again and draws it
test('#1277 the journal reads run beside the snapshot ticks', async () => {
  let release;
  const s = session({ hold: new Promise((r) => (release = r)) });
  await s.run();
  await s.settle();
  const statusReads = () => s.seen.calls.filter(([, n]) => n === 'status').length;
  assert.equal(statusReads(), 1);
  s.seen.tick();
  await s.settle();
  assert.equal(statusReads(), 2, 'a tick while the board is still being read');
  assert.equal(s.seen.calls.filter(([, n]) => n === 'board').length, 1, 'one journal read at a time');
  release();
  await s.settle();
  assert.match(textsOf(await s.render(200)).join('\n'), /#9103/);
});

// protects: #1378 C30 a snapshot tick that lands while the journal is read is kept when the journal's patch merges
test('#1378 a tick during the heavy read is kept', async () => {
  let release;
  const s = session({ hold: new Promise((r) => (release = r)) });
  await s.run();
  await s.settle();
  const call = s.$.mcp.call;
  s.$.mcp.call = async (server, name, args) => {
    const r = await call(server, name, args);
    if (name !== 'status') return r;
    const data = JSON.parse(r.content[0].text);
    data.status.trains.find((t) => t.train === 9103).short_name = 'Newer Tick Express';
    return { ...r, content: [{ type: 'text', text: JSON.stringify(data) }] };
  };
  s.seen.tick();
  await s.settle();
  release();
  await s.settle();
  assert.match(textsOf(await s.render(200)).join('\n'), /Newer Tick Express/);
});

// protects: #1277 the MCP's answer read as the server's client reads it: structured, text, an error
test('#1277 the MCP result in the core shape', () => {
  assert.deepEqual(answerOf({ isError: false, content: [], structuredContent: { a: 1 } }), { ok: true, data: { a: 1 } });
  assert.deepEqual(answerOf({ isError: false, content: [{ type: 'text', text: '{"b":2}' }] }), { ok: true, data: { b: 2 } });
  assert.deepEqual(answerOf({ isError: true, content: [{ type: 'text', text: 'no journal' }] }), { ok: false, error: 'no journal' });
  assert.equal(answerOf({ isError: false, content: [{ type: 'text', text: 'not json' }] }).ok, false);
});

const statusReads = (s) => s.seen.calls.filter(([, n]) => n === 'status').length;

// protects: #1650 #1096 a pane placed again after ten minutes unplaced reads within its first draw, never at the next tick
test('#1650 a pane placed again reads at once', async () => {
  const panes = [{ id: PANE, isPlaced: true }];
  const s = session({ panes });
  await s.run();
  await s.settle();
  assert.equal(statusReads(s), 1);
  panes[0] = { id: PANE, isPlaced: false };
  for (let i = 0; i < 20; i++) {
    s.seen.now += TICK_MS;
    s.seen.tick();
    await s.settle();
  }
  assert.equal(statusReads(s), 1, 'nothing read while it is not placed');
  panes[0] = { id: PANE, isPlaced: true };
  await s.render(120);
  await s.settle();
  assert.equal(statusReads(s), 2, 'read in the draw itself');
  await s.render(120);
  await s.settle();
  assert.equal(statusReads(s), 2, 'a draw within a tick of the read reads nothing more');
});

// protects: #1650 a draw after a gap longer than a tick (a sleep that held the timer) reads at once
test('#1650 a draw after a sleep reads at once', async () => {
  const s = session();
  await s.run();
  await s.settle();
  s.seen.now += 25 * 60_000;
  await s.render(120);
  await s.settle();
  assert.equal(statusReads(s), 2);
});

const KEY = 'pane:/work/shop';
const start = (s, isInteractive = true) => s.hooks.get('session.start')(s.$, { cwd: '/work/shop', isInteractive }, async () => 'started');

// protects: #1650 a restarted process reopens the remembered pane, after the line and the band are drawn from the snapshot, before the MCP is read
test('#1650 a restarted session reopens the remembered pane after the line and the band', async () => {
  const first = session();
  await first.run(PANE);
  await first.settle();
  assert.deepEqual(first.seen.store.get(KEY), { tab: 'train' });
  const panes = [];
  const s = session({ panes, kept: Object.fromEntries(first.seen.store) });
  await start(s);
  await s.settle();
  assert.deepEqual(s.seen.opened, [PANE]);
  assert.deepEqual(s.seen.order.sort(), ['arrivals', 'band', 'events', 'line', 'release', 'status'], 'the line, the band, its arrivals (#2310), the milestones (#1652) and the release (#1653), and no MCP read while the pane waits unplaced');
  panes.push({ id: PANE, isPlaced: true });
  await s.render(120);
  await s.settle();
  assert.ok(statusReads(s) >= 1, 'read once placed');
  assert.match(textsOf(await s.render(120)).join('\n'), /🚅 #9103/);
});

// protects: #1650 the remembered pane is the folder's own: another repository's session and a -p run open nothing; a pane opened by the band's Details is remembered when drawn
test('#1650 the remembered pane is per folder, interactive only, whichever way it opened', async () => {
  const kept = { [KEY]: { tab: 'train' } };
  const other = session({ panes: [], kept, cwd: '/work/other' });
  await start(other);
  await other.settle();
  assert.deepEqual(other.seen.opened, [], 'another folder');
  const headless = session({ panes: [], kept });
  await start(headless, false);
  await headless.settle();
  assert.deepEqual(headless.seen.opened, [], 'not interactive');
  const details = session();
  await details.render(120);
  await details.settle();
  assert.deepEqual(details.seen.store.get(KEY), { tab: 'train' });
});

// protects: #1650 a pane the person closed stays closed in the next process; one still open through a reload is not opened twice
test('#1650 a closed pane is forgotten and an open one is not reopened', async () => {
  const s = session();
  await s.run();
  await s.settle();
  const close = s.hooks.get(`ui.close${JSON.stringify({ id: PANE })}`);
  await close(s.$, { id: PANE, origin: { kind: 'unload' } }, async () => undefined);
  assert.deepEqual(s.seen.store.get(KEY), { tab: 'train' }, 'an unload keeps it');
  await close(s.$, { id: PANE, origin: { kind: 'person' } }, async () => undefined);
  await s.settle();
  assert.equal(s.seen.store.has(KEY), false);
  const reloaded = session({ kept: { [KEY]: { tab: 'train' } } });
  await start(reloaded);
  await reloaded.settle();
  assert.deepEqual(reloaded.seen.opened, [], 'the engine still lists it');
});

const NEWER = { state: 'newer', running: '0.7.37', latest: '0.7.38', summary: 'The pane says a new release, and 1 more change', whatsNew: 'https://github.com/acme/rt/blob/v0.7.38/CHANGELOG.md', update: 'claude plugin marketplace update rational-delivery && claude plugin update rational-trains@rational-delivery', pinned: null };

// protects: #1653 the pane shows a newer release above the versions line, under health, with its line, the trains' word, What's new and the update; offline or current, nothing
test('#1653 a newer release is shown in the pane above the versions line', async () => {
  const s = session({ release: NEWER });
  await s.run();
  await s.settle();
  await s.render(120);
  await s.settle();
  const text = textsOf(await s.render(120)).join('\n');
  const want = ['no red · checked', '⬆ Rational Trains 0.7.38 is available · you run 0.7.37', 'The pane says a new release, and 1 more change', 'Trains keep running; update between trains', 'then restart Claude', 'Notifications:'];
  assert.deepEqual(want.map((w) => text.indexOf(w) >= 0), want.map(() => true));
  assert.deepEqual(want.map((w) => text.indexOf(w)), [...want.map((w) => text.indexOf(w))].sort((a, b) => a - b), 'in this order, health first, the bell after');
  assert.equal(s.seen.order.filter((o) => o === 'release').length, 1, 'read once a minute, not at every draw');
  const nodes = nodesOf(releaseBox(DESKTOP, { data: NEWER, at: 0, reading: false }));
  assert.deepEqual(nodes.filter((n) => n.type === 'Link').map((n) => [n.props.label, n.props.href]), [["What's new ↗", NEWER.whatsNew]]);
  assert.deepEqual(nodes.filter((n) => n.type === 'Code').map((n) => n.props.source), [NEWER.update]);
  const pinned = textsOf(releaseBox(DESKTOP, { data: { ...NEWER, summary: null, whatsNew: null, update: null, pinned: 'v0.7.37' }, at: 0, reading: false })).join('\n');
  for (const said of ['what is in it could not be read', "What's new: the marketplace is not on GitHub", 'To update: the product pins it at v0.7.37, and its copy refresh moves it']) assert.ok(pinned.includes(said), said);
  for (const data of [null, { ...NEWER, state: 'current' }, { ...NEWER, state: 'unread' }]) assert.equal(releaseBox(DESKTOP, { data, at: 0, reading: false }), null);
  const offline = session();
  await offline.run();
  await offline.settle();
  assert.ok(!textsOf(await offline.render(120)).join('\n').includes('⬆'), 'a release check that did not read shows nothing');
});
