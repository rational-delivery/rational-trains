// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { findingActionFile, validate } from '../../lib/result-file.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ingestInbox, ingestLine as inboxLine } from '../../quality/ingest-inbox.mjs';
import { query, repoStamp } from '../../quality/journal.mjs';
import { CLOSED_FILE, closeLapse, closuresFromRows, closuresOf, foldAction, MEMORY_FILE } from '../../train/finding-closes.mjs';
import { tellHealth } from '../../train/health-told.mjs';
import { ingestLine } from '../../train/ingest.mjs';
import { ACTIONS, actOnFinding, offLine } from '../../train/ops/core/messages.mjs';
import { allViews, redOf } from '../../train/ops/core/model.mjs';
import { healthOf, journalUnread, machineReads } from '../../train/status/health-view.mjs';
import { actOnFinding as produce, profileFile } from '../../train/say.mjs';

const ROOT = systemRoot();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2207-'));
const PRODUCT = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2207-product-'));
const HOME = path.join(DIR, 'home');
const STATE = path.join(HOME, '.rational-trains');
const BOX = path.join(DIR, 'inbox');
const OP = 'op-2a0b7c1d';
const PAGE = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'index.html'), 'utf8');
// An hour after the server's own clock, so its Close comes before every action this file makes.
const NOW = Math.ceil((Date.now() + 3600e3) / 60_000) * 60_000;
const SINCE = new Date(NOW - 5 * 24 * 3600e3).toISOString();
const RED = 'deployment_health:abc12345:health_failed';
for (const dir of [STATE, BOX]) fs.mkdirSync(dir, { recursive: true });
Object.assign(process.env, { HOME, DISPATCH_STATE_DIR: STATE, RT_GCP_PROJECT: 'none', RT_INBOX: `folder:${BOX}` });
delete process.env.RT_QUALITY_OFF;
fs.writeFileSync(profileFile(HOME), `${JSON.stringify({ id: OP })}\n`);
fs.writeFileSync(path.join(STATE, 'health.json'), JSON.stringify({ verdict: 'health_failed', check: 'the smoke', sha: 'abc12345', version: '0.8.4', at: SINCE }));

const box = inbox(folderTransport(BOX), { warn: () => {} });
const files = () => fs.readdirSync(BOX).filter((n) => n.endsWith('.json')).sort();
const station = (/** @type {any} */ o = {}) => ingestInbox({ box, max: 20, cfg: config(), ...o });
const actions = async () => query(`SELECT action_id, action, finding_id, signal, severity, occurrence, what, reason, sender, sender_login, acted_at, ends FROM \`{{project}}.{{dataset}}.finding_actions\``, { token: 'sqlite', from: 'write' });
const at = (/** @type {number} */ min) => new Date(NOW + min * 60_000).toISOString();

/** A health answer of the pure tool: the deployment check and a pause as its only findings; `closures` and `memory` as the state folder holds them. @param {Parameters<typeof argsOf>[0]} [o] */
const health = (o) => healthOf(argsOf(o));
function argsOf({ verdict = 'health_failed', sha = 'abc12345', paused = /** @type {string | null} */ (null), closures = /** @type {any} */ (null), memory = /** @type {any} */ (null), now = NOW, unread = false } = {}) {
  const read = (/** @type {any} */ value) => ({ from: 'state', value, why: null });
  return {
    now: new Date(now), clock: null, lastTick: null, lastGood: null,
    health: read({ verdict, check: 'the smoke', sha, version: '0.8.4', at: SINCE }),
    versions: { from: 'snapshot', why: 'not read here' }, beats: read([]), log: { from: 'log', why: 'not read here' },
    paused: read(paused ? { json: { owner: paused, token: 'p1', reason: 'by hand', at: SINCE }, at: SINCE } : null),
    journal: read(null), pull: read({ local: true }), ...journalUnread('not read here'),
    closures: unread ? { from: CLOSED_FILE, why: 'not JSON' } : read(closures), memory: read(memory),
  };
}
const closeRow = (/** @type {Record<string, any>} */ over = {}) => ({ action_id: 'a1b2c3d4e5f6', action: 'close', finding_id: RED, signal: 'deployment_health', severity: 'red', occurrence: null, what: 'the health check failed', reason: 'stale', install: String(repoStamp()), sender: OP, sender_login: null, acted_at: at(0), recorded_at: at(0), source: 'factory-center', ...over });
const closedBy = (/** @type {Record<string, any>[]} */ rows) => closuresFromRows(rows);

