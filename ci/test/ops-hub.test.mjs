// protects: one address serves each project from its own copy with its own settings, starts nothing for a project not opened, and answers only this machine's page (#1416)
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../../lib/sqlite.mjs';
import { adopt, exportState, importState, keyOf, keptMoved, LEGACY_KEY, moveLegacy, readState, touches, writeState } from '../../train/ops/core/browser-state.mjs';
import { argsOf, conflict, countsOf, discover, endChildren, holderOf, hubOf, listed as listedOf, productOf, serve, taken as takenOf } from '../../train/ops/hub.mjs';
import { TAG } from '../../train/dispatch-cron.mjs';
import { RESERVED_DEPLOYMENTS } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';

const ROOT = systemRoot();
const NOW = new Date().toISOString();
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `ops-hub-${name}-`));
const HOME = tmp('home');
const STATE = path.join(HOME, '.rational-trains', 'deployments');
const BIN = tmp('bin');
const PRODUCTS = Object.fromEntries(['a', 'b', 'c'].map((d) => [d, tmp(`product-${d}`)]));
const MADE = [HOME, BIN, ...Object.values(PRODUCTS)];
const REAL_HOME = fs.realpathSync(os.userInfo().homedir);
for (const dir of MADE) assert.ok(path.relative(REAL_HOME, fs.realpathSync(dir)).startsWith('..'), `#1348: a temp folder, never under ${REAL_HOME}: ${dir}`);

const IDS = /** @type {Record<string, { owner: string, repo: string, name: string, install: string }>} */ ({
  a: { owner: 'a-owner', repo: 'a-repo', name: 'Alpha Works', install: 'aaaaaaaa' },
  b: { owner: 'b-owner', repo: 'b-repo', name: 'Beta Works', install: '0b0b0b0b' },
});
const stamp = (/** @type {string} */ d) => `${IDS[d].owner}/${IDS[d].repo}@${IDS[d].install}`;
const A_EXPORTED = { RT_DEPLOYMENT: 'a', RT_REPO_OWNER: 'a-owner', RT_REPO_NAME: 'a-repo', RT_SYSTEM_NAME: 'Alpha Works', RT_GCP_PROJECT: 'none', RT_INSTALL_ID: 'aaaaaaaa', RT_PRODUCT_ROOT: PRODUCTS.a, RT_TODO_LIST: 'none' };

function standIn(/** @type {string} */ d) {
  const dir = PRODUCTS[d];
  spawnSync('git', ['init', '-q', dir]);
  spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', `https://git.example.test/${d}.git`]);
  const state = path.join(STATE, d);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ schema: 2, at: NOW, by: 'heartbeat', deployment: d, repo: `${d}-owner/${d}-repo`, status: { trains: [], sources: {} } }));
  if (d === 'c') return fs.mkdirSync(path.join(dir, 'rational-trains'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const own = IDS[d];
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_DEPLOYMENT=${d}\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${own.owner}\nRT_REPO_NAME=${own.repo}\nRT_SYSTEM_NAME=${own.name}\nRT_TODO_LIST=none\n`);
  fs.writeFileSync(path.join(state, 'install.json'), JSON.stringify({ id: own.install, repo: `${own.owner}/${own.repo}`, at: NOW }));
  const db = openDatabase(path.join(state, 'journal.db'));
  readyJournal(db);
  let n = 0;
  const note = (/** @type {string} */ of) => ({ notification_id: `hub:${d}:${of}`, recorded_at: NOW, source: 'dispatch', kind: 'report', severity: 'action', train_issue: 900, text: `${of}'s note`, pushed: true, repo: stamp(of) });
  insertRows('notifications', [note(d), note(d === 'a' ? 'b' : 'a')], { idOf: () => String((n += 1)), db });
  db.close();
}

const lines = Object.values(PRODUCTS).map((dir, i) => `4-59/20 * * * * ${dir}/rational-trains/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment ${'abc'[i]}`);
fs.writeFileSync(path.join(BIN, 'crontab'), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(`${lines.join('\n')}\n`)});\n`, { mode: 0o755 });

/** @param {number} port @param {{ method?: string, pathname?: string, headers?: Record<string, string> }} [o] @returns {Promise<{ status: number | undefined, headers: http.IncomingHttpHeaders, body: string }>} */
const ask = (port, { method = 'GET', pathname = '/', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
    let body = '';
    res.on('data', (d) => {
      body += d;
      if (pathname.endsWith('/events')) res.destroy();
    });
    res.on('close', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject);
  req.end();
});

/** @param {import('node:child_process').ChildProcess} child @param {RegExp} line @param {() => string} out @returns {Promise<RegExpExecArray>} */
const said = (child, line, out) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`not said in 60 s: ${line}\n${out()}`)), 60_000);
  const look = () => {
    const m = line.exec(out());
    if (m) {
      clearTimeout(timer);
      resolve(m);
    }
  };
  child.stdout?.on('data', look);
  child.stderr?.on('data', look);
  look();
});

/** @param {number} port @param {string} d */
async function journalRead(port, d) {
  const own = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
  assert.equal((await ask(port, { method: 'POST', pathname: `/d/${d}/refresh?mode=full`, headers: own })).status, 202);
  let served = null;
  for (let i = 0; i < 900 && served?.refresh?.mode !== 'journal'; i += 1) {
    await new Promise((res) => setTimeout(res, 100));
    const r = await ask(port, { pathname: `/d/${d}/view.json`, headers: own });
    served = r.status === 200 ? JSON.parse(r.body) : null;
  }
  assert.equal(served?.refresh?.mode, 'journal', `${d}: the journal read is published through the hub`);
  return served;
}

const HUB_A = path.join(PRODUCTS.a, 'rational-trains', 'train', 'ops', 'hub.mjs');
const ENV = { ...process.env, ...A_EXPORTED, HOME, DISPATCH_CRONTAB: path.join(BIN, 'crontab'), DISPATCH_TMUX: path.join(BIN, 'no-tmux'), PATH: `${path.join(ROOT, 'ci/test/fixtures/no-gh')}${path.delimiter}${process.env.PATH}` };
/** A hub run to its end. @param {string[]} args @returns {Promise<{ code: number | null, out: string }>} */
const hubRun = (args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [HUB_A, ...args], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout?.on('data', (d) => (out += d));
  child.stderr?.on('data', (d) => (out += d));
  child.on('exit', (code) => resolve({ code, out }));
});

const record = (/** @type {string} */ d) => JSON.parse(fs.readFileSync(path.join(STATE, d, 'ops-center.json'), 'utf8'));

/** A browser's localStorage; `refuse` throws on a key's write, `cut` keeps less of a long one than was written. @param {{ refuse?: string, cut?: string }} [o] */
function storage({ refuse, cut } = {}) {
  const m = new Map();
  return {
    m,
    getItem: (/** @type {string} */ k) => m.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => {
      if (k === refuse) throw new Error('QuotaExceededError');
      m.set(k, k === cut && v.length > 80 ? v.slice(0, 12) : v);
    },
    removeItem: (/** @type {string} */ k) => m.delete(k),
  };
}
const put = (/** @type {ReturnType<typeof storage>} */ s, /** @type {string} */ key, /** @type {string[]} */ notes, extra = {}) => s.m.set(key, JSON.stringify({ notes: notes.map((id) => ({ id, text: `${id}'s note` })), lane: Object.fromEntries(notes.map((id) => [id, 'today'])), ...extra }));
const notesIn = (/** @type {ReturnType<typeof storage>} */ s, /** @type {string} */ key) => readState(s, key)?.notes.map((/** @type {any} */ n) => n.id) ?? null;

