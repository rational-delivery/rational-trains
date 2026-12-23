#!/usr/bin/env node
// @ts-check
// node train/status/mcp-server.mjs [--product <dir>] [--deployment <name>] [--http]   the status source over MCP, read-only (#834) but for say_to_conductor, the owner's message with a person's confirmation (#1941)
// Only node: builtins at the top: the product and its deployment are settled before any setting or journal module loads.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MODERN = Object.freeze(['2026-07-28']);
export const LEGACY = Object.freeze(['2025-11-25', '2025-06-18']);
export const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
export const SERVER_KEY = 'io.modelcontextprotocol/serverInfo';
export const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities';
export const UNSUPPORTED_VERSION = -32022;
const SELF = fileURLToPath(import.meta.url);
const SYSTEM = path.resolve(path.dirname(SELF), '..', '..');
const COPY = path.join('train', 'status', 'mcp-server.mjs');
const SERVER = Object.freeze({ name: 'rational-trains-status', version: (() => { try { return fs.readFileSync(path.join(SYSTEM, 'VERSION'), 'utf8').trim(); } catch { return 'unknown'; } })() });
const NO_CACHE = Object.freeze({ ttlMs: 0, cacheScope: 'private' });
/** The metadata lib/instructions.mjs --tokens reads with TOOLS, the server unstarted: #2159 */
export const INSTRUCTIONS = "Answers status questions about this product's trains ('what is train N doing?', a car, what waits, the manual tail, costs): call these tools rather than reading the issue tracker. One tool writes: say_to_conductor puts the owner's message to a running train's conductor into the inbox, as train/say.mjs does, and only once the person has confirmed it in the client's form; a code or a yes from the model is no confirmation. Every other tool is read-only: the snapshot (snapshot.json), named journal queries, and the to-do list where RT_TODO_LIST names it. Every answer names the snapshot's age, its writer (`snapshot.writer`: its role and release, `older` when a release older than this server's wrote it) and its sources, and a journal answer how old its copy is (`journal.synced_at`, `stale` past 15 minutes); refreshing the snapshot is `train/snapshot.mjs --now`, which this server never runs.";

/** @typedef {Record<string, any>} Row */
/** @typedef {{ name: string, description: string, inputSchema: Row, annotations: Row }} Tool */
/**
 * How a client can ask its person, per request: its revision and capabilities, a legacy session's elicit, or a 2026-07-28
 * retry's inputResponses and requestState.
 * @typedef {{ modern?: boolean, version?: string | null, capabilities?: Row, elicit?: (params: Row, ms: number) => Promise<Row>, inputResponses?: Row, requestState?: unknown }} Asking
 */
/** @typedef {{ list: readonly Tool[], call: (name: string, args: Row, asking?: Asking) => Promise<Row> }} Tools */

const TEXT_COLUMNS = new Set(['commit', 'head', 'version', 'run_id', 'branch', 'rule']);
const MOST_TRAINS = 50;
const MOST_NOTICES = 100;
/** Under health-told's 60 s read (#1487). */
const JOURNAL_MS = 40_000;
const TOKEN_MS = 60_000;
const NOTICE_COLUMNS = Object.freeze(['notification_id', 'recorded_at', 'source', 'kind', 'severity', 'train_issue', 'car_issue', 'text', 'link', 'finding_id', 'pushed', 'push_error']);
const number = (/** @type {string} */ what) => ({ type: 'integer', minimum: 1, description: what });
const LIGHT = Object.freeze({ light: { type: 'boolean', description: "the train pane's answer (#2010): only what the pane draws, so it fits the plugin's call" } });
/** @param {string} name @param {string} description @param {Record<string, Row>} [properties] @param {string[]} [required] @returns {Tool} */
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } });

