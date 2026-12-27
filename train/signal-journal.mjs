import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ofRepo, TRAIN_STATES as STATES, trainStateRow } from '../quality/journal.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { record } from '../quality/record.mjs';
import { config } from '../lib/config.mjs';
import { bqIso } from '../lib/time.mjs';
import { primaryCheckout } from '../lib/settings.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { LEAVE, watchSaid } from './arrival.mjs';
import { ofThisRepo } from './board-id.mjs';
import { firstLine } from '../lib/command-result.mjs';
import { placesOf } from './dispatch-cron.mjs';
import { byVersion, previousTrain } from './holds.mjs';
import { label } from './signal-post.mjs';
import { compare, parse } from './versions.mjs';
import { answerOf, restPages } from '../quality/gh/pages.mjs';
import { boardPage } from '../lib/code-host/github/board.mjs';

/** One read of `trains_latest`, its twin on SQLite: no view of views (#2311). */
export const DISCOVERY_SQL = () => `SELECT train_issue, state, state_at, kind, short_name, version FROM \`{{project}}.{{dataset}}.trains_latest\` WHERE ${ofRepo()}`;

/** The index of trains: throws when the journal cannot be read, never an empty index. @param {{ read?: typeof querySync, from?: 'read' | 'write' }} [o] */
export function journalIndex({ read = querySync, from = 'read' } = {}) {
  return from === 'write' ? read(DISCOVERY_SQL(), { from }) : read(DISCOVERY_SQL());
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
/** The status gh puts on its second line is kept. */
const oneLine = (error) => String(error?.message ?? error).replace(/\s+/g, ' ').trim().slice(0, 300);

/**
 * #2311: the trains as the journal's write store has them, no body: the discovery every reader selects its bodies from.
 * @param {{ read?: typeof querySync, clock?: () => number }} [o]
 */
export function discoverTrains({ read = querySync, clock = Date.now } = {}) {
  const t0 = clock();
  let index;
  try {
    index = journalIndex({ read, from: 'write' });
  } catch (error) {
    throw new Error(`the journal's trains (trains_latest, its write store) could not be read after ${seconds(clock() - t0)}: ${oneLine(error)}`);
  }
  const rows = index.map((r) => ({ number: Number(r.train_issue), state: STATES.includes(r.state) ? r.state : null, kind: r.kind ?? null, version: r.version && parse(String(r.version)) ? String(r.version) : null, shortName: r.short_name ?? null, stateAt: bqIso(r.state_at) ?? null })).filter((r) => Number.isInteger(r.number) && r.number > 0);
  return { rows, ms: clock() - t0, journal: index.journal ?? null };
}

/** #2311: a failed GitHub read names its call and how long it ran. @param {(args: string[], ...rest: any[]) => string} gh */
export function timedGh(gh, clock = Date.now) {
  return (/** @type {string[]} */ args, /** @type {any[]} */ ...rest) => {
    const t0 = clock();
    try {
      return gh(args, ...rest);
    } catch (error) {
      throw new Error(`${callOf(args)} failed after ${seconds(clock() - t0)}: ${oneLine(error)}`);
    }
  };
}

/** @param {string[]} args */
function callOf(args) {
  const q = args.find((a) => String(a).startsWith('query='));
  const root = q ? /^query\s*(?:\([^)]*\))?\s*\{\s*(\w+)/.exec(q.slice(6))?.[1] : null;
  return `gh ${args.filter((a) => !String(a).startsWith('query=')).join(' ').slice(0, 160)}${root ? ` (${root})` : ''}`;
}

/** #2216: a REST issue in the shape `trainOf` reads, with its board item when one was read; its sub-issues are read apart. */
function restIssue(r, item = null) {
  const repo = r.repository?.full_name ?? String(r.repository_url ?? '').match(/\/repos\/([^/]+\/[^/]+)$/)?.[1];
  return { number: Number(r.number), title: r.title ?? '', state: String(r.state ?? '').toUpperCase(), body: r.body ?? '', id: r.node_id, ...(repo ? { repository: { nameWithOwner: repo } } : {}), projectItems: { nodes: item ? [item] : [] }, subIssues: { nodes: [] } };
}

/** GitHub's search answers 1,000 results at most. */
const SEARCH_PAGES = 10;

/** #2311: one page of a title search, numbers and titles only: no body crosses the wire. `whole`: its REST twin reads every page. */
function searchPage(gh, q, { first, after = null, whole = false }) {
  const query = `query { search(query: ${JSON.stringify(q)}, type: ISSUE, first: ${first}${after ? `, after: ${JSON.stringify(after)}` : ''}) { issueCount pageInfo { hasNextPage endCursor } nodes { ... on Issue { number title state repository { nameWithOwner } } } } }`;
  const twin = after ? null : searchTwin(q, first, whole);
  const s = answerOf(gh(['api', 'graphql', '-f', `query=${query}`], undefined, { twinOf: () => twin }), `the search ${q}`)?.data?.search;
  if (!Array.isArray(s?.nodes)) throw new Error(`the search ${q} was not answered: a train may be past it`);
  return { count: Number(s.issueCount), next: s.pageInfo?.hasNextPage ? s.pageInfo.endCursor : null, nodes: s.nodes.filter((n) => n?.number).map((n) => ({ number: Number(n.number), title: n.title ?? '', state: String(n.state ?? '').toUpperCase(), ...(n.repository?.nameWithOwner ? { repository: { nameWithOwner: n.repository.nameWithOwner } } : {}) })) };
}

/**
 * #2293: the search over REST (`search/issues`) in GraphQL's answer, every page where `whole`, else its first `first`;
 * a page GitHub marks incomplete is unreadable, never a shorter list.
 * @param {string} q @param {number} first @param {boolean} whole @returns {import('../quality/gh/twin-parts.mjs').Compound}
 */
function searchTwin(q, first, whole) {
  const sorted = / sort:updated-desc\b/.test(q);
  const url = `search/issues?q=${encodeURIComponent(q.replace(/ sort:updated-desc\b/, ''))}${sorted ? '&sort=updated&order=desc' : ''}&per_page=${whole ? 100 : first}`;
  return {
    compound: (call) => {
      const pages = whole ? restPages(call, url) : [answerOf(call(['api', url]), `the search ${q}`)];
      if (!pages.length || pages.some((p) => p?.incomplete_results !== false || !Array.isArray(p.items))) throw new Error(`the search ${q} was answered incomplete: a train may be past it`);
      const items = pages.flatMap((p) => p.items).filter((i) => !i.pull_request).slice(0, whole ? undefined : first);
      const nodes = items.map((i) => ({ number: i.number, title: i.title, state: String(i.state).toUpperCase(), repository: { nameWithOwner: String(i.repository_url ?? '').replace(/^.*\/repos\//, '') } }));
      return JSON.stringify({ data: { search: { issueCount: pages[0].total_count, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
    },
  };
}

/** A count the pages did not reach (the 1,000-result cap among them) is unreadable. */
function searchAll(gh, q) {
  const nodes = [];
  let page = { count: NaN, next: null, nodes: [] };
  for (let i = 0, after = null; i < SEARCH_PAGES; i++, after = page.next) {
    page = searchPage(gh, q, { first: 100, after, whole: true });
    nodes.push(...page.nodes);
    if (!page.next) break;
  }
  const count = Number.isFinite(page.count) ? page.count : NaN;
  if (!Number.isFinite(count) || new Set(nodes.map((n) => n.number)).size < count) throw new Error(`the search ${q} was read only in part (${nodes.length} of ${Number.isFinite(count) ? count : 'no count'}): a train may be past it`);
  return nodes;
}

/**
 * #2311: the open title search whole and the closed one's newest `size`, metadata alone; a body is read by number,
 * only for a train discovery did not key. `full`: the closed page was full, so a train may be past it.
 */
function titleSearches(gh, title, size) {
  const open = searchAll(gh, `repo:${config().repo} is:issue is:open in:title "${title}"`);
  const closed = searchPage(gh, `repo:${config().repo} is:issue is:closed in:title "${title}" sort:updated-desc`, { first: size }).nodes;
  return { open, closed, full: closed.length >= size };
}

const finished = (r) => r.state === 'arrived' || r.state === 'closed';

/**
 * #2311: the signal's bodies: every open train and every one not finished whatever its issue's closure, each ready one's
 * previous train by the journal's states, the highest finished (guard A2), every train only a title found, and `keep`
 * (the saved state's `onTheWay`).
 * @param {{ onTheWay?: unknown } | null} [saved] @returns {(rows: { number: number, state: string | null, version: string | null, open?: boolean }[]) => number[]}
 */
export const signalWant = (saved = null) => (rows) => {
  const out = new Set((Array.isArray(saved?.onTheWay) ? saved.onTheWay : []).map(Number).filter(Number.isInteger));
  // A finished train whose version discovery does not know may be anyone's previous train.
  for (const r of rows) if (!finished(r) || r.open === true || !r.version) out.add(r.number);
  for (const c of rows.filter((r) => r.state === 'ready')) out.add(previousTrain(rows, c)?.number);
  out.add(rows.filter((r) => finished(r) && r.version).sort(byVersion).at(-1)?.number);
  out.delete(undefined);
  return [...out];
};

/** #2311: the grill's brief and the make-up's vehicles: every draft, ready and running train, and an open one only a title found. */
export const formedWant = (rows) => rows.filter((r) => ['draft', 'ready', 'running'].includes(r.state ?? '') || (r.state == null && r.open !== false)).map((r) => r.number);

/** #2216: the open issues labelled `blocks-trains`; a pull request with the label is no blocker. */
export const restBlockers = (gh) =>
  restPages(gh, `repos/${config().repo}/issues?state=open&labels=blocks-trains&per_page=100`)
    .flat()
    .filter((i) => i?.number && !i.pull_request)
    .map((i) => ({ number: i.number }));

/** GitHub caps a page at 100 items; past these pages the board is read only in part. */
const BOARD_PAGES = 50;

/** An item's row, or null: one with no Train state is no train, and another repository's issue never stands for this one's of its number. */
function boardRow(i, board, valuesOf) {
  if (!i?.content?.number || !ofThisRepo(i.content)) return null;
  const v = valuesOf({ ...i, project: { id: board } });
  const version = String(v.Version ?? '').trim().replace(/^v/i, '');
  return v['Train state'] == null ? null : { number: Number(i.content.number), state: STATES.includes(v['Train state']) ? v['Train state'] : null, kind: null, version: parse(version) ? version : null, open: i.content.state === 'OPEN' };
}

/** #2311: with the journal off, the board's items that carry a Train state, their state and Version alone (`valuesOf`, the signal's boardOf): no body. */
function boardRows(gh, board, valuesOf) {
  const rows = [];
  let after = null;
  for (let page = 0; page < BOARD_PAGES; page++) {
    const items = boardPage(gh, board, after);
    rows.push(...items.nodes.map((i) => boardRow(i, board, valuesOf)).filter((r) => r != null));
    if (!items.pageInfo?.hasNextPage) return rows;
    after = items.pageInfo.endCursor;
  }
  throw new Error(`the board's items were read only in part (${BOARD_PAGES * 100} of more): a train may be past them`);
}

/**
 * #2311: the trains without a body, the journal's (the board's with the journal off), each open one marked by the
 * title search, and those only a title found. `full`: the closed title page was full.
 */
export function discovery(gh, { board, read, journal, valuesOf, title, size }) {
  const found = journal ? discoverTrains({ read }) : { rows: boardRows(gh, board, valuesOf), journal: null };
  const rows = new Map(found.rows.map((r) => /** @type {[number, any]} */ ([r.number, r])));
  const { open, closed, full } = titleSearches(gh, title, size);
  for (const n of open) if (rows.has(n.number)) rows.get(n.number).open = true;
  const titled = new Map([...open, ...closed].filter((n) => !rows.has(n.number) && ofThisRepo(n)).map((n) => /** @type {[number, any]} */ ([n.number, { number: n.number, state: null, kind: null, version: null, open: n.state === 'OPEN' }])));
  return { found, rows, titled, full };
}

/** #2311: the bodies `want` picks, by number; one only a title found is placed by its body (`d.place`), and whatever its place needs is read too. */
function bodiesOf(gh, want, { rows, titled, place }, issues = new Map()) {
  const read = (/** @type {number[]} */ numbers) => numbers.forEach((n) => issues.has(n) || issues.set(n, issueByNumber(gh, n, { lost: !rows.has(n) && !titled.has(n) })));
  read(want([...rows.values(), ...titled.values()]));
  read(want([...rows.values(), ...[...titled.values()].map((r) => (issues.get(r.number) ? { ...r, ...place(issues.get(r.number).body) } : r))]));
  return issues;
}

/** How long a tick waits for the row of a move whose State line it has seen. */
const SETTLE_MS = 5_000;

/** The trains whose State line and row name two states. @returns {number[]} */
const apart = (issues, { rows, place }) =>
  [...issues].filter(([n, issue]) => {
    const [line, row] = [issue && place(issue.body).state, rows.get(n)?.state];
    return line && row && line !== row;
  }).map(([n]) => n);

const told = (row) => [row?.state, row?.kind, row?.version].join(' ');

/** The journal's trains read again into `d`, each keeping the closure its title search found. @returns {number[]} those whose row is another now */
function rediscover(d, read) {
  d.found = discoverTrains({ read });
  const changed = d.found.rows.filter((r) => told(r) !== told(d.rows.get(r.number))).map((r) => r.number);
  for (const r of d.found.rows) {
    const open = (d.rows.get(r.number) ?? d.titled.get(r.number))?.open;
    d.rows.set(r.number, open == null ? r : { ...r, open });
    d.titled.delete(r.number);
  }
  return changed;
}

/**
 * #2616: the bodies `want` picks. `--set-state` edits the line before it writes the row, so with a `pause` two that
 * differ are read once more after it, the index first; what still differs is a disagreement.
 * @param {(args: string[], ...rest: any[]) => string} gh @param {(rows: any[]) => number[]} want @param {any} d
 * @param {{ read?: typeof querySync, pause?: ((ms: number) => unknown) | null }} o
 */
export function settledBodies(gh, want, d, { read, pause }) {
  const issues = bodiesOf(gh, want, d);
  if (!pause) return issues;
  const moving = apart(issues, d);
  if (!moving.length) return issues;
  pause(SETTLE_MS);
  // A row that changed during the pause stands beside a body read before it.
  const again = [...moving, ...rediscover(d, read).filter((n) => issues.has(n))];
  for (const n of again) issues.delete(n);
  return bodiesOf(gh, (rows) => [...again, ...want(rows)], d, issues);
}

/** #2311: one train's issue by number over REST, its body with it; a pull request of that number is none. `lost`: one discovery no longer finds (a saved on-the-way train), read if it can be. */
function issueByNumber(gh, n, { lost = false } = {}) {
  try {
    const r = answerOf(gh(['api', `repos/${config().repo}/issues/${Number(n)}`]), `#${n}`);
    return r?.number && !r.pull_request ? restIssue(r) : null;
  } catch (error) {
    if (lost) return null;
    throw error;
  }
}

/** #2311: the journal's row, and the body's head, that do not agree; a draft's version is provisional, so a draft on both sides is never asked. @returns {string[]} */
export function disagreement(t) {
  const row = t.row;
  if (!row || (row.state === 'draft' && t.state === 'draft')) return [];
  const out = [];
  if (t.stateFrom === 'line' && row.state && row.state !== t.state) out.push(`its State line says ${t.state}, the journal ${row.state}`);
  if (row.kind && t.kind && row.kind !== t.kind) out.push(`its Kind is ${t.kind}, the journal's ${row.kind}`);
  if (row.version && t.version && parse(row.version) && parse(t.version) && compare(row.version, t.version) !== 0) out.push(`its Version is ${t.version}, the journal's ${row.version}`);
  return out;
}

/** Never rejects, so no caller has to guard it. */
export function journalState(train, state, t, { force = false, write = record, warn = (line) => process.stderr.write(`== journal: ${line}\n`) } = {}) {
  try {
    const from = STATES.includes(t?.state) ? t.state : null;
    // `--force` to a state not above the line's is the explicit "this is the truth now": forced.
    const back = Boolean(force) && (from == null || STATES.indexOf(state) <= STATES.indexOf(from));
    const row = trainStateRow({ train: Number(train), state, from, forced: back, kind: t?.kind ?? null, shortName: t?.shortName ?? null, version: t?.version ?? null, source: 'signal' });
    return Promise.resolve()
      .then(() => write({ trains: [row] }))
      .catch((error) => {
        warn(`#${train} -> ${state} not written (${String(error?.message ?? error).slice(0, 200)}); the State line stands`);
        return { ok: false, error: String(error?.message ?? error) };
      });
  } catch (error) {
    warn(`#${train} -> ${state} not written (${String(error?.message ?? error).slice(0, 200)}); the State line stands`);
    return Promise.resolve({ ok: false, error: String(error?.message ?? error) });
  }
}

/** How a move's answer names its row. @param {{ ok?: boolean, skipped?: boolean } | null | undefined} j */
const journalSaid = (j) => (j?.skipped ? 'off (RT_QUALITY_OFF)' : j?.ok ? 'written' : 'not written');
/** #1990: the row is there, or this deployment keeps no journal. */
const KEPT = /\bthe journal (?:written|off \(RT_QUALITY_OFF\))/;

/**
 * #1990: `--set-state`'s answer. A move the journal did not record failed, with a board too: the dispatcher's start
 * reads the exit and launches no conductor on a row that is not there.
 * @param {number} train @param {{ from?: string | null, to: string, line: boolean, board: string }} r @param {{ ok?: boolean, skipped?: boolean, error?: string } | null | undefined} j
 */
export function moveLine(train, r, j) {
  if (j?.ok) return { ok: true, line: `== #${train}: ${r.from ?? 'no state'} -> ${r.to} (the State line${r.line ? '' : ' already said so'}; ${r.board}; the journal ${journalSaid(j)})` };
  if (r.board === 'no board') return { ok: false, line: `== #${train}: the State line moved; the journal, which is the index with no board, did not record it: run it again` };
  return { ok: false, line: `== #${train}: the State line moved (${r.board}); the journal did not record ${r.to}${j?.error ? ` (${String(j.error).replace(/\s+/g, ' ').slice(0, 200)})` : ''}: run it again` };
}

/**
 * #2616: what `--set-state` prints: its answer, and after a move to `ready` this deployment's commands to watch the train and to attach to it.
 * @param {number} train @param {string} state @param {{ code: number, line: string }} r @param {NodeJS.ProcessEnv} [env]
 */
export function moveSaid(train, state, r, env = process.env) {
  if (state !== 'ready' || r.code !== 0) return r.line;
  try {
    const checkout = () => env.DISPATCH_CHECKOUT || primaryCheckout(productRoot(env)) || productRoot(env);
    const said = watchSaid(placesOf({ env, home: env.HOME || os.homedir(), checkout }), train);
    return `${r.line}\n${said.watch}\n${said.attach}   (${LEAVE})`;
  } catch (error) {
    return `${r.line}\n== the commands to watch #${train} are not known: ${oneLine(error)}`;
  }
}

/** A board that failed after the line moved: the answer says what became of the row. @param {number} train @param {string} why @param {object | null | undefined} j */
export const boardFailed = (train, why, j) => (j === undefined ? `== #${train} not moved: ${why}` : `== #${train}: the State line moved, the board did not (${why}); the journal ${journalSaid(j)}`);

/**
 * #1990: a start's `--set-state <n> running`, judged by its exit, its answer and the line read again. It goes on only
 * once the answer says the row is written, or the journal is off here; a line moved with no row leaves the start
 * unlaunched, which the next tick finishes.
 * @param {{ status: number | null, stdout?: string, stderr?: string, error?: string | null }} set @param {() => string | null} lineNow @param {number} n
 * @returns {{ go: boolean, notes: string[], release?: boolean, line?: string, report?: string }}
 */
function startMove(set, lineNow, n) {
  // #1990: the child's warnings, the journal's reason among them, go on to the cron log.
  if (set.stderr) process.stderr.write(set.stderr.endsWith('\n') ? set.stderr : `${set.stderr}\n`);
  const first = firstLine(set);
  const out = String(set.stdout ?? '');
  const off = out.includes('the journal off (RT_QUALITY_OFF)') ? [`the journal is off here (RT_QUALITY_OFF=1): no running row is written for #${n}`] : [];
  if (set.status === 0 && !/\bthe journal not written\b/.test(out)) return { go: true, notes: off };
  const state = lineNow();
  if (state === 'ready') return { go: false, notes: [], release: true, line: `not started: --set-state failed (${first}); the lock released, the next tick tries again` };
  if (state !== 'running') return { go: false, notes: [], line: `not started: --set-state failed (${first}) and #${n} reads ${state == null ? 'unreadable' : state === 'none' ? 'no **State:** line' : state}; the lock stays, reported as stale if it is` };
  if (KEPT.test(out)) return { go: true, notes: [`--set-state warned (${first}), but the State line says running`, ...off] };
  const why = `#${n}'s State line says running, but the journal has no running row from this start (${out.trim().split('\n').at(-1) || first}): no conductor launched; the next tick writes the row, then launches it`;
  const report = `**The dispatcher's start of #${n} is not finished:** ${why}. #${n} is not reported as started until its row is written. To stop it instead, move #${n} back (\`${systemPrefix()}train/signal.mjs --set-state ${n} ready --force\`): the next tick releases the lock.`;
  return { go: false, notes: [], line: `not started: ${why}`, report };
}

/**
 * #1990: the start's lock and its move, one step. The lock is taken `launched: false` (`resume`: the same start's,
 * already held) and loses the mark once the row is written, before tmux is asked: a crash past that leaves a stale
 * lock, never a second conductor.
 * @param {{ file: string, held: string, resume: { startedAt?: string } | null, n: number, move: () => { status: number | null, stdout?: string, stderr?: string, error?: string | null }, lineNow: () => string | null, report: (text: string) => string }} o
 * @returns {{ go: boolean, notes: string[], line?: string }}
 */
export function lockedMove({ file, held, resume, n, move, lineNow, report }) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, held.replace(/}\n$/, ',"launched":false}\n'), resume ? {} : { flag: 'wx' });
  } catch (error) {
    const e = /** @type {NodeJS.ErrnoException} */ (error);
    return { go: false, notes: [], line: `not started: the lock could not be taken (${e.code === 'EEXIST' ? 'it is held' : e.message})` };
  }
  const moved = startMove(move(), lineNow, n);
  if (moved.release) fs.rmSync(file, { force: true });
  if (!moved.go) return { ...moved, line: moved.report && !resume ? `${moved.line}; ${report(moved.report)}` : moved.line };
  fs.writeFileSync(file, held);
  return { go: true, notes: [...(resume ? [`the start of ${resume.startedAt} finished once its running row was written`] : []), ...moved.notes] };
}

/** #1336: the warning a stale local copy of the index earns, or null. @param {{ journal?: { stale?: boolean, synced_at?: string | null, why?: string | null } | null } | null} index */
export const staleNote = (index) => staleText(index?.journal);
/** @param {{ stale?: boolean, synced_at?: string | null, why?: string | null } | null | undefined} journal */
const staleText = (journal) => (journal?.stale ? `the journal's trains were read from a stale local copy (${journal.why ?? `synced ${journal.synced_at ?? 'never'}`}): a train's state may be behind` : null);

/** Where the journal is the index (#2311: a board's too), a train whose State line is ahead of its journal row, or has none, gets one row from its line. */
export function journalLines(trains, arrivals, { post, write }) {
  const warnings = [];
  const rows = [];
  // A train with no row has none, whatever the board says: its line is what records it.
  const was = (t) => t.row?.state ?? null;
  const ahead = (t) => was(t) == null || STATES.indexOf(t.state) > STATES.indexOf(was(t));
  for (const t of trains.filter((x) => x.index === 'journal' && x.stateFrom === 'line' && ahead(x) && !arrivals.includes(x.number))) {
    if (!post) {
      warnings.push(`${label(t)}: its State line says ${t.state}, but the journal's trains say ${was(t) ?? 'nothing'} (--post records its line)`);
      continue;
    }
    rows.push(journalState(t.number, t.state, { ...t, state: was(t) }, { write }));
    warnings.push(`${label(t)}: the journal's trains said ${was(t) ?? 'nothing'}; a row from its line, ${t.state}, is written`);
  }
  return { warnings, rows };
}
