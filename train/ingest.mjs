#!/usr/bin/env node
// @ts-check
// node rational-trains/train/ingest.mjs --check    the rows' newest values against what the signal reads now
// node rational-trains/train/ingest.mjs --refresh [--train <T>]    one tick's ingestion; exit 1 when it, or T's plan, is not read
// The go boxes, Weekly window, Blocks and car lines as train_inputs rows, written only where a value changed; for the
// status source (#833) also each train's planned roster, its close-out's steps and an arrived train's manual tail.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { portsAt, productHost, valueOf } from '../lib/code-host/hosts.mjs';
import { ownLogin } from '../lib/code-host/words.mjs';
import { config } from '../lib/config.mjs';
import { isMain } from '../lib/main.mjs';
import { readJson, stateDir } from '../lib/files.mjs';
import { FINDING_ACTION, PUSH_REQUEST } from '../lib/result-file.mjs';
import { loadSettings, readIfThere } from '../lib/settings.mjs';
import { ingestLine as inboxLine } from '../quality/ingest-inbox.mjs';
import { append, gcloudToken, query, trainInputRow, trainInputsSql } from '../quality/journal.mjs';
import { closeOutStates, planRoster, readManual, readTrain } from '../quality/project-fields.mjs';
import { qualityOff } from '../quality/record.mjs';
import { outboxDir, STAMP, main as telemetryMain, tokenFile } from '../quality/telemetry.mjs';
import { FINISHED, isFinished } from './train-states.mjs';
import { isRetrospective } from './arrival.mjs';
import { hostRunner, TICK_WAITS } from './gh-bounded.mjs';
import { boxesValue } from './holds.mjs';
import { releaseFacts } from './ride-rungs.mjs';
import { readTailJournal } from './render.mjs';
import { compare, parse, versionToken } from './version-words.mjs';
import { carLineValues, effectiveValues, inheritedOf } from './settings.mjs';
import { predictTrips, scopeValue } from './tripwire-scope.mjs';
import { normalTouches, plannedTouches } from './release-queue.mjs';
import { doneValues } from './done-ids.mjs';
import { authorityEdit, bodiesAt, byVersion, goEdit, readInputs, readLedger, readTails, stateFile } from './signal.mjs';
import { AUTHORITY_CHAT, AUTHORITY_GRANT, CARS, digestOf, GO_CHAT, GO_EDIT, GO_FOLDED, GRANT, grantValue, immutable, ownersNow, PLAN as GO_PLAN, planNow, refusedAuthor, SUBS_CLOSED, unestablishedValue } from './plan-digest.mjs';
import { AUTHORITY_EDIT, authorityRead, authorityValues, goComplete } from './authority.mjs';
import { chatEdit, chatValue, typedEdit } from './go-record.mjs';
import { stopOf, stopValues } from './status/go-wait.mjs';
import { MARK as REVIEWS_READ, REVIEW, reviewValues } from './status/closeout-reviews.mjs';
import { diffFromInputs, diffValues } from './status/diff-inputs.mjs';
import { STATE_LINE } from './status/state-line.mjs';
import { diffOf } from './watch/train-railgun.mjs';

/** @import { Input } from '../types/journal.generated.d.ts' */
/** @typedef {import('../lib/code-host/hosts.mjs').Runner} Runner */
/** @typedef {Pick<import('../lib/code-host/hosts.mjs').Ports, 'tracker' | 'codeHost'>} Ports */
/** @typedef {{ train: number, input: string, value: string }} Value */
/** @typedef {{ car: number, title: string | null, depends: number[] }} Planned */
/** @typedef {{ manual: boolean | null, open: { rule: string, what: string }[], done: { rule: string, what: string }[], unread: string[] }} Tail */
/** @typedef {import('./status/diff-inputs.mjs').Diff} Diff */
/**
 * A train off the road carries its tail alone; `roster` null was not read, `closeout` null is none filed, undefined unread.
 * @typedef {(Partial<ReturnType<typeof readInputs>[number]> & { train: number, cars?: { issue: number, lines: Record<string, string>, effective?: Record<string, string> }[],
 *   roster?: Planned[] | null, planned?: number[] | null, grant?: Grant, authority?: import('./authority.mjs').Read, planTouches?: Record<number, string[]> | null, models?: Record<string, string>, subs?: number[] | null, closed?: number[] | null, diffs?: Diff[], reviews?: { number: number, closed: boolean, comments: string[] }, manual?: Tail, closeout?: { number: number, steps: Record<string, string>, boxes?: import('./holds.mjs').Boxes, open?: boolean } | null,
 *   retrospective?: boolean, release?: { main: string | null, heading: boolean }, stop?: ReturnType<typeof stopOf> })[]} Inputs
 */

const TABLE = 'train_inputs';
export const STATE_FILE = 'train-inputs.json';
/** #1264: the moment of the last whole read, apart from STATE_FILE, which is rewritten only on a change. */
const READ_STAMP = 'train-inputs.read';
/** #1592: since when the configuration has read the same at every tick, so a go between two ticks is bound to it. */
const CONFIG_RUN = 'go-config.json';
/** A revision edited while the last tick read is read again. */
const SINCE_MARGIN_MS = 30 * 60_000;
export const LEDGER_FILE = 'migration-ledger.json';
const BLOCKS = 'blocks:';
const CAR = 'car:';
const PLAN = 'plan:';
const MANUAL = 'manual:';
const CLOSEOUT = 'closeout:';
const GO = 'go:';
/** #1596: each sub-issue's settings as they apply, its line's or inherited; a planned car that is none has no row. */
const EFFECTIVE = 'effective:';
// A family's input is said `none` once gone only when its marker input was read in the same tick.
const LANES = 'lanes';
const MARKERS = Object.freeze([[GO, 'go'], [LANES, 'go'], [BLOCKS, 'go'], [CAR, 'go'], [EFFECTIVE, 'go'], [PLAN, 'roster'], [MANUAL, 'manual'], [CLOSEOUT, 'closeout'], [REVIEW, REVIEWS_READ], [GO_FOLDED, GO_EDIT]]);
const VALUE_MAX = 120;
const OWED = ['open', 'unread'];
const SHOWN = 8;
export { STAMP };
const DAY_MS = 86_400_000;
/** train/snapshot.mjs FILE, named here so the station imports no builder. */
const SNAPSHOT_FILE = 'snapshot.json';
/** A tick reads its unmerged car PRs' diffs in requests of this many: #1266 */
export const DIFF_PRS_PER_READ = 25;

/** @param {unknown} error */
const messageOf = (error) => String(/** @type {any} */ (error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 300);
/** @type {Runner} */
const tickGh = (args, input, opts) => hostRunner(args, input, { waits: [...TICK_WAITS], ...opts });
const notThere = (/** @type {string} */ why) => new RegExp(`Not found: Table \\S*${TABLE}\\b`).test(why);
const keyOf = (/** @type {{ train: number, input: string }} */ v) => `${v.train}|${v.input}`;
const markerOf = (/** @type {string} */ input) => MARKERS.find(([prefix]) => input.startsWith(prefix))?.[1] ?? null;
const goneAs = (/** @type {string} */ input) => (input.startsWith(GO) || input === LANES ? 'go box' : 'sub-issue');
const ofSubIssue = (/** @type {string} */ input) => markerOf(input) != null;
const spaced = (/** @type {string} */ v) => String(v).replace(/\s+/g, ' ').trim();
const cut = (/** @type {string} */ v) => spaced(v).slice(0, VALUE_MAX);
/** @template T @param {() => T} read @returns {T | null} */
const attempt = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};
/** The settings lines, then the Done-when list's rows (#1509), from the one read of the sub-issues; a revision the tracker did not give is `unread`, which no edit's token equals. @param {{ number: number, body: string, bodyRevision: string | null }} s */
const carLinesOf = (s) => ({ ...carLineValues(s.body, s.number), ...Object.fromEntries(Object.entries(doneValues(s.body, s.number, s.bodyRevision ?? 'unread')).map(([k, v]) => [k, cut(v)])) });
/** #1596: what the go's digest covers is said from its first read, `none` included. */
const whole = (/** @type {string} */ input) => input.startsWith(EFFECTIVE) || /^plan:(?:\d+:touches|[a-z]+_model|cars)$/.test(input);
/** Its `none` is said only once a line was there. */
const quiet = (/** @type {Value} */ v) => ofSubIssue(v.input) && v.value === 'none' && !whole(v.input);
const snake = (/** @type {string} */ key) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Each query asked once, so readInputs and the cars' read share a train's sub-issues. @param {Runner} gh @returns {Runner} */
export function onceEach(gh) {
  const answers = new Map();
  return (args, input, opts) => {
    const key = JSON.stringify([args, input ?? null]);
    if (!answers.has(key)) answers.set(key, gh(args, input, opts));
    return answers.get(key);
  };
}

