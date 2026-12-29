import '../../lib/test-names.mjs';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { PRODUCT_FILE, REPO_ROOT } from '../../lib/settings.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { envelope } from '../../lib/result-file.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { bqIso } from '../../lib/time.mjs';
import { trainStateRow } from '../../quality/journal.mjs';
import { eventRow } from '../../quality/reviews.mjs';
import { gateRunRow } from '../../train/gate-row.mjs';
import { linkedCheckout, localInstall, stubCalls } from './lib/local-install.mjs';

const { root: ROOT, home: HOME, box: BOX, stubLog: STUB_LOG, journal: JOURNAL, node, script, rows } = localInstall('rt-234-');
const CHECK_LOG = path.join(ROOT, 'check-calls');
const PRIMARY = path.join(HOME, 'src', 'product');
const LINKED = path.join(HOME, 'src', 'product-wt-234');
const CHECKOUT = systemRoot();
const WORKTREE = path.join(LINKED, 'rational-trains');

const WRITERS = 6;
const ROUNDS = 12;
const TRAIN = 9234;
const CAR = 234;
const PR = 9234;
const HEAD = 'c'.repeat(40);
const BASE = Math.floor(Date.now() / 1000) * 1000 - 30 * 60_000;
const atMs = (w, i) => BASE + (i * WRITERS + w) * 1000;
const iso = (w, i) => new Date(atMs(w, i)).toISOString();
const trainOf = (w) => 9300 + w;
const prOf = (w) => 9400 + w;
const branchOf = (w) => `feat/${prOf(w)}-smoke`;
const WINDOW_WAIT = { verdict: 'WAIT', reason: '<8% of the 5-hour window left (10% reserve)' };
const newest = (w, i) => w === WRITERS - 1 && i === ROUNDS - 1;

const roundOf = (w, i) => ({
  gate_runs: gateRunRow({ source: 'gate', train: String(TRAIN), car: String(CAR), ...(newest(w, i) ? WINDOW_WAIT : { verdict: 'GO' }) }, { nowMs: atMs(w, i) }),
  trains: trainStateRow({ train: trainOf(w), state: ['draft', 'ready', 'running'][Math.min(i, 2)], source: 'signal', recordedAt: iso(w, i) }),
  car_events: eventRow({ id: `smoke-${w}-${i}`, stage: 'review_landed', ts: iso(w, i), pr: prOf(w), source: 'smoke', recordedAt: iso(w, i) }),
  review_runs: { pr: prOf(w), head: HEAD, reviewer: 'sonnet', recorded_at: iso(w, i), source: 'claude-pr', round: 1, gate: 'PASS', seconds: i },
  test_runs: { run_id: `smoke-${w}-${i}`, recorded_at: iso(w, i), source: 'build', started_at: iso(w, i), branch: branchOf(w), commit: HEAD.slice(0, 7), dirty: false, verdict: 'PASSED', exit_code: 0, from_summary: true, tests_total: 10 + i, run_seconds: 5 + i },
});
const ROWS = Array.from({ length: WRITERS }, (_, w) => Array.from({ length: ROUNDS }, (__, i) => roundOf(w, i)));

const KEYS = {
  gate_runs: { sql: 'SELECT run_id AS k FROM gate_runs', of: (r) => r.run_id },
  trains: { sql: "SELECT train_issue || '@' || CAST(round(recorded_at * 1000) AS INTEGER) AS k FROM trains", of: (r) => `${r.train_issue}@${Date.parse(r.recorded_at)}` },
  car_events: { sql: 'SELECT event_id AS k FROM car_events', of: (r) => r.event_id },
  review_runs: { sql: "SELECT pr || '@' || CAST(round(recorded_at * 1000) AS INTEGER) AS k FROM review_runs", of: (r) => `${r.pr}@${Date.parse(r.recorded_at)}` },
  test_runs: { sql: 'SELECT run_id AS k FROM test_runs', of: (r) => r.run_id },
};

const WRITER = `
import fs from 'node:fs';
import { append } from './quality/journal.mjs';
import { journalFile } from './quality/sqlite-schema.mjs';
const failed = [];
for (const round of JSON.parse(fs.readFileSync(process.env.SMOKE_ROWS, 'utf8'))) {
  for (const [table, row] of Object.entries(round)) {
    try {
      await append(table, [row], { token: 'sqlite' });
    } catch (error) {
      failed.push({ table, row, error: String(error?.message ?? error) });
    }
  }
}
console.log(JSON.stringify({ file: journalFile(), failed }));
`;

const STATION = `
import { ingestLine } from './train/ingest.mjs';
console.log(JSON.stringify(await ingestLine({ inputs: async () => null })));
`;