/** @type {import('node:child_process').ChildProcess} */
let server;
let AT = '';
const OWN = () => AT.slice(0, -1);
const fromPage = (origin = OWN()) => (/** @type {string} */ u, /** @type {RequestInit} */ init) => fetch(new URL(u, AT), { ...init, headers: { ...init.headers, origin } });
const page = new AbortController();

before(async () => {
  fs.mkdirSync(path.join(PRODUCT, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(PRODUCT, 'rational-trains', part), { recursive: true });
  const env = { ...process.env, RT_TODO_LIST: '', NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT ?? 'child', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` };
  server = spawn(process.execPath, [path.join(PRODUCT, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', PRODUCT, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  AT = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no address in 30 s: ${out}`)), 30_000);
    const said = (/** @type {Buffer} */ d) => {
      out += d;
      const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    server.stdout?.on('data', said);
    server.stderr?.on('data', said);
    server.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
  });
  // An open page lets the server read health (#1331).
  void fetch(`${AT}events`, { signal: page.signal }).then((r) => r.body?.pipeTo(new WritableStream())).catch(() => {});
});

after(async () => {
  page.abort();
  if (server && server.exitCode === null && server.signalCode === null) {
    const gone = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await gone;
  }
  fs.rmSync(DIR, { recursive: true, force: true });
  if (!process.env.NODE_V8_COVERAGE) fs.rmSync(PRODUCT, { recursive: true, force: true });
});

// protects: a Close that writes no request, two, one the station cannot take, or a close applied anywhere but the state folder's projection
test('[2207-0972cf] Close on a red finding writes one inbox request through the page and its server, and the station applies it into closed-findings.json', async () => {
  let views = null;
  for (let i = 0; i < 180 && !views?.health?.findings?.some((/** @type {any} */ f) => f.id === RED); i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    views = (await (await fetch(`${AT}view.json`)).json().catch(() => null))?.views ?? null;
  }
  assert.ok(views?.health?.findings?.some((/** @type {any} */ f) => f.id === RED), `the server read the red finding: ${JSON.stringify(views?.health)}`);
  const was = files();
  const refused = [await actOnFinding(fromPage('http://elsewhere.example'), 'close', RED), await actOnFinding(fromPage(), 'close', 'deployment_health:other:health_failed'), await actOnFinding(fromPage(), 'close', RED, 'one\ntwo')];
  assert.deepEqual(refused.map((r) => r.ok), [false, false, false]);
  assert.match(String(/** @type {any} */ (refused[1]).refused), /not an open red or amber one in the last health read/);
  assert.match(String(/** @type {any} */ (refused[2]).refused), /the reason is one line/);
  assert.deepEqual(files(), was, 'a refused Close puts nothing');

  const sent = await actOnFinding(fromPage(), 'close', RED, 'stale: its source is fixed');
  assert.ok(sent.ok, JSON.stringify(sent));
  const added = files().filter((n) => !was.includes(n));
  assert.equal(added.length, 1, 'one request in the inbox');
  const file = JSON.parse(fs.readFileSync(path.join(BOX, added[0]), 'utf8'));
  assert.deepEqual(validate(file), []);
  const [row] = file.rows.finding_actions;
  assert.deepEqual([file.kind, row.action, row.action_id, row.finding_id, row.severity, row.reason, row.install, row.sender, row.source], ['finding-action', 'close', sent.ok && sent.id, RED, 'red', 'stale: its source is fixed', repoStamp(), OP, 'factory-center']);

  const took = await station();
  assert.deepEqual([took.appended, took.rejected], [1, []]);
  const closed = closuresOf(STATE)?.closed[RED];
  assert.deepEqual([closed?.reason, closed?.severity, closed?.by, closed?.action_id], ['stale: its source is fixed', 'red', OP, row.action_id]);
  const { closures, memory } = machineReads({ stateDir: () => STATE, beatDir: () => STATE, log: () => path.join(DIR, 'no.log') });
  const read = healthOf({ ...argsOf(), closures, memory });
  assert.deepEqual([read.findings.map((f) => f.id), read.checked.find((c) => c.signal === 'deployment_health')?.closed?.map((f) => f.id)], [[], [RED]], "the station's projection is what health reads");
  assert.equal((await actions()).length, 1);
});