/** The plan table's cars in order, then any other sub-issue; a title as the tracker has it. @param {ReturnType<typeof readTrain>} issue @returns {Planned[]} */
function rosterOf(issue) {
  const subs = issue.subIssues ?? [];
  const titles = new Map(subs.map((s) => [s.number, s.title]));
  const planned = issue.roster ?? [];
  const extra = subs.filter((s) => !planned.some((p) => p.car === s.number)).map((s) => ({ car: s.number, title: null, depends: [] }));
  return [...planned, ...extra].map((c) => ({ car: c.car, title: titles.get(c.car) ?? c.title, depends: c.depends }));
}

/**
 * The road's trains, then every arrived train off it, and a closed one whose tail was owed at the last tick (`kept`).
 * @param {{ gh?: Runner, ports?: Ports, board?: string | null, kept?: Record<string, string> | null, trainImpl?: typeof readTrain,
 *   manualImpl?: (train: number, o: Record<string, any>) => Promise<Tail>, closeOutsImpl?: typeof closeOutStates, token?: () => string,
 *   commentsImpl?: (train: number) => { body?: string }[], mainImpl?: (file: string) => string, prsImpl?: () => Map<number, number[]>,
 *   diffsImpl?: (prs: number[]) => Map<number, Diff>, reviewsImpl?: (closeOut: number) => { body?: string }[], tailJournalImpl?: typeof readTailJournal | null,
 *   inheritedImpl?: () => Record<string, unknown> | null, go?: GoRead }} [o]
 * @returns {Promise<Inputs>}
 */
export async function readRoad({ gh = onceEach(tickGh), ports = undefined, board, kept = null, trainImpl = readTrain, manualImpl = readManual, closeOutsImpl = closeOutStates, token = gcloudToken, tailJournalImpl, inheritedImpl = () => inheritedOf(), go: goRead, ...more } = {}) {
  // Each call names the repository: cron starts the tick outside any checkout.
  const port = ports ?? portsAt(productHost(), config().repo, { gh });
  const { tracker } = port;
  const { commentsImpl, mainImpl, prsImpl, diffsImpl, reviewsImpl } = trackerReaders(port, gh, more);
  const inherited = attempt(inheritedImpl);
  /** @type {{ number: number, state: string | null, stateFrom?: string | null, version?: string | null, carsRefused?: string }[]} */
  let all = [];
  const road = readInputs({ gh, tracker: ports?.tracker, board, pick: (trains) => ((all = trains), roadOf(trains)), want: ingestWant(kept) });
  const go = goContext(goRead, { tracker, kept: await recordedOf(goRead, road, kept), inherited });
  const stateOf = new Map(all.map((t) => [t.number, t.state]));
  const versionOf = new Map(all.map((t) => [t.number, String(t.version ?? '')]));
  const refusedOf = new Map(all.map((t) => [t.number, t.carsRefused ? { refused: t.carsRefused } : {}]));
  const lineOf = new Map(all.map((t) => [t.number, t.stateFrom === 'line' ? t.state : null]));
  const tails = all.filter((t) => t.state === 'arrived' || (t.state === 'closed' && OWED.includes(String(kept?.[`${t.number}|manual`])))).map((t) => t.number);
  const closeOuts = attempt(() => closeOutsImpl({ gh }));
  const auth = attempt(token) ?? undefined;
  const main = mainFilesOf(mainImpl);
  const list = [...road, ...tails.filter((n) => !road.some((r) => r.train === n)).map((n) => ({ train: n, line: lineOf.get(n) ?? null, ...refusedOf.get(n) }))];
  const isRiding = (/** @type {number} */ n) => ['running', ...FINISHED].includes(String(stateOf.get(n)));
  const readFor = await tailReads(tails, { tailJournalImpl, manualImpl, token: auth });
  const diffsOf = carDiffs(list.map((t) => t.train).filter(isRiding), { kept, prsImpl, diffsImpl });
  /** @type {Inputs} */
  const out = [];
  for (const t of list) {
    // Nothing read of its sub-issues says whose they are, so its line alone is written and its other rows stay.
    if ('refused' in t) {
      out.push(t);
      continue;
    }
    const issue = attempt(() => trainImpl(t.train, { gh }));
    const facts = issueFacts(t.train, issue, inherited);
    const cars = 'go' in t ? readTails(t.train, { tracker }).map((s) => ({ issue: s.number, lines: carLinesOf(s), effective: scoped(effectiveValues('car', { issue: s.number, body: s.body, inherited }), facts.planTouches?.[s.number], s.body) })) : undefined;
    const manual = tails.includes(t.train) ? await manualImpl(t.train, { issue: issue ?? undefined, gh, token: auth, ...readFor(t.train) }) : undefined;
    const riding = isRiding(t.train);
    const closeout = closeOuts && riding ? (closeOuts.get(t.train) ?? null) : undefined;
    const ride = riding ? rideOf(t.train, versionOf.get(t.train), { kept, commentsImpl, main }) : {};
    const grant = grantFor(t, issue, stateOf.get(t.train), go);
    out.push({ ...t, cars, ...facts, grant, authority: authorityFor(t, stateOf.get(t.train), go), manual, closeout, ...ride, ...readOf(t.train, { riding, closeout, diffsOf, kept, reviewsImpl }) });
  }
  return out;
}

/**
 * #1592: how the go is read: `since` the last whole read less a margin, `configFile` the configuration's run (none, and
 * no snapshot is established), `saveRun` false where the run is read and never written, the readers of the edits, and
 * RT_OWNERS, whose go alone is established (#1979), and the factory's own account, which may record one given in chat (#2963).
 * @typedef {{ since?: number | null, configFile?: string | null, saveRun?: boolean, nowMs?: number, editsImpl?: typeof goEdit, bodiesImpl?: typeof bodiesAt,
 *   recorded?: (trains: number[]) => Promise<Record<string, any>[]>, owners?: string[] | null, own?: string | null, authorityImpl?: typeof goEdit }} GoRead
 */

/**
 * The state file's values, else the journal's rows, so a lost file never hides a recorded go; null where neither is read.
 * @param {GoRead | undefined} o @param {{ train: number }[]} road @param {Record<string, string> | null} kept
 */
async function recordedOf(o, road, kept) {
  if (kept) return kept;
  if (!o?.recorded || !road.length) return null;
  const rows = await o.recorded(road.map((t) => t.train)).catch(() => null);
  return rows ? Object.fromEntries(rows.map((r) => [`${Number(r.train_issue)}|${r.input}`, String(r.value)])) : null;
}

