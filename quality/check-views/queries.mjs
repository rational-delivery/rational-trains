// The release queue reads this registry for its file list alone (#1480): no builder, and not unchanged.mjs, which reads
// the schema folder as it loads, is imported before a dry run asks for it.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { config, timeZone } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { bounded } from '../../train/ops/core/refresh.mjs';
import { body, viewName } from './fixture.mjs';
import { ACTIVATION } from './provenance.mjs';

/** @type {typeof import('./unchanged.mjs')} */
let U;
const unchanged = async () => (U ??= await import('./unchanged.mjs'));

/** @typedef {import('../journal.mjs').Sql} Sql */
/** @typedef {{ file: string, name: string, sql: (views: Record<string, string>) => Promise<unknown> }} Query */

/** @param {string} file @param {string} name @param {(made: any, views: Record<string, string>) => unknown} [call] @returns {Query} */
const at = (file, name, call = (made) => made()) => ({ file, name, sql: async (views) => call((await import(pathToFileURL(path.join(systemRoot(), file)).href))[name], views) });

/** @param {Sql} sql */
const textOf = (sql) => (typeof sql === 'string' ? sql : sql.bigquery);

/** A dry run takes no parameters: each `@name` goes in as a quoted value, in a pair's both texts. @param {Sql} sql @param {Record<string, string>} params @returns {Sql} */
export const bind = (sql, params) => {
  const put = (/** @type {string} */ text) => text.replace(/@([A-Za-z_]\w*)/g, (whole, name) => (name in params ? `'${params[name]}'` : whole));
  return typeof sql === 'string' ? put(sql) : { ...sql, bigquery: put(sql.bigquery), sqlite: put(sql.sqlite) };
};

const ONE = [1];
const TRAIN = { train: 1 };

/** @type {readonly Query[]} */
export const QUERIES = Object.freeze([
  at('quality/coupling.mjs', 'pairsSql', (f) => [f(), f(TRAIN)]),
  at('quality/coupling.mjs', 'hotSql', (f) => [f(), f(TRAIN)]),
  at('quality/journal-statuses.mjs', 'statusesSql', (f) => f(ONE)),
  at('quality/history.mjs', 'nightlySql'),
  at('quality/history.mjs', 'lanesSql'),
  at('quality/history.mjs', 'lockedSql'),
  at('quality/project-fields.mjs', 'turnsSql', (f) => f(1)),
  at('quality/project-fields.mjs', 'authorSql', (f) => f(1)),
  at('quality/replay-selection.mjs', 'redRunsSql', (f) => [f(5), f(5, { scoped: false })]),
  at('quality/replay-selection.mjs', 'evidenceSql', (s) => bind(s, { paths: 'a.test.mjs', commits: 'c1' })),
  at('quality/railgun-report.mjs', 'carsSql', (f) => [f(), f(TRAIN)]),
  at('quality/railgun-report.mjs', 'carQualitySql'),
  at('quality/railgun-report.mjs', 'trainsSql', (f) => [f(), f(TRAIN)]),
  at('quality/suite-time.mjs', 'carsSql', (f) => f(0)),
  at('quality/suite-time.mjs', 'runsSql', (f) => f(0)),
  at('quality/suite-time.mjs', 'filesSql', (f) => f(0, ['r1'])),
  at('quality/railgun-check.mjs', 'railgunSql', (f, views) => ['v_railgun', 'v_railgun_trains', 'v_railgun_weeks', 'paths'].map((what) => f(views, what))),
  at('quality/car-summary.mjs', 'railgunSql', (f) => f('car_issue = 1')),
  at('quality/pr-size-check.mjs', 'prSizeSql', (f, views) => ['v_pr_size', 'paths'].map((what) => f(views.v_pr_size, what))),
  at('quality/journal-check.mjs', 'prRowsSql', (f) => f(ONE)),
  at('quality/journal-check.mjs', 'gateSql', (f) => f(ONE)),
  at('quality/journal-check.mjs', 'repoColumnSql'),
  at('quality/journal-check.mjs', 'repoRowsSql', (f) => f(['cars', 'review_runs'])),
  at('quality/journal-check.mjs', 'inboxNamesSql', (f) => bind(f(), { files: 'a.json' })),
  at('quality/journal-check.mjs', 'ledgerSql'),
  at('quality/journal-check.mjs', 'testParitySql'),
  at('quality/journal-check.mjs', 'reviewParitySql'),
  at('quality/views-owner.mjs', 'identitySql'),
  at('quality/journal.mjs', 'trainInputsSql', (f) => [f(ONE), f(ONE, { alsoManual: true })]),
  at('quality/journal.mjs', 'reviewRoundsSql', (f) => [...Object.values(f(ONE)), f().rounds]),
  at('quality/backfill/methodology-version.mjs', 'reviewsSql'),
  at('quality/backfill/methodology-version.mjs', 'findingsSql'),
  at('train/ingest.mjs', 'latestSql', (f) => f(ONE)),
  at('train/snapshot.mjs', 'statusSql', (f) => f(ONE)),
  at('train/status/health-view.mjs', 'journalSql', (f) => Object.values(f(timeZone())).map(([, sql]) => sql)),
  at('train/ride-rungs.mjs', 'rideSql', (f) => f(1)),
  at('train/ride-rungs.mjs', 'ridePrSql', (f) => f(1, ONE)),
  at('train/gate-row.mjs', 'previousSql', (f) => f(1)),
  at('train/queue-notes.mjs', 'bugFixSql', (f) => f(1)),
  at('train/watch/train-railgun.mjs', 'momentsSql', (f) => f(ONE)),
  at('cloud-reviewer/lib/report-evidence.mjs', 'evidenceSql', (f) => Object.values(f(1, 'a'.repeat(40)))),
  at('cloud-reviewer/lib/report-evidence.mjs', 'historySql', (f) => [...Object.values(f(1, ['a'.repeat(40), 'b'.repeat(40)])), ...Object.values(f(1, []))]),
]);

