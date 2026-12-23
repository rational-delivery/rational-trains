// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { loadSqlite, openDatabase } from '../../lib/sqlite.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { trainStateRow } from '../../quality/journal.mjs';
import { readyJournal } from '../../quality/sqlite-journal.mjs';
import { journalFile, pulledTables } from '../../quality/sqlite-schema.mjs';
import { memoryOf, tellHealth } from '../../train/health-told.mjs';
import { logOf, main as pullMain, RECORD } from '../../train/journal-pull-schedule.mjs';
import { healthOf, journalReads, journalUnread, machineReads } from '../../train/status/health-view.mjs';
import { healthNow } from '../../train/status/mcp-server.mjs';

const H = 3600e3;
const NOW = Date.now();
const at = (/** @type {number} */ ms) => new Date(ms).toISOString();
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `health-unread-1377-${name}-`));
const off = { from: 'off', why: 'not read here' };
const base = (/** @type {number} */ now) => ({ now: new Date(now), clock: null, health: off, versions: off, lastTick: null, beats: off, log: off, paused: off, journal: { from: 'journal' }, pull: off, lastGood: null, reviewers: off, costs: off, nightly: off, usage: off, trains: off, newest: off, probes: off, rides: off, reserves: { fiveHour: 10, weekly: 10 }, repo: REPO });
const checkOf = (/** @type {any} */ h, /** @type {string} */ signal) => h.checked.find((/** @type {any} */ c) => c.signal === signal);
const of = (/** @type {any} */ h, /** @type {string} */ signal) => h.findings.filter((/** @type {any} */ f) => f.signal === signal);

/** Each tick's health through tellHealth, its notices counted. @param {any[]} healths */
async function told(healths) {
  const dir = tmp('told');
  /** @type {string[]} */
  const said = [];
  let t = NOW;
  for (const h of healths) await tellHealth({ dir, health: async () => h, notice: (n) => said.push(n.text), now: () => new Date((t += 60_000)) });
  return { said, memory: memoryOf(dir) };
}

/** A failure every 30 min over the day before `now`, and the push that opened the outage 25 h before it. @param {number} now */
const outage = (now) => [...Array.from({ length: 48 }, (_, i) => ({ target: 'app', recorded_at: at(now - i * 0.5 * H - 60_000), ok: false, reason: 'HTTP 502' })), { target: 'app', recorded_at: at(NOW - 25 * H), ok: false, since: at(NOW - 25.5 * H) }];

const USAGE = [
  { read_id: 'm2', account: 'main', recorded_at: at(NOW - H), source: 'gate', usage_from: 'unreadable' },
  { read_id: 'm1', account: 'main', recorded_at: at(NOW - 2 * H), source: 'gate', usage_from: 'unreadable' },
  { read_id: 'f2', account: 'family', recorded_at: at(NOW - 1.5 * H), source: 'gate', usage_from: 'unreadable' },
  { read_id: 'f1', account: 'family', recorded_at: at(NOW - 3 * H), reading_at: at(NOW - 3 * H), source: 'gate', usage_from: 'live', five_hour_left_pct: 70, five_hour_resets_at: at(NOW + H), weekly_left_pct: 60, weekly_resets_at: at(NOW + 50 * H) },
];
const PROBES = [
  ...outage(NOW).map((r, i) => ({ ...r, pushed: i === 48 ? 'down' : null })),
  { target: 'app', recorded_at: at(NOW - 26 * H), ok: true },
  { target: 'gone', recorded_at: at(NOW - 72 * H), ok: false, pushed: 'down', since: at(NOW - 73 * H) },
];
const restOf = (/** @type {any} */ v) => (v == null ? null : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? String(Date.parse(v) / 1000) : String(v));