/** The queue's refresh fails where its train's plan was not read, never leaving the last rows to pass for it; #2910: a tracker with no history was read, and its row holds. @param {Inputs} inputs @param {number | undefined} train */
function mustHavePlan(inputs, train) {
  if (!train) return;
  const t = inputs.find((x) => x.train === train);
  const why = !t ? 'it is not on the road' : t.refused ? `its cars could not be read (${t.refused})` : t.planned == null ? 'its issue could not be read' : t.grant?.unread && !t.grant.row ? `its go could not be read (${t.grant.unread})` : null;
  if (why) throw new Error(`train #${train}'s plan was not read again: ${why}`);
}

/** @param {GoRead | undefined} o @param {{ tracker: Ports['tracker'], kept: Record<string, string> | null, inherited: Record<string, unknown> | null }} c */
function goContext({ since = null, configFile = null, saveRun = true, nowMs = Date.now(), editsImpl, bodiesImpl, owners = ownersNow(), own = ownLogin(), authorityImpl } = {}, { tracker, kept, inherited }) {
  const edits = editsImpl ?? ((/** @type {number} */ n, /** @type {any} */ o) => goEdit(n, { tracker, ...o }));
  const authority = authorityImpl ?? ((/** @type {number} */ n, /** @type {any} */ o) => authorityEdit(n, { tracker, ...o }));
  return { kept, since, inherited, owners, own, steady: steadySince(configFile, inherited, nowMs, saveRun), editsImpl: edits, authorityImpl: authority, bodiesImpl: bodiesImpl ?? ((/** @type {number[]} */ cars, /** @type {string} */ at) => bodiesAt(cars, at, { tracker })) };
}

/** @param {Inputs[number]} t @param {ReturnType<typeof readTrain> | null} issue @param {string | null | undefined} state @param {ReturnType<typeof goContext>} go */
const grantFor = (t, issue, state, go) => ('go' in t ? grantRead(t.train, { ...go, boxes: t.go ?? null, state, subs: issue?.cars ?? null, closed: closedOf(issue) }) : undefined);

/** #1981: Authority, read beside the go. @param {Inputs[number]} t @param {string | null | undefined} state @param {ReturnType<typeof goContext>} go */
const authorityFor = (t, state, go) => ('go' in t ? authorityRead(t.train, { boxes: t.go ?? null, state, kept: go.kept, since: go.since, edits: (n, o) => withChat(typed(n, go.authorityImpl(n, o), { ...go, rows: [AUTHORITY_GRANT, AUTHORITY_CHAT], impl: go.authorityImpl, authority: true }), go) }) : undefined);

/** #2302: Authority's approving edit, named for the owner whose word in chat handed over the merges. @param {any} e @param {Pick<ReturnType<typeof goContext>, 'own' | 'owners'>} go */
const withChat = (e, { own, owners }) => (e?.edit && !e.known && e.body != null ? { ...e, edit: chatEdit(e, { authority: true, own, owners }) } : e);

/** #2302: a chat go's record, beside the grant it names: on the tick that first reads its edit, and where the state file lost it (#2987). @param {string} prefix @param {import('./go-record.mjs').ChatEdit | null | undefined} edit @param {string | null} [digest] @returns {[string, string][]} */
const chatRows = (prefix, edit, digest = edit?.digest ?? null) => (edit?.chat ? [[`${prefix}${edit.id}`, chatValue(edit.chat, digest)]] : []);

/** Authority's rows, and its chat record. @param {import('./authority.mjs').Read | undefined} a */
const authorityRows = (a) => [...authorityValues(a), ...chatRows(AUTHORITY_CHAT, a?.edit)];

/**
 * Since when (ms) the configuration has read as it reads now, the run kept in `file`; never, with no file. Only a tick saves the run (#1718 L5).
 * @param {string | null} file @param {unknown} inherited @param {number} nowMs @param {boolean} save
 */
function steadySince(file, inherited, nowMs, save) {
  if (!file) return Infinity;
  const value = JSON.stringify(inherited ?? null);
  const run = readJson(file, null);
  const from = run?.value === value && Number.isFinite(Date.parse(run?.from)) ? Date.parse(run.from) : nowMs;
  if (!save) return from;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ from: new Date(from).toISOString(), value }));
  } catch {
    // Unsaved, the next tick starts a new run: a go before it asks for a fresh go, never a guess.
  }
  return from;
}

/** `row`: what the go's row says in place of `unread` (#2910). @typedef {{ edit?: import('./go-record.mjs').ChatEdit | null, known?: boolean, folded?: string, unread?: string, row?: string, seen?: string, why?: string, explicit?: string, plan?: Map<string, string> }} Grant */

/** #1718 S1: the edit an unread tick read, kept in the state file alone (never a row) so the next tick still knows its grant. */
const GO_SEEN = 'go_seen';
/** #2963: kept as GO_SEEN is: a tick that asks each account for its type has read this train's grants. */
const GO_TYPED = 'go_typed';
/** What it says once both authors were read; the `yes` of before #2987 was written whether they were or not. */
const BOTH_READ = 'both';

/** A recorded grant's edit with its author's type, asked until it is read. @param {number} train @param {any} e @param {{ kept: Record<string, string> | null, rows: [string, string], impl: typeof goEdit, own: string | null, owners: string[] | null, authority?: boolean }} o */
function typed(train, e, { kept, rows, impl, own, owners, authority }) {
  const [row, chat] = rows.map((prefix) => kept?.[`${train}|${prefix}${e.edit?.id}`]);
  return typedEdit(e, { row, chat, own, owners, authority, again: () => (kept?.[`${train}|${GO_TYPED}`] === BOTH_READ ? null : /** @type {any} */ (impl(train, {}))) });
}

/**
 * #1592: the go as this tick reads it; undefined for a train running since before the go was recorded, or off the road.
 * @param {number} train
 * @param {{ boxes: { name: string, ticked: boolean }[] | null, state: string | null | undefined, kept: Record<string, string> | null, since: number | null, steady: number,
 *   subs: number[] | null, closed: number[] | null, inherited: Record<string, unknown> | null, owners: string[] | null, own: string | null, editsImpl: typeof goEdit, bodiesImpl: typeof bodiesAt }} o
 * @returns {Grant | undefined}
 */
function grantRead(train, { boxes, state, kept, since, steady, subs, closed, inherited, owners, own, editsImpl, bodiesImpl }) {
  const known = kept?.[`${train}|${GO_EDIT}`];
  if (!['draft', 'ready'].includes(String(state)) && !(state === 'running' && known)) return undefined;
  if (!goComplete(boxes)) return { edit: null };
  const recorded = (/** @type {string | undefined} */ id) => id != null && kept?.[`${train}|${GRANT}${id}`] != null;
  const id = [known, kept?.[`${train}|${GO_SEEN}`]].find(recorded) ?? null;
  let e;
  try {
    e = typed(train, editsImpl(train, { known: id, grant: id == null ? null : kept?.[`${train}|${GRANT}${id}`], since }), { kept, rows: [GRANT, GO_CHAT], impl: editsImpl, own, owners });
  } catch (error) {
    return { unread: messageOf(error) };
  }
  if (e.unread || !e.edit) return e;
  // #1718 C9/L6: a known grant passes G, and a digest go is checked, only on a tick that read the plan.
  if (!subs || inherited == null) return { unread: "the train's issue or configuration could not be read", seen: e.edit.id };
  if (e.known || recorded(e.edit.id)) return { edit: e.edit, known: true, folded: e.folded ?? foldedBefore(train, e.edit.id, kept) };
  const edit = chatEdit(/** @type {any} */ (e), { own, owners });
  const refused = refusedAuthor(edit.by, owners);
  if (refused) return { edit, why: refused };
  if (e.digest) return { edit, explicit: e.digest };
  return { edit, ...snapshotOf(train, /** @type {any} */ (e), { subs, closed, inherited, steady, bodiesImpl }) };
}

/**
 * #2303: what the last tick said of the grant still in force, since a walk stopped short of the edits it saw folded proves nothing new.
 * @param {number} train @param {string} id @param {Record<string, string> | null} kept @returns {string | undefined}
 */