/** Each a reason none of its `…Sql` exports is a query to dry-run here. */
export const NOT_BIGQUERY = Object.freeze([
  { file: 'quality/check-views.mjs', why: "check-views' own checks: its full run (the close-out's 0c) runs each on BigQuery" },
  { file: 'quality/check-views/', why: "check-views' fixtures and --unchanged: its full run runs each on BigQuery" },
]);

const REPLAY_READ = "the replay of the test selection reads the cloud's full runs in BigQuery's SQL (ARRAY_AGG, UNNEST): no SQLite installation runs it";
const FIXTURE_READ = "check-views' fixture of the views it holds, in BigQuery's SQL: its full run runs it on BigQuery";

/** `{ "<file> <name>": why }`: the registered reads with no SQLite form, on purpose; each must still fail to prepare there (#2111). */
export const BIGQUERY_READS = Object.freeze({
  'quality/replay-selection.mjs redRunsSql': REPLAY_READ,
  'quality/replay-selection.mjs evidenceSql': REPLAY_READ,
  'quality/railgun-check.mjs railgunSql': FIXTURE_READ,
  'quality/pr-size-check.mjs prSizeSql': FIXTURE_READ,
});

/** A change to the checker or its registry changes what is checked: everything is. */
const CHECKER_FILES = Object.freeze(['quality/check-views.mjs', 'quality/check-views/queries.mjs']);
/** What writes the views' addresses, a host's own rules among it: no view's file changes with it (#2924). */
const URL_RULES = /^(?:quality\/host-url-projections|lib\/code-host\/(?:remotes|\w+\/web))\.mjs$/;
const checksAll = (/** @type {string} */ file) => CHECKER_FILES.includes(file) || URL_RULES.test(file);
const VIEW_FILE = /^quality\/views\/([A-Za-z0-9_]+)\.sql$/;

/** @param {string} file system-relative */
export const checked = (file) => VIEW_FILE.test(file) || checksAll(file) || QUERIES.some((q) => q.file === file);

