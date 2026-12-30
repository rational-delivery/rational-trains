import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { snapshotSchema } from '../../lib/status-schema.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { SCHEMA } from '../../train/snapshot.mjs';
import { endChildren, hubOf, listed, serve } from '../../train/ops/hub.mjs';
import { SNAPSHOTS, viewerOf } from '../../train/ops/viewer.mjs';
import { barOf } from '../../train/watch/trains-line.mjs';

const MADE = /** @type {string[]} */ ([]);
after(() => MADE.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const tmp = (/** @type {string} */ name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hub-viewer-${name}-`));
  MADE.push(dir);
  return dir;
};
const write = (/** @type {string} */ file, /** @type {unknown} */ body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
};

const versions = (/** @type {string | null} */ dispatcher, rt = '0.8.1', applies = true) => ({ rt, components: [{ name: 'copy', version: rt, applies: true }, { name: 'dispatcher', version: dispatcher, applies }] });
const running = (/** @type {number} */ train, /** @type {any} */ more = {}) => ({ train, state: 'running', version: '0.5.7', kind: null, short_name: 'Checkout', cars: [{ car: 1, state: 'merged' }, { car: 2, state: 'in_progress' }, { car: 3, state: 'todo' }], ...more });
const snapshot = (/** @type {any} */ status = {}, /** @type {any} */ more = {}) => ({
  schema: SCHEMA, at: new Date().toISOString(), by: 'dispatcher', writer: { version: '0.8.1', sha: null }, ...more,
  status: { deployment: { system_name: 'Shop Works', deployment: 'shop', repo: 'an-owner/shop', versions: versions('0.8.1') }, trains: [running(120)], waiting: [], sources: {}, ...status },
});

/** A machine's state: each deployment's snapshot by its name, '' the first one's. @param {Record<string, unknown>} snapshots */
function homeWith(snapshots) {
  const home = tmp('home');
  for (const [d, body] of Object.entries(snapshots)) {
    const folder = path.join(home, '.rational-trains', ...(d ? ['deployments', d] : []));
    if (d) write(path.join(folder, 'install.json'), { id: 'aaaaaaaa', repo: `an-owner/${d}`, at: '2026-12-29T00:00:00Z' });
    if (body !== null) write(path.join(folder, 'snapshot.json'), body);
  }
  return home;
}
const release = (/** @type {string} */ home, /** @type {string} */ version) => {
  write(path.join(home, '.rational-trains', 'release-fetch.json'), { newest: version, checkedAt: '2026-12-29T00:00:00Z', installed: true, failure: null });
  write(path.join(home, '.local', 'share', 'rational-trains', 'versions', version, 'manifest.json'), {});
};

/** @param {string} deployment @param {string} [page] */
function copy(deployment, page = "<script>fetch('view.json')</script>") {
  const checkout = tmp(deployment);
  write(path.join(checkout, 'train', 'ops', 'server.mjs'), `import http from 'node:http';
const s = http.createServer((req, res) => res.end('served'));
s.listen(0, '127.0.0.1', () => console.log('Factory Center on http://127.0.0.1:' + s.address().port + '/'));
`);
  write(path.join(checkout, 'train', 'ops', 'index.html'), page);
  return listed({ id: deployment, deployment, checkout, from: '--product' });
}

/** @param {number} port @param {string} pathname @param {Record<string, string>} [headers] @returns {Promise<{ status: number | undefined, type: string | undefined, body: string }>} */
const get = (port, pathname, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: pathname, headers }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
    res.on('error', reject);
  }).on('error', reject);
});

/** @param {string} home @param {ReturnType<typeof copy>[]} asked @param {(port: number, hub: ReturnType<typeof hubOf>) => Promise<void>} use */
async function withHub(home, asked, use) {
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked });
  const served = await serve(hub, 0);
  assert.ok('server' in served, JSON.stringify(served));
  try {
    await use(served.port, hub);
  } finally {
    endChildren(hub);
    await new Promise((resolve) => {
      served.server.close(resolve);
      served.server.closeAllConnections();
    });
  }
}
const viewer = async (/** @type {number} */ port) => {
  const r = await get(port, '/viewer.json');
  assert.deepEqual([r.status, r.type], [200, 'application/json; charset=utf-8'], r.body);
  return JSON.parse(r.body);
};
const byId = (/** @type {any} */ answer) => Object.fromEntries(answer.deployments.map((/** @type {any} */ d) => [d.id, d]));

// protects: a viewer told of no train, no wait or no release while the snapshots hold them (integration)
test('[2871-28731e] the answer holds a running train, a wait for a person and a release ready', async () => {
  const waiting = [{ kind: 'gate', train: 120, car: 2, what: 'load' }, { kind: 'refused', train: 120, car: 2, what: 'x' }, { kind: 'go', train: 121, car: null, what: 'y' }];
  const shop = snapshot({ waiting, deployment: { system_name: 'Shop Works', versions: versions('0.8.1', '0.9.0') } });
  const home = homeWith({ '': snapshot({ trains: [], deployment: { system_name: 'First Works', versions: versions(null, '0.9.0', false) } }), shop });
  release(home, '0.9.0');
  await withHub(home, [copy('shop')], async (port, hub) => {
    const answer = await viewer(port);
    assert.deepEqual([answer.schema, answer.version, answer.ready, answer.ready_why, Number.isFinite(Date.parse(answer.read_at))], [1, hub.code.version, '0.9.0', null, true]);
    const { first, shop: row } = byId(answer);
    assert.deepEqual(row, {
      id: 'shop', name: 'Shop Works', state: 'ready', why: null, url: '/d/shop/',
      train: { issue: 120, name: 'Checkout', version: '0.5.7', state: 'running', cars: { done: 1, of: 3 } }, train_why: null,
      waits: { count: 2, first: '#120, car #2 was stopped by a refused command' }, waits_why: null,
      release: { runs: '0.8.1', newer: true }, release_why: null,
      line: `🚅 #120 ${barOf(1, 'mark')} ❌ #2`, line_why: null,
      snapshot_at: shop.at, snapshot_why: null, stale: false,
    });
    assert.deepEqual([first.name, first.train, first.train_why, first.waits, first.release, first.line], ['First Works', null, null, { count: 0, first: null }, { runs: '0.9.0', newer: false }, '🚅 idle']);
  });
});