function foldedBefore(train, id, kept) {
  const said = kept?.[`${train}|${GO_FOLDED}`];
  return kept?.[`${train}|${GO_EDIT}`] === id && said && said !== 'none' ? said : undefined;
}

/**
 * The plan the approving revision left, read as each tick reads the live plan: its body, each car's body as it stood
 * then, and the configuration only where every tick since before the go read it the same.
 * @param {number} train @param {{ edit: { at: string }, body: string, boxes: { name: string, ticked: boolean }[] | null }} e
 * @param {{ subs: number[] | null, closed: number[] | null, inherited: Record<string, unknown> | null, steady: number, bodiesImpl: typeof bodiesAt }} o
 * @returns {Grant}
 */
function snapshotOf(train, e, { subs, closed, inherited, steady, bodiesImpl }) {
  if (!(Date.parse(e.edit.at) >= steady)) return { why: 'the configuration was not read the same from before the go until now' };
  const planned = planRoster(e.body);
  const cars = planned.map((c) => c.car).filter((n) => subs?.includes(n));
  let bodies;
  try {
    bodies = bodiesImpl(cars, e.edit.at);
  } catch (error) {
    return { unread: messageOf(error) };
  }
  const lost = cars.filter((n) => bodies.get(n) == null);
  if (lost.length) return { why: `${lost.map((n) => `#${n}`).join(', ')} as it stood at the go cannot be read` };
  const touches = plannedTouches(e.body);
  const lanes = lanesOf(e.boxes);
  /** @type {[string, string][]} */
  const values = [
    [CARS, planned.map((c) => c.car).join(' ') || 'none'],
    ...planned.filter((c) => c.depends.length).map((c) => /** @type {[string, string]} */ ([`${PLAN}${c.car}:depends`, c.depends.join(' ')])),
    ...planned.map((c) => /** @type {[string, string]} */ ([`${PLAN}${c.car}:touches`, touchesValue(touches[c.car])])),
    ...cars.flatMap((n) => Object.entries(scoped(effectiveValues('car', { issue: n, body: bodies.get(n) ?? null, inherited }), touches[n], bodies.get(n))).map(([k, v]) => /** @type {[string, string]} */ ([`${EFFECTIVE}${n}:${snake(k)}`, v]))),
    ...Object.entries(effectiveValues('train', { issue: train, body: e.body, inherited })).map(([k, v]) => /** @type {[string, string]} */ ([`${PLAN}${snake(k)}`, v])),
    ...(lanes ? [/** @type {[string, string]} */ (['lanes', lanes])] : []),
    ...(closed ? [/** @type {[string, string]} */ ([SUBS_CLOSED, closed.join(' ')])] : []),
  ];
  const plan = planNow(new Map(values));
  const unread = [...plan].filter(([k, v]) => v === 'unread' && !k.endsWith(':touches')).map(([k]) => k);
  return unread.length ? { why: `${unread[0]}${unread.length > 1 ? ` and ${unread.length - 1} more` : ''} could not be read at the go` } : { plan };
}

/**
 * #1332: one query for every tail; a failed one fails each train's read, never an empty tail.
 * @param {number[]} tails @param {{ tailJournalImpl?: typeof readTailJournal | null, manualImpl: unknown, token: string | undefined }} o
 * @returns {Promise<(train: number) => { journal?: import('./render.mjs').Journal | null, stored?: number[] | null }>}
 */
async function tailReads(tails, { tailJournalImpl, manualImpl, token }) {
  const impl = tailJournalImpl === undefined && manualImpl === readManual ? readTailJournal : tailJournalImpl;
  if (!tails.length || !impl) return () => ({});
  const read = await impl(tails, { token }).catch(() => null);
  return (train) => (read ? { journal: read.journal, stored: read.prs.get(train) ?? [] } : { journal: null, stored: null });
}

/**
 * @param {Ports} ports @param {Runner} gh
 * @param {{ commentsImpl?: (train: number) => { body?: string }[], mainImpl?: (file: string) => string, prsImpl?: () => Map<number, number[]>, diffsImpl?: (prs: number[]) => Map<number, Diff>, reviewsImpl?: (closeOut: number) => { body?: string }[] }} o
 */
const trackerReaders = ({ tracker, codeHost }, gh, { commentsImpl = (n) => valueOf(tracker.comments(n)), mainImpl = (file) => mainFile(file, codeHost), prsImpl = () => snapshotPrs(), diffsImpl = (prs) => readDiffs(prs, gh), reviewsImpl = (n) => valueOf(tracker.comments(n)) }) => ({ commentsImpl, mainImpl, prsImpl, diffsImpl, reviewsImpl });

/**
 * #1266: what tw read for itself, each only when it was read.
 * @param {number} train @param {{ riding: boolean, closeout: Inputs[number]['closeout'], diffsOf: (n: number) => Diff[], kept: Record<string, string> | null, reviewsImpl: (closeOut: number) => { body?: string }[] }} o
 */
function readOf(train, { riding, closeout, diffsOf, kept, reviewsImpl }) {
  const reviews = closeout ? reviewsRead(train, closeout, { kept, reviewsImpl }) : undefined;
  return { ...(riding ? { diffs: diffsOf(train) } : {}), ...(reviews ? { reviews } : {}) };
}

/**
 * #1596: the touches as the queue reads them, a car without a cell left out, and the train's models; both unread with no body.
 * @param {number} train @param {string | null} body @param {Record<string, unknown> | null} inherited
 */
const planOf = (train, body, inherited) => ({ planTouches: body == null ? null : plannedTouches(body), models: effectiveValues('train', { issue: train, body, inherited }) });

/**
 * The roster, the sub-issues (#1111), the closed ones (#1266) and the train's models (#1596), as one read of the train issue gives them.
 * @param {number} train @param {ReturnType<typeof readTrain> | null} issue @param {Record<string, unknown> | null} inherited
 */
const issueFacts = (train, issue, inherited) =>
  issue
    ? { roster: rosterOf(issue), planned: typeof issue.body === 'string' ? (issue.roster ?? []).map((c) => c.car) : null, subs: issue.cars, closed: closedOf(issue), ...planOf(train, typeof issue.body === 'string' ? issue.body : null, inherited) }
    : { roster: null, subs: null, closed: null, planTouches: null };

/** @param {ReturnType<typeof readTrain> | null} issue @returns {number[] | null} */
const closedOf = (issue) => (Array.isArray(issue?.subIssues) ? issue.subIssues.filter((s) => s.open === false).map((s) => s.number) : null);

/** The journal's car PRs, which the tracker does not hold, as the last snapshot names them. @param {string} [dir] @returns {Map<number, number[]>} */
function snapshotPrs(dir = stateDir()) {
  const trains = readJson(path.join(dir, SNAPSHOT_FILE), null)?.status?.trains;
  const prs = (/** @type {any} */ t) => (Array.isArray(t?.cars) ? t.cars : []).map((/** @type {any} */ c) => Number(c?.pr)).filter((n) => Number.isInteger(n) && n > 0);
  return new Map((Array.isArray(trains) ? trains : []).map((/** @type {any} */ t) => [Number(t?.train), prs(t)]));
}

/**
 * A merged diff no longer moves, so only the others are read; one not read keeps its kept value.
 * @param {number[]} trains @param {{ kept: Record<string, string> | null, prsImpl: () => Map<number, number[]>, diffsImpl: (prs: number[]) => Map<number, Diff> }} o
 */
function carDiffs(trains, { kept, prsImpl, diffsImpl }) {
  const prsOf = (trains.length ? attempt(prsImpl) : null) ?? new Map();
  const had = new Map(trains.flatMap((n) => (prsOf.get(n) ?? []).map((pr) => [pr, diffFromInputs((input) => kept?.[`${n}|${input}`] ?? null, pr)])));
  const ask = [...had].filter(([, d]) => !d?.mergedAt).map(([pr]) => pr);
  const read = (ask.length ? attempt(() => diffsImpl(ask)) : null) ?? new Map();
  return (/** @type {number} */ n) => (prsOf.get(n) ?? []).map((pr) => read.get(pr) ?? had.get(pr) ?? null).filter((d) => d != null);
}

/** One that cannot be read leaves the others of its request theirs. @param {number[]} prs @param {Runner} gh @returns {Map<number, Diff>} */
function readDiffs(prs, gh) {
  const host = /** @type {import('../lib/code-host/hosts.mjs').Adapter & { diffsOf: (prs: readonly number[], o: { gh: Runner }) => Map<number, any> }} */ (productHost());
  /** @type {Map<number, Diff>} */
  const out = new Map();
  for (let i = 0; i < prs.length; i += DIFF_PRS_PER_READ) {
    const chunk = prs.slice(i, i + DIFF_PRS_PER_READ);
    for (const [n, node] of attempt(() => host.diffsOf(chunk, { gh })) ?? []) {
      const d = diffOf(node);
      if (d) out.set(n, d);
    }
  }
  return out;
}

/**
 * An open close-out's comments each tick; a closed one once, if its reviews were never read.
 * @param {number} train @param {{ number: number, open?: boolean }} closeout
 * @param {{ kept: Record<string, string> | null, reviewsImpl: (closeOut: number) => { body?: string }[] }} o
 */
function reviewsRead(train, closeout, { kept, reviewsImpl }) {
  if (closeout.open === false && kept?.[`${train}|${REVIEWS_READ}`] === `#${closeout.number} closed`) return undefined;
  const comments = attempt(() => reviewsImpl(closeout.number));
  return Array.isArray(comments) ? { number: closeout.number, closed: closeout.open === false, comments: comments.map((c) => String(c?.body ?? '')) } : undefined;
}

/** A file as the default branch holds it; throws when it cannot be read. @param {string} file @param {Ports['codeHost']} codeHost */
function mainFile(file, codeHost) {
  const text = valueOf(codeHost.fileAt(file, 'main'));
  if (text == null) throw new Error(`${file} is not on main`);
  return text;
}

/** The version file and changelog, each read once a tick and only when a train asks; null when the product names none or it could not be read. @param {(file: string) => string} read */
function mainFilesOf(read) {
  /** @type {Map<string, string | null>} */
  const got = new Map();
  const settings = attempt(() => loadSettings());
  const of = (/** @type {string} */ key) => {
    const file = settings?.get(key);
    if (!file || file === 'none') return null;
    if (!got.has(file)) got.set(file, attempt(() => read(file)));
    return got.get(file) ?? null;
  };
  return { version: () => of('versionFile'), changelog: () => of('notesChangelog') };
}

/** undefined: not read; a release on main and in its changelog is not read again. @param {string | null | undefined} version @param {string | undefined} kept @param {ReturnType<typeof mainFilesOf>} main */
function releaseOf(version, kept, main) {
  if (!parse(versionToken(version))) return undefined;
  const same = (/** @type {string | null | undefined} */ v) => parse(v) != null && compare(String(v), String(versionToken(version))) === 0;
  const [had, heading] = String(kept ?? '').split(' ');
  if (heading === 'heading' && same(had)) return { main: had, heading: true };
  const versionText = main.version();
  if (versionText == null) return undefined;
  const onMain = releaseFacts(version, versionText, null).main;
  if (!same(onMain)) return { main: onMain, heading: false };
  const changelog = main.changelog();
  return changelog == null ? undefined : releaseFacts(version, versionText, changelog);
}

/** @param {{ main: string | null, heading: boolean }} r */
const releaseValue = (r) => `${r.main ?? 'unreadable'} ${r.heading ? 'heading' : 'none'}`;

/**
 * #1111: what ride_check needs that only the tracker holds, each read until it is there: the retrospective, origin/main's release.
 * @param {number} train @param {string | null | undefined} version
 * @param {{ kept: Record<string, string> | null, commentsImpl: (n: number) => { body?: string }[], main: ReturnType<typeof mainFilesOf> }} o
 */
function rideOf(train, version, { kept, commentsImpl, main }) {
  const done = kept?.[`${train}|retrospective`] === 'yes';
  const comments = done ? [{ body: '## Retrospective' }] : attempt(() => commentsImpl(train));
  return { retrospective: comments ? comments.some((c) => isRetrospective(String(c?.body ?? ''))) : undefined, release: releaseOf(version, kept?.[`${train}|release`], main), stop: comments && !done ? stopOf(comments) : undefined };
}

/** Cut, it would read as other boxes: too long reads as not read. @param {import('./holds.mjs').Boxes} b */
const boxesInput = (b) => (boxesValue(b).length > VALUE_MAX ? 'too long' : boxesValue(b));

/** @param {boolean | null} manual */
const tailValue = (manual) => (manual === true ? 'open' : manual === false ? 'done' : 'unread');

/**
 * The signal's previousOf picks the finished one: an Ambulance that passed a waiting train is not its previous.
 * @template {{ state: string | null, version: string | null, number: number }} T
 * @param {T[]} trains
 * @returns {T[]}
 */
export function roadOf(trains) {
  const open = trains.filter((t) => !isFinished(t.state));
  const done = trains.filter((t) => isFinished(t.state) && t.version).sort(byVersion);
  const below = (/** @type {string} */ version) => done.filter((t) => compare(String(t.version), version) < 0).at(-1);
  const held = new Set([done.at(-1), ...open.map((t) => (t.version ? below(t.version) : undefined))]);
  return [...open, ...done.filter((t) => held.has(t))];
}

/**
 * #2311: ingestion's bodies, chosen from the journal's trains: the road, every arrived train, and a closed one whose tail was owed at the last tick.
 * @param {Record<string, string> | null} kept @returns {(rows: { number: number, state: string | null, version: string | null }[]) => number[]}
 */
export const ingestWant = (kept) => (rows) => [...new Set([...roadOf(rows), ...rows.filter((r) => r.state === 'arrived' || (r.state === 'closed' && OWED.includes(String(kept?.[`${r.number}|manual`]))))].map((r) => r.number))];

/** @param {{ ticked: boolean }[] | null} boxes */
const goValue = (boxes) => (boxes == null ? 'no section' : boxes.length ? boxes.map((b) => (b.ticked ? 'x' : '-')).join('') : 'no box');

/** #1581: the ticked go box's number, the train's lane cap; none read, no row. @param {{ name: string, ticked: boolean }[] | null} boxes */
const lanesOf = (boxes) => (boxes ?? []).filter((b) => b.ticked).map((b) => /^Lanes\s*:\s*([1-9][0-9]*)\b/i.exec(b.name)?.[1]).find(Boolean) ?? null;

/** @param {{ open: boolean, blocks: boolean }} tail */
const blocksValue = (tail) => (!tail.blocks ? 'none' : tail.open ? 'next train' : 'closed');

/** `seen`: the rows as the journal holds them before this tick's, keyed `train|input`. @param {Inputs} inputs @param {Record<string, string> | null} [seen] @returns {Value[]} */
export function valuesOf(inputs, seen = null) {
  return inputs.flatMap((t) => {
    const of = (/** @type {string} */ input, /** @type {string} */ value) => ({ train: t.train, input, value });
    const { roster, subs, closed, manual, closeout, retrospective, release, stop } = t;
    /** @type {[{ rule: string, what: string }, string][]} */
    const steps = manual ? [...manual.open.map((s) => /** @type {[typeof s, string]} */ ([s, 'open'])), ...manual.done.map((s) => /** @type {[typeof s, string]} */ ([s, 'done']))] : [];
    const base = [
      ...('go' in t ? [of('go', goValue(t.go ?? null)), of('weekly_window', String(t.weekly))] : []),
      ...lineValue(t).map(([input, value]) => of(input, value)),
      ...[lanesOf(t.go ?? null)].filter((n) => n != null).map((n) => of(LANES, String(n))),
      ...(t.go ?? []).map((b) => of(`${GO}${cut(b.name)}`, b.ticked ? 'ticked' : 'unticked')),
      ...(t.tails ?? []).map((s) => of(`${BLOCKS}${s.issue}`, blocksValue(s))),
      ...(t.cars ?? []).flatMap((c) => Object.entries(c.lines).map(([key, value]) => of(`${CAR}${c.issue}:${snake(key)}`, value))),
      ...(t.cars ?? []).flatMap((c) => Object.entries(c.effective ?? {}).map(([key, value]) => of(`${EFFECTIVE}${c.issue}:${snake(key)}`, value))),
      ...(roster ? [of('roster', roster.map((c) => c.car).join(' ') || 'none'), ...roster.flatMap((c) => [...(c.title ? [of(`${PLAN}${c.car}:title`, spaced(c.title))] : []), ...(c.depends.length ? [of(`${PLAN}${c.car}:depends`, c.depends.join(' '))] : []), ...touchesRows(t, c.car).map(([input, value]) => of(input, value))])] : []),
      ...Object.entries(t.models ?? {}).map(([key, value]) => of(`${PLAN}${snake(key)}`, value)),
      ...carsValue(t.planned).map(([input, value]) => of(input, value)),
      // The journal's own steps are the status source's to read: only what the tracker and the deployment hold is kept.
      ...(manual ? [of('manual', tailValue(manual.manual === false && manual.unread.length ? null : manual.manual)), ...steps.filter(([s]) => s.rule !== 'step').map(([s, value]) => of(`${MANUAL}${s.rule}:${cut(s.what)}`, value)), ...manual.unread.map((what) => of(`${MANUAL}unread:${cut(what)}`, 'unread'))] : []),
      ...(closeout === undefined ? [] : closeout === null ? [of('closeout', 'none')] : [of('closeout', `#${closeout.number}`), ...Object.entries(closeout.steps).map(([id, state]) => of(`${CLOSEOUT}${id}`, state)), ...(closeout.boxes ? [of('closeout_boxes', boxesInput(closeout.boxes))] : [])]),
      ...rideValues({ subs, closed, closeout, retrospective, release, stop }).map(([input, value]) => of(input, value)),
      ...(t.diffs ?? []).flatMap(diffValues).map(([input, value]) => of(input, value)),
      ...(t.reviews ? reviewValues(t.reviews.number, t.reviews.comments, t.reviews.closed).map(([input, value]) => of(input, value)) : []),
    ];
    return [...base, ...grantValues(t.grant, () => projectedOf(t.train, base, seen)).map(([input, value]) => of(input, value)), ...authorityRows(t.authority).map(([input, value]) => of(input, value))];
  });
}

/**
 * #2196: a train's rows once this tick's are written: the journal's, its families this tick did not read kept, then what
 * changes, an input gone `none`.
 * @param {number} train @param {Value[]} base @param {Record<string, string> | null} seen
 */
function projectedOf(train, base, seen) {
  const mine = Object.fromEntries(Object.entries(seen ?? {}).filter(([key]) => key.startsWith(`${train}|`)));
  const rows = Object.entries(mine).map(([key, value]) => /** @type {[string, string]} */ ([key.slice(key.indexOf('|') + 1), value]));
  return new Map([...rows, ...changedOf(base, mine).map((v) => /** @type {[string, string]} */ ([v.input, v.value]))]);
}

/** #1990: the State line's word, for a train read with its line. @param {Inputs[number]} t @returns {[string, string][]} */
const lineValue = (t) => ('line' in t ? [[STATE_LINE, t.line ?? 'none']] : []);

/** #1592: the plan table's cars, without the other sub-issues; unread with no body. @param {number[] | null | undefined} planned @returns {[string, string][]} */
const carsValue = (planned) => (planned === undefined ? [] : [[CARS, planned ? planned.join(' ') || 'none' : 'unread']]);

/**
 * #1592: the go in force, and a grant's own rows on the tick that first reads its approving edit; a go that names a
 * digest (a `Plan digest:` box) approves the plan the journal holds once this tick is written, when that is its digest.
 * @param {Inputs[number]['grant']} g @param {() => Map<string, string>} projected @returns {[string, string][]}
 */
function grantValues(g, projected) {
  if (g === undefined) return [];
  if (g.unread || !g.edit) return [[GO_EDIT, g.unread ? (g.row ?? 'unread') : 'none']];
  /** @type {[string, string]} */
  const head = [GO_EDIT, g.edit.id];
  if (g.known) return [head, [GO_FOLDED, g.folded ?? 'none'], ...chatRows(GO_CHAT, g.edit)];
  const edit = { at: String(g.edit.at), by: g.edit.by ?? null };
  const live = g.explicit ? planNow(projected()) : null;
  const plan = live ? (digestOf(live) === g.explicit ? live : null) : g.plan;
  const why = live && !plan ? `the go approves plan digest ${g.explicit}, and the plan read now is ${digestOf(live)}` : String(g.why);
  if (!plan) return [head, [`${GRANT}${g.edit.id}`, unestablishedValue({ ...edit, why })], ...chatRows(GO_CHAT, g.edit)];
  return [head, [`${GRANT}${g.edit.id}`, grantValue({ ...edit, digest: digestOf(plan) })], [`${GO_PLAN}${g.edit.id}`, JSON.stringify(Object.fromEntries(plan))], ...chatRows(GO_CHAT, g.edit, digestOf(plan))];
}

/**
 * #2167: a car whose **Tripwire:** line says expected carries the trips its touches and issue predict, so the go approves that scope alone.
 * @param {Record<string, string>} effective @param {string[] | undefined} touches @param {string | null | undefined} body
 */
export const scoped = (effective, touches, body) => (effective.tripwire === 'expected' ? { ...effective, tripwireScope: scopeValue(predictTrips({ touches: normalTouches(touches ?? []), body })) } : effective);

/** Whole, never cut: the go's digest covers every touch (#1596); unread for no body, or no cell for the car. @param {string[] | undefined} touches */
const touchesValue = (touches) => (touches == null ? 'unread' : normalTouches(touches).join(' ') || 'none');
/** #1707: a sub-issue the plan it was read from does not list has no touches row. @param {Inputs[number]} t @param {number} car @returns {[string, string][]} */
const touchesRows = (t, car) => (Array.isArray(t.planned) && !t.planned.includes(car) ? [] : [[`${PLAN}${car}:touches`, touchesValue(t.planTouches?.[car])]]);

/** #1111: the ride's tracker facts, each only when it was read. @param {Pick<Inputs[number], 'subs' | 'closed' | 'closeout' | 'retrospective' | 'release' | 'stop'>} t @returns {[string, string][]} */
const rideValues = ({ subs, closed, closeout, retrospective, release, stop }) => [
  ...(subs ? [['subs', subs.join(' ') || 'none']] : []),
  ...(closed ? [[SUBS_CLOSED, closed.join(' ') || 'none']] : []),
  ...(typeof closeout?.open === 'boolean' ? [['closeout_state', closeout.open ? 'open' : 'closed']] : []),
  ...(retrospective === undefined ? [] : [['retrospective', retrospective ? 'yes' : 'no']]),
  ...(release ? [['release', releaseValue(release)]] : []),
  ...(stop === undefined ? [] : stopValues(stop)),
].map(([k, v]) => /** @type {[string, string]} */ ([k, v]));

/** `none` for a Blocks input whose sub-issue is no longer among the train's. @param {Value[]} values @param {Record<string, string>} seen @returns {Value[]} */
export function changedOf(values, seen) {
  const now = new Set(values.map(keyOf));
  const changed = values.filter((v) => (Object.hasOwn(seen, keyOf(v)) ? !immutable(v.input) && seen[keyOf(v)] !== v.value : !quiet(v)));
  for (const [key, value] of Object.entries(seen)) {
    const [train, input] = [Number(key.slice(0, key.indexOf('|'))), key.slice(key.indexOf('|') + 1)];
    const marker = markerOf(input);
    if (marker && now.has(keyOf({ train, input: marker })) && !now.has(key) && value !== 'none') changed.push({ train, input, value: 'none' });
  }
  return changed;
}

/** What `seen` kept of a family whose marker this tick did not read, so its later `none` is still said (#907 C3). @param {Value[]} values @param {Record<string, string>} seen */
function unreadOf(values, seen) {
  const now = new Set(values.map(keyOf));
  const trains = new Set(values.map((v) => v.train));
  return Object.fromEntries(
    Object.entries(seen).filter(([key]) => {
      const [train, input] = [Number(key.slice(0, key.indexOf('|'))), key.slice(key.indexOf('|') + 1)];
      const marker = markerOf(input) ?? (MARKERS.some(([, m]) => m === input) ? input : null);
      return marker != null && trains.has(train) && !now.has(key) && !now.has(keyOf({ train, input: marker }));
    }),
  );
}

/**
 * Throws when GitHub or the rows cannot be read, and then remembers nothing, so the next tick writes them again.
 * @param {{ read?: (kept: Record<string, string> | null) => Inputs | Promise<Inputs>, file?: string, write?: (rows: Input<'train_inputs'>[]) => Promise<unknown>,
 *   latest?: (trains: number[]) => Promise<Record<string, any>[]>, now?: () => Date, need?: number, saveRun?: boolean }} [o] `need`: a train whose plan must be read, or nothing is written
 * @returns {Promise<{ written: Value[], unsaved: string | null }>}
 */
export async function ingestInputs({ saveRun, read = (kept) => readRoad({ kept, go: { since: sinceOf(file), configFile: path.join(path.dirname(file), CONFIG_RUN), saveRun, recorded: latest } }), file = path.join(stateDir(), STATE_FILE), write = (rows) => append(TABLE, rows, { token: gcloudToken() }), latest = (trains) => query(latestSql(trains), { token: gcloudToken(), from: 'write' }), now = () => new Date(), need } = {}) {
  const kept = readJson(file, null);
  // #1990 C1: the read's start, so a row never claims a sight later than the read that made it.
  const saidAt = now().toISOString();
  const inputs = await read(kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : null);
  mustHavePlan(inputs, need);
  const trains = [...new Set(valuesOf(inputs).map((v) => v.train))];
  const rows = kept && typeof kept === 'object' && !Array.isArray(kept) ? null : trains.length ? await latest(trains) : [];
  const seen = rows ? Object.fromEntries(rows.map((r) => [keyOf({ train: Number(r.train_issue), input: String(r.input) }), String(r.value)])) : kept;
  const values = valuesOf(inputs, seen);
  const written = changedOf(values, seen);
  if (written.length) await write(written.map((v) => trainInputRow({ ...v, saidAt })));
  const had = seen ?? {};
  const grants = Object.entries(had).filter(([key]) => immutable(key.slice(key.indexOf('|') + 1)));
  // #1718 C8: a tick that read no go (a State outside draft, ready and running) keeps the one in force, so its withdrawal is still said.
  const goEdits = Object.entries(had).filter(([key]) => key.endsWith(`|${GO_EDIT}`) || key.endsWith(`|${AUTHORITY_EDIT}`));
  const next = JSON.stringify({ ...unreadOf(values, had), ...seenOf(inputs, had), ...typedOf(inputs, had), ...Object.fromEntries(goEdits), ...Object.fromEntries(values.map((v) => [keyOf(v), v.value])), ...Object.fromEntries(grants) });
  const stamped = stampRead(path.join(path.dirname(file), READ_STAMP), saidAt);
  if (next === JSON.stringify(seen)) return { written, unsaved: stamped };
  try {
    fs.writeFileSync(file, next);
    return { written, unsaved: stamped };
  } catch (error) {
    return { written, unsaved: `${file} was not saved (${messageOf(error)}), so the next tick may write the same values again` };
  }
}

/** Each train's GO_TYPED, once its go and Authority were both read, and who gave each (#2987). @param {Inputs} inputs @param {Record<string, string>} had @returns {Record<string, string>} */
function typedOf(inputs, had) {
  const asked = (/** @type {{ unread?: string, edit?: import('./go-record.mjs').ChatEdit | null } | undefined} */ g) => !g?.unread && !g?.edit?.untyped;
  const read = inputs.filter((t) => had[`${t.train}|${GO_TYPED}`] === BOTH_READ || (t.authority && asked(t.grant) && asked(t.authority)));
  return Object.fromEntries(read.map((t) => [`${t.train}|${GO_TYPED}`, BOTH_READ]));
}

/** #1718 S1: each train's GO_SEEN, kept while its go reads unread or not at all. @param {Inputs} inputs @param {Record<string, string>} had */
const seenOf = (inputs, had) =>
  Object.fromEntries(inputs.map((t) => [`${t.train}|${GO_SEEN}`, t.grant?.seen ?? (t.grant?.edit === undefined ? had[`${t.train}|${GO_SEEN}`] : undefined)]).filter(([, id]) => id != null));

/** The last whole read, less a margin, or null when none is stamped. @param {string} file */
function sinceOf(file) {
  const at = Date.parse(readIfThere(path.join(path.dirname(file), READ_STAMP))?.trim() ?? '');
  return Number.isFinite(at) ? at - SINCE_MARGIN_MS : null;
}

/** Null once written. @param {string} file @param {string} at */
function stampRead(file, at) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${at}\n`);
    return null;
  } catch (error) {
    return `${file} was not saved (${messageOf(error)}), so the inputs read as not read since its last stamp`;
  }
}

/** Never throws. @param {Parameters<typeof ingestInputs>[0]} [o] @returns {Promise<string | null>} */
export async function inputsLine(o) {
  try {
    const { written, unsaved } = await ingestInputs(o);
    const said = written.slice(0, SHOWN).map((v) => `#${v.train} ${v.input} ${cut(v.value)}`);
    const more = written.length > SHOWN ? `, and ${written.length - SHOWN} more` : '';
    return [written.length ? `inputs: ${written.length} written (${said.join(', ')}${more})` : null, unsaved && `inputs: ${unsaved}`].filter(Boolean).join('; ') || null;
  } catch (error) {
    const why = messageOf(error);
    return `inputs: nothing written (${notThere(why) ? `${TABLE} is not there yet: bash rational-trains/quality/setup.sh --tables makes it` : why}); the tick goes on`;
  }
}