/** Null is everything. @param {readonly string[]} files system-relative @returns {{ views: Set<string>, queries: Query[] } | null} */
export function selectFor(files) {
  if (files.some(checksAll)) return null;
  return { views: new Set(files.map((f) => VIEW_FILE.exec(f)?.[1]).filter((v) => v !== undefined)), queries: QUERIES.filter((q) => files.includes(q.file)) };
}

/** BigQuery's own answer about the SQL; no answer (no token, no network, a refused account, a quota) is never one. @param {string} message */
const heard = (message) => /"code": (400|404)\b/.test(message);

/** @param {string} message */
const said = (message) => /"message": "((?:[^"\\]|\\.)*)"/.exec(message)?.[1] ?? message;

// Only a table with a schema file waits: a view reading a table nobody defines (a typo) still fails.
export function pendingTable(message, tables, { project = config().project, dataset = config().dataset } = {}) {
  // Found as text: the names are the config's, never a pattern.
  const head = `Not found: Table ${project}:${dataset}.`;
  const text = String(message ?? '');
  const found = text.indexOf(head);
  const name = found < 0 ? null : (/^[A-Za-z0-9_]+/.exec(text.slice(found + head.length))?.[0] ?? null);
  return name && tables.includes(name) ? name : null;
}

/**
 * @param {string} message
 * @param {readonly string[]} names  the journal's tables and the views whose files read repo
 * @param {ReadonlySet<string>} haveRepo  the tables and views that have the column
 */
export const repoPending = (message, names, haveRepo) => /\brepo\b/.test(String(message ?? '')) && names.some((n) => !haveRepo.has(n));

/**
 * @typedef {{ sql: Record<string, string>, tables: readonly string[], haveRepo: ReadonlySet<string>, have: Map<string, Set<string>>, keyed: readonly string[], changed?: ReadonlySet<string> | null,
 *   plan: (sql: Sql) => Promise<void>, say: (ok: boolean | null, line: string) => void, hold: (line: string) => void, note: (line: string) => void }} Ctx
 */

/** @param {string} name @param {Record<string, string>} sql @param {Ctx} ctx */
function chained(name, sql, ctx) {
  const side = U.asFiles(name, sql, ctx);
  return `WITH ${[...side.ctes, `fresh AS (\n${side.select}\n)`].join(',\n')}\nSELECT * FROM fresh`;
}

/** Why a failed plan is no failure of the SQL, or null. @param {string} message @param {Ctx} ctx */
function waitOf(message, ctx) {
  const table = pendingTable(message, ctx.tables);
  if (table) return `its table ${table} is not created yet (${ACTIVATION} makes it)`;
  const column = U.pendingIn(message, ctx.have, ctx.sql);
  if (column) return `${column} is not on every table and view yet (${ACTIVATION} brings it)`;
  return repoPending(message, ctx.keyed, ctx.haveRepo) ? `the repo column is not on every journal table and view yet (${ACTIVATION} brings it)` : null;
}

/** @param {string} label @param {unknown} error @param {Ctx} ctx */
function missed(label, error, ctx) {
  const message = String(/** @type {any} */ (error)?.message ?? error);
  const wait = heard(message) ? waitOf(message, ctx) : null;
  if (!heard(message)) ctx.hold(`${label}: BigQuery gave no answer about the SQL: ${message.slice(0, 200)}`);
  else if (wait) ctx.note(`WAIT  ${label}: ${wait}: not checked`);
  else ctx.say(false, `${label}: ${said(message)}`);
  return false;
}

/** Why BigQuery's answer may be the deployed chain's, not the view file's, or null: the files' chain then decides (#1554). @param {string} name @param {string} message @param {Ctx} ctx */
function chainWhy(name, message, ctx) {
  const unmade = pendingTable(message, Object.keys(ctx.sql));
  if (unmade && unmade !== name) return `${unmade} is not made yet: ${ACTIVATION} makes it`;
  const column = U.pendingIn(message, ctx.have, ctx.sql);
  if (column) return `${column} is not on every table and view yet: ${ACTIVATION} brings it`;
  const files = U.readsOf(ctx.sql[name]).filter((v) => v !== name && v in ctx.sql);
  return files.length ? `it reads the files of ${files.join(', ')}` : null;
}