// #2286: one deployment, one product file; the journal's views carry its settings, so each side would make them again.
before(() => {
  fs.mkdirSync(PRIMARY, { recursive: true });
  if (fs.existsSync(path.join(REPO_ROOT, PRODUCT_FILE))) fs.copyFileSync(path.join(REPO_ROOT, PRODUCT_FILE), path.join(PRIMARY, PRODUCT_FILE));
  linkedCheckout(PRIMARY, LINKED, 'feat/234-smoke');
});

const VIEWS = `
import crypto from 'node:crypto';
import { journalStatements } from './quality/sqlite-views.mjs';
const { texts } = journalStatements();
console.log(JSON.stringify(crypto.createHash('sha256').update(JSON.stringify(texts.map(([t, s]) => [t.name, s.map((v) => v.sql)]))).digest('hex')));
`;

// protects: [2286-0b3b33] two checkouts of one installation writing two journals, or a row lost or doubled by writers at once
test('six writers at once, from this checkout and from a linked worktree of another repository: one journal.db, each row exactly once, no write failed', async () => {
  assert.equal(await script(WORKTREE, VIEWS), await script(CHECKOUT, VIEWS), "both sides make the journal's views alike, or every first write makes them again");
  /** @type {{ file: string, failed: { table: string, row: Record<string, any>, error: string }[] }[]} */
  const written = await Promise.all(
    ROWS.map((rounds, w) => {
      const file = path.join(ROOT, `rows-${w}.json`);
      fs.writeFileSync(file, JSON.stringify(rounds));
      return script(w % 2 ? WORKTREE : CHECKOUT, WRITER, { SMOKE_ROWS: file });
    }),
  );
  assert.deepEqual(
    written.map((r) => r.file),
    Array(WRITERS).fill(JOURNAL),
  );
  assert.deepEqual(
    written.flatMap((r) => r.failed.map((f) => `${f.table}: ${f.error}`)),
    [],
    'a write the busy timeout should have waited out',
  );
  for (const [table, key] of Object.entries(KEYS)) {
    const seen = rows(key.sql).map((r) => String(r.k));
    for (const row of ROWS.flat().map((round) => round[table])) {
      const k = key.of(row);
      assert.equal(seen.filter((s) => s === k).length, 1, `${table} ${k}`);
    }
  }
});

const SHADOW = envelope({ kind: 'test-run', repo: config().repo, subject: { run_id: 'smoke-0-0', source: 'build' }, rows: { test_runs: [ROWS[0][0].test_runs] }, producer: 'write-test-run.mjs' });

// protects: the station on the one journal taking a file twice, appending a shadow kind's rows, or keeping no ledger row
test("the station, twice through train/ingest.mjs: the car-result's row once, the test-run's fingerprint only, two ledger rows, nothing taken again", async () => {
  const put = await node(CHECKOUT, ['train/car-result.mjs', '--car', String(CAR), '--pr', String(PR), '--status', 'ready', '--head', HEAD, '--branch', 'feat/234-smoke']);
  assert.equal(JSON.parse(put.out).ok, true, put.out + put.err);
  const box = inbox(folderTransport(BOX), { warn: () => {} });
  assert.equal((await box.put(SHADOW)).ok, true);
  const files = await Promise.all((await box.list()).map((name) => box.read(name)));
  assert.equal(await script(CHECKOUT, STATION), 'inbox: 1 appended, 1 shadowed');
  for (const file of files) assert.equal((await box.put(file)).ok, true);
  assert.equal(await script(CHECKOUT, STATION), 'inbox: 2 already in the ledger, claimed again');
  assert.deepEqual(rows('SELECT kind, outcome, tests_total, verdict, seconds FROM inbox_ledger ORDER BY kind'), [
    { kind: 'car-result', outcome: 'appended', tests_total: null, verdict: null, seconds: null },
    { kind: 'test-run', outcome: 'shadowed', tests_total: 10, verdict: 'PASSED', seconds: 5 },
  ]);
  assert.deepEqual(
    rows("SELECT pr, head FROM car_events WHERE stage = 'handed_back'").map((r) => [r.pr, r.head]),
    [[PR, HEAD]],
  );
  assert.equal(rows("SELECT run_id FROM test_runs WHERE run_id = 'smoke-0-0'").length, 1, "the writer's row alone");
});

const DECIDERS = `
import { query, trainState } from './quality/journal.mjs';
import { readPrevious } from './train/gate-row.mjs';
import { carLastRun } from './train/queue-skip.mjs';
import { gather } from './train/snapshot.mjs';
const { train, trains, branches } = JSON.parse(process.env.SMOKE_ARGS);
const previous = await readPrevious(train);
const { rows, state } = await gather({ by: 'heartbeat', versionsImpl: () => null, closeoutImpl: () => null });
const raw = await query('SELECT train_issue, state, forced, recorded_at FROM \`{{project}}.{{dataset}}.trains\`', { token: 'sqlite' });
const runs = [];
for (const branch of branches) runs.push(await carLastRun(branch));
console.log(JSON.stringify({
  previous,
  snapshot: { journalError: state.journalError, rowsAt: state.rowsAt, trains: (rows?.trains ?? []).map((t) => [Number(t.train_issue), t.state]) },
  states: trains.map((n) => trainState(raw, n)),
  runs,
}));
`;