// protects: a closed finding still counted red, still on the strip, dropped from checked, or read as a pass
test('[2207-486fb9] health leaves a closed finding out of findings and the red count, and keeps it in checked with its close, never a pass', async () => {
  const closures = closedBy([closeRow()]);
  const open = health();
  const shut = health({ closures });
  assert.deepEqual([open.findings.map((f) => f.id), shut.findings.map((f) => f.id)], [[RED], []]);
  const check = shut.checked.find((c) => c.signal === 'deployment_health');
  assert.equal(check?.ok, false, 'a closed finding is never a pass');
  assert.match(String(check?.why), new RegExp(`; closed: ${at(0)}, stale$`));
  assert.deepEqual(check?.closed?.map((f) => [f.id, f.severity, f.closed_at, f.reason, f.by]), [[RED, 'red', at(0), 'stale', OP]]);
  const record = (/** @type {any} */ data) => ({ calls: { health: { ok: true, data } }, health_at: new Date().toISOString() });
  assert.deepEqual([redOf(record(open)).red, redOf(record(shut)).red], [1, 0], "the header's red count");
  const v = allViews(record(shut)).health;
  assert.deepEqual([v.findings, v.closed.map((f) => [f.id, f.reason, f.closed_at]), v.checked.find((c) => c.signal === 'deployment_health')?.closed?.length], [[], [[RED, 'stale', at(0)]], 1]);
  assert.deepEqual(health({ closures: { last: {}, closed: { [RED]: { ...closures.closed[RED] } } }, now: NOW }).findings, [], 'the projection alone decides');
  assert.deepEqual(health({ closures, unread: true }).findings.map((f) => f.id), [RED], 'a projection not read closes nothing');
});

// protects: [2401-57172b] a close made before the station told its finding undone by the station's first record, or held through a real change after it
test('[2401-57172b] a close with no occurrence holds through the station\'s first record of its finding, and still ends on a rise, a recovery or another id', () => {
  const close = closedBy([closeRow()]).closed[RED];
  const red = health().findings[0];
  const first = { told: { [RED]: { at: at(9) } }, cleared: {} };
  assert.equal(close.occurrence, null);
  assert.equal(closeLapse(red, close, first, NOW + 10 * 60_000), null, "the station's first record is the occurrence closed");
  assert.equal(closeLapse(red, close, { told: { [RED]: { at: at(90) } }, cleared: {} }, NOW + 100 * 60_000), null, 'and stays closed on later reads');
  assert.deepEqual(health({ closures: closedBy([closeRow()]), memory: first, now: NOW + 10 * 60_000 }).findings, [], 'the health view keeps it closed');
  assert.match(String(closeLapse({ ...red, severity: 'red' }, { ...close, severity: 'amber' }, first, NOW + 10 * 60_000)), /severity rose/);
  assert.match(String(closeLapse(red, close, { told: {}, cleared: { [RED]: { revision: 2, at: at(20) } } }, NOW + 30 * 60_000)), /recovered/);
  assert.match(String(closeLapse(red, { ...close, occurrence: at(9) }, { told: { [RED]: { at: at(40) } }, cleared: {} }, NOW + 50 * 60_000)), /came back/, 'once it holds an occurrence, a later one ends it');
  assert.deepEqual(health({ closures: closedBy([closeRow()]), sha: 'def67890' }).findings.map((f) => f.id), ['deployment_health:def67890:health_failed'], 'another id');
});