/** A view's dry run passes only for a file that creates the view it is named for. @param {string} name @param {string} line @param {Ctx} ctx */
function sayPlanned(name, line, ctx) {
  const made = viewName(ctx.sql[name]);
  ctx.say(made === name, `${line}${made === name ? '' : ` (the file creates ${made})`}`);
}

/** @param {string} name @param {string} message @param {Ctx} ctx */
async function viewMissed(name, message, ctx) {
  const why = heard(message) ? chainWhy(name, message, ctx) : null;
  if (!why) return missed(name, message, ctx);
  await ctx.plan(chained(name, ctx.sql, ctx)).then(() => sayPlanned(name, `${name}: dry run over the files' chain (${why})`, ctx), (e) => missed(name, e, ctx));
}

/** @param {ReadonlySet<string> | null | undefined} changed @param {Record<string, string>} sql */
const ownOf = (changed, sql) => (changed ? Object.fromEntries(Object.entries(sql).filter(([n]) => changed.has(n))) : null);

/** Items planned side by side: one after another, a slow BigQuery day outlives the queue's call limit (#2333). */
export const AT_ONCE = 6;

/**
 * `run` over each item, at most AT_ONCE at once, its lines said in the items' order; the first throw, once all are said.
 * @template I, R @param {readonly I[]} items @param {Ctx} ctx @param {(item: I, ctx: Ctx) => Promise<R>} run @returns {Promise<R[]>}
 */
async function inOrder(items, ctx, run) {
  const slot = bounded(AT_ONCE);
  /** @type {(() => void)[][]} */
  const lines = items.map(() => []);
  /** @param {number} i @returns {Ctx} */
  const buffered = (i) => ({
    ...ctx,
    say: (ok, line) => void lines[i].push(() => ctx.say(ok, line)),
    hold: (line) => void lines[i].push(() => ctx.hold(line)),
    note: (line) => void lines[i].push(() => ctx.note(line)),
  });
  const ends = await Promise.allSettled(items.map((item, i) => slot(() => run(item, buffered(i)))));
  for (const print of lines.flat()) print();
  return ends.map((end) => {
    if (end.status === 'rejected') throw end.reason;
    return end.value;
  });
}

/** @param {string} name @param {Record<string, string> | null} own @param {Ctx} ctx */
async function planView(name, own, ctx) {
  if (!(name in ctx.sql)) return ctx.note(`NOTE  ${name}: its file is gone: nothing to plan`);
  try {
    await ctx.plan(own ? chained(name, own, ctx) : body(ctx.sql[name]));
    sayPlanned(name, `${name}: dry run${own ? ' over its changed files' : ''}`, ctx);
  } catch (error) {
    await viewMissed(name, String(error?.message ?? error), ctx);
  }
}

/**
 * Each view planned on BigQuery; with `changed`, over the chain of the changed view files it reads (#1480).
 * @param {readonly string[]} names @param {ReadonlySet<string> | null} changed @param {Ctx} ctx
 */
export async function dryRunViews(names, changed, ctx) {
  await unchanged();
  const own = ownOf(changed, ctx.sql);
  await inOrder(names, ctx, (name, to) => planView(name, own, to));
}

const QUERY = '(query)';

/** @param {unknown} out @returns {Sql[]} */
const textsOf = (out) => (out == null ? [] : typeof out === 'string' || (typeof out === 'object' && 'bigquery' in out) ? [/** @type {Sql} */ (out)] : Object.values(out).flatMap(textsOf));

/**
 * Over the changed view files it reads, else as built; when that fails and it reads a view file, over the files' chain, which decides.
 * @param {string} label @param {Sql} sql @param {Ctx} ctx
 */