// protects: an account whose usage reads unreadable told above its reserves, or an outage's pushed start lost past the day's window, on either store (#1377 C23, C24)
test('#1377 health on both stores: unreadable newest usage is ok null; a probe outage keeps the start its push named a day ago', async () => {
  const fx = fixtureJournal({ rows: { usage_reads: USAGE.map((r) => ({ ...r, repo: REPO })), probe_runs: PROBES.map((r) => ({ ...r, latency_ms: 40, repo: REPO })) } });
  const ride = async () => ({ rungs: [] });
  const sqlite = await journalReads({ ask: async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql) }), ride });
  const rest = await journalReads({ ask: async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, restOf(v)]))) }), ride });
  fx.close();
  for (const reads of [sqlite, rest]) {
    const h = healthOf({ ...base(NOW), usage: reads.usage, probes: reads.probes });
    assert.deepEqual([checkOf(h, 'usage').ok, of(h, 'usage')], [null, []]);
    assert.match(checkOf(h, 'usage').why, /newest usage reading of main, family in usage_reads_latest is unreadable/);
    assert.deepEqual(of(h, 'probe').map((/** @type {any} */ f) => [f.id, f.since]), [[`probe:app:${at(NOW - 25.5 * H)}`, at(NOW - 25.5 * H)]], 'a target pushed down 3 days ago and not probed since is not counted');
  }
  const live = healthOf({ ...base(NOW), usage: { from: 'u', value: [USAGE[3]] } });
  assert.equal(checkOf(live, 'usage').ok, true);
});

// protects: a stale copy's old rows pushed as a red "no journal row" finding, or the health reads silent on the copy's age (#1444 C6)
test('#1444 journal signals read from a stale local copy are ok null, never a finding or a push, and the reads carry its freshness', async () => {
  const fx = fixtureJournal({ rows: { trains: [trainStateRow({ train: 9444, state: 'running', source: 'fixture', recordedAt: at(NOW - 5 * H) })].map((r) => ({ ...r, repo: REPO })) } });
  const ride = async () => ({ rungs: [] });
  const synced = { store: 'sqlite', synced_at: at(NOW - 4 * H), stale: false, why: null };
  const read = (/** @type {Record<string, unknown>} */ copy) => journalReads({ ask: async (view, sql) => ({ journal: { read: view, ...synced, ...copy }, rows: fx.query(sql) }), ride });
  const [fresh, stale] = [await read({}), await read({ stale: true, why: 'the local copy was last synced 4 h ago' })];
  fx.close();
  const [live, old] = [fresh, stale].map((reads) => healthOf({ ...base(NOW), trains: reads.trains, newest: reads.newest }));
  assert.equal(of(live, 'journal_rows').length, 1, 'read fresh, the same rows are a finding');
  assert.deepEqual([of(old, 'journal_rows'), checkOf(old, 'journal_rows').ok], [[], null]);
  assert.match(checkOf(old, 'journal_rows').why, /^trains_latest was read from a stale local copy: the local copy was last synced 4 h ago$/);
  assert.deepEqual([stale.freshness?.stale, stale.freshness?.synced_at], [true, at(NOW - 4 * H)]);
  assert.deepEqual((await told([old])).said, []);
});

// protects: a probe outage past a day pushed again as new on every tick (#1377 C24)
test('#1377 25 h of probe failures whose pushed row is older than the day keep one id, one push', async () => {
  const ticks = [0, 1, 2].map((h) => NOW + h * H).map((now) => healthOf({ ...base(now), probes: { from: 'p', value: outage(now) } }));
  assert.equal(new Set(ticks.map((h) => of(h, 'probe')[0].id)).size, 1);
  assert.deepEqual((await told(ticks)).said, ['🔴 health: app is down: HTTP 502']);
});

// protects: a recovery dropped untold, told on one passing read, or said again (#1377 C26, #1545)
test('#1545 a cleared finding is one row, after two passing reads, and never said again', async () => {
  const red = { id: 'probe:app:x', signal: 'probe', severity: 'red', what: 'app is down', since: null, link: null, source: 'p' };
  const health = (/** @type {any[]} */ findings) => ({ findings, checked: [{ signal: 'probe', ok: !findings.length, why: '', revision: 1 }] });
  const once = await told([health([red]), health([]), health([]), health([])]);
  assert.deepEqual([once.said, once.memory.told], [['🔴 health: app is down', '✅ health, cleared: app is down'], {}]);
});

