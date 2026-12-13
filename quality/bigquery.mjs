// The adapter behind journal.mjs: only journal.mjs imports it, and only it names BigQuery's REST host (journal-945.test.mjs).
// Rows go in by STREAMING (insertAll): ci-tester holds Data Editor and no Job User role. Streamed rows cannot be updated.
// Every deployment stamps `repo` on every row (#941); only the first deployment's own row goes without it into a table
// that lacks the column (NULL is its own); a clean start under a name another install left stamps
// `<owner>/<name>@<install id>` (#674), so it never reads that one's rows.
// `rt_version` never refuses a write: a table without it, an unreadable schema or no VERSION sends the row as before;
// nor do the provenance columns (#939), nor car_issue (#1995), which a table not yet expanded takes the row without, said.

import { randomUUID } from 'node:crypto';

import { CAR_ISSUE, CAR_ISSUE_TABLES, withoutCarIssue } from '../lib/car-issue.mjs';
import { config, renderTemplate } from '../lib/config.mjs';
import { installId, journalRepo } from '../lib/files.mjs';
import { gcloudToken } from '../lib/gcloud.mjs';
import { rtVersion } from '../lib/version.mjs';

// Sized so a run's rows fit one request, which is all or nothing; a larger write is split and may land in part.
// BigQuery takes up to 50,000 rows and 10 MB a request.
const BATCH_ROWS = 10_000;
const BATCH_BYTES = 5 * 1024 * 1024;
/** Without it a stalled connection holds a call for undici's ~300 s, inside a build limited to 1800 s. */
const FETCH_TIMEOUT_MS = 60_000;
const MAX_PAGES = 1000;

const deadline = (ms = FETCH_TIMEOUT_MS) => AbortSignal.timeout(ms);

export async function metadataToken(fetchImpl = fetch) {
  const res = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: deadline(),
  });
  if (!res.ok) throw new Error(`no token from the metadata server (${res.status})`);
  return (await res.json()).access_token;
}

export { gcloudToken };

// A row larger than `maxBytes` is a request of its own.
function batches(rows, { maxRows = BATCH_ROWS, maxBytes = BATCH_BYTES } = {}) {
  const out = [];
  let batch = [];
  let bytes = 0;
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row));
    if (batch.length && (batch.length >= maxRows || bytes + size > maxBytes)) {
      out.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += size;
  }
  if (batch.length) out.push(batch);
  return out;
}

// BigQuery refuses every other row of a request with reason `stopped`, often first: name the first other entry.
function refusalOf(insertErrors) {
  const errors = Array.isArray(insertErrors) ? insertErrors : [];
  const stoppedOnly = (entry) => (entry?.errors ?? []).every((e) => e?.reason === 'stopped');
  return errors.find((entry) => !stoppedOnly(entry)) ?? errors[0] ?? null;
}

/** The rows themselves were refused (`invalid`, a 400); any other error, "no such field" included, is the store's. */
export class RowsRefused extends Error {}

export const REPO_COLUMN = 'repo';

export const SYSTEM_VERSION_COLUMN = 'rt_version';

/** Every journal table: each schema file carries rt_version (#937). */
export const SYSTEM_VERSION_TABLES = Object.freeze(['benchmark_runs', 'car_commits', 'car_costs', 'car_diffs', 'car_events', 'car_proofs', 'cars', 'coverage_dirs', 'deployment_health', 'e2e_runs', 'finding_status', 'finding_actions', 'findings', 'gate_runs', 'gemini_runs', 'inbox_ledger', 'journal_identity', 'locked_tests', 'main_commits', 'manual_steps', 'notifications', 'owner_messages', 'policy_moments', 'probe_runs', 'read_refusals', 'review_rounds', 'review_runs', 'settings_snapshots', 'static_findings', 'sweep_runs', 'test_files', 'test_runs', 'train_events', 'train_inputs', 'trains', 'turn_usage', 'usage_reads']);

/** The producing process's, stamped by the writer as rt_version is (#939); lib/provenance.mjs reads them. */
export const PROVENANCE_COLUMNS = Object.freeze(['plugin_version', 'node_version', 'settings_digest']);


