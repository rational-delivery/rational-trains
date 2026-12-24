// BigQuery's tables API stood in for (#931): tables.get, insert and patch on a dataset held in memory, refusing as BigQuery
// refuses; every resource carries an etag, a patch whose If-Match is another is refused 412, an insert of a name there 409
// (#932), and a query is the views' guard's count, answered with `unstamped`. With BQ_TABLES_FILE set (NODE_OPTIONS=--import)
// it is the process's fetch: the dataset that file holds, its rows too where it has them (withRows), written back after each request, each request a line of
// BQ_TABLES_LOG, and each wait of a second or more taken at once, a `{ pause }` line there.
import fs from 'node:fs';
import path from 'node:path';

const HOST = 'https://bigquery.googleapis.com/bigquery/v2/projects/';
const PATH = /\/projects\/([^/]+)\/datasets\/([^/]+)\/tables(?:\/([^/?]+))?$/;
const QUERIES = /\/projects\/[^/]+\/queries$/;
export const RATE_LIMIT = 'Exceeded rate limits: too many dataset metadata update operations for this dataset';

/** @param {number} status @param {unknown} body */
const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** @param {number} status @param {string} message */
const refusal = (status, message) => answer(status, { error: { code: status, message } });

/** @param {any} have @param {any} body @param {string} at */
function patched(have, body, at) {
  if (body.schema) {
    const sent = new Map(body.schema.fields.map((/** @type {any} */ f) => [f.name, f]));
    const lost = have.schema.fields.find((/** @type {any} */ f) => !sent.has(f.name));
    if (lost) return refusal(400, `Provided Schema does not match Table ${at}. Field ${lost.name} is missing in new schema`);
    const retyped = have.schema.fields.find((/** @type {any} */ f) => sent.get(f.name).type !== f.type);
    if (retyped) return refusal(400, `Provided Schema does not match Table ${at}. Field ${retyped.name} has changed type`);
    have.schema = body.schema;
  }
  if (body.view) have.view = body.view;
  if (body.labels) have.labels = { ...have.labels, ...body.labels };
  return null;
}

/**
 * @param {Record<string, any>} [tables] name → its resource, `{ type, schema: { fields } }` or `{ type: 'VIEW', view: { query }, labels }`
 * @param {{ refuse?: Record<string, number>, flaky?: Record<string, number>, unstamped?: string[] }} [o] refuse: a method
 *   answered with that status; flaky: that many of a table's next writes refused as BigQuery's rate limit refuses them
 */