// protects: [2401-57172b] a recurrence hidden by a close with no occurrence once its retirement failed, or once it recovered before the station ever told it (round 1: S1, S2, C1)
test('[2401-57172b] a close with no occurrence ends on a recurrence after a recovery, whether or not its retirement reached the inbox and whether or not the station told it before', async () => {
  const closures = closedBy([closeRow()]);
  const shut = health({ closures });
  const passed = { findings: [], checked: shut.checked.map((c) => (c.signal === 'deployment_health' ? { signal: c.signal, ok: true, why: 'passed', revision: 1 } : c)) };
  const red = health().findings[0];
  const station = (/** @type {string} */ name) => {
    const dir = fs.mkdtempSync(path.join(DIR, name));
    fs.writeFileSync(path.join(dir, CLOSED_FILE), JSON.stringify(closures));
    const tick = (/** @type {any} */ h, /** @type {number} */ min) => tellHealth({ dir, health: async () => h, notice: () => true, now: () => new Date(NOW + min * 60_000), rules: () => ({ clearReads: 2, retellMs: 6 * 3600e3 }), retire: async () => ({ ok: false }) });
    const lapse = (/** @type {number} */ min) => closeLapse(red, closures.closed[RED], JSON.parse(fs.readFileSync(path.join(dir, MEMORY_FILE), 'utf8')), NOW + min * 60_000);
    return { tick, lapse };
  };
  const told = station('told-');
  await told.tick(shut, 1);
  assert.equal(told.lapse(1), null, "the station's first record");
  await told.tick(passed, 2);
  await told.tick(passed, 3);
  await told.tick(shut, 600);
  assert.match(String(told.lapse(600)), /came back/, 'a recurrence after a recovery whose retirement never reached the inbox');
  const untold = station('untold-');
  await untold.tick(passed, 1);
  assert.match(String(untold.lapse(1)), /recovered/, 'read absent after the close, never told');
  await untold.tick(shut, 600);
  assert.match(String(untold.lapse(600)), /came back/, 'so its next occurrence is another');
});

// protects: a close that hides another incident, a rise to red, or a recurrence after a recovery; a recovery read from an unread signal or from the close itself
test('[2207-a88e2d] a finding whose id changes, whose severity rises, or that recurs after a confirmed recovery shows again; an unread read and the close itself are no recovery', async () => {
  const closures = closedBy([closeRow({ occurrence: SINCE })]);
  assert.deepEqual(health({ closures, sha: 'def67890' }).findings.map((f) => f.id), ['deployment_health:def67890:health_failed'], 'another id');
  const amber = closedBy([closeRow({ finding_id: 'paused:p1', signal: 'paused', severity: 'amber' })]);
  const pauses = (/** @type {string} */ owner) => health({ paused: owner, closures: amber }).findings.filter((f) => f.signal === 'paused').map((f) => [f.id, f.severity]);
  assert.deepEqual([pauses('owner'), pauses('health')], [[], [['paused:p1', 'red']]], 'amber to red shows');
  const red = health().findings[0];
  const close = closures.closed[RED];
  assert.equal(closeLapse(red, close, { told: { [RED]: { at: SINCE } }, cleared: {} }, NOW), null, 'its own occurrence stays closed');
  assert.match(String(closeLapse(red, close, { told: {}, cleared: { [RED]: { revision: 1, at: at(5) } } }, NOW + 6 * 60_000)), /recovered/);
  assert.match(String(closeLapse(red, close, { told: { [RED]: { at: at(9) } }, cleared: {} }, NOW + 10 * 60_000)), /came back/);

  const dir = fs.mkdtempSync(path.join(DIR, 'tell-'));
  const real = /** @type {NonNullable<ReturnType<typeof closuresOf>>} */ (closuresOf(STATE));
  fs.writeFileSync(path.join(dir, CLOSED_FILE), JSON.stringify(real));
  /** @type {any[]} */
  const retired = [];
  const tick = (/** @type {any} */ h, /** @type {number} */ min) => tellHealth({ dir, health: async () => h, notice: () => true, now: () => new Date(NOW + min * 60_000), rules: () => ({ clearReads: 2, retellMs: 6 * 3600e3 }), retire: async (f) => retired.push(f) });
  const shut = health({ closures });
  await tick(shut, 1);
  for (let m = 2; m < 5; m += 1) await tick(shut, m);
  const quiet = { findings: [], checked: shut.checked.map((c) => (c.signal === 'deployment_health' ? { signal: c.signal, ok: null, why: 'not read', revision: 1 } : c)) };
  for (let m = 5; m < 8; m += 1) await tick(quiet, m);
  assert.deepEqual([retired, Object.keys(JSON.parse(fs.readFileSync(path.join(dir, MEMORY_FILE), 'utf8')).told)], [[], [RED]], 'closed and unread reads keep it told: nothing retired');
  const passed = { findings: [], checked: shut.checked.map((c) => (c.signal === 'deployment_health' ? { signal: c.signal, ok: true, why: 'passed', revision: 1 } : c)) };
  await tick(passed, 8);
  assert.deepEqual(retired, [], 'one pass is not yet a recovery');
  await tick(passed, 9);
  assert.equal(retired.length, 1, 'two passes are');
  assert.deepEqual(validate(retired[0]), []);
  const [row] = retired[0].rows.finding_actions;
  assert.deepEqual([row.action, row.finding_id, row.ends, row.sender, row.install, row.acted_at], ['retire', RED, real.closed[RED].action_id, 'health-told', repoStamp(), at(9)]);
  await box.put(retired[0]);
  assert.equal((await station()).appended, 1);
  assert.equal(closuresOf(STATE)?.closed[RED], undefined, 'the station retired the close');
  assert.deepEqual(health({ closures: closuresOf(STATE) }).findings.map((f) => f.id), [RED], 'so its next occurrence shows at once');

  const rose = fs.mkdtempSync(path.join(DIR, 'rose-'));
  fs.writeFileSync(path.join(rose, CLOSED_FILE), JSON.stringify(amber));
  /** @type {any[]} */
  const ends = [];
  const tickRose = (/** @type {string} */ owner, /** @type {number} */ min) => tellHealth({ dir: rose, health: async () => health({ paused: owner, closures: amber }), notice: () => true, now: () => new Date(NOW + min * 60_000), rules: () => ({ clearReads: 2, retellMs: 6 * 3600e3 }), retire: async (f) => ends.push(f) });
  await tickRose('owner', 1);
  assert.deepEqual(ends, []);
  await tickRose('health', 2);
  assert.deepEqual(ends.map((f) => [f.rows.finding_actions[0].action, f.rows.finding_actions[0].finding_id]), [['retire', 'paused:p1']], 'a rise retires the close, so a fall back does not hide it again');
});