/** A name the settings loader refuses throws: never read as the first deployment, whose stamp is its owner/name, none where that cannot be read (#941). @param {{ deployment: string | null, repo: string }} [cfg] @param {string | null} [install] @returns {string | null} */
export const repoStamp = (cfg = config(), install = cfg.deployment ? installId({ deployment: cfg.deployment }) : null) => (cfg.deployment ? journalRepo(cfg.repo, install) : firstRepo(cfg));

/** @param {{ repo: string }} cfg */
function firstRepo(cfg) {
  try {
    return cfg.repo;
  } catch {
    return null;
  }
}

/** Only the first deployment's own stamp may be left off a row: a NULL is its own by definition, and anyone else's would read as its. @param {string} repo */
function mayGoWithout(repo) {
  try {
    const cfg = config();
    return !cfg.deployment && repo === firstRepo(cfg);
  } catch {
    return false;
  }
}

/** Never throws, as ofRepo is built at import: a refused name stops the query that renders it. */
const installNow = () => {
  try {
    return installId();
  } catch {
    return null;
  }
};

// A null stamp is left out, so a row built from a schema file still goes to a table without the column.
export function stamped(row, repo, version = null, provenance = /** @type {Record<string, string | null> | null} */ (null)) {
  const own = stampedWith(stampedWith(row, REPO_COLUMN, repo), SYSTEM_VERSION_COLUMN, version);
  return PROVENANCE_COLUMNS.reduce((r, column) => stampedWith(r, column, provenance?.[column] ?? null), own);
}

function stampedWith(row, column, value) {
  if (value != null) return { ...row, [column]: value };
  if (row == null || typeof row !== 'object' || !Object.hasOwn(row, column) || row[column] != null) return row;
  const { [column]: _none, ...rest } = row;
  return rest;
}

/** A view serves `repo` on every row; a raw table holds NULL for the first deployment's rows. Template text, filled by query(). @param {string | null} [alias]  the table's alias in the query, when it has one @param {{ raw?: boolean, install?: string | null }} [o] @returns {string} */
export function ofRepo(alias = null, { raw = false, install = installNow() } = {}) {
  if (alias != null && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error(`not a table alias: ${JSON.stringify(String(alias).slice(0, 40))}`);
  const column = alias ? `${alias}.${REPO_COLUMN}` : REPO_COLUMN;
  const repo = journalRepo('{{repo}}', install);
  return raw ? `(${column} = '${repo}' OR (${column} IS NULL AND '{{deployment}}' = ''))` : `${column} = '${repo}'`;
}

const columnsSeen = new Map();

/** Only a read with every `wanted` column is cached, so `setup.sh --tables` takes effect in a process that runs on. @param {string} table @param {string[]} wanted */
async function columnsOf(table, wanted, { token, fetchImpl, project, dataset }) {
  const key = `${project}.${dataset}.${table}`;
  const kept = columnsSeen.get(key);
  if (kept && wanted.every((column) => kept.has(column))) return kept;
  const res = await fetchImpl(`https://bigquery.googleapis.com/bigquery/v2/projects/${project}/datasets/${dataset}/tables/${table}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: deadline(),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${table}: its schema could not be read (${res.status} ${text.slice(0, 200)}), so nothing was written: a deployment's rows go only into a table read to have the ${REPO_COLUMN} column`);
  const fields = (text ? JSON.parse(text) : {})?.schema?.fields ?? [];
  const names = new Set(fields.map((field) => String(field?.name ?? '').toLowerCase()));
  if (wanted.every((column) => names.has(column))) columnsSeen.set(key, names);
  return names;
}

/** @param {string} table @param {string[]} wanted @param {boolean} required @param {{ token: string, fetchImpl: typeof fetch, project: string, dataset: string }} target @returns {Promise<Set<string> | null>} null: none wanted, or unread where the rows may go without them */
async function liveColumns(table, wanted, required, target) {
  if (!wanted.length) return null;
  try {
    return await columnsOf(table, wanted, target);
  } catch (error) {
    if (required) throw error;
    return null;
  }
}

/** A table not yet expanded, or one whose patch its streaming does not see yet (#1995). */
const NO_CAR_ISSUE = /no such field: ?car_issue\b|"location":"car_issue"[^}]*no such field/i;