/** In whole milliseconds, as the stamp's ISO time keeps it. @param {string} file */
const changedAt = (file) => Math.floor(fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity);

/** The newest `at` in the signal's arrivals (train/arrival.mjs), or -Infinity. @param {string} file */
export const newestArrival = (file) => Math.max(...Object.values(readJson(file, null)?.arrivals ?? {}).map((a) => Date.parse(a?.at) || -Infinity), -Infinity);

/**
 * Never throws: under RT_TELEMETRY=on, --export then --send once a day and on the tick after a train's arrival (#605);
 * a test's environment (RT_QUALITY_OFF=1) sends nothing.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string, now?: number, run?: typeof telemetryMain }} [o]
 * @returns {Promise<string | null>}
 */
export async function telemetryLine({ env = process.env, home = os.homedir(), now = Date.now(), run = telemetryMain } = {}) {
  if (qualityOff(env)) return null;
  try {
    const settings = loadSettings({ env });
    if (settings.get('telemetry') !== 'on') return null;
    const deployment = settings.get('deployment');
    const stamp = path.join(outboxDir({ home, deployment }), STAMP);
    const token = tokenFile({ home, deployment });
    const at = Date.parse(readIfThere(stamp)?.trim() ?? '');
    if (at > now - DAY_MS && at >= changedAt(token) && at >= newestArrival(stateFile(stateDir(home, deployment)))) return null;
    fs.mkdirSync(path.dirname(stamp), { recursive: true });
    fs.writeFileSync(stamp, `${new Date(now).toISOString()}\n`);    /** @type {string[]} */
    const exported = [];
    /** @type {string[]} */
    const sent = [];
    const into = (/** @type {string[]} */ list) => (/** @type {string} */ s) => list.push(...s.split('\n').filter(Boolean).map((l) => l.replace(/^telemetry: /, '')));
    const code = await run(['--export'], { out: () => {}, err: into(exported), now, home, env, by: 'schedule' }).catch((error) => (exported.push(messageOf(error)), 1));
    await run(['--send'], { out: into(sent), err: into(sent), now, home, env, by: 'schedule' });
    // A token this --send registered is not a reinstall: the stamp stays not older than it.
    const registered = changedAt(token);
    if (registered > now) fs.writeFileSync(stamp, `${new Date(registered).toISOString()}\n`);
    return `telemetry: ${[...(code ? [`the export: ${exported.at(-1) ?? `exit ${code}`}`] : []), ...sent].join('; ')}`;
  } catch (error) {
    return `telemetry: nothing sent (${messageOf(error)}); the tick goes on`;
  }
}