export const TOOLS = Object.freeze([
  tool('status', "The whole status: every train the snapshot names, its cars, what waits for a person, the costs, the snapshot's sources.", { ...LIGHT, train: number("with light, the train the pane shows: only its cars are carried, every other train's head alone (else every running train's cars)") }),
  tool('train', 'One train: its state, lanes, critical path, cars, manual tail, close-out and newest gate, with its waiting items and costs.', { train: number("the train's issue") }, ['train']),
  tool('car', 'One car, in each train the snapshot shows it in: its state, PR, review rounds, tests, size, hand-back and cost.', { car: number("the car's issue"), train: number('only in this train') }, ['car']),
  tool('waiting', 'What waits for a person: a go box unticked, an open manual step, a refused command, a gate WAIT, a conductor at a question, a release held until the owner gives a fresh go.', { train: number('only this train') }),
  tool('manual_tail', "Each finished train's manual tail: its open, done and unread steps.", { train: number('only this train') }),
  tool('cost_per_car', "A train's cars with their cost from the journal (any train, not only the snapshot's): an unknown part is null, never 0.", { train: number("the train's issue") }, ['train']),
  tool('review_yield', 'Per train, reviewer and model from the journal: reviews, verified real and false findings, precision, cost, cost per real finding; verdicts_unknown, cost_unknown and cost_failed count the reviews those sums leave out. With no train, every row of the newest `last` trains (10 by default) of trains_latest and v_trains together, a subject that is no train left out; `window` names those trains and how many older ones it left out.', { train: number('only this train'), last: { ...number(`with no train, how many newest trains, at most ${MOST_TRAINS} (a count: railgun's trains is a list)`), maximum: MOST_TRAINS } }),
  tool('size_effect', "What a car's size does to reading, findings, cost, time and escapes, per size bin, from the journal (v_car_size_effect)."),
  tool('railgun', "The delivery speed from the journal: per train, code and test lines an hour from its first GO to its last merge (v_railgun_trains), its cars' own figures by train_issue (v_railgun), and main's lines per week (v_railgun_weeks); an unknown part is null, never 0.", { train: number('only this train, with its cars'), trains: { type: 'array', items: number('a train'), minItems: 1, maxItems: MOST_TRAINS, uniqueItems: true, description: 'only these trains, with their cars, in one read (not with train)' }, weeks: number('the newest weeks of main (8 when no train is named)') }),
  tool('ride_check', "A train's ride read back rung by rung, as ride-check.mjs prints it: states, cars, tests and reviews from the journal; sub-issues, close-out, retrospective, release and telemetry from the snapshot. A fact not read is ❔ with its reason, never a guess.", { train: number("the train's issue") }, ['train']),
  tool('car_events', "One car's stages in order, with their times: its gate decisions (gate_runs_latest), its GO and ready even before a PR, its PRs' ride (car_events_latest), and the minutes in each stage (v_car_stages).", { car: number("the car's issue"), train: number('only in this train') }, ['car']),
  tool('board', "Train Guard as data, never read from the board: every train of this deployment (or one) with its label and its cars under the board's own field names (Car #, Status, Rounds, Test runs, Passed (%), Findings, Cost, To Pay, API price, Human equivalent, Dev Time, Release Time…), from the journal and the snapshot's live state; an unknown value is null with its reason in `why`.", { train: number('only this train'), ...LIGHT }),
  tool('depot', "The depot inspection's list (the train-depot skill's), read-only: every arrived train and each closed one whose manual tail is owed or unread, oldest version first, each with its whole manual tail (a journal step's declared blocks beside it), its close-out and what holds it open, and what it holds of the next train; then the trains on the way, the dispatch holds and the migration ledger as the station read them; `tracker` is the station's last read of the tracker (read_at, age_s), which the tail is as old as. It never closes a close-out.", { train: number('only this train') }),
  tool('train_figures', "One train's figures in one answer, each part as its own tool gives it, or `{ why }` when that part fails: board, ride_check, cost_per_car, review_yield, railgun, and car_facts (per car the measured size from v_pr_size, the developer's executor, model and effort as set (cars_latest) and as got, from its transcript or its driver's turns (effort_from; the turns themselves from turn_usage_latest, a turn before any PR among them), and per reviewer its review_runs_facts; the reviews of no car, the close-out's among them, by their scope).", { train: number("the train's issue"), ...LIGHT }, ['train']),
  tool('scorecard', "Per train its quality scorecard from the journal (v_train_scorecard): coverage, type checks, static findings, security, delivery, review precision and production reliability, each figure with its `<figure>_worse` mark against the last train that has it; null is not measured, never 0. The newest 20 trains when none is named.", { train: number('only this train') }),
  tool('findings', "A train's review findings from the journal (findings_latest), its cars' through their PRs (cars_latest) and its close-out's: reviewer, round, kind, severity, verdict, place, title, overlap_ids and finding_key (one defect across reviewers, heads and rounds, #1584; null before the journal has the column).", { train: number("the train's issue") }, ['train']),
  tool('compute_costs', 'Test compute from the journal (v_compute_costs), per train and per car PR: runs, failed and unpriced runs, build seconds and cost, split into test, coverage and release-queue runs; an unknown cost is null, never 0. The newest 60 rows when no train is named.', { train: number('only this train'), grain: { type: 'string', enum: ['train', 'car'], description: 'only this grain' } }),
  tool('tests_trend', "The suite's health by day from the journal (v_tests_trend): full, committed, non-coverage runs, passed, pass rate, the median Vitest and wall seconds, tests, lint, cost_usd (the priced runs' part) and unpriced_runs; the newest day first.", { days: number('the newest days (30 when none is named)') }),
  tool('coverage', 'Coverage by coverage build from the journal (v_coverage_trend): lines, statements, branches and functions per cent of one directory, the whole app as `(all)`; the newest build first. `history`: this repository\'s full coverage builds, the first one\'s start and how many recorded a figure, whatever `runs` says; null when it could not be read.', { dir: { type: 'string', description: 'the directory (`(all)` when none is named)' }, runs: number('the newest builds (30 when none is named)') }),
  tool('flaky_files', 'Flaky test files from the journal (v_flaky_files): a file identity that failed and passed on one commit, the most flaky commits first.', { top: number('the most flaky (50 when none is named)') }),
  tool('slowest_files', 'The slowest test files of the last 14 days from the journal (v_slowest_files): runs, median, p90 and worst seconds; the slowest median first.', { top: number('the slowest (30 when none is named)') }),
  tool('static_analysers', "The static analysers' newest run on a branch from the journal (static_findings_latest): per tool its own row (mode, status, reason, version, seconds), its rules' counts against the baseline, and its metrics.", { branch: { type: 'string', description: 'the branch (main when none is named)' } }),
  tool('telemetry', "This machine's telemetry, from the snapshot: consent, envelopes waiting, the recorded export and send, the receiver's receipts and each merged car's answer. Never a salt or a token."),
  tool('health', "What is broken now on this machine: `findings` (id, signal, severity red, amber or info, what, since, link, source), red first, then amber, then info, each the oldest first; and `checked`, each signal with ok true, false, or null and its reason when its source could not be read, never a pass; `applies` false on a cloud check a local journal (RT_GCP_PROJECT=none) never feeds, or a class no tool here was due to read, not this deployment's rather than not read. The signals: the deployment's health check (health.json), the dispatcher behind main's version, a conductor silent by the watchdog's rule, ticks losing the activation lock, the dispatcher paused, the journal unreadable, the journal's pull failing three times in a row, or a copy no pull advances (amber); from the journal, a reviewer failing on most of its last cars, a jump in cloud test cost, the nightly coverage build red or missing, a vulnerability over its baseline in the newest nightly, a usage window under its reserve, no journal row while a train runs, a probe target down, a ride check ❌ of an arrived train (red), or its rungs still waiting (info). `journal` says how old the copy read is: the journal's signals read from a stale copy are ok null, never a finding.", { train: number("only this train's conductor") }),
  tool('todo', "The deployment's to-do list, where RT_TODO_LIST names it, read now by train/todo-list.mjs's own reader (a branch's file in git, fetched; or a Discussion of the tracker): its sections and items, each with its rev, the archive's apart, and its text. `state` is listed, empty, missing (the place holds no list yet), malformed (text but no list), unavailable (not read, `why` says why) or none (no list set): an unread list never reads as an empty one."),
  tool('notifications', "The notices the system gave the owner, from the journal (notifications_latest, each notice's newest row): source, kind, severity (action, warn or info), train, car, text, link, and pushed (true delivered, false not, null no push channel) with push_error; the newest first, 100 at most.", { train: number('only this train'), since: { type: 'string', description: 'only those recorded at or after this moment, ISO 8601 (2026-11-18 or 2026-11-18T09:00:00Z)' } }),
  {
    ...tool(
      'say_to_conductor',
      "The one tool that writes: the owner's message to a running train's conductor, put into the inbox as train/say.mjs puts it. First call it without a code: it sends nothing and returns the preview (train, text, sender) and a one-time code that binds that preview for 10 minutes. Then call it again with the same train, text and the code: the client asks the person in a form, and only their yes sends it, once. A client that cannot show a form sends nothing; say.mjs and the Factory Center's Send are the other ways.",
      { train: number("the running train's issue"), text: { type: 'string', description: "the owner's message, up to 2000 characters" }, code: { type: 'string', description: "the first call's code; leave it out for a preview" } },
      ['train', 'text'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
]);
const SAY_MS = 10 * 60_000;
const CODE = /^[0-9a-f]{12}$/;

/** @param {string} file */
const real = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

/** @param {string | null} list */
function callOf(list) {
  if (list === null) return null;
  const names = list.split(',');
  const unknown = names.find((name) => !TOOLS.some((t) => t.name === name));
  if (unknown !== undefined) throw new Error(`--call: no tool named ${JSON.stringify(unknown)}: ${TOOLS.map((t) => t.name).join(', ')}`);
  return names;
}

/** @param {{ argv?: string[], env?: NodeJS.ProcessEnv, cwd?: string }} [o] */
async function launchOf({ argv = process.argv.slice(2), env = process.env, cwd = process.cwd() } = {}) {
  /** @type {Record<string, string | null>} */
  const flags = { '--product': null, '--deployment': null, '--call': null };
  let http = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--http') http = true;
    else if (Object.hasOwn(flags, argv[i]) && argv[i + 1] && !argv[i + 1].startsWith('--')) flags[argv[i]] = argv[(i += 1)];
    else throw new Error(`usage: node train/status/mcp-server.mjs [--product <dir>] [--deployment <name>] [--call <tool>[,<tool>…]] [--http]; not ${JSON.stringify(argv[i])}`);
  }
  const call = callOf(flags['--call']);
  const start = path.resolve(cwd, flags['--product'] || env.RT_PRODUCT_ROOT?.trim() || '.');
  let root = start;
  while (!fs.existsSync(path.join(root, '.git')) && path.dirname(root) !== root) root = path.dirname(root);
  if (!fs.existsSync(path.join(root, '.git'))) root = start;
  return { root: real(root), deployment: flags['--deployment'], ...(await copyIn(real(root))), http, call };
}

/** @param {string} root */
const copyOf = (root) => [path.join(root, 'rational-trains', COPY), path.join(root, COPY)].find((f) => fs.existsSync(f)) ?? null;

/**
 * #2103: the root's own copy, else its primary checkout's for a linked worktree; `from` is the checkout it serves. This
 * server's settings module loads lazily, only here: loading it settles the product root.
 * @param {string} root @returns {Promise<{ copy: string | null, from: string, primary: string | null }>}
 */
async function copyIn(root) {
  const own = copyOf(root);
  if (own) return { copy: own, from: root, primary: null };
  const found = await import(pathToFileURL(path.join(SYSTEM, 'lib', 'settings.mjs')).href).then((s) => s.primaryCheckout?.(root) ?? null, () => null);
  const primary = found && real(found) !== root ? real(found) : null;
  const theirs = primary ? copyOf(primary) : null;
  return { copy: theirs, from: theirs && primary ? primary : root, primary };
}

/** @param {string} root @param {string | null} primary */
const noCopy = (root, primary) => (primary ? `neither ${root} nor its primary checkout ${primary} holds a copy of Rational Trains (rational-trains/${COPY}): /rational-trains:rt-setup lays it; from a checkout that has one, \`node rational-trains/train/say.mjs --train <N> "<text>"\` sends a message` : `${root} holds no copy of Rational Trains yet (rational-trains/${COPY}): /rational-trains:rt-setup lays it, and this server reads it at the next call, no restart needed`);

/** @param {string} from @param {string} root */
const servedLine = (from, root) => `${from} (this worktree, ${root}, holds no copy)`;

/** Every answer names the checkout it was served from, once (#2103); `behind` its code behind its copy (#2212). @param {Row} answer @param {string | null} line */
const naming = (answer, line, key = 'served_from') => (line && answer && typeof answer === 'object' && !Array.isArray(answer) && answer.resultType !== 'input_required' ? { ...answer, [key]: line } : answer);

/** The handing server's word, else this launch's own. @param {{ root: string, from: string }} launch @param {string | null | undefined} given */
const servedOf = (launch, given) => given ?? (launch.from === launch.root ? null : servedLine(launch.from, launch.root));

/** @param {Tools} tools @param {string | null} line @returns {Tools} */
const named = (tools, line) => (line ? { get list() { return tools.list; }, call: async (name, args, asking) => naming(await tools.call(name, args, asking), line) } : tools);

/** @param {unknown} v */
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
/** BigQuery's REST answer gives every value as a string: a number's comes back a number, a text column's stays text (#1375). @param {Row} row */
export const typed = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' && !TEXT_COLUMNS.has(k) && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v) ? Number(v) : v]));
const COSTS = ['api_price_usd', 'review_cost_usd', 'test_cost_usd', 'session_cost_usd', 'human_hours'];
/** Unknown when there is no row, or any row lacks it, never 0. @param {Row[]} rows @param {string} k */
const total = (rows, k) => (rows.length && rows.every((r) => num(r[k]) != null) ? Math.round(rows.reduce((s, r) => s + Number(r[k]), 0) * 1000) / 1000 : null);

/** @param {Row[]} rows */
function costsOf(rows) {
  /** @type {Map<number, Row[]>} */
  const byCar = new Map();
  for (const r of rows) {
    const key = num(r.car_issue) ?? -Number(r.pr);
    byCar.set(key, [...(byCar.get(key) ?? []), r]);
  }
  /** @type {Row[]} */
  const cars = [...byCar.values()].map((prs) => ({ car: num(prs[0].car_issue), prs: prs.map((p) => num(p.pr)), states: prs.map((p) => p.state ?? null), ...Object.fromEntries(COSTS.map((k) => [k, total(prs, k)])) }));
  const priced = cars.filter((c) => c.api_price_usd != null);
  return { cars, train: { ...Object.fromEntries(COSTS.map((k) => [k, total(priced, k)])), unpriced: cars.filter((c) => c.api_price_usd == null).map((c) => c.car) } };
}

class Refusal extends Error {}

/** @param {Row} args @param {string} name @param {boolean} [needed] */
const issueOf = (args, name, needed = false) => {
  const v = args?.[name];
  if (v == null && !needed) return null;
  if (!Number.isInteger(v) || v < 1) throw new Refusal(`${name} is an issue number (a whole number from 1), not ${JSON.stringify(v ?? null)}`);
  return /** @type {number} */ (v);
};

/** @param {Row} args @param {string} name @param {number} most */
const countOf = (args, name, most) => {
  const v = args?.[name];
  if (v == null) return null;
  if (!Number.isInteger(v) || v < 1 || v > most) throw new Refusal(`${name} is a whole number from 1 to ${most}, not ${JSON.stringify(v)}`);
  return /** @type {number} */ (v);
};

/** @param {Row} args @param {string} name @param {RegExp} shape */
const plainOf = (args, name, shape) => {
  const v = args?.[name];
  if (v == null) return null;
  if (typeof v !== 'string' || !shape.test(v)) throw new Refusal(`${name} is a plain name (letters, digits and . / ( ) @ + - _), not ${JSON.stringify(v)}`);
  return v;
};

/** @param {Row} args @param {string} name */
const issuesOf = (args, name) => {
  const v = args?.[name];
  if (v == null) return null;
  if (!Array.isArray(v) || !v.length || v.length > MOST_TRAINS || new Set(v).size < v.length || !v.every((x) => Number.isInteger(x) && x >= 1)) throw new Refusal(`${name} is a list of 1 to ${MOST_TRAINS} different issue numbers, not ${JSON.stringify(v)}`);
  return /** @type {number[]} */ (v);
};

/** @param {Row} args @param {string} name @returns {string | null} */
const momentOf = (args, name) => {
  const v = args?.[name];
  if (v == null) return null;
  const ms = typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v) ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms)) throw new Refusal(`${name} is a moment in ISO 8601 (2026-11-18 or 2026-11-18T09:00:00Z), not ${JSON.stringify(v)}`);
  return new Date(ms).toISOString();
};