/** Said of the rows that name a car; one of NULL loses nothing. @param {string} table @param {Record<string, any>[]} rows @param {(line: string) => void} warn */
function carIssueLate(table, rows, warn) {
  const n = rows.filter((row) => row?.[CAR_ISSUE] != null).length;
  if (n) warn(`${table} has no ${CAR_ISSUE} column yet (bash rational-trains/quality/setup.sh --tables adds it): ${n} row${n === 1 ? '' : 's'} written without it`);
}

/** @param {string} line */
const warned = (line) => void process.stderr.write(`warning: ${line}\n`);

/** @param {string} table @param {Record<string, any>[]} batch @param {{ token: string, idOf: (row: Record<string, any>) => string, fetchImpl: typeof fetch, project: string, dataset: string }} o */
async function post(table, batch, { token, idOf, fetchImpl, project, dataset }) {
  const res = await fetchImpl(`${tablesUrl(project, dataset, table)}/insertAll`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ skipInvalidRows: false, ignoreUnknownValues: false, rows: batch.map((json) => ({ insertId: idOf(json), json })) }),
    signal: deadline(),
  });
  return { res, text: await res.text() };
}

/** Null where every row went in. @param {string} table @param {{ res: Response, text: string }} answer @param {number} written @param {number} total */
function refused(table, { res, text }, written, total) {
  const landed = written ? ` (an earlier request wrote the first ${written} of ${total} rows)` : '';
  if (!res.ok) return new (res.status === 400 ? RowsRefused : Error)(`${table}: ${res.status} ${text.slice(0, 300)}${landed}`);
  const body = text ? JSON.parse(text) : {};
  if (!body.insertErrors?.length) return null;
  const fault = refusalOf(body.insertErrors);
  const errors = fault?.errors ?? [];
  const invalid = errors.some((e) => e?.reason === 'invalid') && !errors.some((e) => /no such field/i.test(String(e?.message ?? '')));
  return new (invalid ? RowsRefused : Error)(`${table}: row ${written + Number(fault?.index ?? 0)} refused: ${JSON.stringify(fault?.errors).slice(0, 300)}${landed}`);
}

// Only a write over several requests can land in part. A missing repo column must never say "no such field":
// write-test-run.mjs and write-sweep-run.mjs retry that refusal without their newest columns.
// The provenance rides on the schema read the repo or the version makes, never one of its own (#939): stamped where it shows them.
export async function insertRows(table, rows, { token, idOf, fetchImpl = fetch, project = config().project, dataset = config().dataset, limits, repo = repoStamp(), version = rtVersion(), provenance = /** @type {Record<string, string | null> | null} */ (null), warn = warned }) {
  const every = SYSTEM_VERSION_TABLES.includes(table);
  const car = CAR_ISSUE_TABLES.includes(table) && rows.some((row) => row != null && Object.hasOwn(row, CAR_ISSUE));
  const wanted = [...(repo != null ? [REPO_COLUMN] : []), ...(version != null && every ? [SYSTEM_VERSION_COLUMN] : []), ...(car ? [CAR_ISSUE] : [])];
  const given = every ? PROVENANCE_COLUMNS.filter((column) => provenance?.[column] != null) : [];
  const required = repo != null && !mayGoWithout(repo);
  const live = rows.length ? await liveColumns(table, wanted, required, { token, fetchImpl, project, dataset }) : null;
  const columns = live ?? new Set();
  if (required && rows.length && !columns.has(REPO_COLUMN)) {
    throw new Error(`${table} has no ${REPO_COLUMN} column yet, and this deployment (RT_DEPLOYMENT) stamps ${repo} on every row it writes: nothing written. Run bash rational-trains/quality/setup.sh --tables (it adds the nullable column and changes no row), then write again.`);
  }
  const stampRepo = required || columns.has(REPO_COLUMN) ? repo : null;
  const stampVersion = wanted.includes(SYSTEM_VERSION_COLUMN) && columns.has(SYSTEM_VERSION_COLUMN) ? version : null;
  const stampProvenance = Object.fromEntries(given.filter((column) => columns.has(column)).map((column) => [column, provenance?.[column]]));
  let withoutCar = car && live != null && !columns.has(CAR_ISSUE);
  if (withoutCar) carIssueLate(table, rows, warn);
  const sent = rows.map((row) => stamped(row, stampRepo, stampVersion, stampProvenance));
  const request = { token, idOf, fetchImpl, project, dataset };
  let written = 0;
  for (const batch of batches(sent, limits)) {
    let answer = await post(table, withoutCar ? batch.map(withoutCarIssue) : batch, request);
    if (car && !withoutCar && NO_CAR_ISSUE.test(answer.text)) {
      withoutCar = true;
      carIssueLate(table, rows.slice(written), warn);
      answer = await post(table, batch.map(withoutCarIssue), request);
    }
    const fault = refused(table, answer, written, rows.length);
    if (fault) throw fault;
    written += batch.length;
  }
  return written;
}