/**
 * #1113: the signal's own ledger read, kept in the state folder for the snapshot's dispatch holds; a read that fails is kept as its error.
 * Never throws. @param {{ file?: string, read?: () => any, now?: () => Date }} [o]
 */
export function ledgerLine({ file = path.join(stateDir(), LEDGER_FILE), read = () => readLedger(), now = () => new Date() } = {}) {
  /** @type {{ at: string, answer?: any, error?: string }} */
  let kept;
  try {
    kept = { at: now().toISOString(), answer: read() };
  } catch (error) {
    kept = { at: now().toISOString(), error: messageOf(error) };
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(kept));
    return null;
  } catch (error) {
    return `ledger: ${file} was not saved (${messageOf(error)})`;
  }
}

/**
 * Never throws. A paused tick takes only the inbox's finding actions (#2207): a Close or Reopen starts no train, and the pause
 * may be the very finding the owner closes; and its push requests, so a conductor still running gets its pushes (#2524). @param {{ paused?: boolean, inbox?: (o?: { kinds?: string[] }) => Promise<string | null>, inputs?: () => Promise<string | null>, telemetry?: () => Promise<string | null>, env?: NodeJS.ProcessEnv }} [o]
 */
export async function ingestLine({ paused = false, inbox = (o) => inboxLine(o), inputs = async () => [await inputsLine(), ledgerLine()].filter(Boolean).join('; ') || null, telemetry = () => telemetryLine(), env = process.env } = {}) {
  if (paused) return inbox({ kinds: [FINDING_ACTION, PUSH_REQUEST] });
  return [await inbox(), qualityOff(env) ? null : await inputs(), await telemetry()].filter(Boolean).join('; ') || null;
}