// protects: one unreadable deployment that empties the answer, or that reads as nothing running (integration)
test('[2871-a66ad5] an older release, an unknown schema and a broken file each read null with a why, and the others stay whole', async () => {
  const older = snapshot({ waiting: undefined, deployment: { system_name: 'Older Works' }, trains: [running(7, { cars: undefined })] }, { schema: 2, writer: undefined });
  const home = homeWith({
    shop: snapshot(), older, oldest: { schema: 1, at: '2026-01-01T00:00:00Z', trains: [] }, newer: snapshot({}, { schema: 99 }), broken: JSON.stringify(snapshot()).slice(0, 200), missing: null,
    none: snapshot({ trains: undefined, deployment: { versions: { rt: '0.8.1' } } }), unsaid: snapshot({ deployment: { versions: versions(null) } }), unread: snapshot({ trains: [], sources: { journal: { ok: false, read_at: null, error: 'down' } } }), odd: snapshot({ trains: [running(8, { progress: { stages: 5 } })], waiting: 5 }), stale: snapshot({}, { at: '2026-01-01T00:00:00Z' }),
  });
  await withHub(home, [], async (port) => {
    const answer = await viewer(port);
    const rows = byId(answer);
    assert.deepEqual([answer.ready, typeof answer.ready_why], [null, 'string']);
    for (const [id, why] of Object.entries({ oldest: /schema 1, and this hub reads 2 and 3/, newer: /schema 99, and this hub reads 2 and 3/, broken: /broken or half written/, missing: /no snapshot yet/ })) {
      const r = rows[id];
      assert.deepEqual([r.name, r.train, r.waits, r.release, r.line, r.snapshot_at, r.stale], [id, null, null, null, null, null, null], id);
      for (const key of ['train_why', 'waits_why', 'release_why', 'line_why', 'snapshot_why']) assert.match(r[key], why, `${id} ${key}`);
    }
    assert.deepEqual([rows.older.train.issue, rows.older.train.cars, rows.older.waits, rows.older.release, rows.older.name], [7, null, null, null, 'Older Works']);
    for (const why of [rows.older.train_why, rows.older.waits_why, rows.older.release_why, rows.unread.train_why, rows.unread.waits_why, rows.odd.waits_why, rows.odd.train_why, rows.odd.line_why]) assert.equal(typeof why, 'string');
    assert.deepEqual([rows.unread.train, rows.unread.waits, rows.unread.line, rows.unread.stale], [null, null, null, true], 'a journal never read is no empty list, and no idle line');
    assert.deepEqual([rows.none.train, rows.none.line, rows.none.train_why, rows.none.line_why], [null, null, rows.unread.train_why, rows.unread.line_why]);
    assert.deepEqual([rows.odd.train, rows.odd.waits, rows.odd.line, rows.odd.release.runs], [null, null, null, '0.8.1'], 'a part that does not read is that part alone');
    for (const { release: read, release_why: why } of [rows.none, rows.unsaid]) assert.deepEqual([read, why], [null, 'its snapshot does not say which release it runs'], "main's release is not taken for the one it runs");
    assert.deepEqual([rows.stale.train.issue, rows.stale.stale, rows.stale.line.startsWith('⚠')], [120, true, true], 'an old reading is kept and marked');
    assert.deepEqual([rows.shop.train.issue, rows.shop.waits.count, rows.shop.release.runs, rows.shop.snapshot_why], [120, 0, '0.8.1', null]);
  });
});