// protects: each merge to main while a train holds the dispatcher back told as a new version incident (#1377 L12)
test('#1377 three main moves while a train holds the dispatcher give one version id, one push', async () => {
  const versions = (/** @type {number} */ i) => ({ from: 'snapshot', value: { rt: null, main: { version: `0.9.${i}`, sha: `ma1n000${i}` }, dispatcher: { installed: true, version: '0.9.0', behind: i, sha: 'd15ba7c0', movedAt: at(NOW - (4 - i) * H), endedAt: null, minutes: [6, 26, 46] }, train: { number: 900, version: '0.9.9', mark: '🚅' } } });
  const ticks = [1, 2, 3].map((i) => healthOf({ ...base(NOW), versions: versions(i) }));
  assert.deepEqual(ticks.map((h) => of(h, 'version')[0].id), Array(3).fill('version:d15ba7c0'));
  assert.equal((await told(ticks)).said.filter((s) => !s.includes('the upgrade to')).length, 1, "the upgrade window's info is its own notice (#2213)");
});

// protects: a reviewer's failure streak longer than the last 5 cars given a new id with every failing car (#1377 L16)
test('#1377 seven failed cars, then an eighth, keep the same reviewer id and since', () => {
  const car = (/** @type {number} */ pr) => ({ reviewer_key: 'kimi_agentic', pr, landed_at: at(NOW - (110 - pr) * H), failed: 'quota' });
  const runs = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => car(100 + n - i));
  const [seven, eight] = [7, 8].map((n) => of(healthOf({ ...base(NOW), reviewers: { from: 'r', value: runs(n) } }), 'reviewers')[0]);
  assert.deepEqual([seven.id, seven.since], ['reviewers:kimi_agentic:101', at(NOW - 9 * H)]);
  assert.deepEqual([eight.id, eight.since], [seven.id, seven.since]);
});

const M = 60_000;
const KEY = 'example-project.example_dataset';
const SOURCE = `${KEY} ${REPO}`;
const PULL = JSON.stringify({ dataset: KEY, repo: REPO, first: true, source: SOURCE, script: '/x/train/journal-pull-schedule.mjs', node: process.execPath });
const CLOUD = () => ({ get: () => null, atLevel: () => 'example-project' });
const LOCAL = () => ({ get: () => null, atLevel: () => 'none' });
const REFUSED = 'FAIL  journal /s/journal.sqlite: a journal written here is refused';
const failed = (/** @type {number} */ ms, detail = REFUSED) => [detail, `FAIL  ${at(ms)} 1 journal(s) from ${KEY}, failed: /s/journal.sqlite`];
const ok = (/** @type {number} */ ms) => `OK    ${at(ms)} 1 journal(s) from ${KEY}`;
const SKIP = `SKIP  a pull of ${KEY} still runs: this one is left to the next`;
const HEAL = 'HEAL  journal /s/journal.sqlite: a copy written here since 2026-11-20, set aside whole';

/** @param {string} dir @param {string} synced */
function copyAt(dir, synced) {
  const file = journalFile(dir);
  readyJournal(openDatabase(file)).close();
  const db = new (loadSqlite().DatabaseSync)(file);
  for (const t of pulledTables()) db.prepare('INSERT OR REPLACE INTO _synced (tbl, source, bootstrapped_at, synced_at, watermark, rows) VALUES (?, ?, ?, ?, ?, 0)').run(t, SOURCE, synced, synced, synced);
  db.close();
}

