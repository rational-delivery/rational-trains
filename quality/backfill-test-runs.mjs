// Usage: node rational-trains/quality/backfill-test-runs.mjs [--dry-run]  (loads the reports bucket's runs into the journal)
//        node rational-trains/quality/backfill-test-runs.mjs --prices      (prices the runs with a build and no price, then the cars' cost rows; one JSON line last)
// Idempotent: a run already in test_runs is skipped and never rewritten; a late price is a row of its own (#1328).
import { execFileSync } from 'node:child_process';

import { append, gcloudToken, ofRepo, query } from './journal.mjs';
import { qualityOff, record, recordLate } from './record.mjs';
import { fileRows, planBackfill, priceRow, runRow, withPrices } from './testRuns.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';
import { config } from '../lib/config.mjs';
import { gcloudEnv, tokenHolder, withToken } from '../lib/gcloud.mjs';
import { appendRuns, executedOn, prOf } from './write-test-run.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { billedCost, buildTimes, perMinute } from '../ci/build-times.mjs';

/** @typedef {{ tokens: import('../lib/gcloud.mjs').TokenHolder, fetchImpl: typeof fetch }} Calls */

/** @param {string} pathAndQuery @param {Calls} calls */
const storage = (pathAndQuery, { tokens, fetchImpl }) => withToken(tokens, async (token) => {
  const res = await fetchImpl(`https://storage.googleapis.com/storage/v1/b/${config().reportsBucket}/${pathAndQuery}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`storage ${pathAndQuery}: ${res.status}`);
  return res;
});

/** Every run folder, and whether it has a summary.json. @param {Calls} calls */
async function folders(calls) {
  const runs = new Map();
  let pageToken = '';
  do {
    // Encoded: a page token is base64 and may hold "+" or "/".
    const res = await storage(`o?fields=items(name),nextPageToken&maxResults=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, calls);
    const body = await res.json();
    for (const { name } of body.items ?? []) {
      const [runId, file] = name.split('/');
      if (!runId) continue;
      const entry = runs.get(runId) ?? { runId, hasSummary: false };
      if (file === 'summary.json') entry.hasSummary = true;
      runs.set(runId, entry);
    }
    pageToken = body.nextPageToken ?? '';
  } while (pageToken);
  return [...runs.values()].sort((a, b) => (a.runId < b.runId ? -1 : 1));
}

/** @param {string} runId @param {string} file @param {Calls} calls */
const object = async (runId, file, calls) => {
  const res = await storage(`o/${encodeURIComponent(`${runId}/${file}`)}?alt=media`, calls);
  return res ? res.json() : null;
};

const DESCRIBE_MS = 30_000;
/** #1413: a pass of --prices runs inside the machine step's 300 s; these keep it to a fifth of that, with the tables and the install beside it. */
export const PRICE_CAP = 20;
export const PRICE_LIMIT_MS = 60_000;

/** @param {string | null | undefined} buildId @param {(id: string, timeoutMs: number) => string} [describe] @param {number} [timeoutMs] */
export function buildCost(buildId, describe = (id, timeoutMs) => execFileSync('gcloud', ['builds', 'describe', id, '--project', config().project, '--region', config().region, '--format=value(createTime,startTime,finishTime,options.machineType)'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], env: gcloudEnv() }), timeoutMs = DESCRIBE_MS) {
  const none = { buildSeconds: null, provisionSeconds: null, costUsd: null };
  if (!buildId) return none;
  try {
    const said = describe(buildId, timeoutMs);
    const { buildSeconds, provisionSeconds } = buildTimes(said);
    const machine = String(said).trim().split(/\s+/)[3] ?? null;
    return buildSeconds ? { buildSeconds, provisionSeconds, costUsd: billedCost(buildSeconds, provisionSeconds, machine && perMinute(machine, config().region)) } : none;
  } catch {
    return none;
  }
}

/** #2168: none of the collector's own; the Node a saved summary says the run ran on, else NULL. @param {Record<string, any> | null} [summary] @returns {import('../lib/provenance.mjs').Provenance} */
export const savedProvenance = (summary = null) => ({ plugin_version: null, node_version: executedOn(summary), settings_digest: null });

// A table without one of the late columns takes the row without it; schemaBehind says which.
/** @param {import('./journal.mjs').Row} run @param {{ token?: string, fetchImpl?: typeof fetch, provenance?: import('../lib/provenance.mjs').Provenance }} [opts] */
export async function writeBackfillRun(run, { token, fetchImpl, provenance = savedProvenance() } = {}) {
  const { n, schemaBehind } = await appendRuns([run], { token, fetchImpl, idOf: (row) => `${row.run_id}:backfill`, provenance });
  return { n, schemaBehind: schemaBehind ?? null };
}