/** @param {number[]} trains */
export const latestSql = (trains) => trainInputsSql(trains);

/** @param {Value[]} values @param {Record<string, any>[]} rows @returns {string[]} */
export function agreeLines(values, rows) {
  const latest = new Map(rows.map((r) => [keyOf({ train: Number(r.train_issue), input: String(r.input) }), r]));
  const lines = [];
  for (const train of [...new Set(values.map((v) => v.train))]) {
    const mine = values.filter((v) => v.train === train && !immutable(v.input));
    const gaps = [];
    for (const v of mine) {
      const row = latest.get(keyOf(v));
      if (!row && !quiet(v)) gaps.push(`!!    #${train} ${v.input}: the signal reads ${v.value}, and no row says so`);
      else if (row && String(row.value) !== v.value) gaps.push(`!!    #${train} ${v.input}: the signal reads ${v.value}, the rows say ${row.value} (since ${row.said_at})`);
    }
    const now = new Set(mine.map(keyOf));
    const gone = (/** @type {string} */ input) => {
      const marker = markerOf(input);
      return marker != null && now.has(keyOf({ train, input: marker })) && !now.has(keyOf({ train, input }));
    };
    for (const r of rows.filter((x) => Number(x.train_issue) === train && String(x.value) !== 'none' && gone(String(x.input)))) {
      gaps.push(`!!    #${train} ${r.input}: the rows say ${r.value}, and it is no longer a ${goneAs(r.input)} the signal reads`);
    }
    const said = mine.filter((v) => !quiet(v));
    const signal = said.filter((v) => ['go', 'weekly_window'].includes(v.input) || v.input.startsWith(BLOCKS));
    const cars = said.filter((v) => v.input.startsWith(CAR)).length;
    const count = (/** @type {number} */ n, /** @type {string} */ what) => (n ? [`${n} ${what} line${n === 1 ? '' : 's'}`] : []);
    const shown = [...signal.map((v) => `${v.input} ${v.value}`), ...count(cars, 'car'), ...count(said.length - cars - signal.length, 'status')];
    lines.push(...(gaps.length ? gaps : [`OK    #${train}: ${shown.join(', ')}, as the rows say`]));
  }
  return lines;
}