/** A machine whose state holds this deployment's pull record, its log and its copy synced at `synced`. @param {{ synced?: string | null, record?: string | null, home?: string, dir?: string }} [o] */
function machine({ synced = at(NOW - 4 * M), record = PULL, home = tmp('home'), dir = path.join(home, 'state') } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (record != null) fs.writeFileSync(path.join(dir, RECORD), record);
  if (synced) copyAt(dir, synced);
  const log = logOf(home, KEY);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  return {
    log,
    dir,
    append: (/** @type {string[]} */ lines) => fs.appendFileSync(log, lines.map((l) => `${l}\n`).join('')),
    health: (now = NOW, settings = CLOUD) => healthOf({ ...base(now), pull: machineReads({ stateDir: () => dir, beatDir: () => dir, log: () => path.join(dir, 'none.log'), home, settings }).pull }),
  };
}
const pullOf = (/** @type {any} */ h) => of(h, 'journal_pull').map((/** @type {any} */ f) => [f.id, f.severity, f.since]);

// protects: a pull failing run after run that the health never names, a new id each run, or a push per run (#1487)
test('#1487 three failed pulls in a row are one amber finding, a fourth keeps its id, an OK run passes; told once, cleared once', async () => {
  const m = machine();
  m.append([ok(NOW - 30 * M), ...failed(NOW - 15 * M), ...failed(NOW - 10 * M)]);
  const two = m.health();
  m.append(failed(NOW - 5 * M));
  const three = m.health();
  m.append(failed(NOW - 2 * M));
  const four = m.health();
  m.append([ok(NOW - M)]);
  const passed = m.health();
  assert.deepEqual([pullOf(two), checkOf(two, 'journal_pull').ok], [[], true]);
  const id = `journal_pull:${at(NOW - 15 * M)}`;
  assert.deepEqual([pullOf(three), pullOf(four)], [[[id, 'amber', at(NOW - 15 * M)]], [[id, 'amber', at(NOW - 15 * M)]]]);
  assert.equal(of(three, 'journal_pull')[0].what, `the journal's pull failed 3 times in a row since ${at(NOW - 15 * M)}: ${REFUSED}`);
  assert.equal(of(three, 'journal_pull')[0].link, m.log);
  assert.deepEqual([pullOf(passed), checkOf(passed, 'journal_pull').ok], [[], true]);
  const { said } = await told([two, three, four, passed, passed]);
  assert.deepEqual(said, [`🟠 health: ${of(three, 'journal_pull')[0].what}`, `✅ health, cleared: ${of(three, 'journal_pull')[0].what}`]);
});

// protects: a HEAL or SKIP line read as a run, so a skipped tick breaks a streak or a heal starts one (#1487)
test('#1487 HEAL and SKIP lines neither start nor end a streak', () => {
  const m = machine();
  m.append([ok(NOW - 40 * M), HEAL, SKIP, ...failed(NOW - 20 * M), SKIP, HEAL, ...failed(NOW - 15 * M)]);
  assert.deepEqual(pullOf(m.health()), []);
  m.append([SKIP, ...failed(NOW - 10 * M), SKIP]);
  assert.deepEqual(pullOf(m.health()), [[`journal_pull:${at(NOW - 20 * M)}`, 'amber', at(NOW - 20 * M)]]);
});