export function fakeTables(tables = {}, { refuse = {}, flaky = {}, unstamped = [] } = {}) {
  /** @type {{ method: string, table: string | null, body: any, ifMatch?: string | null, status?: number }[]} */
  const requests = [];
  let edits = Math.max(0, ...Object.values(tables).map((t) => Number(/\d+/.exec(t.etag ?? '')?.[0] ?? 0)));
  const tagged = (/** @type {any} */ resource) => Object.assign(resource, { etag: `"e${(edits += 1)}"` });
  for (const t of Object.values(tables)) if (!t.etag) tagged(t);
  /** @param {string} method @param {string} table @param {any} body @param {string | null} ifMatch @param {string} at @param {boolean} insert */
  const written = (method, table, body, ifMatch, at, insert) => {
    if (flaky[table] > 0) {
      flaky[table] -= 1;
      return refusal(403, RATE_LIMIT);
    }
    if (method === 'POST' && insert) {
      if (tables[table]) return refusal(409, `Already Exists: Table ${at}`);
      tables[table] = tagged({ type: body.view ? 'VIEW' : 'TABLE', ...body });
      return answer(200, tables[table]);
    }
    if (!tables[table]) return refusal(404, `Not found: Table ${at}`);
    if (method !== 'PATCH') return refusal(400, `the stand-in answers no ${method} ${at}`);
    if (ifMatch != null && ifMatch !== tables[table].etag) return refusal(412, 'Precondition check failed.');
    return patched(tables[table], body, at) ?? answer(200, tagged(tables[table]));
  };
  /** @param {RequestInfo | URL} input @param {RequestInit} [init] */
  const answered = (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const body = init.body == null ? null : JSON.parse(String(init.body));
    if (url.startsWith(HOST) && QUERIES.test(url)) {
      requests.push({ method, table: null, body });
      return answer(200, { jobComplete: true, schema: { fields: [{ name: 't' }] }, rows: unstamped.map((t) => ({ f: [{ v: t }] })) });
    }
    const m = url.startsWith(HOST) ? PATH.exec(url) : null;
    const table = m?.[3] ?? body?.tableReference?.tableId ?? null;
    const ifMatch = /** @type {Record<string, string>} */ (init.headers ?? {})['If-Match'] ?? null;
    requests.push({ method, table, body, ifMatch });
    if (!m) return refusal(404, `the stand-in answers no ${method} ${url}`);
    const at = `${m[1]}:${m[2]}.${table}`;
    if (refuse[method]) return refusal(refuse[method], `Access Denied: Table ${at}: the stand-in refuses ${method}`);
    if (method !== 'GET') return written(method, table, body, ifMatch, at, !m[3]);
    return tables[table] ? answer(200, tables[table]) : refusal(404, `Not found: Table ${at}`);
  };
  /** @param {RequestInfo | URL} input @param {RequestInit} [init] */
  const fetchImpl = async (input, init) => {
    const res = answered(input, init);
    Object.assign(/** @type {object} */ (requests.at(-1)), { status: res.status });
    return res;
  };
  /** @param {string} method */
  const writes = (method = '') => requests.filter((r) => r.method !== 'GET' && r.table != null && (!method || r.method === method));
  return { fetchImpl, tables, requests, writes };
}