async function planQuery(label, sql, ctx) {
  const own = ownOf(ctx.changed, ctx.sql);
  const overOwn = Boolean(own) && U.readsOf(textOf(sql)).some((v) => v in own);
  try {
    await ctx.plan(overOwn ? chained(QUERY, { ...own, [QUERY]: textOf(sql) }, ctx) : sql);
    ctx.say(true, `${label}: dry run${overOwn ? ' over the changed view files it reads' : ''}`);
    return true;
  } catch (error) {
    const views = U.readsOf(textOf(sql)).filter((v) => v in ctx.sql);
    if (!heard(String(error?.message ?? error)) || !views.length) return missed(label, error, ctx);
  }
  try {
    await ctx.plan(chained(QUERY, { ...ctx.sql, [QUERY]: textOf(sql) }, ctx));
    ctx.say(true, `${label}: dry run over the files of the views it reads`);
    return true;
  } catch (error) {
    return missed(label, error, ctx);
  }
}

/** @param {Query} query @param {Ctx} ctx */
async function planEntry(query, ctx) {
  const label = `${query.file} ${query.name}`;
  let texts = [];
  try {
    texts = textsOf(await query.sql(ctx.sql));
  } catch (error) {
    ctx.say(false, `${label}: its builder threw: ${String(error?.message ?? error).split('\n')[0]}`);
    return false;
  }
  if (!texts.length) ctx.say(false, `${label}: built no SQL`);
  let all = texts.length > 0;
  for (const [i, sql] of texts.entries()) all = (await planQuery(texts.length > 1 ? `${label} [${i + 1}/${texts.length}]` : label, sql, ctx)) && all;
  return all;
}

/** @param {readonly Query[]} queries @param {Ctx} ctx @returns {Promise<{ planned: number, total: number }>} */
export async function dryRunQueries(queries, ctx) {
  await unchanged();
  const planned = await inOrder(queries, ctx, planEntry);
  return { planned: planned.filter(Boolean).length, total: queries.length };
}

/** The views, then the registered queries, of `only` (selectFor's), or of everything. @param {ReturnType<typeof selectFor>} only @param {Ctx} ctx */
export async function dryRunAll(only, ctx) {
  await dryRunViews(only ? [...only.views] : Object.keys(ctx.sql), only?.views ?? null, ctx);
  return dryRunQueries(only ? only.queries : QUERIES, { ...ctx, changed: only?.views ?? null });
}

/** @typedef {{ file: string, name: string, ok: boolean | null, why: string | null }} Prepared ok null: BigQuery's only, `why` its reason */

/**
 * Each registered read's SQLite form handed to `prepare` (#2111); quality/sqlite-reads.mjs hands it a ':memory:' journal's.
 * @param {(sql: Sql) => void} prepare @param {{ queries?: readonly Query[], only?: Readonly<Record<string, string>> }} [o]
 * @returns {Promise<Prepared[]>}
 */
export async function eachRead(prepare, { queries = QUERIES, only = BIGQUERY_READS } = {}) {
  /** @type {Prepared[]} */
  const out = [];
  for (const q of queries) {
    const skip = only[`${q.file} ${q.name}`];
    if (skip) {
      out.push({ file: q.file, name: q.name, ok: null, why: skip });
      continue;
    }
    let why = null;
    try {
      for (const sql of textsOf(await q.sql({}))) prepare(sql);
    } catch (error) {
      why = String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 300);
    }
    out.push({ file: q.file, name: q.name, ok: why == null, why });
  }
  return out;
}

/**
 * What BigQuery must answer before any check; no answer holds the run (exit 2), never fails or passes it.
 * @template T @param {() => Promise<T>} ask @param {{ log?: (line: string) => void, exit?: (code: number) => never }} [o] @returns {Promise<T>}
 */
export async function askFirst(ask, { log = console.log, exit = process.exit } = {}) {
  try {
    return await ask();
  } catch (error) {
    log(`HOLD  BigQuery could not be asked (${String(error?.message ?? error).split('\n')[0].slice(0, 200)}): nothing was checked\n\n1 check(s) could not ask BigQuery`);
    return exit(2);
  }
}