// protects: on the hub's one origin each project keeps its own triage and notes, and the single-project page's state moves only to its known owner, never lost to a failed write (#1424)
test('#1424 a browser keeps each project\'s state apart, and moves the old state only to its known owner, the original kept until the write holds', () => {
  const s = storage();
  put(s, keyOf('a'), ['n:a']);
  put(s, keyOf('b'), ['n:b']);
  assert.equal(writeState(s, keyOf('a'), { ...readState(s, keyOf('a')), open: { 9103: true } }), true);
  assert.deepEqual([notesIn(s, keyOf('a')), notesIn(s, keyOf('b')), readState(s, keyOf('b'))?.open, keyOf(null)], [['n:a'], ['n:b'], undefined, LEGACY_KEY], "switching keeps each one's, and a server on its own keeps the old key");
  assert.equal(writeState(storage({ refuse: keyOf('a') }), keyOf('a'), {}), false, 'a write the browser refuses');

  const old = storage();
  put(old, LEGACY_KEY, ['n:old'], { open: { 9103: true }, theme: 'dark' });
  const text = old.m.get(LEGACY_KEY);
  assert.deepEqual(moveLegacy(old, 'b', { owner: 'a' }), { moved: false, why: "it is a's" }, "B opened first, the state A's");
  assert.equal(moveLegacy(old, 'b', { owner: null }).moved, false, 'opening first proves nothing');
  assert.deepEqual([old.m.get(LEGACY_KEY), old.m.has(keyOf('b'))], [text, false]);
  assert.deepEqual(moveLegacy(old, 'a', { owner: 'a' }), { moved: true, why: 'moved' });
  assert.deepEqual([notesIn(old, keyOf('a')), readState(old, keyOf('a'))?.open, old.m.has(LEGACY_KEY)], [['n:old'], { 9103: true }, false]);

  for (const broken of [storage({ refuse: keyOf('a') }), storage({ cut: keyOf('a') })]) {
    put(broken, LEGACY_KEY, ['n:old']);
    put(broken, keyOf('a'), ['n:a']);
    const [was, had] = [broken.m.get(LEGACY_KEY), broken.m.get(keyOf('a'))];
    assert.equal(moveLegacy(broken, 'a', { owner: 'a' }).moved, false);
    assert.deepEqual([broken.m.get(LEGACY_KEY), broken.m.get(keyOf('a'))], [was, had], 'a failed write keeps the original and the destination as they were');
  }

  const unknown = storage();
  put(unknown, LEGACY_KEY, ['n:old']);
  put(unknown, keyOf('b'), ['n:b'], { theme: 'light' });
  assert.equal(moveLegacy(unknown, 'b', { owner: null, claimed: true }).moved, true, 'the person claims it');
  assert.deepEqual([notesIn(unknown, keyOf('b')), readState(unknown, keyOf('b'))?.theme], [['n:b', 'n:old'], 'light'], "joined, the destination's own winning");
});

// protects: a single-project page on a random port, another origin, hands its state to the hub's project by a file (#1424)
test('#1424 an export from another origin imports into the project the page shows, and a bad file or a failed write changes nothing', () => {
  const there = storage();
  put(there, LEGACY_KEY, ['n:there']);
  const file = exportState(there, null, { repo: 'a-owner/a-repo', origin: 'http://127.0.0.1:41234', at: NOW });
  const here = storage();
  put(here, keyOf('b'), ['n:b']);
  assert.deepEqual(importState(here, 'b', file), { ok: true, why: 'from a-owner/a-repo on http://127.0.0.1:41234' });
  assert.deepEqual([notesIn(here, keyOf('b')), here.m.has(keyOf('a')), notesIn(there, LEGACY_KEY)], [['n:b', 'n:there'], false, ['n:there']]);
  for (const bad of ['not json', JSON.stringify({ notes: [] })]) assert.equal(importState(here, 'b', bad).ok, false, bad);
  const full = storage({ refuse: keyOf('b') });
  put(full, keyOf('b'), ['n:b']);
  const had = full.m.get(keyOf('b'));
  assert.deepEqual([importState(full, 'b', file).ok, full.m.get(keyOf('b'))], [false, had]);
});

// protects: a crafted export never puts HTML of its choosing into the page through the "gone" list (#1489)
test('#1489 an import holding any key in a shape the page does not keep is refused, and the page draws a gone item as text', () => {
  const MARK = '<img src=x onerror=alert(1)>';
  const fileOf = (/** @type {any} */ state) => JSON.stringify({ kind: 'rt-factory-center-state', version: 1, from: {}, at: NOW, state });
  const here = storage();
  put(here, keyOf('b'), ['n:b']);
  const had = here.m.get(keyOf('b'));
  for (const state of [{ gone: [{ id: 'x', text: 't', train: MARK, at: NOW }] }, { gone: [{ id: 'x', train: { toString: MARK } }] }, { seen: [MARK] }, { gone: { 0: {} } }, { notes: [{ id: 'n:1', text: 'x', train: MARK }] }, { notes: {} }, { notes: [null] }, { order: 'x' }, { lane: [] }, { doneMine: null }, { moved: 1 }, { theme: {} }]) {
    const r = importState(here, 'b', fileOf(state));
    assert.deepEqual([r.ok, r.why.includes(`"${Object.keys(state)[0]}"`), here.m.get(keyOf('b'))], [false, true, had], JSON.stringify(state));
  }
  assert.equal(importState(here, 'b', fileOf({ gone: [{ id: 'x', text: MARK, train: 1425, at: NOW }], seen: [{ id: 'y', text: 'u', train: '1425' }], notes: [{ id: 'n:2', text: MARK, at: NOW, train: null }], qOpen: {}, lane: {}, order: [], doneMine: {}, seenAt: null, fresh: [], theme: null, open: {}, pulled: {}, guard: null })).ok, true);

  const html = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
  const esc = new Function(`${html.match(/^const esc = .*$/m)?.[0]} return esc;`)();
  const drawn = html.match(/^ {2}\$\('#gone'\)\.innerHTML = (.*);$/m)?.[1];
  assert.ok(drawn, "the page's gone line");
  const gone = new Function('store', 'esc', 'hm', `return ${drawn};`)({ gone: [{ id: 'x', text: MARK, train: MARK, at: NOW }] }, esc, () => 'at');
  assert.deepEqual([gone.includes('<img'), gone.split('&lt;img').length - 1], [false, 2]);
});

// protects: a browser that refuses the write still exports what the page shows (#1496 C14)
test('#1496 the export holds the page\'s live state, even when the browser refused its last write', () => {
  const full = storage({ refuse: keyOf('a') });
  put(full, keyOf('a'), ['n:kept']);
  const live = { ...readState(full, keyOf('a')), notes: [{ id: 'n:kept', text: 'k' }, { id: 'n:new', text: 'only shown' }] };
  assert.equal(writeState(full, keyOf('a'), live), false);
  const file = JSON.parse(exportState(full, 'a', { repo: 'a-owner/a-repo', origin: 'http://127.0.0.1:8787', at: NOW, state: live }));
  assert.deepEqual(file.state.notes.map((/** @type {any} */ n) => n.id), ['n:kept', 'n:new']);
  assert.deepEqual(JSON.parse(exportState(full, 'a', { repo: null, origin: 'x', at: NOW })).state.notes.map((/** @type {any} */ n) => n.id), ['n:kept'], 'with no live state, what the browser keeps');
});