const LEGACY_READ = /FROM `[^`]+\.journal_identity` WHERE key = 'legacy_repo' ORDER BY recorded_at LIMIT 1$/;
const NULL_COUNTS = /^SELECT t FROM \(.* WHERE repo IS NULL\) WHERE n > 0 ORDER BY t$/s;
const BACKFILL = /^UPDATE `[^`.]+\.[^`.]+\.(\w+)` SET repo = @legacy WHERE repo IS NULL$/;
const RULINGS_SEED = /^SELECT \(SELECT COUNT\(\*\) FROM `[^`]+\.policy_moments` WHERE .*\) AS n, \(SELECT MIN\(recorded_at\) FROM `[^`]+\.trains` WHERE .*\) AS first$/s;

/**
 * `fake` with the rows of its tables (#941): insertAll keeps them, and the legacy repo's read, the NULL repo count and the
 * backfill's UPDATE answer from them; `refuse` answers a table's UPDATE with that status and message.
 * @param {ReturnType<typeof fakeTables>} fake @param {Record<string, any[]>} [rows] @param {{ refuse?: Record<string, [number, string]> }} [o]
 */
export function withRows(fake, rows = {}, { refuse = {} } = {}) {
  /** @type {string[]} */
  const asked = [];
  /** @param {RequestInfo | URL} input @param {RequestInit} [init] */
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    const body = init.body == null ? null : JSON.parse(String(init.body));
    const into = /\/tables\/(\w+)\/insertAll$/.exec(url)?.[1];
    if (into) {
      asked.push(`insert ${into}`);
      (rows[into] ??= []).push(...body.rows.map((/** @type {any} */ r) => r.json));
      return answer(200, {});
    }
    if (!QUERIES.test(url)) return fake.fetchImpl(input, init);
    asked.push(body.query);
    if (LEGACY_READ.test(body.query)) {
      const [oldest] = (rows.journal_identity ?? []).filter((r) => r.key === 'legacy_repo').sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
      return answer(200, { jobComplete: true, schema: { fields: [{ name: 'value' }] }, rows: oldest ? [{ f: [{ v: oldest.value }] }] : [] });
    }
    if (RULINGS_SEED.test(body.query)) {
      const first = (rows.trains ?? []).flatMap((r) => r.recorded_at ?? []).sort()[0] ?? null;
      return answer(200, { jobComplete: true, schema: { fields: [{ name: 'n' }, { name: 'first' }] }, rows: [{ f: [{ v: String((rows.policy_moments ?? []).length) }, { v: first }] }] });
    }
    if (NULL_COUNTS.test(body.query)) return answer(200, { jobComplete: true, schema: { fields: [{ name: 't' }] }, rows: Object.keys(rows).sort().filter((t) => rows[t].some((r) => r.repo == null)).map((t) => ({ f: [{ v: t }] })) });
    const table = BACKFILL.exec(body.query)?.[1];
    if (!table) return answer(400, { error: { message: `the stand-in answers no query ${body.query}` } });
    if (refuse[table]) return answer(refuse[table][0], { error: { message: refuse[table][1] } });
    const unset = (rows[table] ?? []).filter((r) => r.repo == null);
    for (const r of unset) r.repo = body.queryParameters.find((/** @type {any} */ p) => p.name === 'legacy').parameterValue.value;
    return answer(200, { jobComplete: true, numDmlAffectedRows: String(unset.length) });
  };
  return { fetchImpl, rows, asked, updated: () => asked.flatMap((q) => BACKFILL.exec(q)?.[1] ?? []), inserts: () => asked.filter((q) => q.startsWith('insert ')) };
}

/** `fetchImpl` with each query that holds `text` answered 403; none without it. @param {typeof fetch} fetchImpl @param {string} [text] @returns {typeof fetch} */
export const denying = (fetchImpl, text) => async (input, init) => (text && QUERIES.test(String(input)) && String(init?.body).includes(text) ? refusal(403, 'Access Denied: the stand-in refuses this read') : fetchImpl(input, init));

/**
 * A child's stand-in, over `state` (`{ tables, rows?, refuse?, flaky?, unstamped?, denied? }`) kept in `dir`: the environment that makes it
 * the child's fetch, its gcloud token and the journal on, and readers of what the child asked and left.
 * @param {string} dir @param {Record<string, unknown>} state
 */
export function standIn(dir, state) {
  const [file, log, answers] = ['dataset.json', 'requests.log', 'answers'].map((n) => path.join(dir, n));
  fs.writeFileSync(file, JSON.stringify(state));
  fs.mkdirSync(answers, { recursive: true });
  fs.writeFileSync(path.join(answers, 'gcloud.out'), 'stand-in-token\n');
  /** @returns {any[]} */
  const requests = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    env: { NODE_OPTIONS: `--import=${import.meta.url}`, BQ_TABLES_FILE: file, BQ_TABLES_LOG: log, RT_STUB_ANSWERS: answers, RT_QUALITY_OFF: '0' },
    requests,
    made: () => requests().filter((q) => q.method === 'POST' && q.body?.view && q.status === 200).map((q) => q.table),
    tables: () => JSON.parse(fs.readFileSync(file, 'utf8')).tables,
    /** @returns {Record<string, any[]>} */
    rows: () => JSON.parse(fs.readFileSync(file, 'utf8')).rows ?? {},
  };
}

const file = process.env.BQ_TABLES_FILE;
if (file) {
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const fake = fakeTables(state.tables, { refuse: state.refuse, flaky: (state.flaky ??= {}), unstamped: state.unstamped });
  const rowed = state.rows ? withRows(fake, state.rows) : null;
  const log = (/** @type {unknown} */ line) => process.env.BQ_TABLES_LOG && fs.appendFileSync(process.env.BQ_TABLES_LOG, `${JSON.stringify(line)}\n`);
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (!String(input).startsWith(HOST)) return real(input, init);
    const before = fake.requests.length;
    const res = await denying((rowed ?? fake).fetchImpl, state.denied)(input, init);
    fs.writeFileSync(file, JSON.stringify(state));
    log(fake.requests.length > before ? fake.requests.at(-1) : { asked: rowed?.asked.at(-1), status: res.status });
    return res;
  };
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = /** @type {any} */ ((/** @type {() => void} */ fn, /** @type {number} */ ms = 0, /** @type {any[]} */ ...args) => {
    if (ms < 1000) return wait(fn, ms, ...args);
    log({ pause: ms });
    return wait(fn, 0, ...args);
  });
}