// protects: a copy no pull advances left unsaid, or a pull's files that cannot be read passed as healthy (#1487)
test('#1487 a stale copy with no failure is a finding; no record or a local journal is quiet; an unreadable record or log is ok null', () => {
  const stale = machine({ synced: at(NOW - H) });
  stale.append([ok(NOW - H)]);
  assert.deepEqual(pullOf(stale.health()), [[`journal_pull:stale:${at(NOW - H)}`, 'amber', at(NOW - H)]]);
  assert.match(of(stale.health(), 'journal_pull')[0].what, /^no pull has advanced the journal's copy in over 15 min: the copy last advanced at \S+$/);
  assert.deepEqual([pullOf(stale.health(NOW, LOCAL)), checkOf(stale.health(NOW, LOCAL), 'journal_pull').why], [[], 'the journal is local here (RT_GCP_PROJECT=none): nothing is pulled']);
  const none = machine({ record: null }).health();
  assert.deepEqual(checkOf(none, 'journal_pull'), { signal: 'journal_pull', ok: true, why: 'no journal pull is installed here', revision: 1 });
  const blind = machine();
  fs.mkdirSync(blind.log);
  assert.deepEqual(checkOf(blind.health(), 'journal_pull').ok, null);
  assert.match(checkOf(blind.health(), 'journal_pull').why, /journal-pull-example-project\.example_dataset\.log cannot be read: EISDIR/);
  const shut = machine({ record: null });
  fs.mkdirSync(path.join(shut.dir, RECORD));
  const records = [machine({ record: '{"dataset":' }), machine({ record: '{"dataset":"x"}' }), shut].map((r) => checkOf(r.health(), 'journal_pull'));
  assert.deepEqual(records.map((c) => c.ok), [null, null, null]);
  for (const [c, why] of records.map((c, i) => [c, [/is not JSON$/, /is not a pull's record$/, /cannot be read: EISDIR/][i]])) assert.match(c.why, why);
});

// protects: a schedule that stopped after a failure or two hiding a stale copy, or the incident renamed as its state moves (#1487)
test('#1487 a stale copy keeps one id as failures stop or start, and is told once', async () => {
  const stopped = machine({ synced: at(NOW - H) });
  stopped.append([ok(NOW - H), ...failed(NOW - H + 5 * M)]);
  const one = stopped.health();
  assert.deepEqual(pullOf(one), [[`journal_pull:${at(NOW - H + 5 * M)}`, 'amber', at(NOW - H + 5 * M)]]);
  assert.match(of(one, 'journal_pull')[0].what, /^no pull has advanced .*; the last 1 pull\(s\) failed: FAIL {2}journal /);
  stopped.append([...failed(NOW - 10 * M), ...failed(NOW - 5 * M)]);
  const three = stopped.health();
  assert.deepEqual(pullOf(three), pullOf(one));
  assert.match(of(three, 'journal_pull')[0].what, /failed 3 times in a row since .*; the copy last advanced at /);
  const idle = machine({ synced: at(NOW - H) });
  idle.append([ok(NOW - H)]);
  const quietRun = idle.health();
  idle.append([...failed(NOW - 15 * M), ...failed(NOW - 10 * M), ...failed(NOW - 5 * M)]);
  const failing = idle.health();
  assert.deepEqual([pullOf(quietRun)[0][0], pullOf(failing)[0][0]], [`journal_pull:stale:${at(NOW - H)}`, `journal_pull:stale:${at(NOW - H)}`]);
  assert.equal((await told([one, three])).said.length, 1);
  assert.equal((await told([quietRun, failing])).said.length, 1);
});

// protects: a log written before the runs' failures carried their time not counted, or the CLI's failure lines left untimed (#1487)
test('#1487 untimed CLI failures count with a stable id and no start; the CLI now stamps its own', async () => {
  const m = machine();
  const old = [`FAIL  this copy's deployment pulls nothing (RT_GCP_PROJECT=none), not ${KEY}: node x --install`, "FAIL  the journal's pull schedule: crontab - failed"];
  m.append([ok(NOW - H), ...old, old[0]]);
  const legacy = m.health();
  m.append(failed(NOW - 5 * M));
  const mixed = m.health();
  assert.deepEqual([pullOf(legacy), pullOf(mixed)], [[[`journal_pull:legacy:${at(NOW - H)}`, 'amber', null]], [[`journal_pull:legacy:${at(NOW - H)}`, 'amber', null]]]);
  assert.match(of(mixed, 'journal_pull')[0].what, /failed 4 times in a row since a time its log does not say/);
  /** @type {string[]} */
  const said = [];
  const log = (/** @type {string} */ l) => said.push(l);
  assert.equal(await pullMain(['--run', KEY], { env: { ...process.env, RT_GCP_PROJECT: 'none' }, log }), 1);
  assert.equal(await pullMain(['--run', KEY], { env: { ...process.env, RT_DEPLOYMENT: 'Not A Name' }, log }), 1);
  assert.deepEqual(said.map((l) => /^FAIL {2}\d{4}-\d\d-\d\dT[\d:.]+Z (this copy's|the journal's pull schedule:)/.test(l)), [true, true], said.join('\n'));
});

// protects: an incident's first failure lost past the log's 128 KiB tail, so its id moves and it is pushed again (#1487)
test('#1487 failures past 128 KiB keep the first failure as the id, one push', async () => {
  const m = machine({ synced: at(NOW - 2005 * M) });
  const long = `${REFUSED}: ${'x'.repeat(400)}`;
  m.append([ok(NOW - 2005 * M), ...Array.from({ length: 400 }, (_, i) => failed(NOW - (2000 - i * 5) * M, long)).flat()]);
  assert.ok(fs.statSync(m.log).size > 128 * 1024);
  const before = m.health();
  m.append(failed(NOW - M, long));
  const after = m.health();
  assert.deepEqual([pullOf(before), pullOf(after)], [[[`journal_pull:${at(NOW - 2000 * M)}`, 'amber', at(NOW - 2000 * M)]], [[`journal_pull:${at(NOW - 2000 * M)}`, 'amber', at(NOW - 2000 * M)]]]);
  assert.equal((await told([before, after])).said.length, 1);
});

// protects: the night of #1474, 85 refused pulls told to nobody (#1487)
test('#1487 the night of #1474 replays as one push ten minutes after 00:45Z', async () => {
  const night = Date.parse('2026-11-21T00:45:00.000Z');
  const m = machine({ synced: at(night - 5 * M) });
  m.append([ok(night - 5 * M)]);
  const ticks = Array.from({ length: 85 }, (_, i) => {
    m.append(failed(night + i * 5 * M));
    return m.health(night + i * 5 * M + M);
  });
  assert.equal(ticks.findIndex((h) => of(h, 'journal_pull').length), 2, 'the tick after the 00:55 run');
  assert.deepEqual(new Set(ticks.slice(2).map((h) => pullOf(h)[0][0])), new Set([`journal_pull:${at(night)}`]));
  assert.equal((await told(ticks)).said.length, 1);
});

// protects: a stalled journal holding the health past health-told's read, so the pull's alert never goes out (#1487)
test('#1487 a stalled journal: the health tool answers in its budget with the pull alert, and health-told tells it', async () => {
  const m = machine({ home: /** @type {string} */ (process.env.HOME), dir: stateDir() });
  m.append([ok(NOW - 30 * M), ...failed(NOW - 15 * M), ...failed(NOW - 10 * M), ...failed(NOW - 5 * M)]);
  const stalled = () => new Promise(() => {});
  /** @type {any[]} */
  const notices = [];
  const dir = tmp('stalled');
  const got = await tellHealth({ dir, health: () => /** @type {any} */ (healthNow({ ask: stalled, journalMs: 100 })), notice: (n) => (notices.push(n), true), readMs: 5_000 });
  assert.equal(got.decided, true);
  const pull = notices.filter((n) => n.text.includes("the journal's pull failed 3 times"));
  assert.deepEqual(pull.map((n) => n.severity), ['warn'], JSON.stringify(notices));
  assert.ok(notices.some((n) => /the journal cannot be read: the journal gave no answer in 0\.1 s/.test(n.text)));
  const blind = healthOf({ ...base(NOW), ...journalUnread('late') });
  assert.deepEqual(blind.checked.filter((c) => c.why === 'late').map((c) => c.signal), ['reviewers', 'test_cost', 'nightly_coverage', 'nightly_vulnerability', 'usage', 'journal_rows', 'probe', 'ride_check']);
});