/** `unchanged.mjs`'s `tooLarge` matches the budget's message: keep its shape. */
const QUERY_BUDGET_MS = 120_000;

/** BigQuery deduplicates a POST by its requestId for 15 minutes; a minute is kept for the resend to arrive (#2050). */
const RESEND_WINDOW_MS = 14 * 60_000;
const STALE_SOCKET_CODES = new Set(['EPIPE', 'ECONNRESET', 'UND_ERR_SOCKET']);
/** @param {any} error */
const staleSocket = (error) => STALE_SOCKET_CODES.has(error?.cause?.code) && error instanceof Error && error.name !== 'TimeoutError' && error.name !== 'AbortError';

/** A conditional write another installation's write came first to (#932): read again, then decide again. */
export class Contended extends Error {}

/** A refusal is cut to BigQuery's own `error.message`, on one line, so a reader keeping the first line says why. @param {Response} res @param {string} what @param {number} [lost] the status that is a Contended */
async function answered(res, what, lost = 0) {
  const text = await res.text();
  if (res.ok) return JSON.parse(text);
  let reason;
  try {
    reason = JSON.parse(text)?.error?.message ?? text;
  } catch {
    reason = text;
  }
  throw new (res.status === lost ? Contended : Error)(`${what}: ${res.status} ${String(reason).replace(/\s+/g, ' ').trim().slice(0, 300)}`);
}