/** A saved run's file rows, stamped as its run row is (#2168). @param {ReturnType<typeof fileRows>} files @param {Record<string, any>} summary @param {{ token?: string, fetchImpl?: typeof fetch }} [opts] */
export const writeBackfillFiles = (files, summary, { token, fetchImpl } = {}) => append('test_files', files, { token, fetchImpl, provenance: savedProvenance(summary) });

const Q = '`{{project}}.{{dataset}}';
const MINE = ofRepo();
const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

/** A price alone carries no run's provenance (#2168). @param {import('./journal.mjs').Row} row @param {{ token?: string, fetchImpl?: typeof fetch }} [opts] */
const writePriceRow = async (row, { token, fetchImpl } = {}) => (await appendRuns([row], { token, fetchImpl, idOf: (r) => `${r.run_id}:price`, provenance: savedProvenance() })).n;

/**
 * A build Cloud Build no longer holds stays unknown, never 0. `left`: the unpriced runs past the cap or the limit (#1413).
 * @param {Record<string, any>[]} runs @param {{ describe?: (id: string, timeoutMs: number) => string, write?: typeof writePriceRow, token?: string, fetchImpl?: typeof fetch, recordedAt?: string, cap?: number, limitMs?: number, now?: () => number }} [opts]
 */
export async function priceRuns(runs, { describe, write = writePriceRow, token, fetchImpl, recordedAt = new Date().toISOString(), cap = PRICE_CAP, limitMs = PRICE_LIMIT_MS, now = Date.now } = {}) {
  /** @type {Map<string, string>} */
  const priced = new Map();
  const unknown = [];
  const deadline = now() + limitMs;
  const todo = (runs ?? []).filter((run) => run?.build_id && (run.cost_usd == null || run.cost_usd === ''));
  let reached = 0;
  for (const run of todo) {
    const remaining = deadline - now();
    if (reached >= cap || remaining <= 0) break;
    reached += 1;
    const cost = buildCost(run.build_id, describe, Math.min(DESCRIBE_MS, remaining));
    if (cost.costUsd == null) {
      unknown.push({ run_id: run.run_id, why: cost.buildSeconds ? `build ${run.build_id}: its machine has no price` : `build ${run.build_id}: Cloud Build no longer holds it` });
      continue;
    }
    const row = priceRow(/** @type {any} */ (run), /** @type {any} */ (cost), { recordedAt });
    try {
      await write(row, { token, fetchImpl });
      priced.set(run.run_id, row.cost_usd);
    } catch (error) {
      unknown.push({ run_id: run.run_id, why: `its price not written (${firstLine(error)})`, failed: true });
    }
  }
  return { priced, unknown, left: todo.length - reached };
}

/** As costRow sums them: unknown when any run's price is. @param {Record<string, any>[]} tests */
const testCost = (tests) => (tests.every((t) => t.cost_usd != null && t.cost_usd !== '') ? tests.reduce((s, t) => s + Number(t.cost_usd), 0).toFixed(3) : null);

const known = (/** @type {unknown} */ v) => v != null && v !== '';

/**
 * A known total moves by the test cost alone, so every part in it stays, the author's too where the table has no column
 * for it (#1743). Otherwise the parts are summed, an author's charge with no figure unknown on a car whose locked tests
 * are journalled and none on any other.
 * @param {Record<string, any>} stored @param {Record<string, any>[]} tests @param {{ recordedAt: string, authored?: ReadonlySet<number> }} o
 */
export function repricedCostRow(stored, tests, { recordedAt, authored = new Set() }) {
  const test = testCost(tests);
  if (test == null || (stored.test_cost_usd != null && Number(stored.test_cost_usd).toFixed(3) === test)) return null;
  const author = known(stored.test_author_cost_usd) ? stored.test_author_cost_usd : authored.has(Number(stored.car_issue)) ? null : 0;
  const parts = [stored.review_cost_usd, test, stored.session_cost_usd, author];
  const summed = parts.every(known) ? parts.reduce((s, p) => s + Number(p), 0).toFixed(3) : null;
  const api = known(stored.api_price_usd) && known(stored.test_cost_usd) ? (Number(stored.api_price_usd) - Number(stored.test_cost_usd) + Number(test)).toFixed(3) : summed;
  const kept = 'test_author_cost_usd' in stored ? { test_author_cost_usd: author == null ? null : Number(author).toFixed(3) } : {};
  return { ...stored, pr: Number(stored.pr), recorded_at: recordedAt, test_cost_usd: test, ...kept, api_price_usd: api };
}