// protects: a viewer's read each minute that starts every project's server, or a child of its copy (process)
test('[2871-02cc81] it starts no project\'s server', { timeout: 120_000 }, async () => {
  await withHub(homeWith({ shop: snapshot() }), [copy('shop')], async (port, hub) => {
    assert.equal(byId(await viewer(port)).shop.url, '/d/shop/');
    assert.deepEqual([hub.kids.size, hub.names.size], [0, 0]);
    assert.equal((await get(port, '/d/shop/')).body, 'served');
    assert.equal(hub.kids.size, 1, 'its page does start it');
  });
});

/** Every key by its path, a list's items as one. @param {any} v @param {string} [at] @returns {string[]} */
const keysOf = (v, at = '') => (Array.isArray(v) ? v.flatMap((x) => keysOf(x, `${at}[]`)) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [`${at}.${k}`, ...keysOf(x, `${at}.${k}`)]) : []);
const keySet = (/** @type {any} */ v) => [...new Set(keysOf(v))].sort();
const kinds = snapshotSchema().$defs.waiting.properties.kind.enum;

// protects: a key added or dropped unsaid, and a private word of a snapshot or of the hub's own list handed to every reader (integration)
test('[2871-1cc86f] its keys are exactly the documented ones, and none carries a path, a message or an account', async () => {
  const secret = (/** @type {string} */ of) => `/home/someone/${of} by a-login: say this`;
  const waiting = kinds.map((/** @type {string} */ kind) => ({ kind, train: 120, car: 2, what: secret(kind), action: secret('action'), link: secret('link'), title: secret('title') }));
  const more = { heartbeat: { account: 'an-account', line: secret('beat') }, cost: { usd: 41.77 }, gate: { verdict: 'STOP', car: 2, reason: secret('gate') } };
  /** @type {Record<string, unknown>} */
  const snapshots = Object.fromEntries(kinds.map((/** @type {string} */ kind, /** @type {number} */ i) => [`k-${kind.replace('_', '-')}`, snapshot({ waiting: [waiting[i]], trains: [running(120, more)] })]));
  const home = homeWith({ ...snapshots, shop: snapshot({ waiting, trains: [running(120, more)] }), '': snapshot({ deployment: { repo: 'an-owner/unnamed', versions: versions('0.8.1') } }), gone: snapshot(), old: snapshot(), bare: snapshot() });
  write(path.join(home, '.rational-trains', 'deployments', 'gone', 'obsolete.json'), { to: 'a-login', by: 'a-login' });
  const bare = listed({ id: 'bare', deployment: 'bare', checkout: tmp('bare'), from: '--product' });
  release(home, '0.9.0');
  await withHub(home, [copy('shop'), copy('old', "<script>fetch('/view.json')</script>"), bare], async (port, hub) => {
    const { body } = await get(port, '/viewer.json');
    const answer = JSON.parse(body);
    const page = fs.readFileSync(path.join(systemRoot(), 'docs', 'designs', 'operations-center.md'), 'utf8');
    const example = JSON.parse(/### One small answer for a viewer[^]*?```json\n([^]*?)```/.exec(page)?.[1] ?? 'null');
    assert.deepEqual(keySet(answer), keySet(example));

    const rows = byId(answer);
    assert.deepEqual(['shop', 'gone', 'old', 'bare', 'first'].map((id) => [rows[id].state, rows[id].url, typeof rows[id].why]), [['ready', '/d/shop/', 'object'], ['obsolete', null, 'string'], ['older', null, 'string'], ['no-factory-center', null, 'string'], ['no-checkout', null, 'string']]);
    assert.equal(rows.first.name, 'unnamed', 'a repository without its owner');
    assert.ok(hub.known.get('gone')?.why?.includes(home), "the hub's own words do hold a path");
    for (const word of ['/home/', home, os.tmpdir(), 'say this', 'a-login', 'an-account', 'an-owner', '41.77']) assert.equal(body.includes(word), false, word);
    const said = kinds.map((/** @type {string} */ kind) => rows[`k-${kind.replace('_', '-')}`].waits.first);
    assert.deepEqual([kinds.filter((/** @type {string} */ _, /** @type {number} */ i) => said[i] === null), said.some((/** @type {string | null} */ s) => s?.endsWith('waits for a person'))], [['gate'], false], 'each kind has its own words');
  });
  assert.equal(SNAPSHOTS.at(-1), SCHEMA, "a new snapshot schema is this hub's to read");
});

// protects: a deployment moved to another machine told as running, waiting or behind here for good (integration)
test('[2899-3f66d7] an obsolete deployment has no train, wait, release or line, each with its why, whatever its snapshot holds', async () => {
  const waiting = [{ kind: 'gate', train: 120, car: 2, what: 'load' }, { kind: 'refused', train: 120, car: 2, what: 'a private word' }];
  const kept = { one: snapshot({ waiting }), two: snapshot({ waiting: [...waiting, { kind: 'go', train: 121, car: null, what: 'x' }] }, { at: '2026-01-01T00:00:00Z' }), calm: snapshot(), odd: snapshot({ waiting: 5, trains: 5 }), broken: '{', missing: null };
  const home = homeWith({ ...kept, live: snapshot({ waiting }) });
  for (const d of Object.keys(kept)) write(path.join(home, '.rational-trains', 'deployments', d, 'obsolete.json'), { to: 'a-login', by: 'a-login' });
  release(home, '0.9.0');
  await withHub(home, [], async (port) => {
    const rows = byId(await viewer(port));
    const why = 'it is marked obsolete, so nothing is started for it';
    const first = '#120, car #2 was stopped by a refused command';
    const old = { one: `; its old reading had 1 wait: ${first}`, two: `; its old reading had 2 waits: ${first}`, calm: '', odd: '', broken: '', missing: '' };
    for (const [d, had] of Object.entries(old)) {
      const r = rows[d];
      assert.deepEqual([r.state, r.train, r.waits, r.release, r.line], ['obsolete', null, null, null, null], d);
      assert.deepEqual([r.why, r.train_why, r.waits_why, r.release_why, r.line_why], [why, why, `${why}${had}`, why, why], d);
    }
    assert.deepEqual([rows.live.train.issue, rows.live.waits.count, rows.live.release.newer], [120, 1, true]);
  });
});

// protects: a schedule whose folder is gone read as healthy, or told with its path (unit)
test('a deployment that opens but whose ticks fail says so without the folder', () => {
  const [row] = viewerOf({ home: tmp('none'), version: '0.9.0', rows: [{ id: 'x', deployment: null, state: 'ready', why: '/home/someone/gone', folder: null }] }).deployments;
  assert.deepEqual([row.why, row.url, row.name, row.snapshot_why], ['what its schedule runs is gone, so every tick fails', '/d/x/', 'x', 'the hub does not know its state folder']);
});

// protects: a page elsewhere reading every project through a rebound name (integration)
test('[2871-40928c] another Host is refused as on every path of the hub', async () => {
  await withHub(homeWith({ shop: snapshot() }), [], async (port) => {
    for (const host of ['evil.test', `evil.test:${port}`, `127.0.0.1:${port + 1}`]) assert.deepEqual(((r) => [r.status, r.body])(await get(port, '/viewer.json', { host })), [403, ''], host);
    assert.equal((await get(port, '/viewer.json', { host: `localhost:${port}` })).status, 200);
  });
});