// Every page is read: a reader of the first page only would act on part of the result as if it were the whole.
export async function query(sql, { token, fetchImpl = fetch, project = config().project, retryMs = 2000, pollMs = 1000, now = Date.now, params = null }) {
  const started = now();
  const statement = renderTemplate(sql);
  const bound = params
    ? { parameterMode: 'NAMED', queryParameters: Object.entries(params).map(([name, value]) => ({ name, parameterType: { type: 'STRING' }, parameterValue: { value: String(value) } })) }
    : {};
  // A resent POST may carry DML the first attempt already ran: one requestId per call makes BigQuery answer the resend with that run (#2050).
  const submission = JSON.stringify({ query: statement, useLegacySql: false, location: 'EU', timeoutMs: 30_000, requestId: randomUUID(), ...bound });
  const send = () =>
    fetchImpl(`https://bigquery.googleapis.com/bigquery/v2/projects/${project}/queries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: submission,
      signal: deadline(),
    });
  // A 5xx or a stale keep-alive socket is tried once more, the first request's and every page's alike (#2050).
  const once = async (request, resendable = () => true) => {
    let res;
    try {
      res = await request();
    } catch (error) {
      if (!staleSocket(error) || !resendable()) throw error;
      return request();
    }
    if (res.status < 500) return res;
    await new Promise((resolve) => setTimeout(resolve, retryMs));
    return resendable() ? request() : res;
  };
  let body = await answered(await once(send, () => now() - started < RESEND_WINDOW_MS), 'query');
  const job = body.jobReference?.jobId;
  const location = body.jobReference?.location ?? 'EU';
  const results = (/** @type {string} */ args) =>
    once(() => fetchImpl(`https://bigquery.googleapis.com/bigquery/v2/projects/${project}/queries/${encodeURIComponent(job)}?location=${encodeURIComponent(location)}&${args}`, { headers: { Authorization: `Bearer ${token}` }, signal: deadline() }));
  while (!body.jobComplete) {
    const left = started + QUERY_BUDGET_MS - now();
    if (left <= 0) throw new Error(`query: not complete within ${QUERY_BUDGET_MS / 1000} s`);
    if (!job) throw new Error('query: not complete, and the answer names no job to wait for');
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    body = await answered(await results(`timeoutMs=${Math.min(30_000, left)}`), 'query');
  }
  // A DML statement (#941) answers one row: how many rows it changed.
  if (body.numDmlAffectedRows != null) return [{ affected: String(body.numDmlAffectedRows) }];
  const names = (body.schema?.fields ?? []).map((field) => field.name);
  const rows = [...(body.rows ?? [])];
  let pageToken = body.pageToken;
  for (let page = 2; pageToken; page += 1) {
    if (!job) throw new Error('query: the result has more pages and names no job to read them from');
    if (page > MAX_PAGES) throw new Error(`query: more than ${MAX_PAGES} pages`);
    const part = await answered(await results(`pageToken=${encodeURIComponent(pageToken)}&timeoutMs=30000`), `query: page ${page}`);
    rows.push(...(part.rows ?? []));
    pageToken = part.pageToken;
  }
  return rows.map((row) => Object.fromEntries(row.f.map((cell, i) => [names[i], cell.v])));
}

/** @typedef {{ name: string, type: string, mode?: string, description?: string }} TableField */
/** @typedef {{ type: string, fields: TableField[], labels: Record<string, string>, query: string | null, streaming: boolean, etag?: string | null }} TableMeta */
/** @typedef {{ fields: readonly TableField[], partition: string, clustering: readonly string[], description: string }} TableSpec */
/** @typedef {{ query: string, labels: Record<string, string> }} ViewSpec */
/** @typedef {{ token: string, fetchImpl?: typeof fetch, project?: string, dataset?: string }} TableOptions */

/** @param {string} project @param {string} dataset @param {string} [table] */
const tablesUrl = (project, dataset, table) => `https://bigquery.googleapis.com/bigquery/v2/projects/${project}/datasets/${dataset}/tables${table ? `/${table}` : ''}`;

/** @param {typeof fetch} fetchImpl @param {string} url @param {string} token @param {'POST' | 'PATCH'} method @param {unknown} body @param {Record<string, string>} [headers] */
const sent = (fetchImpl, url, token, method, body, headers = {}) =>
  fetchImpl(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: deadline() });

/** tables.get; null where the dataset has no such table, and a missing dataset throws. @param {string} table @param {TableOptions} o @returns {Promise<TableMeta | null>} */
export async function tableMeta(table, { token, fetchImpl = fetch, project = config().project, dataset = config().dataset }) {
  const res = await fetchImpl(tablesUrl(project, dataset, table), { headers: { Authorization: `Bearer ${token}` }, signal: deadline() });
  if (res.status === 404) {
    const text = await res.text();
    if (/Not found: Table/i.test(text)) return null;
    throw new Error(`${table}: its metadata: 404 ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  const body = await answered(res, `${table}: its metadata`);
  return { type: body.type ?? 'TABLE', fields: body.schema?.fields ?? [], labels: body.labels ?? {}, query: body.view?.query ?? null, streaming: Boolean(body.streamingBuffer), etag: body.etag ?? null };
}

/**
 * tabledata.list: Data Editor's read, no query job, so ci-tester reads with no Job User role (#1071). A field the live
 * table lacks is null on every row; the cells come in the live schema's order.
 * @param {string} table @param {readonly string[]} fields @param {TableOptions} o @returns {Promise<Record<string, any>[]>}
 */
export async function listRows(table, fields, { token, fetchImpl = fetch, project = config().project, dataset = config().dataset }) {
  const meta = await tableMeta(table, { token, fetchImpl, project, dataset });
  if (!meta) throw new Error(`${table}: no such table in ${project}.${dataset}`);
  const order = meta.fields.map((field) => field.name).filter((name) => fields.includes(name));
  const rows = [];
  let pageToken = null;
  for (let page = 1; page === 1 || pageToken; page += 1) {
    if (page > MAX_PAGES) throw new Error(`${table}: more than ${MAX_PAGES} pages`);
    const url = `${tablesUrl(project, dataset, table)}/data?selectedFields=${order.join(',')}&maxResults=10000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const body = await answered(await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, signal: deadline() }), `${table}: page ${page}`);
    for (const row of body.rows ?? []) {
      const cells = Object.fromEntries(order.map((name, i) => [name, row.f?.[i]?.v ?? null]));
      rows.push(Object.fromEntries(fields.map((name) => [name, cells[name] ?? null])));
    }
    pageToken = body.pageToken ?? null;
  }
  return rows;
}