// protects: a decider reading nothing, or another file, where the writers' rows are: the gate's memory, the snapshot, trainState, the queue's skip
test("the deciders' reads, in a process apart from the writers: the gate's last window WAIT, the snapshot's trains, trainState, the queue's last run", async () => {
  const writers = [...Array(WRITERS).keys()];
  const got = await script(CHECKOUT, DECIDERS, { SMOKE_ARGS: JSON.stringify({ train: TRAIN, trains: writers.map(trainOf), branches: writers.map(branchOf) }) });
  assert.equal(got.previous.ok, true, got.previous.error);
  assert.deepEqual([got.previous.row.verdict, got.previous.row.reason, bqIso(got.previous.row.recorded_at)], [WINDOW_WAIT.verdict, WINDOW_WAIT.reason, iso(WRITERS - 1, ROUNDS - 1)]);
  assert.equal(got.snapshot.journalError, null);
  assert.equal(typeof got.snapshot.rowsAt, 'string');
  assert.deepEqual(
    got.snapshot.trains.filter(([n]) => n >= trainOf(0) && n <= trainOf(WRITERS - 1)).sort(([a], [b]) => a - b),
    writers.map((w) => [trainOf(w), 'running']),
  );
  assert.deepEqual(
    got.states,
    writers.map((w) => ({ state: 'running', state_at: iso(w, 2), forced_at: null })),
  );
  assert.deepEqual(
    got.runs.map((r) => r && [r.source, r.run, r.verdict, r.exit, r.dirty, r.coverage]),
    writers.map((w) => ['journal', `smoke-${w}-${ROUNDS - 1}`, 'PASSED', 0, false, false]),
  );
});

// protects: a Status moved with no board that reports success with no row in the only store (#209)
test("no board: moveStatus from the worktree writes the Status, readStatus in this checkout's process reads it", async () => {
  const moved = await script(WORKTREE, `import { moveStatus } from './quality/statuses.mjs'; console.log(JSON.stringify(await moveStatus(${CAR}, 'In Progress', { source: 'smoke' })));`);
  assert.deepEqual(moved, { ok: true, moved: true, from: null, to: 'In Progress' });
  const read = await script(CHECKOUT, `import { readStatus } from './quality/statuses.mjs'; console.log(JSON.stringify(readStatus(${CAR})));`);
  assert.deepEqual([read.itemId, read.status], [null, 'In Progress']);
  assert.deepEqual(
    rows("SELECT detail FROM car_events WHERE stage = 'status_in_progress'").map((r) => r.detail),
    [`#${CAR}`],
  );
});

// protects: the inbox check reading a gap that is not there, or none where the station left one
test('journal-check.mjs --inbox over the one journal: no !! line', async () => {
  const r = await node(CHECKOUT, ['quality/journal-check.mjs', '--inbox']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n'), [
    "OK    inbox_ledger: over the last 14 days no file rejected, and every appended file's rows in the journal",
    `OK    inbox ${BOX}: 0 files, each with its row in inbox_ledger`,
    'OK    parity test-run: 1 over the last 14 days, each the same in its file and in test_runs',
    'WAIT  parity car-review: no shadowed file in the ledger over the last 14 days: nothing to compare',
    '== journal check: no gap (it never changes a verdict: exit 0)',
  ]);
});

// protects: deployment --check passing a Node the loader refuses, or opening a journal the writers do not write
test('deployment.mjs --check opens the same journal.db: "the journal opens" ✅', async () => {
  const r = await node(CHECKOUT, ['train/deployment.mjs', '--check'], { RT_STUB_LOG: CHECK_LOG });
  const line = r.out.split('\n').find((l) => l.includes('the journal opens'));
  assert.match(String(line), /^ {2}✅ the journal opens \(SQLite, on this Node\): SQLite 3\.\d+\.\d+ on Node v\d+/, r.out);
  assert.deepEqual(
    stubCalls(CHECK_LOG).filter((c) => !c.startsWith('gh ') && !['codex --version', 'crontab -l'].includes(c)),
    [],
    "its GitHub items, Codex's version and the schedule alone ask a stand-in",
  );
});

// protects: a process that resolved a journal of its own, or a step that reached Google Cloud
test('after it all: exactly one journal.db under the HOME, and no stand-in tool called by the journal\'s steps', () => {
  const found = fs
    .readdirSync(HOME, { recursive: true })
    .map(String)
    .filter((p) => path.basename(p) === 'journal.db')
    .map((p) => path.join(HOME, p));
  assert.deepEqual(found, [JOURNAL]);
  assert.deepEqual(
    stubCalls(STUB_LOG),
    [],
  );
});