/** Plain SQL either store reads alike (#1267). @param {string} column @param {number[]} ns */
const anyOf = (column, ns) => `(${ns.map((n) => `${column} = ${n}`).join(' OR ')})`;

const MOMENTS = ['ts', 'recorded_at', 'opened_at', 'merged_at', 'go_at', 'pr_opened_at', 'ready_at', 'first_go_at', 'last_merged_at'];

/** One car's timeline: its gate decisions and its events by their moments, oldest first. @param {Row[]} events @param {Row[]} gates */
const timelineOf = (events, gates) =>
  [
    ...gates.map((g) => ({ at: g.recorded_at, from: 'gate_runs_latest', stage: 'gate', train: g.train_issue ?? null, verdict: g.verdict, reason: g.reason ?? null, waited_s: g.waited_s ?? null, source: g.source ?? null })),
    ...events.map((e) => ({ at: e.ts, from: 'car_events_latest', stage: e.stage, pr: e.pr ?? null, reviewer: e.reviewer ?? null, head: e.head ?? null, detail: e.detail ?? null })),
  ].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));

/** An empty elicitation capability is form mode (2025-11-25). @param {Row | undefined} capabilities */
const canAskForm = (capabilities) => {
  const e = capabilities?.elicitation;
  return e !== null && typeof e === 'object' && (Object.keys(e).length === 0 || (e.form !== null && typeof e.form === 'object'));
};

/** The form the person answers; 2025-06-18 has no mode. @param {{ train: number, text: string, from: Row }} held @param {string | null | undefined} version */
const formOf = ({ train, text, from }, version) => ({
  ...(version === '2025-06-18' ? {} : { mode: 'form' }),
  message: `Send this message to train #${train}'s conductor, from ${from.id}${from.login ? ` (${from.login})` : ''}?\n\n${text}`,
  requestedSchema: { type: 'object', properties: { send: { type: 'boolean', title: 'Send it', description: 'Ticked and accepted, the message goes to the inbox now; anything else sends nothing.' } }, required: ['send'] },
});

/** @template T @param {() => Promise<T>} read @param {number} ms @param {() => T} late */
async function inTime(read, ms, late) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  // The timer first: a token read that blocks the loop counts against the same budget.
  const out = new Promise((done) => {
    timer = setTimeout(() => done(late()), ms);
  });
  try {
    return /** @type {T} */ (await Promise.race([read(), out]));
  } finally {
    clearTimeout(timer);
  }
}

/** @template T @param {() => T} read @returns {{ token?: T, error?: unknown }} */
const attempt = (read) => {
  try {
    return { token: read() };
  } catch (error) {
    return { error };
  }
};

/** @typedef {typeof import('../../quality/journal.mjs')} Journal */
/** @typedef {typeof import('../../quality/bounded-read.mjs').boundedRead} BoundedRead */

/**
 * Nothing written; the tracker read only by `todo`, for a list in a Discussion. In a test, `ask` and `journalMs` stand in
 * for the journal and its budget; `journal` for some of its exports, `read` for boundedRead and `deadlineMs` for HEAVY_DEADLINE_MS.
 * @param {{ now?: () => Date, ask?: (view: string, sql: any) => Promise<{ journal: Row, rows: Row[] }>, journalMs?: number, journal?: Partial<Journal>, read?: BoundedRead, deadlineMs?: number }} [o] @returns {Promise<Tools>}
 */