/** The cars with a locked test; none in a journal without the table yet, said. @param {{ queryImpl: typeof query, token?: string }} o */
async function lockedCars({ queryImpl, token }) {
  try {
    return new Set((await queryImpl(`SELECT DISTINCT car_issue FROM ${Q}.locked_tests_latest\` WHERE ${MINE}`, { token, from: 'write' })).map((r) => Number(r.car_issue)));
  } catch (error) {
    if (!/no such table|has no SQLite twin|Not found: (Table|View)/i.test(firstLine(error))) throw error;
    console.log(`  locked_tests_latest not read (${firstLine(error)}): no car's test author is journalled here yet`);
    return new Set();
  }
}

/**
 * `priced` is laid over the read by run_id: a price not served yet still counts (#1328).
 * @param {{ priced?: Map<string, string>, queryImpl?: typeof query, recordImpl?: typeof record, token?: string, recordedAt?: string }} [o]
 */
async function repairCarCosts({ priced = new Map(), queryImpl = query, recordImpl = record, token, recordedAt = new Date().toISOString() } = {}) {
  const [runs, stored, authored] = await Promise.all([
    queryImpl(`SELECT car_pr, run_id, cost_usd FROM ${Q}.test_runs_cars\` WHERE car_pr IS NOT NULL AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND ${MINE}`, { token, from: 'write' }),
    queryImpl(`SELECT * FROM ${Q}.car_costs_latest\` WHERE ${MINE}`, { token, from: 'write' }),
    lockedCars({ queryImpl, token }),
  ]);
  /** @type {Map<number, Record<string, any>[]>} */
  const byCar = new Map();
  for (const r of runs) byCar.set(Number(r.car_pr), [...(byCar.get(Number(r.car_pr)) ?? []), r]);
  const rows = stored.flatMap((s) => {
    const tests = byCar.get(Number(s.pr));
    const row = tests && repricedCostRow(s, withPrices(tests, priced), { recordedAt, authored });
    return row ? [row] : [];
  });
  if (!rows.length) return { rows };
  const wrote = await recordLate({ car_costs: rows }, { what: "the cars' test costs", recordImpl });
  if (!wrote.ok) throw new Error(`car_costs not written (${wrote.error})`);
  return { rows };
}

/**
 * Newest first (#1413): the oldest builds are the ones Cloud Build has lost, and they must not hold the cap.
 * @param {{ token?: string, queryImpl?: typeof query, describe?: (id: string, timeoutMs: number) => string, write?: typeof writePriceRow, recordImpl?: typeof record, recordedAt?: string, cap?: number, limitMs?: number, now?: () => number }} [o]
 */
export async function repairPrices({ token, queryImpl = query, describe, write, recordImpl, recordedAt = new Date().toISOString(), cap, limitMs, now } = {}) {
  const runs = await queryImpl(`SELECT run_id, build_id, verdict, cost_usd FROM ${Q}.test_runs_latest\` WHERE build_id IS NOT NULL AND cost_usd IS NULL AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND ${MINE} ORDER BY run_id DESC`, { token, from: 'write' });
  const { priced, unknown, left } = await priceRuns(runs, { describe, write, token, recordedAt, cap, limitMs, now });
  const { rows } = await repairCarCosts({ priced, queryImpl, recordImpl, token, recordedAt });
  return { priced, unknown, left, cars: rows.map((r) => Number(r.pr)) };
}

/**
 * Its last line is one JSON line, as journal-install.mjs's (#1328).
 * @param {{ cloud?: boolean, repair?: typeof repairPrices, tokenOf?: () => string, log?: (line: string) => void }} [o]
 */
