#!/usr/bin/env node
// Writes a car's numbers to its issue's item on the Projects board; --car N fills a manual car (no PR).
//   node rational-trains/quality/project-fields.mjs --pr 549 [--pr 550 ...] | --car N [--post]
// An unknown value clears its field, never writes 0, except Version, which keeps the board's.
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { gcloudToken, ofRepo, query } from './journal.mjs';
import { parentOf, subIssuesOf } from '../lib/code-host/github/issues.mjs';
import { ghText as ghRouted } from './gh.mjs';
import { readBatch } from '../lib/code-host/github/batch.mjs';
import { fieldList, valuesMutation, writeValues } from '../lib/code-host/github/board.mjs';
import { readCar, rememberCostRows } from './car-summary.mjs';
import { diffFiles, humanHours, isReleaseHead } from './human.mjs';
import { checkLedgers, functionsDir, migrationsDir, PROJECTS, readToken } from './migration-ledger.mjs';
import { LATE_COLUMNS, record, recordLate } from './record.mjs';
import { local } from './ride.mjs';
import { sessionUsage } from './sessions.mjs';
import { readStatus, STAGE_OF, statusEvent } from './statuses.mjs';
import { fieldTypes } from './board-fields.mjs';
import { carFields, combineCars, costTotals, manualCarValues, timings } from './board-values.mjs';
import { isTrainReview } from './train-reviews.mjs';
import { parse, versionToken } from '../train/versions.mjs';
import { closeOutSteps, readCloseOuts, readJournal } from '../train/render.mjs';
import { boxesFrom } from '../train/holds.mjs';
import { saidLine } from '../train/head-lines.mjs';
import { stepStates } from '../train/watch/train-closeout.mjs';
import { config, timeZone } from '../lib/config.mjs';
import { ownIssueRefs, planRow, thisRepo } from '../lib/issue-refs.mjs';
import { product, REPO_ROOT } from '../lib/product.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { bqIso, bqMs } from '../lib/time.mjs';
import { boardFields, boardOn, fieldOf, ghText, itemState, same } from './board.mjs';
import { cutName, ensureTrainOptionNamed, isTrain, KIND_MARKS, recordedFacts, renameTrainOptions, trainLabel, versionRange, withMark } from './train-options.mjs';
export { BOARD, boardFields, boardOn, FIELD_IDS, fieldOf, itemOf, itemState, same, valuesOf } from './board.mjs';
export { carFields, combineCars, flakyRuns, manualCarValues, share, testsPassedPct } from './board-values.mjs';
// A train, car issue or PR number is its repository's: without it another deployment's PR would be read as this one's.
const MINE = ofRepo();
export { ensureTrainOption, ensureTrainOptionNamed, hasMark, KIND_MARKS, MANUAL_MARK, numberOf, optionName, orphanOption, placeOption, readTrainOptions, renameTrainOptions, sameName, TRAIN_MARK, trainDescription, trainLabel, withFlagsOf, withMark, withVersionOf } from './train-options.mjs';
const { Train, ...METRICS } = fieldTypes((f) => f.writer === 'metrics');
// Train last: mutationFor names each write by its place.
export const FIELDS = { ...METRICS, Train };

const num = (v) => (v == null || v === '' ? null : Number(v));

/** The values that differ from `current`, each a write the board module sends; an unknown clears its field. @returns {import('../lib/code-host/github/board.mjs').Write[]} */
export function writesFor({ fieldIds, values, current = null }) {
  return Object.entries(FIELDS).flatMap(([name, type], i) => {
    const fieldId = fieldIds[name];
    // Skipped, so a renamed field never blocks the others; projectFields warns (missingFields).
    if ((current && same(type, current[name], values[name])) || !fieldId) return [];
    return [{ key: `f${i}`, fieldId, type, value: values[name] ?? null }];
  });
}

export const mutationFor = ({ projectId, itemId, fieldIds, values, current = null }) => valuesMutation({ projectId, itemId, writes: writesFor({ fieldIds, values, current }) }) ?? '';

export const missingFields = ({ fieldIds, values }) => Object.keys(FIELDS).filter((name) => !fieldIds[name] && values[name] != null);

// Must read as signal.mjs `headOf` does; not imported, since signal.mjs imports this module.
export function kindOf(body) {
  const word = headWordOf(body, 'Kind');
  return word && Object.hasOwn(KIND_MARKS, word) ? word : 'standard';
}