/** @param {ViewSpec} spec */
const viewBody = ({ query, labels }) => ({ view: { query, useLegacySql: false }, labels });

/** tables.insert of a view; Contended where the view is there already (409). @param {string} view @param {ViewSpec} spec @param {TableOptions} o */
export async function putView(view, spec, { token, fetchImpl = fetch, project = config().project, dataset = config().dataset }) {
  const body = { tableReference: { projectId: project, datasetId: dataset, tableId: view }, ...viewBody(spec) };
  await answered(await sent(fetchImpl, tablesUrl(project, dataset), token, 'POST', body), `${view}: not created`, 409);
}

/** tables.patch of a view's query and labels while its etag is still `etag` (If-Match), else Contended (412). @param {string} view @param {ViewSpec} spec @param {string} etag @param {TableOptions} o */
export async function patchView(view, spec, etag, { token, fetchImpl = fetch, project = config().project, dataset = config().dataset }) {
  if (!etag) throw new Error(`${view}: no etag read, so it is never replaced: an unconditional write could replace a newer installation's`);
  await answered(await sent(fetchImpl, tablesUrl(project, dataset, view), token, 'PATCH', viewBody(spec), { 'If-Match': etag }), `${view}: not replaced`, 412);
}

/** tables.insert, partitioned by day. @param {string} table @param {TableSpec} spec @param {TableOptions} o */
export async function putTable(table, { fields, partition, clustering, description }, { token, fetchImpl = fetch, project = config().project, dataset = config().dataset }) {
  const body = { tableReference: { projectId: project, datasetId: dataset, tableId: table }, schema: { fields }, timePartitioning: { type: 'DAY', field: partition }, ...(clustering.length ? { clustering: { fields: clustering } } : {}), description };
  await answered(await sent(fetchImpl, tablesUrl(project, dataset), token, 'POST', body), `${table}: not created`);
}

/** tables.patch of the schema alone: `fields` is the whole list, every live column in it. @param {string} table @param {readonly TableField[]} fields @param {TableOptions} o */
export async function patchFields(table, fields, { token, fetchImpl = fetch, project = config().project, dataset = config().dataset }) {
  await answered(await sent(fetchImpl, tablesUrl(project, dataset, table), token, 'PATCH', { schema: { fields } }), `${table}: not patched`);
}

/** A dry run plans every view under it: trainsSql's took 27 to 55 s on train #1485 (#1572). Two tries fit the queue's 300 s per call. */
const DRY_RUN_TIMEOUT_MS = 120_000;

/** @param {unknown} error */
const tooSlow = (error) => /** @type {any} */ (error)?.name === 'TimeoutError';

/** A timeout is asked once more; an answer, 4xx included, never is. @param {string} sql @param {{ token: string, fetchImpl?: typeof fetch, project?: string, timeoutMs?: number }} o */
export async function dryRun(sql, { token, fetchImpl = fetch, project = config().project, timeoutMs = DRY_RUN_TIMEOUT_MS }) {
  const ask = () =>
    fetchImpl(`https://bigquery.googleapis.com/bigquery/v2/projects/${project}/queries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: renderTemplate(sql), useLegacySql: false, location: 'EU', dryRun: true }),
      signal: deadline(timeoutMs),
    });
  const res = await ask().catch((error) => (tooSlow(error) ? ask() : Promise.reject(error))).catch((error) => {
    throw new Error(tooSlow(error) ? `no answer within ${timeoutMs / 1000} s, asked twice` : `BigQuery not reached: ${error?.message ?? error}`);
  });
  if (!res.ok) throw new Error((await res.text()).replace(/\s+/g, ' ').slice(0, 400));
}