export async function statusTools({ now = () => new Date(), ask: given = undefined, journalMs = JOURNAL_MS, journal: seams = {}, read = undefined, deadlineMs = undefined } = {}) {
  const [{ stateDir }, { systemPrefix }, own, { bqIso }, { writerOf }, bounded] = await Promise.all([import('../../lib/files.mjs'), import('../../lib/system-root.mjs'), import('../../quality/journal.mjs'), import('../../lib/time.mjs'), import('./writer.mjs'), import('../../quality/bounded-read.mjs')]);
  /** @type {Journal} */
  const journal = { ...own, ...seams };
  const { ofRepo } = journal;
  /** @param {Row} row */
  const moments = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, MOMENTS.includes(k) ? bqIso(v) : v]));
  const dir = stateDir();
  const file = path.join(dir, 'snapshot.json');
  const refresh = `node ${(() => { try { return systemPrefix(); } catch { return ''; } })()}train/snapshot.mjs --now`;
  const T = (/** @type {string} */ table) => `\`{{project}}.{{dataset}}.${table}\``;

  const ageOf = (/** @type {unknown} */ iso) => ((at) => (Number.isNaN(at) ? null : Math.max(0, Math.round((now().getTime() - at) / 1000))))(Date.parse(String(iso ?? '')));
  const snapshot = () => {
    /** @type {Row} */
    let snap;
    try {
      snap = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      const e = /** @type {NodeJS.ErrnoException} */ (error);
      throw new Refusal(e.code === 'ENOENT' ? `no snapshot here yet (${file}): \`${refresh}\` writes one` : `${file} cannot be read (${e.message})`);
    }
    if (!snap?.status) throw new Refusal(`${file} is schema ${snap?.schema ?? 'unknown'}, without its status part: \`${refresh}\` writes schema 2`);
    const about = { file, at: snap.at ?? null, by: snap.by ?? null, writer: writerOf(snap), schema: snap.schema, age_s: ageOf(snap.at), deployment: snap.deployment ?? null, repo: snap.repo ?? null, refresh };
    return { status: /** @type {Row} */ (snap.status), answer: { snapshot: about, sources: snap.status.sources ?? null }, raw: snap };
  };
  /** #1336: every journal answer says how old the copy it read is. @param {string | unknown[]} read @param {import('../../quality/journal.mjs').Store} on */
  const journalOf = (read, on) => {
    const write = journal.writeStore();
    const { store, synced_at, stale, why } = journal.freshness({ store: on, write, now: () => now().getTime() });
    return { store, write, read, read_at: now().toISOString(), synced_at, stale, why };
  };
  /** #1487: gcloud asked once a minute, a failure kept as well, so a stalled sign-in blocks one read, not each; the write store's apart (#1599). @type {Map<string, { at: number, token?: string, error?: unknown }>} */
  const tokens = new Map();
  const tokenOf = (/** @type {'read' | 'write'} */ from = 'read') => {
    const key = from === 'write' ? 'write' : journal.readStore();
    const kept = tokens.get(key);
    const got = kept && Date.now() - kept.at < TOKEN_MS ? kept : { at: Date.now(), ...attempt(() => journal.readToken({ from })) };
    tokens.set(key, got);
    if (got.error) throw got.error;
    return /** @type {string} */ (got.token);
  };
  /** @typedef {import('../../quality/journal.mjs').Sql} Sql */
  const tidy = (/** @type {Row[]} */ rows) => rows.map((r) => moments(typed(r)));
  const ROWS = new URL('../../quality/journal.mjs', import.meta.url).href;
  /** #1599: a heavy view the local copy could not read within its budget, and why, until its hold ends; never written anywhere. @type {Map<string, { until: number, why: string }>} */
  const over = new Map();
  const overBudget = (/** @type {string} */ why) => Object.assign(new Error(why), { overBudget: true });
  /** @param {Sql} sql */
  const heldWhy = (sql) => bounded.heavyViewsOf(sql).map((v) => over.get(v)).find((h) => h && h.until > now().getTime())?.why ?? null;
  /** A heavy view's read on the local copy never runs in this process: a child within HEAVY_BUDGET reads it. @param {Sql} sql @returns {Promise<Row[]>} */
  const localRows = async (sql) => {
    const heavy = bounded.heavyViewsOf(sql);
    if (!heavy.length) return journal.readOnlyQuery(sql, { token: tokenOf() });
    const held = heldWhy(sql);
    if (held) throw overBudget(held);
    try {
      return await (read ?? bounded.boundedRead)({ module: ROWS, name: 'readOnlyRows', args: { sql, token: tokenOf() }, budget: bounded.HEAVY_BUDGET });
    } catch (error) {
      const said = /** @type {Error} */ (error).message;
      if (!bounded.OVER_BUDGET.test(said)) throw error;
      const why = `${journal.writeStore() === 'sqlite' ? "the SQLite journal's" : "the local copy's"} ${heavy.join(' and ')} ${heavy.length > 1 ? 'are' : 'is'} over its budget (${said})`;
      for (const v of heavy) over.set(v, { until: now().getTime() + bounded.HEAVY_HOLD_MS, why });
      throw overBudget(why);
    }
  };
  /** @param {[string, Sql][]} reads @param {(sql: Sql) => Promise<Row[]>} one */
  const inTurn = async (reads, one) => {
    const rows = [];
    for (const [, sql] of reads) rows.push(tidy(await one(sql)));
    return rows;
  };
  /** The local copy's rows, and the budget that stopped a member: `whole` stops the group there, else that member reads none. @param {[string, Sql][]} reads @param {boolean} whole */
  const localGroup = async (reads, whole) => {
    /** @type {Row[][]} */
    const rows = [];
    /** @type {string[]} */
    const whys = [];
    for (const [, sql] of reads) {
      const got = await localRows(sql).catch((/** @type {any} */ error) => {
        if (!error?.overBudget) throw error;
        return /** @type {Error} */ (error);
      });
      if (got instanceof Error) whys.push(got.message);
      if (got instanceof Error && whole) break;
      rows.push(got instanceof Error ? [] : tidy(got));
    }
    return { rows, why: whys.length ? whys.join('; ') : null };
  };
  /**
   * Reads from one store (#1486). On the local copy a heavy view held or over its budget sends the whole group to BigQuery,
   * its local rows dropped (#1599); where the journal is written here there is no other copy, and that read is not measured.
   * @param {[string, Sql][]} reads view and SQL @param {import('../../quality/journal.mjs').Store} store
   */
  const readGroup = async (reads, store) => {
    const names = reads.map(([view]) => journal.journalName(view));
    if (store !== 'sqlite') return { journal: journalOf(names, store), rows: await inTurn(reads, (sql) => journal.readOnlyQuery(sql, { token: tokenOf() })) };
    const cloud = journal.writeStore() === 'bigquery';
    const held = cloud ? (reads.map(([, sql]) => heldWhy(sql)).find(Boolean) ?? null) : null;
    const { rows, why } = held ? { rows: [], why: held } : await localGroup(reads, cloud);
    if (why == null) return { journal: journalOf(names, store), rows };
    if (!cloud) return { journal: { ...journalOf(names, store), why: `${why}, and there is no BigQuery journal to read it from`, measured: false }, rows };
    const again = await inTurn(reads, (sql) => journal.readOnlyQuery(sql, { token: tokenOf('write'), from: 'write' }));
    return { journal: { ...journalOf(reads.map(([view]) => journal.journalName(view, { from: 'write' })), 'bigquery'), why: `${why}: read from BigQuery` }, rows: again };
  };
  const onOne = (/** @type {(store: import('../../quality/journal.mjs').Store) => Promise<any>} */ run) => journal.onOneStore(run, { store: journal.readStore });
  /** @param {string} view @param {string} sql */
  const ask = given ?? ((view, sql) => onOne((store) => readGroup([[view, sql]], store)).then((g) => ({ journal: { ...g.journal, read: g.journal.read[0] }, rows: g.rows[0] })));
  /** Several reads, each named, from one store. @param {[string, string][]} reads view and SQL */
  const askAll = (reads) => onOne((store) => readGroup(reads, store));
  /** The snapshot, or why it is not there: a journal tool that also reads it answers without it. */
  const snapshotOrWhy = () => {
    try {
      return { snap: snapshot(), why: null };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { snap: null, why: error.message };
    }
  };
  /** @param {Row[]} trains @param {number | null} n */
  const one = (trains, n) => {
    const t = trains.find((x) => x.train === n);
    if (!t) throw new Refusal(`train #${n} is not in the snapshot; it names ${trains.map((x) => `#${x.train}`).join(', ') || 'no train'}`);
    return t;
  };

  /** #1941: each preview's code, bound to its train, text and sender until it is used or SAY_MS has passed. @type {Map<string, { train: number, text: string, from: Row, until: number, asked: string | null }>} */
  const previews = new Map();
  const NO_CODE = "nothing was sent: call say_to_conductor without a code for a new preview";
  /** The person's yes to `held`, or the input a 2026-07-28 client is to ask for; anything else sends nothing. @param {string} code @param {{ train: number, text: string, from: Row, until: number, asked: string | null }} held @param {Asking} asking */
  const confirmed = async (code, held, asking) => {
    if (!canAskForm(asking.capabilities) || (!asking.modern && !asking.elicit)) throw new Refusal("this client cannot ask its person in a form (MCP form elicitation), so nothing was sent: send it with train/say.mjs or the Factory Center's Send");
    const form = formOf(held, asking.version);
    let reply;
    if (asking.modern) {
      if (asking.inputResponses === undefined) {
        held.asked = crypto.randomBytes(9).toString('hex');
        return { resultType: 'input_required', inputRequests: { confirm: { method: 'elicitation/create', params: form } }, requestState: held.asked };
      }
      if (held.asked === null || asking.requestState !== held.asked) throw new Refusal(`the answer is to no form this code asked, so ${NO_CODE}`);
      reply = /** @type {Row} */ (asking.inputResponses)?.confirm;
    } else {
      reply = await /** @type {NonNullable<Asking['elicit']>} */ (asking.elicit)(form, held.until - now().getTime()).catch((/** @type {Error} */ error) => {
        throw new Refusal(`the person's answer did not come (${error.message}), so nothing was sent`);
      });
    }
    if (reply?.action === 'accept' && reply.content?.send === true) return true;
    previews.delete(code);
    throw new Refusal(`the person did not confirm it (${reply?.action ?? 'no answer'}), so ${NO_CODE}`);
  };

  /** @type {Record<string, (args: Row, asking?: Asking) => Promise<Row> | Row>} */
  const run = {
    status: async (args) => {
      const { status, answer } = snapshot();
      return { ...answer, status: args.light === true ? (await import('./board-view.mjs')).lightStatus(status, issueOf(args, 'train')) : status };
    },
    train: (args) => {
      const n = issueOf(args, 'train', true);
      const { status, answer } = snapshot();
      return { ...answer, train: one(status.trains, n), waiting: status.waiting.filter((/** @type {Row} */ w) => w.train === n), costs: { train: status.costs.trains.find((/** @type {Row} */ c) => c.train === n) ?? null, cars: status.costs.cars.filter((/** @type {Row} */ c) => c.train === n) } };
    },
    car: (args) => {
      const [n, only] = [issueOf(args, 'car', true), issueOf(args, 'train')];
      const { status, answer } = snapshot();
      const found = status.trains.filter((/** @type {Row} */ t) => only == null || t.train === only).flatMap((/** @type {Row} */ t) => t.cars.filter((/** @type {Row} */ c) => c.car === n).map((/** @type {Row} */ c) => ({ train: t.train, ...c, cost: status.costs.cars.find((/** @type {Row} */ k) => k.train === t.train && k.car === n) ?? null, waiting: status.waiting.filter((/** @type {Row} */ w) => w.train === t.train && w.car === n) })));
      if (!found.length) throw new Refusal(`car #${n} is in no train the snapshot names${only == null ? '' : ` (looked in #${only})`}`);
      return { ...answer, cars: found };
    },
    waiting: (args) => {
      const n = issueOf(args, 'train');
      const { status, answer } = snapshot();
      return { ...answer, waiting: status.waiting.filter((/** @type {Row} */ w) => n == null || w.train === n) };
    },
    manual_tail: (args) => {
      const n = issueOf(args, 'train');
      const { status, answer } = snapshot();
      const tails = (n == null ? status.trains : [one(status.trains, n)]).filter((/** @type {Row} */ t) => t.manual).map((/** @type {Row} */ t) => ({ train: t.train, state: t.state, version: t.version, short_name: t.short_name, manual: t.manual }));
      if (n != null && !tails.length) throw new Refusal(`train #${n} has no manual tail: it has not arrived`);
      return { ...answer, trains: tails };
    },
    cost_per_car: async (args) => {
      const n = issueOf(args, 'train', true);
      const got = await ask('car_costs_latest', `SELECT c.car_issue, c.pr, c.state, k.api_price_usd, k.review_cost_usd, k.test_cost_usd, k.session_cost_usd, k.human_hours
FROM ${T('cars_latest')} AS c
LEFT JOIN ${T('car_costs_latest')} AS k ON k.pr = c.pr AND ${ofRepo('k', { raw: true })}
WHERE c.train_issue = ${n} AND IFNULL(c.branch, '') NOT LIKE 'train/%' AND ${ofRepo('c', { raw: true })}
ORDER BY c.car_issue, c.pr`);
      return { journal: got.journal, train: n, ...costsOf(got.rows) };
    },
    review_yield: async (args) => {
      const [n, last] = [issueOf(args, 'train'), countOf(args, 'last', MOST_TRAINS)];
      if (n != null && last != null) throw new Refusal('review_yield takes train or last, not both');
      const mine = ofRepo(null, { raw: true });
      let ns = n == null ? [] : [n];
      let span = null;
      if (n == null) {
        const known = await askAll(['trains_latest', 'v_trains'].map((view) => [view, `SELECT DISTINCT train_issue FROM ${T(view)} WHERE ${mine}`]));
        const all = [...new Set(known.rows.flat().map((r) => Number(r.train_issue)).filter((t) => Number.isInteger(t) && t > 0))].sort((a, b) => b - a);
        ns = all.slice(0, last ?? 10);
        span = known.journal.measured === false ? { trains: ns, older_trains_left_out: null, why: known.journal.why } : { trains: ns, older_trains_left_out: all.length - ns.length };
      }
      const got = await ask('v_reviewer_stats', `SELECT train_issue, reviewer, model, cars, reviews, failed_runs, verified_real, verified_false, verdicts_unknown, precision, cost_usd, cost_unknown, cost_failed, cost_per_real
FROM ${T('v_reviewer_stats')} WHERE ${mine} AND ${ns.length ? anyOf('train_issue', ns) : 'FALSE'}
ORDER BY train_issue DESC, reviewer, model`);
      return { journal: got.journal, reviewers: got.rows, ...(span && { window: span }) };
    },
    size_effect: async () => {
      const got = await ask('v_car_size_effect', `SELECT * FROM ${T('v_car_size_effect')} WHERE ${ofRepo(null, { raw: true })} ORDER BY max_code_lines, bin_order`);
      return { journal: got.journal, bins: got.rows.map(({ repo, bin_order, ...bin }) => bin) };
    },
    railgun: async (args) => {
      const [n, list, asked] = [issueOf(args, 'train'), issuesOf(args, 'trains'), countOf(args, 'weeks', 520)];
      if (n != null && list) throw new Refusal('railgun takes train or trains, not both');
      const ns = list ?? (n == null ? null : [n]);
      const weeks = asked ?? (ns == null ? 8 : null);
      const mine = ofRepo(null, { raw: true });
      const only = ns == null ? '' : ` AND ${anyOf('train_issue', ns)}`;
      /** @type {[string, string][]} */
      const reads = [['v_railgun_trains', `SELECT train_issue, cars, cars_with_go, cars_with_lines, first_go_at, last_merged_at, hours, lines, speed, peak_cars, format_cars, format_add FROM ${T('v_railgun_trains')} WHERE ${mine}${only} ORDER BY last_merged_at DESC${ns == null ? ' LIMIT 20' : ''}`]];
      if (ns != null) reads.push(['v_railgun', `SELECT train_issue, car_issue, first_pr, horizon, developer_effort, effort, go_at, pr_opened_at, ready_at, merged_at, go_to_pr_min, go_to_ready_min, go_to_merged_min, pr_to_merged_min, code_add, code_del, tests_add, tests_del, rg_pure, rg_net, rg_gross, rg_pr_window FROM ${T('v_railgun')} WHERE ${mine}${only} AND NOT release_pr ORDER BY train_issue, first_pr`]);
      if (weeks != null) reads.push(['v_railgun_weeks', `SELECT week, commits, merges, train_merges, scaffold_add, code_add, code_del, tests_add, tests_del, docs_add, docs_del, days, per_day, tests_share FROM ${T('v_railgun_weeks')} WHERE ${mine} ORDER BY week DESC LIMIT ${weeks}`]);
      const got = await askAll(reads);
      const [trains, ...rest] = got.rows;
      return { journal: got.journal, trains, cars: ns == null ? null : rest[0], weeks: weeks == null ? null : rest.at(-1) };
    },
    ride_check: async (args) => {
      const n = issueOf(args, 'train', true);
      const [rungs, settings] = await Promise.all([import('../ride-rungs.mjs'), import('../../lib/settings.mjs')]);
      const { snap, why } = snapshotOrWhy();
      const sql = rungs.rideSql(n);
      const first = await askAll([['trains', sql.trains], ['cars_latest', sql.cars]]);
      const [trains, cars] = first.rows;
      const more = rungs.ridePrSql(n, cars.map((c) => Number(c.pr)).filter((p) => Number.isInteger(p) && p > 0));
      const next = await askAll([['car_events_latest', more.events], ['test_runs_cars', more.tests], ['review_runs_latest', more.reviews]]);
      const [events, tests, reviews] = next.rows;
      const s = settings.loadSettings();
      const facts = rungs.statusFacts(n, snap?.status.trains.find((/** @type {Row} */ t) => t.train === n) ?? null, snap?.status.telemetry ?? null, why);
      const { lines } = rungs.evaluate({ train: n, trains, cars, events, tests, reviews, closeoutReviewers: settings.closeoutReviewerList(s.get('closeoutReviewers') ?? 'claude') ?? ['claude'], files: { version: s.get('versionFile'), changelog: s.get('notesChangelog') }, ...facts });
      return { ...(snap?.answer ?? { snapshot: null, sources: null }), journal: { ...next.journal, read: [...first.journal.read, ...next.journal.read] }, train: n, verdict: rungs.verdictOf(lines), rungs: lines };
    },
    car_events: async (args) => {
      const [n, only] = [issueOf(args, 'car', true), issueOf(args, 'train')];
      const mine = ofRepo(null, { raw: true });
      const scope = `${only == null ? '' : ` AND train_issue = ${only}`} AND ${mine}`;
      const got = await askAll([
        ['cars_latest', `SELECT pr, train_issue, state, opened_at, merged_at FROM ${T('cars_latest')} WHERE car_issue = ${n} AND ${mine} ORDER BY opened_at`],
        ['car_events_latest', `SELECT event_id, stage, pr, ts, reviewer, head, detail FROM ${T('car_events_latest')} WHERE (pr IN (SELECT pr FROM ${T('cars_latest')} WHERE car_issue = ${n}${scope}) OR (stage IN ('status_in_progress', 'status_ready') AND detail = '#${n}')) AND (stage != 'issue_opened' OR detail = '#${n}') AND ${mine}`],
        ['gate_runs_latest', `SELECT train_issue, source, verdict, reason, waited_s, recorded_at FROM ${T('gate_runs_latest')} WHERE car_issue = ${n} AND ${mine}`],
        ['v_car_stages', `SELECT train_issue, pr, stage, minutes, spans FROM ${T('v_car_stages')} WHERE car_issue = ${n}${scope} ORDER BY pr, stage`],
      ]);
      const [allPrs, allEvents, allGates, stages] = got.rows;
      const ofTrain = (/** @type {Row} */ r) => only == null || Number(r.train_issue) === only;
      const [prs, gates] = [allPrs.filter(ofTrain), allGates.filter(ofTrain)];
      const mark = new Set(prs.map((p) => Number(p.pr)));
      // #1126: a board event names the car alone; it is the train's whose ride of the car was the last active by its moment.
      const rides = [...allPrs.map((p) => [p.train_issue, p.opened_at]), ...allGates.map((g) => [g.train_issue, g.recorded_at])].filter(([t, at]) => t != null && at != null).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
      const rideOf = (/** @type {string} */ at) => Number((rides.findLast((r) => String(r[1]) <= String(at)) ?? rides[0])?.[0] ?? only);
      const events = only == null ? allEvents : allEvents.filter((e) => mark.has(Number(e.pr)) || rideOf(e.ts) === only);
      return { journal: got.journal, car: n, train: only, prs, timeline: timelineOf(events, gates), stages };
    },
    board: async (args) => {
      const n = issueOf(args, 'train');
      const { snap, why } = snapshotOrWhy();
      const view = await import('./board-view.mjs');
      const board = await view.readBoard({ askAll, train: n, status: snap?.status ?? null, why });
      return { ...(snap?.answer ?? { snapshot: null, sources: null }), ...(args.light === true ? view.lightBoard(board) : board) };
    },
    depot: async (args) => {
      const n = issueOf(args, 'train');
      const { status, answer } = snapshot();
      const got = (await import('./depot-view.mjs')).depotOf(status, n);
      if (n != null && !got.trains.length) throw new Refusal(`train #${n} is not in the depot: it has not arrived, or its closed tail is done`);
      // #893: the snapshot's at is its refresh; what the depot knows of the tracker is as old as the station's last read of it.
      const read = answer.sources?.inputs ?? null;
      const tracker = { read_at: read?.read_at ?? null, age_s: ageOf(read?.read_at), why: read ? (read.error ?? null) : 'the snapshot names no read of the tracker' };
      return { ...answer, tracker, ...got };
    },
    train_figures: async (args) => {
      const n = issueOf(args, 'train', true);
      const { carFacts } = await import('./car-facts.mjs');
      /** @type {Record<string, () => Promise<Row> | Row>} */
      const parts = { board: () => run.board({ train: n, light: args.light }), ride_check: () => run.ride_check({ train: n }), cost_per_car: () => run.cost_per_car({ train: n }), review_yield: () => run.review_yield({ train: n }), railgun: () => run.railgun({ train: n }), car_facts: () => carFacts({ askAll, train: n }) };
      const got = await Promise.all(Object.entries(parts).map(async ([part, read]) => {
        try {
          const { snapshot: _snapshot, sources: _sources, ...own } = await read();
          return [part, own];
        } catch (error) {
          return [part, { why: /** @type {Error} */ (error).message }];
        }
      }));
      return { ...(snapshotOrWhy().snap?.answer ?? { snapshot: null, sources: null }), train: n, ...Object.fromEntries(got) };
    },
    scorecard: async (args) => {
      const n = issueOf(args, 'train');
      const got = await (await import('./quality-view.mjs')).scorecard(ask, { train: n });
      return { journal: got.journal, train: n, trains: got.rows };
    },
    findings: async (args) => {
      const n = issueOf(args, 'train', true);
      const got = await (await import('./quality-view.mjs')).findings(ask, { train: n });
      return { journal: got.journal, train: n, findings: got.rows };
    },
    compute_costs: async (args) => {
      const [n, grain] = [issueOf(args, 'train'), args.grain ?? null];
      if (grain != null && grain !== 'train' && grain !== 'car') throw new Refusal(`grain is train or car, not ${JSON.stringify(grain)}`);
      const got = await (await import('./quality-view.mjs')).computeCosts(ask, { train: n, grain });
      return { journal: got.journal, train: n, grain, rows: got.rows };
    },
    tests_trend: async (args) => {
      const got = await (await import('./quality-view.mjs')).testsTrend(ask, { days: countOf(args, 'days', 366) });
      return { journal: got.journal, days: got.rows };
    },
    coverage: async (args) => {
      const q = await import('./quality-view.mjs');
      const [dir, runs] = [plainOf(args, 'dir', q.PLAIN) ?? '(all)', countOf(args, 'runs', 500)];
      const [got, history] = await Promise.all([q.coverage(ask, { dir, runs }), q.coverageBuilds(ask).catch(() => null)]);
      return { journal: got.journal, dir, builds: got.rows, history: history && { builds: history.builds, since: history.since, measured: history.measured } };
    },
    flaky_files: async (args) => {
      const got = await (await import('./quality-view.mjs')).flakyFiles(ask, { top: countOf(args, 'top', 500) });
      return { journal: got.journal, files: got.rows };
    },
    slowest_files: async (args) => {
      const got = await (await import('./quality-view.mjs')).slowestFiles(ask, { top: countOf(args, 'top', 500) });
      return { journal: got.journal, files: got.rows };
    },
    static_analysers: async (args) => {
      const q = await import('./quality-view.mjs');
      const branch = plainOf(args, 'branch', q.PLAIN) ?? 'main';
      const got = await q.staticAnalysers(ask, { branch });
      return { journal: got.journal, branch, run_id: got.rows[0]?.run_id ?? null, findings: got.rows };
    },
    telemetry: () => {
      const { status, answer } = snapshot();
      return { ...answer, telemetry: status.telemetry ?? null, ...(status.telemetry ? {} : { why: `the snapshot carries no telemetry status yet: \`${refresh}\` writes it` }) };
    },
    health: async (args) => {
      const n = issueOf(args, 'train');
      const [view, { placesOf }, { readClock }] = await Promise.all([import('./health-view.mjs'), import('../dispatch-cron.mjs'), import('../watchdog.mjs')]);
      const home = process.env.HOME || os.homedir();
      const places = placesOf({ env: process.env, home, checkout: () => '' });
      const { snap, why } = snapshotOrWhy();
      const late = `the journal gave no answer in ${journalMs / 1000} s`;
      const asked = () =>
        Promise.all([
          ask('trains_latest', `SELECT COUNT(*) AS n FROM ${T('trains_latest')} WHERE ${ofRepo(null, { raw: true })}`).then(() => null, (/** @type {Error} */ error) => error.message),
          view.journalReads({ ask, ride: (train) => run.ride_check({ train }) }),
        ]);
      const [unread, reads] = await inTime(asked, journalMs, () => [late, view.journalUnread(late)]);
      const got = view.healthOf({
        now: now(),
        clock: readClock(),
        ...view.machineReads({ stateDir: () => places.stateDir, beatDir: () => places.beatDir, log: () => places.log, home, train: n }),
        ...view.snapshotReads(snap?.raw ?? null, file, why),
        journal: { from: journal.journalName('trains_latest'), why: unread },
        ...reads,
      });
      return { ...(snap?.answer ?? { snapshot: null, sources: null }), journal: reads.freshness ?? journalOf(journal.journalName('trains_latest'), journal.readStore()), train: n, ...got };
    },
    todo: async () => {
      const [{ readPlace }, settings] = await Promise.all([import('../todo-list.mjs'), import('../../lib/settings.mjs')]);
      const root = settings.REPO_ROOT;
      const read = await readPlace(root, settings.loadSettings({ root, repoRoot: root }).get('todoList') ?? null);
      return { read_at: now().toISOString(), ...read };
    },
    notifications: async (args) => {
      const [n, since] = [issueOf(args, 'train'), momentOf(args, 'since')];
      const got = await readNotifications(ask, { train: n, since });
      return { journal: got.journal, train: n, since, notifications: got.rows };
    },
    say_to_conductor: async (args, asking) => {
      const train = issueOf(args, 'train', true);
      const text = typeof args.text === 'string' ? args.text.replace(/\r\n/g, '\n') : args.text;
      // #1941: by path at the call, never a static edge: say.mjs kicks dispatch.mjs, whose snapshot reads health through this file.
      const said = /** @type {typeof import('../say.mjs')} */ (await import(pathToFileURL(path.join(SYSTEM, 'train', 'say.mjs')).href));
      const at = now().getTime();
      for (const [code, held] of previews) if (held.until <= at) previews.delete(code);
      if (args.code == null) {
        const refused = await said.refusalOf(train, text);
        if (refused) throw new Refusal(refused);
        const from = said.operatorOf({ home: process.env.HOME || os.homedir(), env: process.env });
        const code = crypto.randomBytes(6).toString('hex');
        previews.set(code, { train, text, from, until: at + SAY_MS, asked: null });
        return { sent: false, preview: { train, text, sender: from }, code, expires_at: new Date(at + SAY_MS).toISOString(), next: "call say_to_conductor again with this train, text and code: the client asks the person, and only their yes sends it" };
      }
      const code = String(args.code);
      const held = CODE.test(code) ? previews.get(code) : undefined;
      if (!held) throw new Refusal(`code ${JSON.stringify(code.slice(0, 40))} is wrong, used or past its 10 minutes, so ${NO_CODE}`);
      if (held.train !== train || held.text !== text) throw new Refusal(`the train or the text is not the preview this code binds, so ${NO_CODE}`);
      const yes = await confirmed(code, held, asking ?? {});
      if (yes !== true) return yes;
      if (!previews.delete(code)) throw new Refusal(`code ${code} was used while the person answered, so nothing more was sent`);
      if (held.until <= now().getTime()) throw new Refusal(`code ${code} ran past its 10 minutes while the person answered, so ${NO_CODE}`);
      const sent = await said.say({ train, text, operator: /** @type {import('../say.mjs').Operator} */ (held.from), source: 'status-mcp' });
      if ('refused' in sent) throw new Refusal(sent.refused);
      return { sent: true, id: sent.id, train: sent.train, file: sent.file, kicked: sent.kicked };
    },
  };
  // #1599: the Factory Center's client waits HEAVY_CALL_MS for these, train_figures included, which calls the last two.
  const deadline = deadlineMs ?? bounded.HEAVY_DEADLINE_MS;
  const late = () => /** @type {any} */ (Promise.reject(new Error(`the journal gave no answer in ${deadline / 1000} s`)));
  for (const name of ['scorecard', 'review_yield', 'railgun']) {
    const tool = run[name];
    run[name] = (args) => inTime(async () => tool(args), deadline, late);
  }
  return { list: TOOLS, call: async (name, args, asking) => run[name](args ?? {}, asking ?? {}) };
}

/**
 * The notifications tool's read (#1273), each store's values alike. `since` is a moment Date.parse reads.
 * @param {(view: string, sql: string) => Promise<{ journal: Row, rows: Row[] }>} ask @param {{ train: number | null, since: string | null }} o
 */
export async function readNotifications(ask, { train, since }) {
  const where = [train == null ? null : `v.train_issue = ${Number(train)}`, since == null ? null : `UNIX_MILLIS(v.recorded_at) >= ${Date.parse(since)}`].filter(Boolean).join(' AND ') || null;
  const { viewTool } = await import('./quality-view.mjs');
  return viewTool('notifications_latest', NOTICE_COLUMNS, () => where, { order: 'v.recorded_at DESC, v.notification_id', most: () => MOST_NOTICES, bools: ['pushed'] })(ask, {});
}

/** The health tool's answer, for the snapshot writer's tick (#1273). @param {Parameters<typeof statusTools>[0]} [o] */
export async function healthNow(o) {
  return (await statusTools(o)).call('health', {});
}

/** @param {string} why @returns {Tools} */
const unavailable = (why) => ({ list: TOOLS, call: async () => { throw new Refusal(why); } });

/** @param {unknown} id @param {number} code @param {string} message @param {unknown} [data] */
const failure = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } });

/** @typedef {{ request: (method: string, params: Row, ms: number) => Promise<Row> }} Peer */

/** A 2026-07-28 request's own client. @param {Row} p @param {string} version @returns {Asking} */
const askingNow = (p, version) => ({ modern: true, version, capabilities: p._meta[CAPABILITIES_KEY] ?? {}, inputResponses: p.inputResponses, requestState: p.requestState });

/** A legacy session's client, as its initialize said. @param {{ version: string, capabilities: Row } | null} session @param {Peer | null} peer @returns {Asking} */
const askingThen = (session, peer) => ({ modern: false, version: session?.version ?? null, capabilities: session?.capabilities ?? {}, ...(peer && session && { elicit: (params, ms) => peer.request('elicitation/create', params, ms) }) });

/** A tool's result: its answer, its refusal, or the input a 2026-07-28 client is to ask its person for. @param {Tools} tools @param {string} name @param {Row} p @param {Asking} asking */
async function answerOf(tools, name, p, asking) {
  try {
    const answer = await tools.call(name, p.arguments ?? {}, asking);
    if (asking.modern && answer?.resultType === 'input_required') return answer;
    return { content: [{ type: 'text', text: JSON.stringify(answer) }], structuredContent: answer };
  } catch (error) {
    return { content: [{ type: 'text', text: /** @type {Error} */ (error).message }], isError: true };
  }
}