function headWordOf(body, name) {
  const head = new RegExp(`^\\s*\\*\\*${name}(?::\\*\\*|\\*\\*\\s*:)[ \\t]*`, 'i'); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- name is a head-line name its callers write as a literal (Kind), never text from an issue
  const line = String(body ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split('\n')
    .find((l) => head.test(l));
  return line?.replace(head, '').match(/^[a-z][\w-]*/i)?.[0].toLowerCase() ?? null;
}

// Must read as signal.mjs `headOf().stateWord` does: never a line quoted in code (saidLine).
export const stateOf = (body) => saidLine(body, 'State')?.match(/^[a-z][\w-]*/i)?.[0].toLowerCase() ?? null;

const UNFINISHED = ['draft', 'ready', 'running'];

// An unfinished train is dated today, never by its issue's birthday, which sank it down the list.
export function startFallback({ body, createdAt, now = new Date(), facts = null }) {
  const day = (at) => local(at).slice(0, 10);
  return UNFINISHED.includes(facts ? facts.state : stateOf(body)) || !createdAt ? day(now) : day(createdAt);
}

const SHORT_VALUE_END = /\.\s|\.$|\s[—–]\s|\s\(/;

const bodyLine = (body, name, end = SHORT_VALUE_END) =>
  String(body ?? '')
    .split('\n')
    .map((l) => l.replace(/[*_`]/g, '').trim())
    .map((l) => l.match(new RegExp(`^${name}\\s*:\\s*(.+)$`, 'i'))?.[1]?.split(end)[0]?.trim()) // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- name is a body-line name its callers write as a literal (Short name, Manual), never text from an issue
    .find((v) => v && !/^</.test(v)) ?? null;

const rawBodyLine = (body, name) =>
  String(body ?? '')
    .split('\n')
    .map((l) => l.replace(/[*_`]/g, '').trim())
    .map((l) => l.match(new RegExp(`^${name}\\s*:\\s*(.+)$`, 'i'))?.[1]?.trim()) // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- name is a body-line name its callers write as a literal (Version), never text from an issue
    .find((v) => v && !/^</.test(v)) ?? null;

export function shortNameOf({ body, title }) {
  const raw = (
    bodyLine(body, 'Short name') ??
    String(title ?? '')
      .replace(/^Autopilot (session|train)(?: \d{4}-\d{2}-\d{2})?:\s*/i, '')
      .replace(/\s*\(.*$/, '')
  )
    .replace(/\s+/g, ' ')
    .trim();
  return cutName(raw);
}

// The Version line's leading number, read with versionToken as the signal and the release read it; else the cars' range.
export function trainVersionOf({ body, versions = [] }) {
  const token = versionToken(rawBodyLine(body, 'Version'));
  if (token && parse(token)) return token;
  return versionRange(versions);
}

export const VERSION_FORM = 'write the number first, then a full stop: **Version:** 0.5.x. …';

export const noVersionNote = (train) => `#${Number(train)}: its Version line gives no version, the label has none (${VERSION_FORM})`;

// `versions` null is unread: the label keeps its option's name, so only a given `name` is judged.
export function versionWarning({ train, issue, versions = [], facts = null, name = null }) {
  const state = facts ? facts.state : stateOf(issue?.body);
  if (!state || state === 'draft') return null;
  if (versionOfTrain({ issue, versions, facts })) return null;
  if (name != null) return labelHasVersion(name) ? null : noVersionNote(train);
  return versions == null ? unreadVersionNote(train) : noVersionNote(train);
}

export const unreadVersionNote = (train) => `#${Number(train)}: its Version line gives no version; its cars' versions were not read, so the label shows one only if they give it (${VERSION_FORM})`;

// The journal's row when it has one (its head lines are then a rendered copy, unread), else the issue's lines.
export function trainFacts({ train, issue, journal = null }) {
  const row = journal?.trains?.get(Number(train)) ?? null;
  if (row) {
    const parts = recordedFacts(row);
    return { recorded: true, journalRead: true, from: 'journal', state: row.state ?? null, ...parts, shortName: parts.shortName ?? shortNameOf({ body: '', title: issue?.title }) };
  }
  const body = issue?.body ?? null;
  return {
    recorded: false,
    journalRead: journal != null,
    from: journal != null ? 'issue' : 'issue (the journal unread)',
    state: stateOf(body),
    version: trainVersionOf({ body, versions: [] }),
    kind: kindOf(body),
    shortName: shortNameOf({ body, title: issue?.title }),
  };
}

export function versionOfTrain({ issue, versions = [], facts = null }) {
  if (!facts?.recorded) return trainVersionOf({ body: issue?.body, versions: versions ?? [] });
  return facts.version ?? trainVersionOf({ body: '', versions: versions ?? [] });
}

export const labelHasVersion = (name) => / · v\d[^·]* ·/u.test(String(name ?? ''));

// An entry with no `train` is matched by its owner being one of `issues`.
export function flagsOf(issues, registryText, { train = null } = {}) {
  const mine = new Set((issues ?? []).map(Number));
  const text = String(registryText ?? '');
  return [...text.matchAll(/owner:\s*['"]#(\d+)['"]/g)].filter((m) => {
    const start = text.lastIndexOf('{', m.index);
    const end = text.indexOf('}', m.index);
    const added = text.slice(Math.max(0, start), end < 0 ? text.length : end).match(/\btrain:\s*['"]#(\d+)['"]/)?.[1];
    return added != null && train != null ? Number(added) === Number(train) : mine.has(Number(m[1]));
  }).length;
}

export function readRegistry() {
  // none: the product flags nothing, which is read, not unreadable.
  if (product().flagRegistry === 'none') return '';
  try {
    return fs.readFileSync(`${REPO_ROOT}/${product().flagRegistry}`, 'utf8');
  } catch {
    return null;
  }
}

export function diffLinesOf({ pr, view, merge = null, diffImpl = diffFiles, warn = (s) => process.stderr.write(s) }) {
  const commit = view?.mergeCommit?.oid ?? merge;
  const lines = commit ? diffImpl(commit) : null;
  if (commit && !lines) warn(`== human equivalent: PR #${pr}: merge commit ${String(commit).slice(0, 8)} not readable with git; no moved lines found\n`);
  return lines;
}

export const GITHUB_FILE_CAP = 100;

// Only a list at GitHub's cap is completed from the diff: under it, the list is whole.
export function completeFiles(files = [], lines = null) {
  if (!Array.isArray(lines) || files.length < GITHUB_FILE_CAP) return { files, unlisted: 0 };
  const listed = new Set(files.map((f) => f.path));
  const past = lines.filter((l) => l.path && !listed.has(l.path)).map((l) => ({ path: l.path, additions: Number(l.additions ?? 0), deletions: Number(l.deletions ?? 0) }));
  return { files: [...files, ...past], unlisted: past.length };
}

export function roundsOf(reviews = []) {
  const own = reviews.filter((r) => !isTrainReview(r));
  return own.length ? Math.max(...own.map((r) => num(r.round) ?? 0)) : 0;
}

export const SESSION_TOKEN_COLUMNS = Object.freeze(LATE_COLUMNS.car_costs.filter((c) => c.startsWith('session_')));

/** @param {number[] | null} tokens  [input, cache write 5m, cache write 1h, cache read, output], null unknown */
export const sessionTokens = (tokens) => {
  const [input, w5, w1, read, output] = tokens ?? [];
  const values = tokens ? [input, w5 + w1, read, output] : [null, null, null, null];
  return Object.fromEntries(SESSION_TOKEN_COLUMNS.map((c, i) => [c, values[i]]));
};

const ZERO_TOKENS = sessionTokens([0, 0, 0, 0, 0]);

export const holdsSession = (row) => Boolean(row) && [row.session_requests, row.session_cost_usd, ...SESSION_TOKEN_COLUMNS.map((c) => row[c])].some((v) => num(v) != null && num(v) !== 0);

// A part the row lacks is unknown, never 0.
export function savedSession(row) {
  if (!row) return null;
  const cost = num(row.session_cost_usd);
  const tokens = SESSION_TOKEN_COLUMNS.map((c) => num(row[c]));
  const known = tokens.every((t) => t != null);
  if (cost == null && !known) return null;
  return { requests: Number(row.session_requests ?? 0), costUsd: cost ?? 0, unpriced: cost == null ? 1 : 0, unmapped: 0, tokens: known ? [tokens[0], tokens[1], 0, tokens[2], tokens[3]] : null };
}

/** One turn priced NULL makes the whole unknown, never a short sum (#1752). @param {Record<string, any>[]} rows */
export function turnSession(rows) {
  if (!rows?.length) return null;
  const costs = rows.map((r) => num(r.cost_usd));
  const unpriced = costs.includes(null);
  return { requests: rows.length, costUsd: unpriced ? 0 : costs.reduce((s, c) => s + c, 0), unpriced: unpriced ? 1 : 0, unmapped: 0, tokens: null };
}

/** The Claude session's tokens stay its own: a turn's are Codex's, in turn_usage. */
export const withTurns = (session, turns) => (!turns ? session : !session ? turns : { ...session, requests: session.requests + turns.requests, costUsd: session.costUsd + turns.costUsd, unpriced: session.unpriced + turns.unpriced });

export const turnsSql = (/** @type {number} */ issue) => `SELECT cost_usd FROM \`{{project}}.{{dataset}}.turn_usage_latest\` WHERE car_issue = ${Number(issue)} AND ${MINE}`;
/** @param {number} issue @param {{ token?: string, queryImpl?: typeof query } & import('./journal.mjs').From} [opts] */
export const readTurns = (issue, { token, queryImpl = query, from = 'write' } = {}) => queryImpl(turnsSql(issue), { token, from });

const UNMADE = /no such table|has no SQLite twin|Not found: (Table|View)/i;
const reasonOf = (/** @type {unknown} */ error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160);
const UNREAD_TURNS = Object.freeze({ requests: 0, costUsd: 0, unpriced: 1, unmapped: 0, tokens: null });

/**
 * A saved session only with no transcript and no turn (#1737): a car's saved one holds its turns already. A stood-in
 * query with no stood-in turns reads none. Unread turns make a live session's cost unknown (#1796).
 * @param {number} issue @param {{ mine: Record<string, any> | undefined, otherCosts: Record<string, any>[], sessionsImpl: typeof sessionUsage, turnsImpl?: typeof readTurns, read: { token?: string, queryImpl: typeof query, from: 'read' | 'write' } }} o
 */
async function developerSession(issue, { mine, otherCosts, sessionsImpl, turnsImpl, read }) {
  const live = (await sessionsImpl()).get(issue) ?? null;
  const turns = turnsImpl ?? (read.queryImpl === query ? readTurns : null);
  let used = null;
  try {
    used = turns ? turnSession(await turns(issue, read)) : null;
  } catch (error) {
    process.stderr.write(`== board fields: #${issue}'s turns not read (${reasonOf(error)}); ${live ? 'its session cost unknown' : 'the session its rows saved kept'}\n`);
    used = live ? UNREAD_TURNS : null;
  }
  if (live || used) return withTurns(live, used);
  const holder = holdsSession(mine) ? mine : otherCosts.filter(holdsSession).sort((a, b) => (num(b.session_requests) ?? 0) - (num(a.session_requests) ?? 0))[0];
  return savedSession(holder);
}

/**
 * Each write's run once (#1796), however many files it locks, so a write retried at its revision is a run of its own,
 * and each unanswered attempt (#1742); an author that ran unpriced makes it unknown. @param {Record<string, any>[]} rows
 */
export function authorCost(rows) {
  const runs = new Map((rows ?? []).map((r) => [[r.revision, r.state, r.author ?? '', r.commit ?? '', r.state === 'unanswered' ? r.path : '', r.recorded_at ?? ''].join(':'), r]));
  const costs = [...runs.values()].map((r) => (r.billing === 'none' ? 0 : num(r.cost_usd)));
  return costs.includes(null) ? null : costs.reduce((s, c) => s + c, 0);
}

// The raw table: its view keeps one write per revision's file, and two none writes at a revision share one (#1796).
export const authorSql = (/** @type {number} */ issue) => `SELECT revision, path, state, author, \`commit\`, recorded_at, cost_usd, billing FROM \`{{project}}.{{dataset}}.locked_tests\` WHERE car_issue = ${Number(issue)} AND ${ofRepo(null, { raw: true })}`;
/** @param {number} issue @param {{ token?: string, queryImpl?: typeof query } & import('./journal.mjs').From} [opts] */
export const readAuthorRuns = (issue, { token, queryImpl = query, from = 'write' } = {}) => queryImpl(authorSql(issue), { token, from });

/**
 * A journal with no locked_tests yet holds no author's run; any other failed read keeps the figure the car's rows hold,
 * an unknown one included (#1743).
 * @param {number} issue @param {{ newest: boolean, rows: (Record<string, any> | undefined)[], authorImpl?: typeof readAuthorRuns, read: { token?: string, queryImpl: typeof query, from: 'read' | 'write' } }} o
 */
async function authorCharge(issue, { newest, rows, authorImpl, read }) {
  const runs = authorImpl ?? (read.queryImpl === query ? readAuthorRuns : null);
  if (!newest || !runs) return 0;
  try {
    return authorCost(await runs(issue, read));
  } catch (error) {
    const reason = reasonOf(error);
    const unmade = UNMADE.test(reason);
    process.stderr.write(`== board fields: #${issue}'s test author not read (${reason}); ${unmade ? 'no locked test is journalled here yet: $0' : 'the figure its rows hold kept'}\n`);
    const held = rows.filter((r) => r && 'test_author_cost_usd' in r).map((r) => num(r.test_author_cost_usd));
    return unmade ? 0 : !held.length || held.includes(null) ? null : Math.max(...held);
  }
}

const fixed3 = (/** @type {number | null} */ v) => (v == null ? null : v.toFixed(3));

// A release PR's row has NO train_issue on purpose: the tools that read a train's cars by it would count it as a car.
export function costRow({ pr, car, reviews = [], tests = [], files = [], lines = null, head = car?.branch ?? null, session = null, author = 0, newest = true, recordedAt = new Date().toISOString() }) {
  const sum = (rows) => (rows.every((r) => num(r.cost_usd) != null) ? rows.reduce((s, r) => s + num(r.cost_usd), 0) : null);
  const review = sum(reviews);
  const test = sum(tests);
  // The session is the car issue's: on its newest PR only; unknown when a lane could not be mapped (a share would read as the whole).
  const mapped = session && !session.unmapped;
  const sessionCost = !newest ? 0 : mapped && !session.unpriced ? session.costUsd : null;
  // The author's runs are the car's, as its session is: on its newest PR only.
  const authorPart = newest ? author : 0;
  const parts = [review, test, sessionCost, authorPart];
  return {
    pr: Number(pr),
    recorded_at: recordedAt,
    source: 'project-fields',
    car_issue: car?.car_issue ?? null,
    review_cost_usd: fixed3(review),
    test_cost_usd: fixed3(test),
    session_requests: newest ? (session?.requests ?? null) : 0,
    session_cost_usd: fixed3(sessionCost),
    test_author_cost_usd: fixed3(authorPart),
    api_price_usd: parts.every((p) => p != null) ? parts.reduce((s, p) => s + p, 0).toFixed(3) : null,
    human_hours: humanHours({ files, lines, rounds: roundsOf(reviews), head }),
    ...(!newest ? ZERO_TOKENS : sessionTokens(mapped ? (session.tokens ?? null) : null)),
  };
}

/** @param {number} train @param {{ token?: string, queryImpl?: typeof query } & import('./journal.mjs').From} [opts] */
export async function trainVersions(train, { token, queryImpl = query, from = 'read' } = {}) {
  try {
    const rows = await queryImpl(`SELECT DISTINCT version FROM \`{{project}}.{{dataset}}.cars_latest\` WHERE train_issue = ${Number(train)} AND version IS NOT NULL AND ${MINE}`, { token, from });
    return rows.map((r) => String(r.version));
  } catch {
    return null;
  }
}

/** #1329: a row whose status cell, the last, reads `↪️ moved to #N` left the train: no roster, order or count has it. @param {string} line */
const movedOut =(line) => /^↪️?\s*moved\b/iu.test(line.split('|').slice(1, -1).at(-1)?.trim() ?? '');

export function planOrder(body, repo = thisRepo()) {
  const rows = [];
  for (const line of String(body ?? '').split('\n')) {
    const row = line.startsWith('|') && !movedOut(line) ? planRow(line, repo) : null;
    if (row) rows.push([row.place, row.car]);
  }
  return [...new Map(rows.sort((a, b) => a[0] - b[0]).map(([, issue]) => [issue, issue])).keys()];
}

// The plan table's cars in order, each with the title its car cell gives and the cars its "depends on" cell names.
export function planRoster(body, repo = thisRepo()) {
  const out = new Map();
  let column = null;
  for (const line of String(body ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, '').split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const at = cells.findIndex((c) => /^depends on$/i.test(c));
    if (at >= 0) column = at;
    const row = movedOut(line) ? null : planRow(line, repo);
    if (!row || out.has(row.car)) continue;
    const title = (cells[1] ?? '').replace(/^.*?#\d+\s*:?\s*/, '').replace(/\s*\(with [^)]*\)/g, '').trim() || null;
    const cell = column == null ? '' : (cells[column] ?? '');
    out.set(row.car, { place: row.place, car: row.car, title, depends: /^(?:[—–-]|none\b|$)/i.test(cell) ? [] : [...new Set(ownIssueRefs(cell, repo))] });
  }
  return [...out.values()].sort((a, b) => a.place - b.place).map(({ car, title, depends }) => ({ car, title, depends }));
}

// The one place a train issue's body is read for Train Guard.
/** #2293: `gh` passes its options on, so the reader's REST form is the transport's to take. */
export function readTrain(train, { gh = ghRouted } = {}) {
  // Every page: the first 100 alone hid a manual car past them.
  const { issue, nodes } = subIssuesOf(train, ['number', 'title', 'state'], { own: ['title', 'body', 'createdAt'], gh });
  return {
    title: issue.title,
    body: issue.body,
    createdAt: issue.createdAt,
    planned: planOrder(issue.body),
    roster: planRoster(issue.body),
    cars: nodes.map((n) => n.number),
    subIssues: nodes.map((n) => ({ number: n.number, title: n.title ?? null, open: n.state == null ? null : n.state === 'OPEN' })),
  };
}

// Every filed close-out by its train, each step as the close-out strip reads it and every numbered box as the closer does (#1113); throws when they cannot be read.
export const closeOutStates = ({ gh = ghText } = {}) => new Map([...readCloseOuts({ gh })].map(([train, c]) => [train, { number: c.number, steps: stepStates(c.body), boxes: boxesFrom(closeOutSteps(c.body)), open: c.open }]));

// relabel only when every input was read, so a failed read never renames it back.
export function labelOf({ train, issue, started, versions, registry = readRegistry(), manual = null, facts = null }) {
  const version = versionOfTrain({ issue, versions, facts });
  const recorded = facts?.recorded === true;
  const label = trainLabel({ kind: recorded ? facts.kind : kindOf(issue.body), started, shortName: recorded ? facts.shortName : shortNameOf(issue), version, flags: flagsOf([train, ...(issue.cars ?? [])], registry, { train }), manual: manual === true });
  // The registry is an input too: unread, it would strip the 🚩.
  return { label, relabel: versions != null && registry != null };
}

// Cut at the sentence's end only: cut at a bracket, "none left (except the cron)" read as done.
export const manualLineOf = (body) => bodyLine(String(body ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, ''), 'Manual', /\.\s|\.$/);

// `none` only as the whole line (or one closing word): "none until the release; then …" names a step.
export const manualLineDone = (line) => {
  const text = String(line ?? '').trim();
  return /^none(?:\s+(?:expected|left|needed|required|remaining|outstanding))?[.!]?$/i.test(text) || /^done\b/i.test(text);
};

export const UNRECORDED = 'the Manual line, its steps not in the journal: ';

// Never moves a mark: once the journal has the train, its Manual line is prose.
export function unrecordedLineNote({ train, issue, facts, steps }) {
  if (!facts?.recorded || steps == null || steps.length || !issue?.body) return null;
  const line = manualLineOf(issue.body);
  if (!line || manualLineDone(line)) return null;
  return `#${Number(train)}: its Manual line names steps ("${line.slice(0, 80)}") and the journal has none: record them with node rational-trains/train/manual-step.mjs --train ${Number(train)} --add "…", one per step`;
}

export const isManualCar = (title) => /\(manual\b/i.test(String(title ?? ''));

// Any input null was not read. manual: true when a step is known open, false when all read and none is, else null.
export function manualOf({ body = null, cars = null, migrations = null, functions = null, steps = [], recorded = false, state = null } = {}) {
  const open = [];
  const done = [];
  const unread = [];
  const step = (rule, what, isOpen, more = {}) => (isOpen ? open : done).push({ rule, what, ...more });
  if (body == null) unread.push('the train issue');
  else if (steps == null) unread.push('the journal');
  else if (!recorded) {
    const line = manualLineOf(body);
    if (line) step('line', line, !manualLineDone(line));
  }
  // No rows recorded is no step, never "unread", or every mark would stay for ever.
  for (const s of steps ?? []) step('step', `${s.stepId} "${s.title ?? s.stepId}"`, s.status === 'open', { step: s });
  if (cars == null) unread.push('the cars');
  else
    for (const car of cars) {
      if (car.title == null) unread.push(`#${car.number}'s title`);
      else if (isManualCar(car.title)) {
        if (car.open == null) unread.push(`#${car.number}'s state`);
        else step('car', `#${car.number}`, car.open);
      }
    }
  if (migrations == null) unread.push('the migrations');
  else
    for (const m of migrations) {
      if (m.applied == null) unread.push(`${m.file} on production`);
      else step('migration', m.file, !m.applied);
    }
  if (functions == null) unread.push('the Supabase functions');
  else
    for (const f of functions) {
      if (f.deployed == null) unread.push(`${f.name} on production`);
      else step('function', f.name, !f.deployed);
    }
  // Only an arrived train carries the mark; the steps are still listed.
  if (UNFINISHED.includes(state)) return { manual: false, withheld: state, open, done, unread };
  return { manual: open.length ? true : unread.length ? null : false, open, done, unread };
}

const repoPath = () => `repos/${config().repo}`;
const REST_CHANGE = { added: 'ADDED', removed: 'DELETED', renamed: 'RENAMED', modified: 'MODIFIED', copied: 'COPIED', changed: 'CHANGED' };

// Throws rather than return a list it is not sure of.
export function prFiles(prs, { gh = ghRouted } = {}) {
  const out = [];
  const numbers = [...new Set(prs.map(Number))].filter(Number.isFinite);
  for (let i = 0; i < numbers.length; i += 25) {
    const chunk = numbers.slice(i, i + 25);
    const parts = chunk.map((n) => `p${n}: pullRequest(number: ${n}) { merged mergedAt baseRefName files(first: 100) { totalCount nodes { path changeType } } }`);
    const r = readBatch(parts.join(' '), { gh });
    const repo = r?.data?.repository;
    if (r?.errors?.length || !repo) throw new Error(`the train's PRs could not be read (${r?.errors?.[0]?.message ?? 'no answer'})`);
    for (const n of chunk) {
      const pr = repo[`p${n}`];
      if (!pr?.files) throw new Error(`PR #${n} could not be read`);
      if (!pr.merged) continue;
      let files = pr.files.nodes.map((f) => ({ path: f.path, change: f.changeType }));
      if (pr.files.totalCount > files.length) {
        files = gh(['api', '--paginate', `${repoPath()}/pulls/${n}/files?per_page=100`, '--jq', '.[] | [.status, .filename] | @tsv'])
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split('\t'))
          .map(([status, path]) => ({ path, change: REST_CHANGE[status] ?? 'MODIFIED' }));
        if (files.length < pr.files.totalCount) throw new Error(`PR #${n}: ${files.length} of its ${pr.files.totalCount} files read`);
      }
      out.push(...files.map((f) => ({ pr: n, mergedAt: pr.mergedAt, base: pr.baseRefName ?? null, ...f })));
    }
  }
  return out;
}

// Throws rather than return a list it is not sure of.
export function branchPrs(branches, { gh = ghText } = {}) {
  const out = [];
  for (const branch of [...new Set(branches)].filter(Boolean)) {
    const text = gh(['api', '--paginate', `${repoPath()}/pulls?state=closed&base=${encodeURIComponent(branch)}&per_page=100`, '--jq', '.[] | select(.merged_at != null) | .number']);
    const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.every((l) => /^\d+$/.test(l))) throw new Error(`the PRs merged into ${branch} could not be read`);
    out.push(...lines.map(Number));
  }
  return [...new Set(out)];
}

const notFound = (error) => /HTTP 404|Not Found/i.test(`${error?.stderr ?? ''} ${error?.message ?? ''}`);

// Throws when unsure. A squash-merged branch left undeleted stays "ahead": its tip being a merged PR's head makes it main's.
export function truthRef(bases, { gh = ghText } = {}) {
  for (const branch of [...new Set(bases)].filter((b) => b && b !== 'main')) {
    let ahead;
    try {
      ahead = gh(['api', `${repoPath()}/compare/main...${branch}`, '--jq', '.ahead_by']);
    } catch (error) {
      if (notFound(error)) continue;
      throw error;
    }
    if (!/^\d+$/.test(String(ahead).trim())) throw new Error(`main...${branch} could not be compared`);
    if (Number(ahead) > 0 && !mergedTip(branch, { gh })) return branch;
  }
  return 'main';
}

export function mergedTip(branch, { gh = ghText } = {}) {
  const tip = String(gh(['api', `${repoPath()}/branches/${branch}`, '--jq', '.commit.sha'])).trim();
  if (!/^[0-9a-f]{40}$/.test(tip)) throw new Error(`${branch}'s tip could not be read`);
  const heads = JSON.parse(gh(['api', `${repoPath()}/pulls?state=closed&base=main&head=${config().repoOwner}:${branch}&per_page=100`, '--jq', '[.[] | select(.merged_at != null) | .head.sha]']) || 'null');
  if (!Array.isArray(heads)) throw new Error(`the PRs of ${branch} into main could not be read`);
  return heads.includes(tip);
}

export function namesAt(ref, dir, { gh = ghText } = {}) {
  try {
    return new Set(gh(['api', `${repoPath()}/contents/${dir}?ref=${ref}`, '--jq', '.[].name']).split('\n').map((l) => l.trim()).filter(Boolean));
  } catch (error) {
    if (notFound(error)) return new Set();
    throw error;
  }
}

const MIGRATION_NAME = /^((\d{14})_[a-z0-9_]+\.sql)$/;
const FUNCTION_NAME = /^([^_/][^/]*)\/./;
/** @param {string | null} dir @param {string} file */
const under = (dir, file) => (dir != null && file.startsWith(`${dir}/`) ? file.slice(dir.length + 1) : null);
/**
 * The folder is compared as text, never built into a pattern.
 * @param {{ migrations?: string | null, functions?: string | null }} [places]
 */
export function stepPatterns({ migrations = migrationsDir(), functions = functionsDir() } = {}) {
  /** @param {string | null} dir @param {RegExp} name */
  const matcher = (dir, name) => (/** @type {string} */ file) => {
    const rest = under(dir, file);
    return rest == null ? null : name.exec(rest);
  };
  return { migration: matcher(migrations, MIGRATION_NAME), fn: matcher(functions, FUNCTION_NAME) };
}

// A file deleted from a function's folder still needs it deployed; `_shared/` is no function (that goes on the Manual line).
export function trainSteps(files, patterns = stepPatterns()) {
  const byMerge = [...(files ?? [])].sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt));
  const migrations = new Map();
  const functions = new Map();
  for (const f of byMerge) {
    const m = patterns.migration(String(f.path));
    if (m && f.change === 'DELETED') migrations.delete(m[1]);
    else if (m && (f.change === 'ADDED' || f.change === 'RENAMED')) migrations.set(m[1], { file: m[1], version: m[2] });
    const fn = patterns.fn(String(f.path));
    if (fn) functions.set(fn[1], f.mergedAt);
  }
  return { migrations: [...migrations.values()], functions: [...functions].map(([name, since]) => ({ name, since })) };
}

/** @param {{ fetchImpl?: typeof fetch, token?: string }} [opts] */
export async function deployedFunctions({ fetchImpl = fetch, token } = {}) {
  const key = token ?? readToken();
  const res = await fetchImpl(`https://api.supabase.com/v1/projects/${PROJECTS.prod}/functions`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error('unexpected answer');
  const ms = (v) => (typeof v === 'number' ? v : /^\d+$/.test(String(v)) ? Number(v) : Date.parse(v));
  return new Map(list.map((f) => [String(f.slug), ms(f.updated_at)]));
}

// Never throws: what could not be read is unread, and the train issue unread reads nothing else.
/** @param {number} train @param {number[] | null | undefined} given @param {{ queryImpl: typeof query, token?: string } & import('./journal.mjs').From} o @returns {Promise<number[]>} */
async function storedPrs(train, given, { queryImpl, token, from }) {
  if (given === null) throw new Error('the store was not read');
  if (given) return given;
  if (queryImpl === query && !token) throw new Error('no token for the store');
  const rows = await queryImpl(`SELECT DISTINCT pr FROM \`{{project}}.{{dataset}}.cars_latest\` WHERE train_issue = ${Number(train)} AND ${MINE}`, { token, from });
  return rows.map((r) => Number(r.pr));
}

// `journal` and `stored` (the car PRs cars_latest holds) come read for many trains at once (#1332); null is a failed read.
/** @param {number} train @param {{ issue?: ReturnType<typeof readTrain> | null, gh?: typeof ghText, queryImpl?: typeof query, token?: string, ledgerImpl?: typeof checkLedgers, functionsImpl?: typeof deployedFunctions, journal?: import('../train/render.mjs').Journal | null, journalImpl?: typeof readJournal, stored?: number[] | null } & import('./journal.mjs').From} [opts] */
export async function readManual(train, { issue = null, gh = ghRouted, queryImpl = query, token, ledgerImpl = checkLedgers, functionsImpl = deployedFunctions, journal, journalImpl = readJournal, stored, from } = {}) {
  let read = issue;
  try {
    read ??= readTrain(train, { gh });
  } catch {
    return manualOf({});
  }
  let rows = journal;
  if (rows === undefined) {
    try {
      if (queryImpl === query && !token) throw new Error('no token for the journal');
      rows = await journalImpl([Number(train)], { token, queryImpl, from });
    } catch {
      rows = null;
    }
  }
  const facts = trainFacts({ train, issue: read, journal: rows });
  const inputs = { body: read.body ?? null, cars: Array.isArray(read.subIssues) ? read.subIssues : null, steps: rows ? rows.steps.get(Number(train)) ?? [] : null, recorded: facts.recorded, state: facts.state };
  try {
    stored = await storedPrs(train, stored, { queryImpl, token, from });
    const files = prFiles(stored, { gh });
    // Cross-checked on GitHub: a car whose row failed to write is not in the store, and its migration would not hold the mark.
    const branches = [...new Set([...(facts.version ? [`train/${facts.version}`] : []), ...files.map((f) => f.base)])].filter((b) => b && b !== 'main');
    const missed = branchPrs(branches, { gh }).filter((n) => !stored.includes(n));
    if (missed.length) files.push(...prFiles(missed, { gh }));
    let { migrations, functions } = trainSteps(files);
    // A step about a file the repo no longer has is no step (GraphQL names only a rename's new path).
    if (migrations.length || functions.length) {
      const ref = truthRef(files.map((f) => f.base), { gh });
      // A step is found only under a folder the product names, so neither is null here.
      if (migrations.length) {
        const have = namesAt(ref, /** @type {string} */ (migrationsDir()), { gh });
        migrations = migrations.filter((m) => have.has(m.file));
      }
      if (functions.length) {
        const have = namesAt(ref, /** @type {string} */ (functionsDir()), { gh });
        functions = functions.filter((f) => have.has(f.name));
      }
    }
    const attempt = async (read) => {
      try {
        return await read();
      } catch {
        return null;
      }
    };
    const prod = migrations.length ? (await attempt(() => ledgerImpl({ files: migrations.map((m) => ({ version: m.version, name: m.file })) })))?.envs?.prod : null;
    const ledger = Array.isArray(prod?.missing) ? prod.missing.map((x) => x.version) : null;
    const deployed = functions.length ? await attempt(() => functionsImpl()) : null;
    inputs.migrations = migrations.map((m) => ({ file: m.file, applied: ledger ? !ledger.includes(m.version) : null }));
    inputs.functions = functions.map((f) => {
      const since = Date.parse(f.since);
      const at = deployed?.get(f.name);
      // Absent on production: not deployed. A time that does not read: unread, never "not deployed".
      if (deployed == null || !Number.isFinite(since)) return { name: f.name, deployed: null };
      return { name: f.name, deployed: at === undefined ? false : Number.isFinite(at) ? at >= since : null };
    });
  } catch {
  }
  const reading = manualOf(inputs);
  // #907 L12: owed until recorded, and still never a mark (unrecordedLineNote).
  if (unrecordedLineNote({ train, issue: read, facts, steps: inputs.steps })) reading.unread.push(`${UNRECORDED}${manualLineOf(read.body)}`);
  return { ...reading, facts };
}

/** @param {number} train @param {{ token?: string, queryImpl?: typeof query } & import('./journal.mjs').From} [opts] */
export async function trainStart(train, { token, queryImpl = query, from = 'read' } = {}) {
  const [row] = await queryImpl(`SELECT FORMAT_TIMESTAMP('%Y-%m-%d', MIN(opened_at), '${timeZone()}') AS started FROM \`{{project}}.{{dataset}}.cars_latest\` WHERE train_issue = ${Number(train)} AND ${MINE}`, { token, from });
  return row?.started ?? null;
}

/** Its mark is written from what it reads, so it reads the write store (#1445). @param {number} train @param {{ gh?: typeof ghText, token?: string, manualImpl?: typeof readManual }} [opts] */
export async function markTrain(train, { gh = ghText, token, manualImpl = readManual } = {}) {
  const { manual } = await manualImpl(Number(train), { gh, token, from: 'write' });
  if (manual == null || !boardOn()) return { manual, renamed: false };
  const renamed = renameTrainOptions((o) => (isTrain(o, train) ? withMark(o.name, manual === true) : null), { gh });
  return { manual, renamed: renamed.size > 0 };
}

export { parentOf };

// Never throws. With post, its train's mark follows at once: closing the car was seen only by the next relabel.
/** @param {number} issue @param {{ post?: boolean, gh?: typeof ghText, queryImpl?: typeof query, sessionsImpl?: typeof sessionUsage, recordImpl?: typeof record, token?: string, train?: number, markImpl?: typeof markTrain }} [opts] */
export async function manualCarFields(issue, { post = false, gh = ghRouted, queryImpl = query, sessionsImpl = sessionUsage, recordImpl = record, token, train, markImpl = markTrain } = {}) {
  try {
    const n = Number(issue);
    const auth = token ?? (queryImpl === query ? gcloudToken() : undefined);
    const { closedAt } = JSON.parse(gh(['issue', 'view', String(n), '--json', 'closedAt']));
    const events = await queryImpl(`SELECT event_id, stage, ts, detail FROM \`{{project}}.{{dataset}}.car_events_latest\` WHERE detail = '#${n}' AND stage IN ('status_in_progress', 'status_ready', 'status_done') AND ${MINE}`, { token: auth, from: 'write' });
    const observed = post ? await observeStatus(n, { gh, recordImpl, source: 'project-fields' }) : null;
    const session = (await sessionsImpl()).get(n) ?? null;
    const values = manualCarValues({ events: [...events.map((e) => ({ ...e, ts: bqIso(e.ts) })), ...(observed ? [observed] : [])], closedAt, session });
    if (!post) return { ok: true, values, issue: n };
    if (!boardOn()) return { ok: true, values, issue: n, board: 'off' };
    const { projectId, fieldIds } = boardFields({ gh });
    const { id: itemId, values: current } = itemState(n, { gh });
    writeValues({ projectId, itemId, writes: writesFor({ fieldIds, values: { ...values, Train: current.Train ?? null }, current }) }, { gh });
    let mark = null;
    try {
      const of = train ?? parentOf(n, { gh });
      if (of) mark = { train: Number(of), ...(await markImpl(Number(of), { gh, token: auth })) };
    } catch (error) {
      process.stderr.write(`== board fields: manual car #${n}: its train's mark not checked (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); train-marks.mjs --train <N> --post sets it\n`);
    }
    return { ok: true, values, issue: n, mark };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== board fields: manual car #${issue} not ${post ? 'written' : 'read'} (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}

// Never throws. A backstop for a session that forgot `--car N`.
/** @param {number} train @param {{ gh?: typeof ghText, queryImpl?: typeof query, token?: string, fill?: typeof manualCarFields }} [opts] */
export async function fillManualCars(train, { gh = ghText, queryImpl = query, token, fill = manualCarFields } = {}) {
  if (!boardOn()) return [];
  try {
    const auth = token ?? (queryImpl === query ? gcloudToken() : undefined);
    // Every page: with no per_page GitHub gives 30.
    const subs = gh(['api', '--paginate', `repos/${config().repo}/issues/${Number(train)}/sub_issues?per_page=100`, '--jq', '.[] | {number, state}'])
      .split('\n')
      .filter((l) => l.trim())
      .flatMap((l) => [JSON.parse(l)].flat());
    const closed = subs.filter((s) => s.state === 'closed').map((s) => Number(s.number));
    if (!closed.length) return [];
    const withPr = new Set((await queryImpl(`SELECT DISTINCT car_issue FROM \`{{project}}.{{dataset}}.cars_latest\` WHERE car_issue IN (${closed.join(', ')}) AND ${MINE}`, { token: auth, from: 'write' })).map((r) => Number(r.car_issue)));
    const filled = [];
    for (const n of closed.filter((c) => !withPr.has(c))) {
      if (itemState(n, { gh }).values.Live) continue;
      const r = await fill(n, { post: true, gh, token: auth, train: Number(train) });
      if (r.ok) filled.push(n);
    }
    return filled;
  } catch (error) {
    process.stderr.write(`== board fields: manual cars of #${train} not checked (${String(error?.message ?? error).split('\n')[0].slice(0, 160)})\n`);
    return [];
  }
}

// Never throws. With no board the journal holds every move already.
/** @param {number} issue @param {{ gh?: typeof ghText, recordImpl?: typeof record, source?: string }} [opts] */
export async function observeStatus(issue, { gh = ghText, recordImpl = record, source } = {}) {
  if (!boardOn()) return null;
  try {
    const seen = readStatus(issue, { gh });
    if (!STAGE_OF[seen.status] || !seen.updatedAt) return null;
    const row = statusEvent({ issue, status: seen.status, ts: seen.updatedAt, source, observed: true });
    if (row) await recordImpl({ car_events: [row] });
    return row ? { event_id: row.event_id, stage: row.stage, ts: row.ts, detail: row.detail } : null;
  } catch {
    return null;
  }
}

// #1328: priced before any figure reads them, and overlaid: the store may not serve the price yet.
/** @typedef {typeof import('./backfill-test-runs.mjs').priceRuns} PriceRuns */
/** Imported only when a run needs it: the health tools read this module. @template {Record<string, any>} T @param {T[]} tests @param {{ post: boolean, priceImpl?: PriceRuns, token?: string }} o */
async function pricedTests(tests, { post, priceImpl, token }) {
  if (!post || !tests?.some((t) => t.build_id && t.cost_usd == null)) return tests;
  const { priced } = await (priceImpl ?? (await import('./backfill-test-runs.mjs')).priceRuns)(tests, { token });
  return tests.map((t) => (priced.has(t.run_id) ? { ...t, cost_usd: priced.get(t.run_id) } : t));
}

/** The car's train as the board's option; an undefined id: the field is full (#2574). */
async function carTrain(train, { openedAt, projectId, fields, gh, startImpl, versionsImpl, manualImpl, queryImpl, read }) {
  const issue = readTrain(train, { gh });
  const fromStore = await startImpl(train, read);
  const started = fromStore ?? local(openedAt ?? new Date().toISOString()).slice(0, 10);
  const versions = fromStore ? await versionsImpl(train, read) : null;
  const { manual, facts = null } = await manualImpl(train, { issue, gh, queryImpl, ...read });
  const option = ensureTrainOptionNamed({ projectId, fields, train, ...labelOf({ train, issue, started, versions, manual, facts }), manual, gh });
  return { id: option?.id, warning: versionWarning({ train, issue, versions, facts, name: option?.name }) };
}

// Never throws.
/** @param {number} pr @param {{ post?: boolean, gh?: typeof ghText, readCarImpl?: typeof readCar, startImpl?: typeof trainStart, versionsImpl?: typeof trainVersions, queryImpl?: typeof query, sessionsImpl?: typeof sessionUsage, turnsImpl?: typeof readTurns, authorImpl?: typeof readAuthorRuns, recordImpl?: typeof record, manualImpl?: typeof readManual, diffImpl?: typeof diffFiles, priceImpl?: PriceRuns, token?: string }} [opts] */
export async function projectFields(pr, { post = false, gh = ghRouted, readCarImpl = readCar, startImpl = trainStart, versionsImpl = trainVersions, queryImpl = query, sessionsImpl = sessionUsage, turnsImpl, authorImpl, recordImpl = record, manualImpl = readManual, diffImpl = diffFiles, priceImpl, token } = {}) {
  try {
    const auth = token ?? (readCarImpl === readCar ? gcloudToken() : undefined);
    const from = 'write';
    const data = await readCarImpl(pr, { token: auth, from });
    data.tests = await pricedTests(data.tests, { post, priceImpl, token: auth });
    /** @type {Record<string, unknown>} */
    const values = carFields(data);
    const issue = data.car.car_issue;
    if (!post) {
      // The dry run shows what --post writes: over all the issue's PRs.
      const others = issue == null ? [] : await queryImpl(`SELECT pr FROM \`{{project}}.{{dataset}}.cars_latest\` WHERE car_issue = ${Number(issue)} AND pr != ${Number(pr)} AND ${MINE}`, { token: auth, from });
      if (others.length) Object.assign(values, combineCars([data, ...(await Promise.all(others.map((o) => readCarImpl(Number(o.pr), { token: auth, from }))))]));
      return { ok: true, values, issue };
    }
    if (!issue) throw new Error(`PR #${pr} closes no issue: no board item to fill`);
    const observed = await observeStatus(issue, { gh, recordImpl, source: 'project-fields' });
    if (observed) {
      data.events = [...(data.events ?? []), observed];
      Object.assign(values, timings(data.events));
    }
    const view = JSON.parse(gh(['pr', 'view', String(pr), '--json', 'files,headRefName,mergeCommit']));
    const head = view.headRefName ?? data.car.branch;
    const lines = isReleaseHead(head) ? null : diffLinesOf({ pr, view, merge: data.car.merge_commit, diffImpl });
    const { files } = completeFiles(view.files ?? [], lines);
    // The OTHER PRs only: this one's row, streamed seconds ago, may not be readable yet.
    const T = '`{{project}}.{{dataset}}';
    const [others, otherCosts, [mine]] = await Promise.all([
      queryImpl(`SELECT pr, opened_at FROM ${T}.cars_latest\` WHERE car_issue = ${Number(issue)} AND pr != ${Number(pr)} AND ${MINE}`, { token: auth, from }),
      queryImpl(`SELECT * FROM ${T}.car_costs_latest\` WHERE car_issue = ${Number(issue)} AND pr != ${Number(pr)} AND ${MINE}`, { token: auth, from }),
      // Every column: a table without the token columns yet (before setup.sh --tables) refuses them by name.
      queryImpl(`SELECT * FROM ${T}.car_costs_latest\` WHERE pr = ${Number(pr)} AND ${MINE}`, { token: auth, from }),
    ]);
    if (others.length) {
      const rest = (await Promise.all(others.map((o) => readCarImpl(Number(o.pr), { token: auth, from })))).map((d) => (observed ? { ...d, events: [...(d.events ?? []), observed] } : d));
      Object.assign(values, combineCars([data, ...rest]));
    }
    const openedAt = (v) => bqMs(v) ?? 0;
    const newest = others.every((o) => openedAt(o.opened_at) <= openedAt(data.car.opened_at));
    const session = newest ? await developerSession(Number(issue), { mine, otherCosts, sessionsImpl, turnsImpl, read: { token: auth, queryImpl, from } }) : null;
    const author = await authorCharge(Number(issue), { newest, rows: [mine, ...otherCosts], authorImpl, read: { token: auth, queryImpl, from } });
    const costs = costRow({ pr, car: data.car, reviews: data.reviews, tests: data.tests, files, lines, head, session, author, newest });
    // Older PRs' rows are rewritten with session and author 0 (null included): the newest PR carries the whole of both. A
    // late column the table has not yet is not in the row, and asks for nothing.
    const zeroed = newest
      ? otherCosts
          .filter((o) => o.session_cost_usd == null || Number(o.session_cost_usd) !== 0 || LATE_COLUMNS.car_costs.some((c) => c in o && (o[c] == null || Number(o[c]) !== 0)))
          .map((o) => {
            const api = [o.review_cost_usd, o.test_cost_usd].every((v) => v != null) ? (Number(o.review_cost_usd) + Number(o.test_cost_usd)).toFixed(3) : null;
            return { pr: Number(o.pr), recorded_at: costs.recorded_at, source: 'project-fields', car_issue: Number(issue), review_cost_usd: o.review_cost_usd, test_cost_usd: o.test_cost_usd, session_requests: 0, session_cost_usd: '0.000', test_author_cost_usd: '0.000', api_price_usd: api, human_hours: o.human_hours == null ? null : Number(o.human_hours), ...ZERO_TOKENS };
          })
      : [];
    const wrote = await recordLate({ car_costs: [costs, ...zeroed] }, { what: `PR #${pr}'s costs`, recordImpl });
    if (!wrote.ok) throw new Error(`car_costs not written (${wrote.error})`);
    // The car summary that follows reads these rows before BigQuery may serve them.
    rememberCostRows([costs, ...zeroed]);
    const rows = [...otherCosts.map((o) => zeroed.find((z) => z.pr === Number(o.pr)) ?? o), costs];
    // Another PR with no row yet makes the totals unknown, never a partial sum.
    const unpriced = others.some((o) => !otherCosts.some((c) => Number(c.pr) === Number(o.pr)));
    Object.assign(values, costTotals(rows, { unpriced }));
    if (!boardOn()) return { ok: true, values, issue, missing: [], warning: null, board: 'off' };
    const { projectId, fields, fieldIds } = boardFields({ gh });
    const train = data.car.train_issue;
    let warning = null;
    if (train) {
      const labelled = await carTrain(train, { openedAt: data.car.opened_at, projectId, fields, gh, startImpl, versionsImpl, manualImpl, queryImpl, read: { token: auth, from } });
      values.Train = labelled.id;
      warning = labelled.warning;
      fieldIds.Train ??= fieldOf(fieldList({}, { gh }), 'Train')?.id;
    } else values.Train = null;
    const { id: itemId, values: current } = itemState(issue, { gh });
    // A full Train field (#2574) keeps the item's Train; null clears it.
    if (values.Train === undefined) values.Train = current?.Train ?? null;
    // The release's stamp lives on the board only: an unknown here keeps it.
    if (values.Version == null && current?.Version != null) values.Version = current.Version;
    const missing = missingFields({ fieldIds, values });
    if (missing.length) process.stderr.write(`== board fields: PR #${pr}: the board has no field ${missing.map((m) => `"${m}"`).join(', ')} (renamed on the board?); the others were written\n`);
    writeValues({ projectId, itemId, writes: writesFor({ fieldIds, values, current }) }, { gh });
    return { ok: true, values, issue, missing, warning };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== board fields: PR #${pr} not ${post ? 'written' : 'read'} (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { pr: { type: 'string', multiple: true, default: [] }, car: { type: 'string', multiple: true, default: [] }, post: { type: 'boolean', default: false } } });
  if (!a.pr.length && !a.car.length) {
    process.stderr.write('usage: project-fields.mjs --pr N [--pr M ...] | --car <issue with no PR> [--post]\n');
    process.exit(2);
  }
  for (const car of a.car) {
    const r = await manualCarFields(Number(car), { post: a.post });
    if (r.ok) console.log(`== manual car #${car}: ${JSON.stringify(r.values)}`);
  }
  for (const pr of a.pr) {
    const r = await projectFields(Number(pr), { post: a.post });
    if (r.ok) console.log(`== PR #${pr} → #${r.issue}: ${JSON.stringify(r.values)}`);
    if (r.warning) console.log(`!! ${r.warning}`);
  }
}