// protects: a crafted or old moved mark never breaks every render: an import refuses it, the startup drops it (#1496 C15)
test('#1496 a moved mark is kept only with string from, to, at and a boolean seen, at import and at startup', () => {
  const fileOf = (/** @type {any} */ state) => JSON.stringify({ kind: 'rt-factory-center-state', version: 1, from: {}, at: NOW, state });
  const good = { from: 'next', to: 'running', at: NOW, seen: false };
  const here = storage();
  put(here, keyOf('b'), ['n:b']);
  const had = here.m.get(keyOf('b'));
  for (const bad of [{ ...good, from: {} }, { ...good, at: 1 }, { ...good, to: null }, { ...good, seen: 'no' }, null, [good]]) {
    const r = importState(here, 'b', fileOf({ moved: { 1425: good, 1426: bad } }));
    assert.deepEqual([r.ok, r.why.includes('"moved"'), here.m.get(keyOf('b'))], [false, true, had], JSON.stringify(bad));
  }
  assert.equal(importState(here, 'b', fileOf({ moved: { 1425: good } })).ok, true);
  assert.deepEqual([keptMoved({ 1425: good, 1426: { ...good, from: { toString: 1 } }, 1427: 'x' }), keptMoved([good]), keptMoved(null)], [{ 1425: good }, {}, {}]);
  const old = storage();
  old.m.set(keyOf('b'), JSON.stringify({ moved: { 1425: good, 1426: { from: {}, to: [], at: {} } }, notes: [] }));
  assert.deepEqual(adopt({}, old, keyOf('b'), { notes: [], lane: {} }), { notes: [], lane: {}, moved: { 1425: good } });
});

// protects: a second tab never saves back over the old state another tab moved, so the pre-hub notes stay (#1496 L10)
test('#1496 a second tab takes in another tab\'s move before it saves, and a write it does not watch changes nothing', () => {
  const base = () => ({ notes: [], lane: {}, order: [] });
  const s = storage();
  put(s, LEGACY_KEY, ['n:old']);
  put(s, keyOf('a'), ['n:a']);
  const [tab1, tab2] = [adopt({}, s, keyOf('a'), base()), adopt({}, s, keyOf('a'), base())];
  assert.equal(moveLegacy(s, 'a', { owner: 'a' }).moved, true);
  const events = [{ key: keyOf('a'), newValue: s.m.get(keyOf('a')) ?? null }, { key: LEGACY_KEY, newValue: null }];
  assert.deepEqual([...events.map((e) => touches(e, keyOf('a'))), touches({ key: null, newValue: null }, keyOf('a'))], [true, true, true]);
  assert.deepEqual([touches({ key: keyOf('b'), newValue: '{}' }, keyOf('a')), touches({ key: LEGACY_KEY, newValue: '{}' }, keyOf('a'))], [false, false], "another project's key, the old key written");

  const stale = storage();
  stale.m.set(keyOf('a'), s.m.get(keyOf('a')) ?? '');
  writeState(stale, keyOf('a'), { ...tab1, notes: [...tab1.notes, { id: 'n:t1', text: 't1' }] });
  assert.deepEqual(notesIn(stale, keyOf('a')), ['n:a', 'n:t1'], 'a tab that does not take the move in saves its old state over it');

  for (const e of events) if (touches(e, keyOf('a'))) adopt(tab2, s, keyOf('a'), base());
  tab2.notes.push({ id: 'n:t2', text: 't2' });
  assert.equal(writeState(s, keyOf('a'), tab2), true);
  assert.deepEqual([notesIn(s, keyOf('a')), s.m.has(LEGACY_KEY)], [['n:a', 'n:old', 'n:t2'], false]);

  const html = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
  const listener = html.match(/addEventListener\('storage', \(e\) => \{\n([^]*?)\n\}\);/)?.[1] ?? '';
  assert.deepEqual([/touches\(e, KEY\)/.test(listener), /adopt\(store, LS, KEY,/.test(listener), /state: store \}/.test(html)], [true, true, true], "the page's listener and its export");
});

// protects: the switcher's counts read unknown, never zero, where health or the snapshot is missing, failed or stale (#1424)
test('#1424 the counts: trains running from the snapshot, red findings from a fresh, complete health answer, a passed deployment check beside a red one counted', () => {
  const now = Date.parse(NOW);
  const ago = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  const snapshot = { at: NOW, status: { trains: [{ state: 'running' }, { state: 'arrived' }, { state: 'ready' }] } };
  const health = (/** @type {any} */ h, /** @type {string | null} */ at = NOW) => ({ calls: { health: h }, health_at: at });
  const answer = { ok: true, data: { findings: [{ signal: 'version', severity: 'red' }, { signal: 'nightly_coverage', severity: 'amber' }], checked: [{ signal: 'deployment_health', ok: true }, { signal: 'version', ok: false }] } };
  const pick = (/** @type {any} */ c) => [c.running, c.red];
  assert.deepEqual(pick(countsOf({ snapshot, record: health(answer) }, now)), [1, 1]);
  const unknown = {
    missing: { snapshot: null, record: null },
    pending: { snapshot, record: health({ ok: false, pending: true }) },
    failed: { snapshot, record: health({ ok: false, error: 'the journal is down' }) },
    incomplete: { snapshot, record: health({ ok: true, data: { checked: [] } }) },
    'stale health': { snapshot, record: health(answer, ago(31)) },
    'no time': { snapshot, record: health(answer, null) },
  };
  for (const [why, files] of Object.entries(unknown)) {
    const c = countsOf(files, now);
    assert.deepEqual([c.red, typeof c.red_why], [null, 'string'], why);
  }
  assert.match(String(countsOf(unknown.failed, now).red_why), /the journal is down/);
  const old = countsOf({ snapshot: { ...snapshot, at: ago(61) }, record: health(answer) }, now);
  assert.deepEqual([old.running, old.red], [null, 1], 'a stale snapshot reads unknown');
});