/**
 * The transport seam: no transport known here; a request's own `_meta` revision sets its answer's shape. A legacy session's
 * client is its initialize's, asked through `peer`; a 2026-07-28 request carries its own (#1941).
 * @param {Tools} tools @param {(request: any) => void} [hello] told each request, the legacy initialize and the 2026-07-28 discovery alike @returns {(message: any, peer?: Peer | null) => Promise<Row | null>}
 */
export function handlerOf(tools, hello = () => {}) {
  /** @type {{ version: string, capabilities: Row } | null} */
  let session = null;
  return async (msg, peer = null) => {
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') return failure(msg?.id, -32600, 'not a JSON-RPC 2.0 message');
    if (typeof msg.method !== 'string') return null;
    if (!Object.hasOwn(msg, 'id')) return null;
    const { id } = msg;
    const asked = msg.params?._meta?.[VERSION_KEY];
    if (asked !== undefined && ![...MODERN, ...LEGACY].includes(asked)) return failure(id, UNSUPPORTED_VERSION, `unsupported protocol version: ${String(asked)}`, { supported: [...MODERN, ...LEGACY], requested: String(asked) });
    hello(msg);
    const modern = MODERN.includes(asked);
    const done = (/** @type {Row} */ result) => ({ jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result, _meta: { [SERVER_KEY]: SERVER } } : result });
    switch (msg.method) {
      case 'initialize': {
        const version = LEGACY.includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : LEGACY[0];
        session = { version, capabilities: msg.params?.capabilities };
        return done({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: SERVER, instructions: INSTRUCTIONS });
      }
      case 'server/discover':
        return done({ supportedVersions: [...MODERN, ...LEGACY], capabilities: { tools: {} }, instructions: INSTRUCTIONS, ...NO_CACHE });
      case 'ping':
        return done({});
      case 'tools/list':
        return done({ tools: tools.list, ...(modern ? NO_CACHE : {}) });
      case 'tools/call': {
        const name = msg.params?.name;
        if (!tools.list.some((t) => t.name === name)) return failure(id, -32602, `no tool named ${JSON.stringify(name ?? null)}: ${tools.list.map((t) => t.name).join(', ')}`);
        return done(await answerOf(tools, name, msg.params, modern ? askingNow(msg.params, asked) : askingThen(session, peer)));
      }
      default:
        return failure(id, -32601, `no method ${msg.method} here: this server serves tools only`);
    }
  };
}