export async function pricesCli({ cloud = !qualityOff() && Boolean(config().cloud), repair = repairPrices, tokenOf = gcloudToken, log = console.log } = {}) {
  const what = "the test costs' repair";
  if (!cloud) return { ok: true, did: [`${what}: skipped, the journal is not a cloud one here`], left: [] };
  try {
    const r = await repair({ token: tokenOf() });
    const failed = r.unknown.filter((u) => u.failed);
    const gone = r.unknown.filter((u) => !u.failed);
    for (const u of r.unknown) log(`  ${u.run_id}: unknown, ${u.why}`);
    const did = `${what}: ${r.priced.size} run(s) priced, ${r.cars.length} car cost row(s) rewritten${r.cars.length ? ` (PR ${r.cars.map((n) => `#${n}`).join(', ')})` : ''}; ${gone.length} left unknown; ${r.left} left for the next pass (at most ${PRICE_CAP} builds or ${PRICE_LIMIT_MS / 1000} s a pass)`;
    return { ok: true, did: [did], left: failed.length ? [`${what}: ${failed.length} price(s) not written; the next machine step tries again`] : [] };
  } catch (error) {
    return { ok: false, did: [], left: [`${what}: ${firstLine(error)}; the next machine step tries again`] };
  }
}

async function pricesMain() {
  const out = await pricesCli();
  console.log(JSON.stringify(out));
  process.exitCode = out.ok ? 0 : 1;
}

async function reportPrices() {
  const priced = await pricesCli();
  for (const line of [...priced.did, ...priced.left]) console.log(line);
  if (!priced.ok) process.exitCode = 1;
}

/**
 * One run folder's rows, the file rows first: a run row then marks a run whose load finished.
 * @param {ReturnType<typeof planBackfill>[number]} due @param {Calls & { prs: Map<string, any> }} o @returns {Promise<{ runs: number, files: number }>}
 */
async function loadRun({ runId, run: needsRun, files: needsFiles }, { prs, ...calls }) {
  const { tokens, fetchImpl } = calls;
  const wrote = { runs: 0, files: 0 };
  const summary = await object(runId, 'summary.json', calls);
  if (!summary) {
    console.log(`  ${runId}: its summary is gone, skipped`);
    return wrote;
  }
  const recordedAt = new Date().toISOString();
  if (needsFiles) {
    const rows = fileRows(await object(runId, 'vitest.json', calls), { runId, commit: summary.commit }, { source: 'backfill', recordedAt });
    wrote.files = await withToken(tokens, (token) => writeBackfillFiles(rows, summary, { token, fetchImpl }));
  }
  if (needsRun) {
    const branch = summary.branch ?? null;
    if (branch && !prs.has(branch)) prs.set(branch, prOf(branch));
    const run = runRow(summary, { runId, source: 'backfill', pr: prs.get(branch) ?? null, car: carIssueOf({ branch }), recordedAt, ...buildCost(summary.buildId) });
    const { n, schemaBehind } = await withToken(tokens, (token) => writeBackfillRun(run, { token, fetchImpl, provenance: savedProvenance(summary) }));
    wrote.runs = n;
    if (schemaBehind) console.log(`  ${runId}: ${schemaBehind}`);
  }
  console.log(`  ${runId}:${needsRun ? ' run' : ''}${needsFiles ? ' files' : ''}`);
  return wrote;
}

/** Every call on one holder: a 401 renews the token once, and a second one stops the backfill. @param {{ dryRun?: boolean, tokens?: Calls['tokens'], fetchImpl?: typeof fetch, prices?: () => Promise<void> }} [o] */
export async function backfill({ dryRun = false, tokens = tokenHolder({ token: gcloudToken }), fetchImpl = fetch, prices = reportPrices } = {}) {
  const calls = { tokens, fetchImpl };
  const all = await folders(calls);
  const ids = async (table) => (await withToken(tokens, (token) => query(`SELECT DISTINCT run_id FROM \`{{project}}.{{dataset}}.${table}\``, { token, fetchImpl, from: 'write' }))).map((row) => row.run_id);
  const loadedRuns = await ids('test_runs');
  const loadedFiles = await ids('test_files');
  const todo = planBackfill(all, loadedRuns, loadedFiles);
  console.log(
    `${all.length} run folders, ${all.filter((f) => f.hasSummary).length} with a summary, ${loadedRuns.length} runs and ${loadedFiles.length} runs' files already loaded: ${todo.length} to load${dryRun ? ' (dry run)' : ''}`
  );
  if (dryRun) return;
  const prs = new Map();
  const total = { runs: 0, files: 0 };
  for (const due of todo) {
    const wrote = await loadRun(due, { ...calls, prs });
    total.runs += wrote.runs;
    total.files += wrote.files;
  }
  console.log(`done: ${total.runs} run rows, ${total.files} file rows`);
  await prices();
}

if (isMain(import.meta.url)) {
  (process.argv.includes('--prices') ? pricesMain() : backfill({ dryRun: process.argv.includes('--dry-run') })).catch((error) => {
    console.error(`backfill failed: ${error.message}`);
    process.exitCode = 1;
  });
}