test('#1416 #1424 the hub lists every deployment by its own copy\'s names and counts, opens each on its first request with its own settings, refuses another host, and stops no listener on its port', { timeout: 300_000 }, async () => {
  /** @type {import('node:child_process').ChildProcess | null} */
  let hub = null;
  /** @type {import('node:child_process').ChildProcess | null} */
  let legacy = null;
  try {
    for (const d of Object.keys(PRODUCTS)) standIn(d);
    fs.writeFileSync(path.join(STATE, 'c', 'snapshot.json'), JSON.stringify({ schema: 2, at: NOW, status: { trains: [{ train: 7, state: 'running' }, { train: 6, state: 'arrived' }] } }));
    const passedBesideRed = { ok: true, data: { findings: [{ id: 'version:x', signal: 'version', severity: 'red', what: 'behind' }], checked: [{ signal: 'deployment_health', ok: true, why: 'passed' }, { signal: 'version', ok: false, why: 'behind' }] } };
    fs.writeFileSync(path.join(STATE, 'c', 'ops-center.json'), JSON.stringify({ calls: { health: passedBesideRed }, health_at: NOW }));
    fs.writeFileSync(path.join(STATE, 'b', 'health.json'), JSON.stringify({ verdict: 'health_passed', version: '0.7.35', sha: 'abc1234', at: NOW }));
    fs.writeFileSync(path.join(STATE, 'b', 'dispatch-paused.json'), JSON.stringify({ owner: 'health', reason: 'a stand-in hold', at: NOW }));
    let out = '';
    hub = spawn(process.execPath, [HUB_A, '--port', '0'], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    hub.stdout?.on('data', (d) => (out += d));
    hub.stderr?.on('data', (d) => (out += d));
    const port = Number((await said(hub, /Factory Center hub on http:\/\/127\.0\.0\.1:(\d+)\//, () => out))[1]);
    const own = { host: `127.0.0.1:${port}` };

    const listed = async () => JSON.parse((await ask(port, { pathname: '/deployments.json', headers: own })).body).deployments;
    const first = await listed();
    assert.deepEqual(first.map((/** @type {any} */ r) => [r.id, r.name, r.repo, r.state, r.open, r.url]), [
      ['a', 'Alpha Works', 'a-owner/a-repo', 'ready', false, '/d/a/'],
      ['b', 'Beta Works', 'b-owner/b-repo', 'ready', false, '/d/b/'],
      ['c', 'c', null, 'no-factory-center', false, null],
    ], 'each named as its own copy reports it, the copy without a Factory Center listed as such');
    assert.deepEqual(first.map((/** @type {any} */ r) => [r.running, r.red]), [[0, null], [0, null], [1, 1]], "the counts from each one's files: health not read where no page opened, a passed deployment check beside a red finding counted");
    assert.equal(JSON.parse((await ask(port, { pathname: '/deployments.json', headers: own })).body).legacy, null);
    const again = await hubRun(['--port', String(port)]);
    assert.deepEqual([again.code, /a hub already serves http:\/\/127\.0\.0\.1:\d+\//.test(again.out)], [0, true], again.out);
    assert.match((await ask(port, { headers: own })).body, /<title>Factory Center<\/title>[\s\S]*fetch\('deployments\.json'\)/, 'the list page draws /deployments.json');

    for (const host of ['evil.test', `evil.test:${port}`, `127.0.0.1:${port + 1}`]) {
      for (const pathname of ['/', '/deployments.json', '/d/b/', '/d/b/view.json']) assert.deepEqual(((r) => [r.status, r.body])(await ask(port, { pathname, headers: { host } })), [403, ''], `${host} ${pathname}`);
    }
    assert.equal((await ask(port, { method: 'POST', pathname: '/d/b/refresh?mode=full', headers: { ...own, origin: 'http://evil.test' } })).status, 403, 'a POST from another origin');
    assert.deepEqual((await listed()).map((/** @type {any} */ r) => r.open), [false, false, false], 'nothing refused started a server');

    assert.deepEqual(((r) => [r.status, r.headers.location])(await ask(port, { pathname: '/?d=b', headers: own })), [302, '/d/b/']);
    assert.deepEqual(((r) => [r.status, r.headers.location])(await ask(port, { pathname: '/d/b', headers: own })), [301, '/d/b/']);
    assert.match(((r) => `${r.status} ${r.body}`)(await ask(port, { pathname: '/d/c/', headers: own })), /^404 c: its copy has no Factory Center/);

    const page = await ask(port, { pathname: '/d/b/', headers: own });
    assert.deepEqual([page.status, /<title>Factory Center<\/title>/.test(page.body)], [200, true]);
    assert.equal((await ask(port, { pathname: '/d/b/core/diff.mjs', headers: own })).status, 200, 'the page\'s module under the prefix');
    assert.match((await ask(port, { pathname: '/d/b/events', headers: own })).body, /^retry: 3000/, 'the event stream through the hub');

    const b = await journalRead(port, 'b');
    assert.deepEqual(b.views.inbox.items.map((/** @type {any} */ x) => x.md), ["b's note"], "B's journal rows by B's install, never A's exported identity");
    const strip = b.views.health;
    const listedB = (await listed())[1];
    assert.deepEqual(strip.checked.find((/** @type {any} */ c) => c.signal === 'deployment_health')?.ok, true, "B's deployment check passed");
    assert.deepEqual([listedB.running, listedB.red, strip.findings.filter((/** @type {any} */ f) => f.severity === 'red').map((/** @type {any} */ f) => f.signal)], [b.views.line.running.length, 1, ['paused']], `B's counts match its page's trains and its health strip, the hold beside the passed check counted: ${listedB.red_why}`);
    assert.deepEqual([record('b').product, record('b').system, record('b').calls.status.data.snapshot.file], [PRODUCTS.b, path.join(PRODUCTS.b, 'rational-trains'), path.join(STATE, 'b', 'snapshot.json')], "B's own copy, on B's snapshot");
    assert.deepEqual((await listed()).map((/** @type {any} */ r) => r.open), [false, true, false]);
    assert.ok(!fs.existsSync(path.join(STATE, 'a', 'ops-center.json')), 'A, not opened, read nothing');

    const a = await journalRead(port, 'a');
    assert.deepEqual([a.views.inbox.items.map((/** @type {any} */ x) => x.md), record('a').system], [["a's note"], path.join(PRODUCTS.a, 'rational-trains')]);

    const childPort = Number(/b: \S+ Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//.exec(out)?.[1]);
    hub.kill('SIGKILL');
    hub = null;
    let gone = false;
    for (let i = 0; i < 100 && !gone; i += 1) {
      await new Promise((res) => setTimeout(res, 100));
      gone = await ask(childPort, { pathname: '/view.json', headers: { host: `127.0.0.1:${childPort}` } }).then(() => false, () => true);
    }
    assert.ok(gone, "a child ends with its hub, even a hub killed outright");

    let alone = '';
    legacy = spawn(process.execPath, [path.join(PRODUCTS.a, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', PRODUCTS.a, '--port', '0'], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    legacy.stdout?.on('data', (d) => (alone += d));
    legacy.stderr?.on('data', (d) => (alone += d));
    const held = Number((await said(legacy, /Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//, () => alone))[1]);
    let view = 0;
    for (let i = 0; i < 600 && view !== 200; i += 1) {
      await new Promise((res) => setTimeout(res, 100));
      view = (await ask(held, { pathname: '/view.json', headers: { host: `127.0.0.1:${held}` } })).status ?? 0;
    }
    const taken = await hubRun(['--port', String(held)]);
    assert.equal(taken.code, 3, taken.out);
    assert.match(taken.out, /held by a-owner\/a-repo's Factory Center started on its own, before the hub, and nothing was stopped: stop it .*moves into \/d\/a\//);
    assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, '.rational-trains', 'factory-hub.json'), 'utf8'))[held].owner, 'a', "the listener's project kept for the browser's state");
    assert.equal((await ask(held, { pathname: '/view.json', headers: { host: `127.0.0.1:${held}` } })).status, 200, 'the old server still serves');
    const ended = new Promise((res) => legacy?.on('exit', res));
    legacy.kill();
    await ended;
    legacy = null;
    hub = spawn(process.execPath, [HUB_A, '--port', String(held)], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let after = '';
    hub.stdout?.on('data', (d) => (after += d));
    await said(hub, /Factory Center hub on/, () => after);
    assert.equal(JSON.parse((await ask(held, { pathname: '/deployments.json', headers: { host: `127.0.0.1:${held}` } })).body).legacy?.owner, 'a', 'the hub on that address names whose the old state is');
    assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, '.rational-trains', 'factory-hub.json'), 'utf8'))[held], undefined, 'taken once: a later server on that port is never named by it');
    hub.kill();
    hub = null;

    const other = http.createServer((req, res) => res.end('hello'));
    await new Promise((res) => other.listen(0, '127.0.0.1', () => res(null)));
    const busy = /** @type {import('node:net').AddressInfo} */ (other.address()).port;
    const refused = await hubRun(['--port', String(busy)]);
    const still = await ask(busy, { headers: { host: `127.0.0.1:${busy}` } });
    other.close();
    assert.deepEqual([refused.code, /held by a program that is not a Factory Center, and nothing was stopped/.test(refused.out), still.body], [1, true, 'hello'], refused.out);
  } finally {
    hub?.kill();
    legacy?.kill();
    for (const dir of MADE) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const CHILD = `import http from 'node:http';
const hub = Number(process.argv[process.argv.indexOf('--hub') + 1]);
const server = http.createServer((req, res) => {
  if (req.url === '/die') process.exit(1);
  if (req.url === '/cut') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('retry: 3000\\n\\n');
    return void setTimeout(() => res.socket.destroy(), 50);
  }
  res.end(JSON.stringify({ url: req.url, host: req.headers.host, origin: req.headers.origin ?? null, referer: req.headers.referer ?? null, hub }));
});
console.log('reading its copy');
server.listen(0, '127.0.0.1', () => console.log('12:00:00 Factory Center on http://127.0.0.1:' + server.address().port + '/'));
setInterval(() => { try { process.kill(hub, 0); } catch { process.exit(0); } }, 500);
`;
const PAGE = "<title>Factory Center</title><script>fetch('view.json')</script>";

/** @param {string} dir @param {{ child?: string, page?: string, deployment?: string, names?: [string, string] }} o */
function copyAt(dir, { child, page, deployment, names }) {
  const ops = path.join(dir, 'train', 'ops');
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  if (child === undefined) return dir;
  fs.mkdirSync(ops, { recursive: true });
  fs.writeFileSync(path.join(ops, 'server.mjs'), child);
  if (page) fs.writeFileSync(path.join(ops, 'index.html'), page);
  if (deployment !== undefined) fs.writeFileSync(path.join(dir, 'lib', 'files.mjs'), `console.log(${JSON.stringify(deployment)});\n`);
  if (names) fs.writeFileSync(path.join(dir, 'lib', 'config.mjs'), `console.log(process.argv[2] === 'repo' ? ${JSON.stringify(names[1])} : ${JSON.stringify(names[0])});\n`);
  return dir;
}

/** @param {number} port @param {string} pathname @param {{ method?: string, headers?: Record<string, string>, wait?: number }} [o] @returns {Promise<{ status?: number, headers: http.IncomingHttpHeaders, body: string, complete: boolean, timedOut: boolean }>} */
const call = (port, pathname, { method = 'GET', headers = {}, wait = 10_000 } = {}) => new Promise((resolve, reject) => {
  let timedOut = false;
  const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('error', () => {});
    res.on('close', () => resolve({ status: res.statusCode, headers: res.headers, body, complete: res.complete, timedOut }));
  });
  req.setTimeout(wait, () => {
    timedOut = true;
    req.destroy();
  });
  req.on('error', reject);
  req.end();
});

/** @param {() => boolean} done @param {string} what */
async function until(done, what) {
  for (let i = 0; i < 100 && !done(); i += 1) await new Promise((res) => setTimeout(res, 100));
  assert.ok(done(), what);
}

/** @param {(req: http.IncomingMessage, res: http.ServerResponse) => void} handler @returns {Promise<http.Server>} */
const listening = (handler) => new Promise((res) => {
  const s = http.createServer(handler);
  s.listen(0, '127.0.0.1', () => res(s));
});
const portOf = (/** @type {http.Server} */ s) => /** @type {import('node:net').AddressInfo} */ (s.address()).port;
const closed = (/** @type {http.Server} */ s) => new Promise((res) => s.close(() => res(null)));

// protects: the hub's and the Factory Center's flags are read as their usage says, a bad one refused with it, the --hub id a positive integer (#1416, #1495)
test('#1495 the hub and the Factory Center read their flags, and refuse a bad one with their usage', () => {
  assert.deepEqual(argsOf([]), { products: [], port: 8787 });
  assert.deepEqual(argsOf(['--product', 'x', '--port', '0', '--product', 'y']), { products: [path.resolve('x'), path.resolve('y')], port: 0 });
  for (const bad of [['--port', '65536'], ['--port', 'x'], ['--product'], ['--what', '1']]) assert.throws(() => argsOf(bad), /^Error: usage: node train\/ops\/hub\.mjs/, bad.join(' '));

  const empty = tmp('server-args');
  try {
    const server = (/** @type {string[]} */ args) => ((r) => [r.status, r.stderr.trim()])(spawnSync(process.execPath, [path.join(ROOT, 'train', 'ops', 'server.mjs'), ...args], { encoding: 'utf8', timeout: 30_000 }));
    assert.deepEqual(server(['--hub']), [2, 'usage: node train/ops/server.mjs [--product DIR] [--port N] [--hub PID]; not "--hub"']);
    assert.deepEqual(server(['--hub', '0']), [2, `--hub is the hub's process id, not "0"`]);
    assert.deepEqual(server(['--hub', '1.5']), [2, `--hub is the hub's process id, not "1.5"`]);
    assert.deepEqual(server(['--port', '70000']), [2, '--port is a port number, not "70000"']);
    assert.deepEqual(server(['--product', empty, '--port', '0', '--hub', '42']), [2, `${empty} holds no copy of Rational Trains with the Factory Center (rational-trains/train/ops/server.mjs): install or update its copy`], 'good flags read, the product without a copy refused');
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

// protects: each project is found once, by its dispatcher line or its state folder, its checkout from git, and listed with the reason it cannot open (#1416, #1495)
test('#1495 discover finds each deployment once from the schedule and the state folders, and listed says why one cannot open', async () => {
  const home = tmp('discover');
  const copies = tmp('discover-copies');
  try {
    const root = path.join(home, '.rational-trains');
    const reserved = RESERVED_DEPLOYMENTS[0];
    for (const d of ['c', 'Not_A_Name', reserved]) fs.mkdirSync(path.join(root, 'deployments', d), { recursive: true });
    for (const d of ['c', 'Not_A_Name', reserved]) fs.writeFileSync(path.join(root, 'deployments', d, 'install.json'), JSON.stringify({ id: '0c0c0c0c' }));
    fs.writeFileSync(path.join(root, 'snapshot.json'), '{}');
    const at = (/** @type {string} */ dir, /** @type {string} */ tail) => `4-59/20 * * * * ${dir}/train/dispatch.sh --tick >> /dev/null 2>&1  ${TAG}${tail}`;
    const schedule = [at('/sys/a', ', deployment a'), at('/sys/first', ''), at(`/sys/${reserved}`, `, deployment ${reserved}`), at('/sys/b', ', deployment b'), at('/sys/b2', ', deployment b'), 'MAILTO=""'].join('\n');
    const tops = /** @type {Record<string, string>} */ ({ '/sys/a': '/checkouts/a', '/sys/b2': '/checkouts/b' });
    const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'crontab' ? { status: 0, stdout: `${schedule}\n`, stderr: '', error: null } : tops[args[1]] ? { status: 0, stdout: `${tops[args[1]]}\n`, stderr: '', error: null } : { status: 128, stdout: '', stderr: 'not a git repository', error: null });
    const { projects, unread } = discover({ home, env: { DISPATCH_CRONTAB: 'crontab' }, run });
    assert.deepEqual(projects.map((p) => [p.id, p.deployment, p.checkout, p.from]), [['a', 'a', '/checkouts/a', 'schedule'], ['first', null, null, 'schedule'], ['b', 'b', '/checkouts/b', 'schedule'], ['c', 'c', null, 'state']]);
    assert.deepEqual(unread, []);
    const failed = discover({ home: copies, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'crontab: permission denied', error: null }) });
    assert.deepEqual([failed.projects, failed.unread], [[], ['the schedule: crontab -l failed (crontab: permission denied)']]);

    const p = { id: 'x', deployment: 'x', from: 'schedule' };
    const nested = path.join(copies, 'nested');
    copyAt(path.join(nested, 'rational-trains'), { child: '', page: PAGE });
    const states = [null, copyAt(path.join(copies, 'none'), {}), copyAt(path.join(copies, 'unpaged'), { child: '' }), copyAt(path.join(copies, 'absolute'), { child: '', page: "fetch('/view.json')" }), nested].map((checkout) => listedOf({ ...p, checkout }));
    assert.deepEqual(states.map((l) => [l.state, l.server && path.relative(copies, l.server)]), [['no-checkout', null], ['no-factory-center', null], ['older', 'unpaged/train/ops/server.mjs'], ['older', 'absolute/train/ops/server.mjs'], ['ready', 'nested/rational-trains/train/ops/server.mjs']]);
    assert.deepEqual(states.map((l) => typeof l.why), ['string', 'string', 'string', 'string', 'object']);

    const products = await Promise.all([copyAt(path.join(copies, 'named'), { child: '', page: PAGE, deployment: 'named-one' }), copyAt(path.join(copies, 'First'), { child: '', page: PAGE, deployment: '' }), copyAt(path.join(copies, 'Bad Name!'), { child: '', page: PAGE, deployment: 'Not A Name' }), path.join(copies, 'Plain Dir')].map(productOf));
    assert.deepEqual(products.map((l) => [l.id, l.deployment, l.from]), [['named-one', 'named-one', '--product'], ['first', null, '--product'], ['bad-name-', 'Not A Name', '--product'], ['plain-dir', null, '--product']]);
  } finally {
    for (const dir of [home, copies]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a held port is named for what holds it, the stand-alone server's project kept once and only while recent, nothing ever stopped (#1424, #1495)
test('#1495 holderOf tells a hub from a Factory Center from anything else, conflict keeps a sole owner, taken hands it over once while recent', async () => {
  const home = tmp('conflict');
  const servers = await Promise.all([
    listening((req, res) => res.end(req.url === '/deployments.json' ? '{"deployments":[]}' : '')),
    listening((req, res) => {
      res.writeHead(req.url === '/view.json' ? 200 : 404);
      res.end(req.url === '/view.json' ? JSON.stringify({ views: { line: { meta: { repo: 'o/good' } } } }) : 'no');
    }),
    listening((req, res) => {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'no data yet' }));
    }),
    listening((req, res) => res.end('hello')),
    listening(() => {}),
  ]);
  const [hubAt, fcAt, emptyAt, otherAt, goneAt] = servers.map(portOf);
  await closed(servers[4]);
  try {
    assert.deepEqual(await Promise.all([hubAt, fcAt, emptyAt, otherAt, goneAt].map(holderOf)), [{ kind: 'hub' }, { kind: 'factory-center', repo: 'o/good' }, { kind: 'factory-center', repo: null }, { kind: 'unknown' }, { kind: 'unknown' }]);
    const record = path.join(home, 'state', 'factory-hub.json');
    const rows = (/** @type {{ id: string, repo: string | null }[]} */ r) => async () => r;
    assert.deepEqual(await conflict(hubAt, rows([]), record), { code: 0, line: `a hub already serves http://127.0.0.1:${hubAt}/: open that` });
    assert.equal((await conflict(otherAt, rows([]), record)).code, 1);
    const owned = await conflict(fcAt, rows([{ id: 'good', repo: 'o/good' }, { id: 'b', repo: 'o/b' }]), record);
    assert.deepEqual([owned.code, owned.line.includes("o/good's Factory Center"), owned.line.endsWith('moves into /d/good/')], [3, true, true]);
    assert.equal(JSON.parse(fs.readFileSync(record, 'utf8'))[fcAt].owner, 'good');
    const twice = await conflict(fcAt, rows([{ id: 'good', repo: 'o/good' }, { id: 'again', repo: 'o/good' }]), record);
    assert.deepEqual([twice.code, twice.line.includes('moves'), JSON.parse(fs.readFileSync(record, 'utf8'))[fcAt]], [3, false, undefined], 'two owners prove neither');
    assert.match((await conflict(emptyAt, rows([]), record)).line, /^port \d+ is held by a Factory Center started on its own/);
    const blocker = path.join(home, 'a-file');
    fs.writeFileSync(blocker, '');
    assert.equal((await conflict(fcAt, rows([{ id: 'good', repo: 'o/good' }]), path.join(blocker, 'factory-hub.json'))).line.includes('moves'), false, 'an owner not written is not promised');

    const at = (/** @type {number} */ hoursAgo) => new Date(Date.now() - hoursAgo * 3600_000).toISOString();
    fs.writeFileSync(record, JSON.stringify({ 1: { owner: 'good', repo: 'o/good', at: at(1) }, 2: { owner: 'old', repo: 'o/old', at: at(25) } }));
    assert.deepEqual([takenOf(record, 1)?.owner, takenOf(record, 1), takenOf(record, 2), takenOf(record, 3), JSON.parse(fs.readFileSync(record, 'utf8'))], ['good', null, null, null, {}]);
    assert.equal(takenOf(path.join(home, 'missing.json'), 1), null);
  } finally {
    await Promise.all(servers.slice(0, 4).map(closed));
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: a malformed address answers 400 and the hub keeps serving; a child that dies, never starts or cuts its answer short ends that request only, and is started again on the next (#1495)
test('#1495 the hub survives a bad URL and a dead child, cuts a cut answer short, and starts a child again after it died', { timeout: 120_000 }, async () => {
  const home = tmp('hub-in-process');
  const copies = tmp('hub-copies');
  /** @type {http.Server | null} */
  let server = null;
  const hub = hubOf({
    home,
    env: {},
    run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }),
    asked: await Promise.all([
      copyAt(path.join(copies, 'good'), { child: CHILD, page: PAGE, deployment: 'good', names: ['Good Works', 'o/good'] }),
      copyAt(path.join(copies, 'dead'), { child: "console.error('broken copy'); process.exit(1);\n", page: PAGE }),
      copyAt(path.join(copies, 'silent'), { child: 'setTimeout(() => {}, 60_000);\n', page: PAGE, deployment: '' }),
      copyAt(path.join(copies, 'older'), { child: '', page: "fetch('/view.json')" }),
      copyAt(path.join(copies, 'gone'), { child: CHILD, page: PAGE }),
    ].map(productOf)),
  });
  try {
    const served = await serve(hub, 0);
    assert.ok('server' in served, JSON.stringify(served));
    server = served.server;
    const port = served.port;
    const got = async (/** @type {string} */ pathname, /** @type {{ method?: string, headers?: Record<string, string>, wait?: number }} */ o = {}) => ((r) => [r.status, r.body])(await call(port, pathname, o));

    assert.deepEqual(await got('/', { headers: { host: 'evil.test' } }), [403, '']);
    assert.deepEqual(await got('/d/%/'), [400, 'not a project id: / lists them\n'], 'a malformed escape (C10)');
    assert.deepEqual(await got('/d/%E0%A4%A/view.json'), [400, 'not a project id: / lists them\n']);
    assert.deepEqual(await got('//['), [400, 'not an address this hub reads: / lists the projects\n']);
    assert.match((await got('/'))[1], /<title>Factory Center<\/title>/, 'still serving');
    assert.deepEqual(((r) => [r.status, r.headers.location])(await call(port, '/?d=good')), [302, '/d/good/']);
    assert.deepEqual(((r) => [r.status, r.headers.location])(await call(port, '/d/good?x=1')), [301, '/d/good/?x=1']);
    assert.deepEqual(await got('/d/nope/'), [404, 'no such project here: / lists them\n']);
    assert.match((await got('/d/older/'))[1], /^older: its copy is older than the hub/);

    const rows = JSON.parse((await got('/deployments.json'))[1]);
    assert.deepEqual(rows.deployments.map((/** @type {any} */ r) => [r.id, r.name, r.repo, r.state, r.open, r.url]), [
      ['good', 'Good Works', 'o/good', 'ready', false, '/d/good/'],
      ['dead', 'dead', null, 'ready', false, '/d/dead/'],
      ['first', 'first', null, 'ready', false, '/d/first/'],
      ['older', 'older', null, 'older', false, null],
      ['gone', 'gone', null, 'ready', false, '/d/gone/'],
    ]);
    assert.equal(rows.legacy, null);

    const own = `http://127.0.0.1:${port}`;
    const echo = JSON.parse((await got('/d/good/echo?q=1', { method: 'POST', headers: { origin: own, referer: `${own}/d/good/` } }))[1]);
    const child = Number(echo.host.split(':')[1]);
    assert.deepEqual(echo, { url: '/echo?q=1', host: `127.0.0.1:${child}`, origin: `http://127.0.0.1:${child}`, referer: null, hub: process.pid }, "the child's own host and origin, no referer");
    assert.equal(JSON.parse((await got('/deployments.json'))[1]).deployments[0].open, true);

    const cut = await call(port, '/d/good/cut', { wait: 5000 });
    assert.deepEqual([cut.status, cut.body, cut.complete, cut.timedOut], [200, 'retry: 3000\n\n', false, false], 'an answer cut upstream is cut to the browser, never left open (C11)');

    assert.equal((await got('/d/good/die'))[0], 502, 'the child died answering');
    await until(() => !hub.kids.has('good'), 'a dead child is forgotten');
    const again = JSON.parse((await got('/d/good/echo'))[1]);
    assert.notEqual(Number(again.host.split(':')[1]), child, 'the next request starts it again');

    assert.match((await got('/d/dead/x'))[1], /^dead: its Factory Center did not start: exited 1: broken copy/);
    hub.startMs = 300;
    assert.match((await got('/d/first/x'))[1], /^first: its Factory Center did not start: no address in 0\.3 s/);
    hub.startMs = 60_000;
    fs.rmSync(path.join(copies, 'gone'), { recursive: true, force: true });
    assert.match((await got('/d/gone/x'))[1], /^gone: its Factory Center did not start: .*ENOENT/, 'a checkout removed while the hub runs');
    assert.match((await got('/'))[1], /<title>Factory Center<\/title>/, 'still serving');

    assert.deepEqual(await serve(hubOf({ home, env: {} }), port), { code: 0, line: `a hub already serves http://127.0.0.1:${port}/: open that` });
    const procs = [...hub.kids.values()].map((k) => k.proc);
    endChildren(hub);
    await until(() => procs.every((p) => p.exitCode !== null || p.signalCode !== null), 'every child ends with the hub');
  } finally {
    for (const { proc } of hub.kids.values()) proc.kill('SIGKILL');
    if (server) await closed(server);
    for (const dir of [home, copies]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: [1835-3a41e2] a --product copy updated to a newer release keeps showing the state and deployment it had at the hub's start
test('[1835-3a41e2] a --product entry is listed and asked again at each refresh, a failed ask keeping its name, a discovered project back once no copy overrides it', { timeout: 60_000 }, async () => {
  const home = tmp('hub-refresh');
  fs.mkdirSync(path.join(home, '.rational-trains', 'deployments', 'before'), { recursive: true });
  fs.writeFileSync(path.join(home, '.rational-trains', 'deployments', 'before', 'install.json'), JSON.stringify({ id: '0b0b0b0b' }));
  const copies = tmp('hub-refresh-copies');
  const dir = path.join(copies, 'updated');
  /** @type {http.Server | null} */
  let server = null;
  const hub = hubOf({ home, env: {}, run: () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null }), asked: [await productOf(copyAt(dir, { child: '', page: "fetch('/view.json')", deployment: 'before' }))] });
  try {
    const served = await serve(hub, 0);
    assert.ok('server' in served, JSON.stringify(served));
    server = served.server;
    const port = served.port;
    const rows = async () => JSON.parse((await call(port, '/deployments.json')).body).deployments.map((/** @type {any} */ r) => [r.id, r.state]);
    assert.deepEqual(await rows(), [['before', 'older']]);
    copyAt(dir, { child: '', page: PAGE, deployment: 'after' });
    assert.deepEqual(await rows(), [['before', 'older']], 'within 30 s the list stands');
    hub.foundAt = 1;
    assert.deepEqual(await rows(), [['before', 'ready']], 'its state at once');
    await hub.asking;
    assert.deepEqual(await rows(), [['before', 'no-checkout'], ['after', 'ready']], 'its deployment once asked again, the discovered one back');
    fs.writeFileSync(path.join(dir, 'lib', 'files.mjs'), 'process.exit(1);\n');
    hub.foundAt = 1;
    await rows();
    await hub.asking;
    assert.deepEqual(await rows(), [['before', 'no-checkout'], ['after', 'ready']], 'a copy that did not answer keeps its name');
  } finally {
    if (server) await closed(server);
    for (const d of [home, copies]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: [2091-08bc2b] the one project of a machine opens at once from /, and every other count of projects, a project not ready or /?list shows the list
test('[2091-08bc2b] GET / answers 302 to the one ready project, the list for two, none or one not ready, and /?list the list always', { timeout: 60_000 }, async () => {
  const home = tmp('hub-one');
  const copies = tmp('hub-one-copies');
  const noSchedule = () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null });
  const ready = (/** @type {string} */ id) => productOf(copyAt(path.join(copies, id), { child: CHILD, page: PAGE, deployment: id }));
  const older = await productOf(copyAt(path.join(copies, 'older'), { child: '', page: "fetch('/view.json')", deployment: 'older' }));
  /** @type {http.Server[]} */
  const servers = [];
  try {
    const rootOf = async (/** @type {any[]} */ asked, /** @type {string} */ pathname = '/') => {
      const served = await serve(hubOf({ home, env: {}, run: noSchedule, asked }), 0);
      assert.ok('server' in served, JSON.stringify(served));
      servers.push(served.server);
      const r = await call(served.port, pathname);
      return [r.status, r.headers.location ?? null, /<title>Factory Center<\/title>/.test(r.body)];
    };
    const one = [await ready('solo')];
    assert.deepEqual(await rootOf(one), [302, '/d/solo/', false], 'one ready project opens at once');
    assert.deepEqual(await rootOf(one, '/?list'), [200, null, true], '/?list shows the list always');
    assert.deepEqual(await rootOf([...one, await ready('pair')]), [200, null, true], 'two projects: the list');
    assert.deepEqual(await rootOf([]), [200, null, true], 'no project: the list');
    assert.deepEqual(await rootOf([older]), [200, null, true], 'one project that cannot open: the list, with its reason');
  } finally {
    await Promise.all(servers.map(closed));
    for (const d of [home, copies]) fs.rmSync(d, { recursive: true, force: true });
  }
});

const HUB_PAGE = fs.readFileSync(path.join(ROOT, 'train/ops/hub.html'), 'utf8');

// protects: [2091-106f98] the hub's list drawn bare, without its counts, or with an unknown count shown as a number and no reason
test('[2091-106f98] GET / serves hub.html in the Factory Center\'s palette and logo, a framed row per project with its counts, a reason where either is unknown or it cannot open', () => {
  const page = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
  for (const v of ['--bg:#f6f5f1', '--panel:#ffffff', '--bg:#1a1917', '--red:#e57368']) assert.ok(page.includes(v) && HUB_PAGE.includes(v), `the page's palette, light and dark: ${v}`);
  assert.match(HUB_PAGE, /@media \(prefers-color-scheme: dark\)/);
  assert.match(HUB_PAGE, /<h1><svg class="logo"[^]*?<span>Factory Center<\/span><\/h1>\s*<div class="panel" id="list">/, 'the logo and "Factory Center" over the framed panel');
  assert.match(HUB_PAGE, /\.panel\{[^}]*border:1px solid var\(--line\);border-radius:12px/);
  assert.match(HUB_PAGE, /fetch\('deployments\.json'\)/, 'its list by a relative path');
  assert.match(HUB_PAGE, /said\('No project on this machine\.'\)/);
  assert.match(HUB_PAGE, /could not be read \(\$\{error\.message\}\): a proxy in front of the hub must pass \/deployments\.json/);

  const lines = ['esc', 'count', 'rowOf'].map((name) => HUB_PAGE.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0] ?? assert.fail(`hub.html's ${name}`));
  const rowOf = new Function(`${lines.join('\n')} return rowOf;`)();
  const red = rowOf({ name: 'Alpha <b>', repo: 'a-owner/a-repo', url: '/d/a/', running: 2, red: 3 });
  assert.deepEqual([red.startsWith('<a class="row" href="/d/a/">'), red.includes('Alpha &lt;b&gt;'), red.includes('a-owner/a-repo'), red.includes('<span class="pill">2 running</span>'), red.includes('<span class="pill bad">3 red</span>')], [true, true, true, true, true]);
  assert.ok(rowOf({ name: 'B', url: '/d/b/', running: 0, red: 0 }).includes('<span class="pill">0 red</span>'), 'no red pill at 0');
  const unknown = rowOf({ name: 'C', url: '/d/c/', running: null, running_why: 'no snapshot', red: null, red_why: 'health not read yet' });
  assert.ok(unknown.includes('? running</span><span class="why">no snapshot</span>') && unknown.includes('? red</span><span class="why">health not read yet</span>'), unknown);
  const shut = rowOf({ name: 'D', url: null, why: 'its copy has no Factory Center', running: 1, red: 1 });
  assert.deepEqual([shut.startsWith('<div class="row off">'), shut.includes('its copy has no Factory Center'), shut.includes('running')], [true, true, false], 'a project that cannot open shows its why');
});

// protects: [2091-92b3ee] the hub's list behind a read-only proxy: it reads, never posts
test('[2091-92b3ee] hub.html POSTs nothing', () => {
  assert.doesNotMatch(HUB_PAGE, /method:\s*['"]POST['"]/i);
  assert.equal(HUB_PAGE.match(/fetch\(/g)?.length, 1, 'one read, deployments.json');
});

// protects: [2091-53fa1d] the switcher by the logo hidden without a word when the hub's list cannot be read
test('[2091-53fa1d] the switcher reads "projects: not read" with the failure and the proxy hint when ../../deployments.json fails, and the list again once it reads', async () => {
  const page = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
  const lines = ['hubList', 'projectsMissing'].map((name) => page.match(new RegExp(`^const ${name} = .*$`, 'm'))?.[0] ?? assert.fail(`index.html's ${name}`));
  /** @type {() => Promise<Response>} */
  let answer = async () => new Response('');
  /** @type {string[]} */
  const asked = [];
  const { hubList, projectsMissing } = new Function('fetch', `${lines.join('\n')} return { hubList, projectsMissing };`)((/** @type {string} */ u) => (asked.push(u), answer()));
  const said = async () => {
    const L = await hubList();
    return L.failed ? projectsMissing(L.failed) : L.deployments.map((/** @type {any} */ d) => d.id);
  };
  answer = async () => new Response('not here', { status: 404 });
  assert.equal(await said(), "the hub's list, ../../deployments.json, could not be read (HTTP 404): a proxy in front of the hub must pass /deployments.json");
  answer = async () => new Response('<!doctype html><title>Sign in</title>', { status: 200, headers: { 'content-type': 'text/html' } });
  assert.match(await said(), /could not be read \(an answer that is not the list\)/, "a proxy's sign-in page");
  answer = async () => {
    throw new TypeError('Failed to fetch');
  };
  assert.match(await said(), /could not be read \(Failed to fetch\)/);
  answer = async () => Response.json({ deployments: [{ id: 'a' }], legacy: null });
  assert.deepEqual(await said(), ['a'], 'a later good read');
  assert.deepEqual([...new Set(asked)], ['../../deployments.json']);

  const read = page.match(/async function readProjects\(\) \{\n([^]*?)\n\}/)?.[1] ?? '';
  assert.match(read, /if \(L\.failed\) return projectsUnread\(projectsMissing\(L\.failed\)\);\n {2}HUBLIST = L;/, 'a failure shows the reason, a good read the list');
  const unread = page.match(/function projectsUnread\(said\) \{\n([^]*?)\n\}/)?.[1] ?? '';
  assert.match(unread, /\$\('#projects'\)\.hidden = false;/);
  assert.match(unread, /\$\('#prjNow'\)\.textContent = 'projects: not read';/);
  assert.match(page, /function renderProjects\(\) \{\n {2}const L = HUBLIST\.deployments;\n {2}\$\('#projects'\)\.hidden = false;\n {2}\$\('#projects'\)\.title = PROJECTS_SAID;/, 'the list puts its own hover back');
});