/**
 * `leave`, asked once no call is open and none came for QUIET_MS, ends the serving as the input's end does (#2212).
 * @param {(message: any, peer?: Peer | null) => Promise<Row | null>} handle @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream, leave?: () => boolean }} [o]
 */
export function serveStdio(handle, { input = process.stdin, output = process.stdout, leave = () => false } = {}) {
  /** @type {Set<Promise<void>>} */
  const pending = new Set();
  /** @type {NodeJS.Timeout | undefined} */
  let quiet;
  const between = () => {
    clearTimeout(quiet);
    if (pending.size || !leave()) return;
    quiet = setTimeout(() => {
      const stream = /** @type {any} */ (input);
      if (!pending.size && leave()) stream.destroy ? stream.destroy() : stream.emit('end');
    }, QUIET_MS);
  };
  const send = (/** @type {Row | null} */ reply) => {
    if (reply) output.write(`${JSON.stringify(reply)}\n`);
  };
  /** The server's own requests to the client, each until its answer, its time or the input's end. @type {Map<string, (reply: Row) => void>} */
  const asked = new Map();
  let next = 0;
  /** @type {Peer} */
  const peer = {
    request: (method, params, ms) =>
      new Promise((resolve, reject) => {
        const id = `rt-${(next += 1)}`;
        const answer = (/** @type {Row} */ reply) => {
          clearTimeout(timer);
          asked.delete(id);
          if (reply.error) reject(new Error(String(reply.error.message ?? 'refused')));
          else resolve(reply.result ?? {});
        };
        const timer = setTimeout(() => answer({ error: { message: `no answer in ${Math.round(ms / 1000)} s` } }), Math.max(0, ms));
        asked.set(id, answer);
        send({ jsonrpc: '2.0', id, method, params });
      }),
  };
  const onLine = (/** @type {string} */ line) => {
    if (!line.trim()) return;
    /** @type {unknown} */
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send(failure(null, -32700, 'not JSON'));
      return;
    }
    const m = /** @type {any} */ (msg);
    if (m && typeof m === 'object' && m.method === undefined && asked.has(m.id)) return asked.get(m.id)?.(m);
    clearTimeout(quiet);
    const p = handle(msg, peer).then(send, (error) => send(failure(m?.id, -32603, String(error?.message ?? error))));
    pending.add(p);
    p.finally(() => {
      pending.delete(p);
      between();
    });
  };
  // #1941: a message is one line by \n alone; readline also ends one at U+2028 and U+2029, inside a JSON string.
  input.setEncoding('utf8');
  let rest = '';
  input.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) onLine(line);
  });
  return new Promise((resolve) => {
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(quiet);
      onLine(rest);
      for (const answer of [...asked.values()]) answer({ error: { message: 'the client closed the connection' } });
      Promise.allSettled([...pending]).then(() => resolve(undefined));
    };
    input.once('end', close);
    input.once('close', close);
  });
}