// protects: a close that never ends
test('[2207-be79de] a close older than 7 days lapses', () => {
  const closures = closedBy([closeRow()]);
  const day = 24 * 3600e3;
  assert.deepEqual([health({ closures, now: NOW + 6 * day }).findings.length, health({ closures, now: NOW + 7 * day }).findings.length], [0, 1]);
  assert.match(String(closeLapse(health().findings[0], closures.closed[RED], null, NOW + 8 * day)), /over 7 days/);
});

// protects: closed findings with no list, a list without their reasons, no Reopen, or a Reopen that does not bring the finding back
test('[2207-314ac9] Show closed lists the closed findings with their reasons and Reopen, and Reopen brings the finding back', async () => {
  assert.match(PAGE, /toggle\('closed', closed\.length, `\$\{closed\.length\} closed`\)/, 'Show closed under the strip');
  assert.match(PAGE, /const closedRow = \(f\) => [^\n]*f\.reason[^\n]*actCtl\(f, 'reopen'\)/, 'each with its reason and Reopen');
  assert.match(PAGE, /data-reopen="\$\{esc\(f\.id\)\}"/);
  assert.match(PAGE, /if \(t\.dataset\.reopen\) return void actOn\('reopen', t\.dataset\.reopen\);/);
  assert.match(PAGE, /if \(OFF\.has\('finding'\)\) return `<button class="btn" disabled title="\$\{esc\(offSaid\(\)\)\}">/, 'behind a proxy that refuses it, the button says why');
  assert.deepEqual([ACTIONS.finding, offLine(new Map([['finding', { why: 'HTTP 405' }]]), ['refresh', 'finding'], '/<action>')], ['Close', 'Behind this proxy: Close is off (HTTP 405); Refresh works. The view updates by itself; the rest work on the machine, or once the proxy passes POST /<action>.']);

  fs.writeFileSync(path.join(STATE, CLOSED_FILE), JSON.stringify(closedBy([closeRow({ action_id: 'b1b2c3d4e5f6', acted_at: at(20), reason: 'read it' })])));
  const answer = health({ closures: closuresOf(STATE) });
  const v = allViews({ calls: { health: { ok: true, data: answer } }, health_at: new Date().toISOString() }).health;
  assert.deepEqual(v.closed.map((f) => [f.id, f.reason]), [[RED, 'read it']], 'Show closed lists it with its reason');
  const was = files();
  const reopened = await produce({ action: 'reopen', id: RED, health: answer, dir: STATE, box, operator: { id: OP, login: null }, now: new Date(NOW + 30 * 60_000) });
  assert.ok(reopened.ok, JSON.stringify(reopened));
  assert.equal(files().filter((n) => !was.includes(n)).length, 1);
  assert.equal((await station()).appended, 1);
  assert.deepEqual([closuresOf(STATE)?.closed, health({ closures: closuresOf(STATE) }).findings.map((f) => f.id)], [{}, [RED]], 'Reopen brings it back');
});

// protects: a request for another installation applied here, a retried or interrupted request applied twice or lost, a replay that undoes a later action, or a projection that cannot be rebuilt from the journal
test('the inbox contract of a finding\'s action (#2207): validation, a foreign installation, an interrupted consumption, replay and reconstruction', async () => {
  const file = (/** @type {Record<string, any>} */ over = {}) => findingActionFile({ repo: REPO, row: closeRow(over), producer: 'health-told.mjs', now: new Date(NOW) });
  assert.deepEqual(validate(file()), []);
  const f = file();
  const bad = (/** @type {Record<string, any>} */ row, /** @type {Record<string, any>} */ more = {}) => validate({ ...f, ...more, rows: { finding_actions: [{ ...f.rows.finding_actions[0], ...row }] } }).join('\n');
  assert.match(bad({ action: 'hide' }), /action "hide" is not one of close, reopen, retire/);
  assert.match(bad({ severity: 'info' }), /a close names the severity it closed, red or amber/);
  assert.match(bad({ reason: 'x'.repeat(201) }), /over 200/);
  assert.match(bad({ reason: `ghp_${'a1B2'.repeat(9)}` }), /shape of a secret/);
  assert.match(bad({ install: 'other-org/other-repo' }), /the subject is \{ install, action \}, its row's/);
  assert.match(bad({ finding_id: 'paused:p1' }), /is not a finding of signal "deployment_health"/);
  assert.match(validate({ ...f, rows: { finding_actions: [f.rows.finding_actions[0], f.rows.finding_actions[0]] } }).join('\n'), /one finding_actions row/);

  const theirs = file({ action_id: 'c1c2c3c4c5c6', install: 'other-org/other-repo@0a1b2c3d' });
  await box.put(theirs);
  const foreign = await station();
  assert.deepEqual([foreign.appended, foreign.rejected, foreign.foreign, files().includes(foreign.foreign[0])], [0, [], [foreign.foreign[0]], true], 'left for its own installation, unclaimed');
  fs.rmSync(path.join(BOX, foreign.foreign[0]));

  const count = async (/** @type {string} */ id) => (await actions()).filter((r) => r.action_id === id).length;
  const late = file({ action_id: 'd1d2d3d4d5d6', acted_at: at(40), reason: 'twice' });
  await box.put(late);
  const kept = fs.readFileSync(path.join(STATE, CLOSED_FILE));
  fs.rmSync(path.join(STATE, CLOSED_FILE));
  fs.mkdirSync(path.join(STATE, CLOSED_FILE));
  const stopped = await station();
  assert.deepEqual([stopped.appended, Boolean(stopped.stopped), files().length > 0], [0, true, true], 'interrupted after its row, before its ledger: the file stays');
  fs.rmdirSync(path.join(STATE, CLOSED_FILE));
  fs.writeFileSync(path.join(STATE, CLOSED_FILE), kept);
  assert.equal(closuresOf(STATE)?.closed[RED], undefined, 'and nothing applied');
  const again = await station();
  assert.deepEqual([again.appended, closuresOf(STATE)?.closed[RED]?.reason, await count('d1d2d3d4d5d6')], [1, 'twice', 1], 'its retry applies it once, one journal row');
  await box.put(late);
  assert.equal((await station()).appended, 0, 'a file taken is never taken again');

  const reopen = closeRow({ action_id: 'e1e2e3e4e5e6', action: 'reopen', acted_at: at(50) });
  const older = closeRow({ action_id: 'f1f2f3f4f5f6', acted_at: at(45) });
  assert.deepEqual([foldAction(foldAction(closedBy([]), reopen), older).closed, closedBy([older, reopen]).closed, closedBy([reopen, older]).closed], [{}, {}, {}], 'a replayed older close never undoes a later reopen');

  fs.rmSync(path.join(STATE, CLOSED_FILE));
  await box.put(findingActionFile({ repo: REPO, row: reopen, producer: 'health-told.mjs', now: new Date(NOW) }));
  await box.put(findingActionFile({ repo: REPO, row: older, producer: 'health-told.mjs', now: new Date(NOW) }));
  assert.equal((await station()).appended, 2);
  const rebuilt = closuresOf(STATE);
  assert.deepEqual(rebuilt, closuresFromRows(await actions()), 'the projection is the journal rows folded');
  assert.deepEqual(rebuilt?.closed, {}, 'rebuilt from the journal, the later reopen holds');
});

// protects: a Close that a paused dispatcher never applies, or a paused tick that takes anything but them and push requests (#2524)
test('a paused tick takes the finding actions and push requests alone (#2207, round 1: S1, C1)', async () => {
  /** @type {any[]} */
  const asked = [];
  const line = await ingestLine({ paused: true, inbox: async (o) => (asked.push(o), 'inbox: 1 appended'), inputs: async () => assert.fail('no inputs while paused'), telemetry: async () => assert.fail('no telemetry while paused') });
  assert.deepEqual([line, asked], ['inbox: 1 appended', [{ kinds: ['finding-action', 'push-request'] }]]);
  assert.match(fs.readFileSync(path.join(ROOT, 'train', 'dispatch.mjs'), 'utf8'), /a\.tick \? await ingestLine\(\{ paused: fs\.existsSync\(filesOf\(c\)\.paused\) \}\) : null/);
  await box.put(findingActionFile({ repo: REPO, row: closeRow({ action_id: 'aa11bb22cc33', acted_at: at(60) }), producer: 'say.mjs', now: new Date(NOW) }));
  fs.writeFileSync(path.join(BOX, 'owner-message.0123456789abcdef0123456789abcdef.json'), '{}');
  assert.match(String(await inboxLine({ box, cfg: config(), max: 20, kinds: ['finding-action'] })), /^inbox: 1 appended$/);
  assert.deepEqual([closuresOf(STATE)?.closed[RED]?.action_id, files()], ['aa11bb22cc33', ['owner-message.0123456789abcdef0123456789abcdef.json']], 'the action applied, the message left for an unpaused tick');
  fs.rmSync(path.join(BOX, 'owner-message.0123456789abcdef0123456789abcdef.json'));
});

// protects: a retirement told again on a later read that undoes the owner's newer close
test('a retirement ends only the close it names, folded in any order (#2207, round 1: C2)', () => {
  const amber = closeRow({ action_id: 'a0a0a0a0a0a0', finding_id: 'paused:p1', signal: 'paused', severity: 'amber', acted_at: at(1) });
  const red = closeRow({ action_id: 'b0b0b0b0b0b0', finding_id: 'paused:p1', signal: 'paused', severity: 'red', acted_at: at(11) });
  const retire = closeRow({ action_id: 'c0c0c0c0c0c0', action: 'retire', ends: 'a0a0a0a0a0a0', finding_id: 'paused:p1', signal: 'paused', severity: 'amber', reason: null, sender: 'health-told', acted_at: at(12) });
  for (const order of [[amber, red, retire], [amber, retire, red], [retire, amber, red], [red, retire, amber]]) assert.equal(closedBy(order).closed['paused:p1']?.action_id, 'b0b0b0b0b0b0', order.map((r) => r.action_id).join(' '));
  assert.deepEqual(closedBy([retire, amber]).closed, {}, 'a retired close folded after its retirement stays ended');
  const file = findingActionFile({ repo: REPO, row: retire, producer: 'health-told.mjs', now: new Date(NOW) });
  assert.deepEqual(validate(file), []);
  assert.match(validate({ ...file, rows: { finding_actions: [{ ...retire, ends: null }] } }).join('\n'), /a retirement names the close it ends/);
});