/**
 * Never throws; writes nothing.
 * @param {{ read?: () => Inputs | Promise<Inputs>, queryImpl?: typeof query, token?: () => string }} [o]
 * @returns {Promise<{ lines: string[], gaps: number }>}
 */
export async function checkInputs({ read = () => readRoad(), queryImpl = query, token = gcloudToken } = {}) {
  const done = (/** @type {string[]} */ lines) => ({ lines, gaps: lines.filter((l) => l.startsWith('!!')).length });
  let values;
  try {
    values = valuesOf(await read());
  } catch (error) {
    return done([`!!    the trains' inputs could not be read from GitHub (${messageOf(error)})`]);
  }
  if (!values.length) return done(['OK    no train on the road: nothing to check']);
  try {
    return done(agreeLines(values, await queryImpl(latestSql([...new Set(values.map((v) => v.train))]), { token: token(), from: 'write' })));
  } catch (error) {
    const why = messageOf(error);
    return done([notThere(why) ? `WAIT  ${TABLE} is not there yet (bash rational-trains/quality/setup.sh --tables makes it): nothing to check` : `!!    ${TABLE} could not be read (${why})`]);
  }
}

if (isMain(import.meta.url)) {
  const usage = 'usage: node rational-trains/train/ingest.mjs --check | --refresh [--train <T>]';
  let a;
  try {
    ({ values: a } = parseArgs({ options: { check: { type: 'boolean' }, refresh: { type: 'boolean' }, train: { type: 'string' } } }));
  } catch (error) {
    process.stderr.write(`${messageOf(error)}\n${usage}\n`);
    process.exit(2);
  }
  // #1592: one tick's ingestion of the trains' inputs, before the release queue compares the go; exit 1 when it fails.
  if (a.refresh) {
    if (qualityOff()) process.exit(0);
    try {
      const { written } = await ingestInputs({ need: Number(a.train) || undefined, saveRun: false });
      console.log(`inputs: ${written.length} written`);
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${messageOf(error)}\n`);
      process.exit(1);
    }
  }
  if (!a.check) {
    process.stderr.write(`${usage}\n`);
    process.exit(2);
  }
  const { lines, gaps } = await checkInputs();
  for (const line of lines) console.log(line);
  console.log(`== inputs check: ${gaps ? `${gaps} gap${gaps === 1 ? '' : 's'}` : 'no gap'} (it never changes a verdict: exit 0)`);
}