/** @param {{ root: string, deployment: string | null, call: string[] | null }} launch */
const handOver = ({ root, deployment, call }) => ['--product', root, ...(deployment ? ['--deployment', deployment] : []), ...(call ? ['--call', call.join(',')] : [])];

/** What a server older than #2212 answers once its settings moved; the Factory Center's client still restarts on it. */
export const SETTINGS_MOVED = 'the settings changed after this session read them: open a new session here';
/** mcp-sessions.mjs's FACTORY_CLIENT: the plugin's cache may hold this file alone, so nothing beside it is imported at the top. */
const FACTORY_CLIENT = 'rt-factory-center';
/** #2212: no request for this long after the answer that said so, and a server the Factory Center's client starts exits. */
const QUIET_MS = 1_000;

/** The generation module beside the copy, never beside this file: the plugin's cache may hold this file alone. @param {string} copy @returns {Promise<typeof import('./mcp-generation.mjs')>} */
async function generationsOf(copy) {
  const own = await import(new URL('./mcp-generation.mjs', pathToFileURL(copy)).href).catch(() => null);
  if (typeof own?.generationOf !== 'function') throw new Refusal(`${copy} is older than this status server: update the product's copy`);
  return own;
}

/**
 * #1853: a product with no copy at launch is looked at again on each call, and the copy rt-setup lays mid-session serves from then on.
 * Once a settings file moves (#1951), the product file too (#2158), the next call answers from a new generation (#2212).
 * @param {string} root @param {NodeJS.ProcessEnv} env @param {() => boolean} leaves @returns {Tools & { close: () => void, behind: () => boolean }}
 */
function lateTools(root, env, leaves) {
  /** @type {import('./mcp-generation.mjs').Generation | null} */
  let gen = null;
  /** @type {readonly Tool[] | null} */
  let list = null;
  let late = false;
  return {
    get list() {
      return list ?? TOOLS;
    },
    behind: () => late,
    close: () => gen?.retire(),
    call: async (name, args, asking) => {
      const { copy, from, primary } = await copyIn(root);
      if (!copy) throw new Refusal(noCopy(root, primary));
      // #2103: a primary checkout's copy laid after the launch serves with the primary as its product, as at the launch.
      env.RT_PRODUCT_ROOT = from;
      const own = await generationsOf(copy);
      const key = `${copy}\n${await own.settingsStamp(from)}`;
      if (gen?.key !== key || gen.ended()) {
        gen?.retire();
        gen = own.generationOf(copy, env, key);
      }
      const g = gen;
      const release = g.hold();
      const line = own.behindLine(copy, SERVER.version, leaves());
      late = line !== null;
      const said = (/** @type {Error} */ error) => (line ? new Refusal(`${error.message}\n${line}`) : error);
      try {
        const tools = await g.ready.catch((/** @type {Error} */ error) => {
          if (gen === g) gen = null;
          throw error;
        });
        list = tools;
        if (!tools.some((t) => t.name === name)) throw new Refusal(`the product's copy has no tool named ${JSON.stringify(name)}: update the product's copy`);
        return naming(naming(await g.call(name, args, asking), from === root ? null : servedLine(from, root)), line, 'behind');
      } catch (error) {
        throw said(/** @type {Error} */ (error));
      } finally {
        release();
      }
    },
  };
}

/** @param {{ root: string, copy: string | null }} launch @param {NodeJS.ProcessEnv} env @param {() => boolean} leaves */
function toolsOf({ root, copy }, env, leaves) {
  if (copy && real(copy) !== real(SELF)) return { ...unavailable(`${copy} is older than this status server: update the product's copy`), close: () => {}, behind: () => false };
  return lateTools(root, env, leaves);
}

/** The fallback without a registered server (#1346): each tool's answer, or its refusal as `error`, under its name. @param {Tools} tools @param {string[]} names @param {NodeJS.WritableStream} output */
async function callOnce(tools, names, output) {
  /** @type {Row} */
  const answers = {};
  let failed = false;
  for (const name of names) {
    answers[name] = await tools.call(name, {}).catch((/** @type {Error} */ error) => {
      failed = true;
      return { error: error.message };
    });
  }
  output.write(`${JSON.stringify(answers, null, 1)}\n`);
  return failed ? 1 : 0;
}

/**
 * The product's own copy serves, never the plugin cache's; `servedFrom` is the handing server's word that a worktree's primary checkout serves (#2103).
 * @param {{ argv?: string[], env?: NodeJS.ProcessEnv, cwd?: string, input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream, warn?: (line: string) => void, servedFrom?: string | null }} [o]
 * @returns {Promise<number>}
 */
export async function main({ argv = process.argv.slice(2), env = process.env, cwd = process.cwd(), input = process.stdin, output = process.stdout, warn = (line) => process.stderr.write(`${line}\n`), servedFrom } = {}) {
  let launch;
  try {
    launch = await launchOf({ argv, env, cwd });
  } catch (error) {
    warn(/** @type {Error} */ (error).message);
    return 2;
  }
  if (launch.http) {
    warn('the HTTP adapter is not deployed: auth and hosting come with the first pilot (docs/designs/status-source.md); stdio is the transport today');
    return 2;
  }
  const served = servedOf(launch, servedFrom);
  const product = { ...launch, root: launch.from };
  if (launch.copy && real(launch.copy) !== real(SELF)) {
    const theirs = await import(pathToFileURL(launch.copy).href);
    if (typeof theirs.main === 'function') return theirs.main({ argv: handOver(product), env, cwd, input, output, warn, servedFrom: served });
  }
  env.RT_PRODUCT_ROOT = product.root;
  if (launch.deployment) env.RT_DEPLOYMENT = launch.deployment;
  /** @type {string | null} */
  let client = null;
  const leaves = () => client === FACTORY_CLIENT;
  const late = toolsOf(product, env, leaves);
  const tools = named(late, served);
  try {
    if (launch.call) return await callOnce(tools, launch.call, output);
    const session = launch.copy ? await import('./mcp-sessions.mjs').then((m) => m.sessionRecorder(SERVER.version === 'unknown' ? null : SERVER.version), () => null) : null;
    const hello = (/** @type {any} */ msg) => {
      if (msg.method === 'initialize') client = String(msg.params?.clientInfo?.name ?? '') || null;
      session?.hello(msg);
    };
    await serveStdio(handlerOf(tools, hello), { input, output, leave: () => leaves() && late.behind() });
    session?.end();
    return 0;
  } finally {
    late.close();
  }
}

if (process.argv[1] && real(process.argv[1]) === real(SELF)) {
  // stdout is the protocol's: a module's console.log goes to stderr.
  console.log = console.error;
  process.exitCode = await main();
}
