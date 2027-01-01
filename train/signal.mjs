#!/usr/bin/env node
// node rational-trains/train/signal.mjs [--post] [--json] | --set-state <train> <state> [--force] | --ensure-field
//   | --weekly-window <train> | --arrival <train>     exit 0 green, 3 ambulance, 4 red, 5 idle, 1 unreadable, 64 usage
// Which `ready` train may start now, decided from the `**State:**` line; with no board the journal is the index of
// trains, and an unreadable one holds the line. docs/designs/train-dispatcher.md has the rules.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { ghWithin, hostHere, hostRunner, restTracker, sleepSync } from './gh-bounded.mjs';
import { TRAIN_STATES } from '../quality/journal.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { qualityOff, record } from '../quality/record.mjs';
import { goInputsSync, observationOf, OWNERS_UNSET, ownersNow, recordedGo, refreshAfter } from './plan-digest.mjs';
import { authorityTicked, goComplete, goCount, isAuthority } from './authority.mjs';
import { boardOn } from '../quality/board.mjs';
import { planOrder, shortNameOf } from '../quality/project-fields.mjs';
import { primeStatuses, readStatus } from '../quality/statuses.mjs';
import { compare, parse, versionToken } from './versions.mjs';
import { makeUpRefusal } from './plan-check.mjs';
import { boxName, head, headLine, headWord, ownLines, saidLine, visibleLines } from './head-lines.mjs';
import { byTime, keepsHistory, knownOf, lagOf, lastWrite, mustKeepHistory, NO_HISTORY, rewritten, settled } from './go-history.mjs';
import { arrivalManual, arrivalOf, arrivalStep, arrivedByHand, closeOutChild, conductorOf, isRetrospective, onTheWay, plain as plainPush, PUSH_OFF, statusSaid, trainArrivalLine } from './arrival.mjs';
import { config } from '../lib/config.mjs';
import { ownIssueRefs, thisRepo } from '../lib/issue-refs.mjs';
import { boardId, onBoard } from './board-id.mjs';
import { addToBoard, ensureSignalField, FIELDS, LIGHTS, readFields, setOption } from './signal-board.mjs';
import { boardFailed, disagreement, discovery, journalLines, journalState, moveLine, moveSaid, openBlockers, refusedCars, settledBodies, signalWant, staleNote, timedGh, unlessElsewhere } from './signal-journal.mjs';
import { boards, portsAt, portsOf, productRepo, valueOf } from '../lib/code-host/hosts.mjs';
import { stateDir } from '../lib/files.mjs';
import { upgradeReader } from './status/health-view.mjs';
import { afterMove } from './status/snapshot-now.mjs';
import { utcMinute } from '../lib/time.mjs';
import { configuredLine } from './settings.mjs';
import { checksHere, decidedSaid, heldSaid } from '../lib/seams/check-decisions.mjs';
import { pushesOff } from './push-verdict.mjs';
import { notifyCmd } from './notify.mjs';
export { notifyCmd, repoEnv } from './notify.mjs';
import { lineAccount } from './conductor-start.mjs';
import { gateOnce, pendingMigrations, pendingText, readLedger, runGate } from './signal-gate.mjs';
import { isMain } from '../lib/main.mjs';
import { byVersion, commentBody, FOOTER, IDLE_MARK, idleNotice, label, MARK, nameOf, nextSaved, postUnposted, previousTrain, reason, stallStep, unposted, upsertComment } from './signal-post.mjs';
export { byVersion, commentBody, idleNotice, label, MARK, nextSaved, POST_BUDGET_MS, postUnposted, sameComment, unposted } from './signal-post.mjs';
export { pendingMigrations, primeStatuses, readLedger, runGate };
export { addToBoard, FIELDS, LIGHTS, readFields, setOption } from './signal-board.mjs';
export { formedWant, journalState } from './signal-journal.mjs';

export { headLine, headWord };
export { isRetrospective };

export const STATES = TRAIN_STATES;
/** Never chosen, and it holds the line until fixed. */
export const UNREADABLE = 'unreadable';
export const KINDS = ['ambulance', 'cart'];
/** The word decides guard A2 and a cart's fourth-digit version. */
export const KIND_WORDS = ['standard', ...KINDS];
export const FORMING = ['draft', 'ready'];
/** A move back from one of them is a recovery, never a forming. */
const RAN = ['running', 'arrived', 'closed'];
const LINT_TRIES = 3;
export const WEEKLY_IGNORED = 'ignored';
export const EXIT = { green: 0, error: 1, ambulance: 3, red: 4, idle: 5, usage: 64 };
/** This deployment's state folder, so two dispatchers' signals never remember each other's notices. */
export const stateFile = (dir = stateDir()) => path.join(dir, 'train-signal.json');

/** The State line in the issue's own voice: one quoted in code is an example, never a declaration. */
export function headOf(body) {
  const state = saidLine(body, 'State')?.match(/^[a-z][\w-]*/i)?.[0].toLowerCase() ?? null;
  const kind = headWord(body, 'Kind');
  // The whole leading number, whatever follows.
  const version = versionToken(headLine(body, 'Version'));
  return {
    state: STATES.includes(state) ? state : null,
    stateWord: state,
    kind: KINDS.includes(kind) ? kind : 'standard',
    kindWord: kind,
    version: version && parse(version) ? version : null,
  };
}

/** Null when it may. A tick never asks this: a running train must never be stopped over a word. */
export function kindRefusal(body, train = null) {
  const line = headLine(body, 'Kind');
  if (line == null || KIND_WORDS.includes(line.toLowerCase())) return null;
  // Cut by characters, never inside an emoji.
  const chars = [...line];
  const said = line ? `"${chars.length > 40 ? `${chars.slice(0, 39).join('').trimEnd()}…` : line}"` : 'nothing';
  return `${train ? `#${train}'s ` : 'its '}**Kind:** line says ${said}, which is not allowed: it takes standard, ambulance or cart, the word alone, or no line (a standard train). Fix the line; nothing forms on a default in its place (#1069)`;
}

/** Never from quoted code; a line that says anything but `ignored` is the default reserve. */
export function weeklyWindowOf(body) {
  const line = saidLine(body, 'Weekly window');
  const word = line?.match(/^[a-z][\w-]*/i)?.[0].toLowerCase() ?? null;
  return { ignored: word === WEEKLY_IGNORED, word, line };
}

export function weeklyWindowNote(body) {
  const w = weeklyWindowOf(body);
  if (w.line == null || w.ignored) return null;
  const said = w.word ? `**Weekly window:** "${w.word}" is not "${WEEKLY_IGNORED}", the one word that line takes` : `its **Weekly window:** line starts with no word ("${WEEKLY_IGNORED}", written bare, is the one it takes)`;
  return `${said}: the weekly reserve holds for it`;
}

/** Only that line's first word changes; with no line yet, one goes under the `**Version:**` line. */
export function withState(body, state) {
  if (!STATES.includes(state)) throw new Error(`not a train state: ${state}`);
  const text = String(body ?? '');
  const lines = text.split('\n');
  // Never an example quoted in code.
  const at = ownLines(text).find(([, line]) => head('State').test(line));
  if (at) {
    // A line that opens with a note is left to a person rather than rebuilt without it.
    const m = at[2].match(head('State'));
    if (!m || m[2].startsWith('<!--')) throw new Error('an HTML comment stands before the **State:** word; move the state by hand');
    // The word only ("draft." keeps its full stop); a placeholder <…> only.
    lines[at[0]] = at[2].replace(head('State'), (all, lead, rest) => `${lead}${state}${rest.startsWith('<') ? rest.replace(/^<[^>]*>/, '') : rest.replace(/^[a-z][\w-]*/i, '')}${all.endsWith('\r') ? '\r' : ''}`);
    return lines.join('\n');
  }
  // Never one quoted in code: a line put inside a fence is no line.
  const own = ownLines(text);
  const anchor = own.find(([, line]) => head('Version').test(line)) ?? own.find(([, line]) => head('Short name').test(line));
  if (!anchor) throw new Error('the body has no **Version:** or **Short name:** line to put a **State:** line under');
  lines.splice(anchor[0] + 1, 0, `**State:** ${state}${anchor[2].endsWith('\r') ? '\r' : ''}`);
  return lines.join('\n');
}

const plain = (line) => line.replace(/\*\*|__/g, '');

export const blocksNextTrain = (body) => visibleLines(body).some(([, line]) => /^\s*blocks\s*:\s*next train\b/i.test(plain(line)));

export const ambulanceAfterAmbulance = (body) => visibleLines(body).some(([, line]) => /^\s*[-*+]\s+\[[xX]\]\s+Ambulance after Ambulance\s*:\s*yes\b/i.test(plain(line)));

/** Null with no such section; "Ambulance after Ambulance" is left out: unticked it means "no", not "not yet". A name twice is told apart by its count. */
export function goBoxes(body) {
  const lines = visibleLines(body).map(([, line]) => line);
  const at = lines.findIndex((line) => /^##\s+Before the start\b/i.test(line));
  if (at < 0) return null;
  /** @type {{ name: string, ticked: boolean }[]} */
  const boxes = [];
  for (const line of lines.slice(at + 1)) {
    if (/^##\s/.test(line)) break;
    const m = plain(line).match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (!m || /^Ambulance after Ambulance\b/i.test(m[2].trim())) continue;
    const name = boxName(line) || `box ${boxes.length + 1}`;
    const twice = boxes.filter((b) => b.name.replace(/ \(\d+\)$/, '') === name).length;
    boxes.push({ name: twice ? `${name} (${twice + 1})` : name, ticked: m[1] !== ' ' });
  }
  return boxes;
}

const complete = (body) => goComplete(goBoxes(body));
const DIGEST_BOX = /^\s*[-*+]\s+\[[xX]\]\s.*?\bPlan digest\b\W*([0-9a-f]{16})\b/i;
const GO_PAGES = 5;
const GO_PAGE = 10;

const namedDigest = (body) => visibleLines(body).map(([, line]) => DIGEST_BOX.exec(plain(line))?.[1]).find(Boolean)?.toLowerCase() ?? null;

/**
 * #1592: the revision of the train's body that gave the go. #2361: `before` is the body just before that revision wrote it,
 * '' before the issue's creation, null where no revision read shows it.
 * @param {any} n @param {any} issue @param {string | null} before
 */
function approvedBy(n, issue, before) {
  const body = String(n.body);
  return { edit: { id: n.at === issue.createdAt ? 'created' : n.id, at: n.at, by: n.author }, body, before, boxes: goBoxes(body), digest: namedDigest(body) };
}

/** #2361: the oldest revision there is, read to the last page, had the creation alone before it. @param {any} n @param {any} issue */
const firstBefore = (n, issue) => (n.at === issue.createdAt ? '' : null);

/**
 * #1592: the go's approving edit from the body's edits, newest first: the revision after the last one whose go was not
 * complete, or that named another `Plan digest:` (a deleted revision proves no go). `known` is the edit recorded
 * before, `grant` its row, kept while every revision since `since` (ms) leaves the go as it was; #2303: the revisions
 * read so far are ordered together, a stop near the oldest of them reads the next page first, and `folded` says why a
 * re-tick since cannot be told from a plan edit.
 */
function approvingEdit(train, tracker, { known = null, grant = null, since = null, given = complete, named = namedDigest }) {
  const o = { ...knownOf(known, grant), since, given, named };
  const read = [];
  let after = null;
  for (let page = 0; page < GO_PAGES; page++) {
    const issue = valueOf(tracker.revisions(train, { first: known && !page ? 3 : GO_PAGE, after }));
    if (!issue.revisions.length && !page) return neverEdited(issue, given);
    read.push(...issue.revisions);
    const ordered = byTime(read);
    const step = walk(ordered, null, { ...o, lag: lagOf(ordered, issue), issue });
    if (step.stop && settled(step.at, ordered, !issue.next || page === GO_PAGES - 1)) return step.stop;
    if (!issue.next) return step.newer ? approvedBy(step.newer, issue, firstBefore(step.newer, issue)) : { edit: null };
    after = issue.next;
  }
  return { unread: `the go's approving edit is older than #${train}'s last ${GO_PAGES * GO_PAGE} revisions` };
}

/** @typedef {import('../lib/code-host/hosts.mjs').Runner} Runner */
/** @typedef {import('./go-history.mjs').IssueTracker} IssueTracker */

/** The product's issue tracker, through the caller's own runner. @param {Runner} [gh] */
const trackerOf = (gh) => portsOf(productRepo(), { gh }).tracker;

/** What the tracker has of an issue that has to be there. @template T @param {number} n @param {import('../lib/code-host/port.mjs').Result<T | null>} r @returns {T} */
function here(n, r) {
  const issue = valueOf(r);
  if (issue == null) throw new Error(`no issue #${n}`);
  return issue;
}

/**
 * #1592: the edit that gave the go, by the tracker's history of the train's body; #2910: a tracker that keeps none holds it.
 * An unread history throws as its runner did, so it holds the go and Authority, a recorded grant's too (#2294).
 * @param {number} train
 * @param {{ gh?: Runner, tracker?: IssueTracker, known?: string | null, grant?: string | null, since?: number | null, given?: (body: string) => boolean, named?: (body: string) => string | null }} [o]
 */
export const goEdit = (train, { gh, tracker = trackerOf(gh), ...o } = {}) => (keepsHistory(tracker) ? approvingEdit(train, tracker, o) : NO_HISTORY);

const neverEdited = (issue, given = complete) => (given(issue.body) ? approvedBy({ at: issue.createdAt, author: issue.author, body: issue.body }, issue, '') : { edit: null });

/** #1981: the edit that ticked Authority, walked as the go's is, its box alone deciding. */
export const authorityEdit = (train, o = {}) => goEdit(train, { ...o, given: (body) => authorityTicked(goBoxes(body)), named: () => null });

/** #1981: Authority on the train's issue now, for a queue with the journal off; throws on a tracker with no history (#2910). @param {number} train @param {{ gh?: Runner, tracker?: IssueTracker }} [o] */
export function authorityOnIssue(train, { gh, tracker = trackerOf(gh) } = {}) {
  mustKeepHistory(tracker);
  return authorityTicked(goBoxes(here(train, tracker.issue(Number(train), ['body'])).body));
}

/**
 * The revisions read, newest first: where the walk stops and the time of the revision it stopped at, or the oldest revision it read on to.
 * @param {any[]} nodes @param {any} newer @param {any} o @returns {{ stop?: any, at?: number, newer?: any }}
 */
function walk(nodes, newer, o) {
  let last = newer;
  for (const n of nodes) {
    const step = stepOf(n, last, o);
    if (step.stop) return { ...step, at: Date.parse(n.at) };
    last = step.newer;
  }
  return { newer: last };
}

/**
 * The walk at one revision, `newer` the one after it: where it stops, or the revision to read on from.
 * @param {any} n @param {any} newer
 * @param {{ known: string | null, at: number, digest: string | null, lag: string | null, since: number | null, issue: any, given: (body: string) => boolean, named: (body: string) => string | null }} o
 */
function stepOf(n, newer, o) {
  const given = n.body != null && o.given(n.body);
  const named = given ? o.named(n.body) : null;
  if (newer && (!given || named !== newer.named)) return { stop: approvedBy(newer, o.issue, n.body) };
  const own = ownEdit(n, named, o);
  if (own.renewed) return { stop: own.renewed };
  const folded = [...(newer?.folded ?? [o.lag].filter(Boolean)), ...[own.mine ? own.why : rewritten(n)].filter(Boolean)];
  const unchanged = own.mine || (o.since != null && Date.parse(n.at) < o.since);
  if (o.known && unchanged) return { stop: { edit: { id: o.known }, known: true, ...(folded.length ? { folded: folded.join('; ') } : {}) } };
  return given ? { newer: { ...n, named, folded } } : { stop: { edit: null } };
}

/**
 * #2303: the grant's own edit read at another time: only a digest it never approved proves a new go, kept apart from
 * the recorded grant; any other move is why a re-tick cannot be told. #2361: no revision shows the body the rewrite
 * replaced, so the renewal's `before` is null.
 * @param {any} n @param {string | null} named @param {{ known: string | null, at: number, digest: string | null, issue: any }} o
 */
function ownEdit(n, named, { known, at, digest, issue }) {
  const mine = known != null && (n.id === known || known.startsWith(`${n.id}@`));
  const moved = mine && Number.isFinite(at) && Date.parse(lastWrite(n)) !== at;
  if (moved && named && named !== digest) return { mine, renewed: approvedBy({ ...n, id: `${n.id}@${lastWrite(n)}`, at: lastWrite(n) }, issue, null) };
  return { mine, why: moved ? `the go's edit ${n.id} now reads ${lastWrite(n)}` : null };
}

/** #1592: each car's body as it stood at `at`, from the tracker's `bodiesAt`; null where that revision cannot be read. */
export function bodiesAt(cars, at, { gh = hostRunner, tracker = trackerOf(gh) } = {}) {
  const bodies = valueOf(tracker.bodiesAt(cars, at));
  return new Map(cars.map((n, i) => [n, bodies[i].ok ? bodies[i].value : null]));
}

/** The issue's go read now, ahead of the tick that ingests it (rt#400); throws when GitHub cannot be read. */
export function goTicked(train, { gh = hostRunner, repo = config().repo } = {}) {
  return complete(here(train, portsAt(hostHere(), repo, { gh }).tracker.issue(Number(train), ['body'])).body);
}

// A table row's cells, a pipe escaped as \| kept inside its cell; null for a line that is no row.
const cells = (line) =>
  /^\s*\|/.test(line)
    ? line
        .trim()
        .replace(/^\|/, '')
        .replace(/(?<!\\)\|$/, '')
        .split(/(?<!\\)\|/)
        .map((c) => c.trim())
    : null;

/** A cell that starts with a dash names none. */
export function dependsOn(body, repo = thisRepo()) {
  const out = new Map();
  let column = null;
  for (const [, line] of visibleLines(body)) {
    const row = cells(line);
    if (!row) continue;
    const at = row.findIndex((c) => /^depends on$/i.test(c));
    if (at >= 0) {
      column = at;
      continue;
    }
    const [car] = planOrder(line, repo);
    if (car == null || column == null) continue;
    const cell = row[column] ?? '';
    out.set(car, /^(?:[—–-]|none\b|$)/i.test(cell) ? [] : [...new Set(ownIssueRefs(cell, repo))]);
  }
  return out;
}

/** Matched by the project's id, never another owner's project that carries the same number; with no board, the journal's. */
export function boardOf(issue, board = boardId(), row = null, { read = querySync } = {}) {
  if (board == null) {
    const seen = readStatus(issue?.number, { on: false, read });
    return { itemId: null, since: seen.updatedAt ? { Status: seen.updatedAt } : {}, 'Train state': row?.state ?? null, Version: row?.version ?? null, Status: seen.status ?? null, Signal: null, Train: null };
  }
  const item = (issue?.projectItems?.nodes ?? []).find((n) => onBoard(n, board));
  const out = { itemId: item?.id ?? null, since: {} };
  const values = item?.fieldValues?.nodes ?? [];
  for (const [key, id] of Object.entries(FIELDS)) {
    const v = values.find((x) => id && x?.field?.id === id) ?? values.find((x) => x?.field?.name === key);
    if (v) out[key] = v.name ?? v.text ?? null;
    // The Status's update time is when it became Done: the release's time.
    if (v?.updatedAt) out.since[key] = v.updatedAt;
  }
  return out;
}

export function trainOf(issue, { board: boardNode = undefined, index = null, read = querySync } = {}) {
  const h = headOf(issue.body);
  const board = boardOf(issue, boardNode, index?.get(Number(issue.number)) ?? null, { read });
  const boardState = STATES.includes(board['Train state']) ? board['Train state'] : null;
  const boardVersion = String(board.Version ?? '').trim().replace(/^v/i, '');
  // A State word outside the five is no state: the line is the truth, so the train is `unreadable`.
  const unknown = h.stateWord != null && !h.state;
  return {
    number: Number(issue.number),
    title: issue.title ?? '',
    body: issue.body ?? '',
    open: issue.state === 'OPEN',
    state: unknown ? UNREADABLE : h.state ?? boardState,
    stateFrom: h.state ? 'line' : !unknown && boardState ? 'board' : null,
    stateWord: h.stateWord,
    boardState,
    kind: h.kind,
    kindWord: h.kindWord,
    version: h.version ?? (parse(boardVersion) ? boardVersion : null),
    shortName: shortNameOf(issue),
    status: board.Status ?? null,
    statusSince: board.since.Status ?? null,
    signal: board.Signal ?? null,
    boardTrain: board.Train ?? null,
    itemId: board.itemId,
    cars: (issue.subIssues?.nodes ?? []).map((n) => ({ number: Number(n.number), open: n.state === 'OPEN' })),
  };
}

const ok = (id, name, text) => ({ id, name, ok: true, text });
const fail = (id, name, text) => ({ id, name, ok: false, text });
const finished = (s) => Boolean(s) && (!s.open || s.status === 'Done');

/** #1592: the recorded go's author and time, on the line the dispatcher's start comment quotes. */
function goWords(conditions, after) {
  const given = conditions.find((x) => x.id === 'G')?.text.match(/, (given by @\S+ at \S+)/)?.[1];
  return given ? `the owner's go, ${given},` : `the owner's go${after}`;
}

/** The rows a go is judged by, null with the journal off, where the boxes decide. @param {typeof querySync} read @param {{ gh?: Runner, tracker?: IssueTracker }} o */
export const grantReader = (read, { gh, tracker = trackerOf(gh) }) => (qualityOff() ? () => (mustKeepHistory(tracker), null) : (/** @type {number} */ n) => goInputsSync(n, { read }));

/** Each reader is a function, so a condition that cannot be read fails that condition (red). */
export function signal({ trains, blockers = [], cut = null, whole = true, comments = () => [], tails = () => [], issues = () => ({}), ledger = () => ({ ok: true, envs: { dev: { missing: [] }, prod: { missing: [] } } }), gate = () => ({ go: true, text: 'GO' }), account = () => null, arrive = null, grant, owners = null, upgrade }) {
  const all = trains.map((t) => ({ ...t, effective: t.state }));
  const notes = [];
  const arrivals = [];
  const unarrived = [];

  for (const t of all.filter((x) => x.state === 'running')) {
    const a = arrivalOf(t, { comments });
    if (!a.arrived) {
      t.why = a.why;
      if (a.released) unarrived.push({ number: t.number, name: nameOf(t), releasedAt: a.releasedAt, missing: a.missing });
      continue;
    }
    const written = arrive ? arrive(t) : { ok: true, dry: true };
    if (!written.ok) {
      t.why = `released with its retrospective, but its arrival could not be written (${written.error})`;
      // Both signals came: nothing is missing that a person must write, so no stall alarm.
      continue;
    }
    t.effective = 'arrived';
    arrivals.push(t.number);
    notes.push(`${label(t)} arrives: its ${statusSaid()} is Done and its retrospective is posted${written.dry ? ' (a dry run: --post writes it)' : ''}`);
  }

  const running = all.filter((t) => t.effective === 'running');
  // A State line that names no state may be on a running train: it holds the line, named, until fixed.
  const unreadable = all.filter((t) => t.effective === UNREADABLE);
  for (const t of all.filter((x) => x.carsRefused)) notes.push(`${label(t)}: ${refusedCars(t)}`);
  for (const t of unreadable) notes.push(`${label(t)}: **State:** "${t.stateWord}" is no train state, so its state is unreadable: never chosen, and it holds the line until its line is fixed`);
  const ran = all.filter((t) => t.version && (t.effective === 'arrived' || t.effective === 'closed')).sort(byVersion);
  const ready = all.filter((t) => t.effective === 'ready').sort(byVersion);
  for (const t of ready.filter((x) => !x.version)) notes.push(`${label(t)} is ready but has no readable **Version:** line: it cannot be ordered`);
  // A ready vehicle the key did not find is read all the same, and said loudly.
  for (const t of ready.filter((x) => x.foundBy === 'title')) notes.push(hiddenNote(t));
  for (const t of all.filter((x) => x.kindWord && x.kind === 'standard' && x.kindWord !== 'standard')) notes.push(`${label(t)}: **Kind:** "${t.kindWord}" is no kind the signal knows; read as a standard train`);
  // A typo must neither pass for the switch nor go unseen.
  for (const t of all.filter((x) => x.effective !== 'arrived' && x.effective !== 'closed')) {
    const note = weeklyWindowNote(t.body);
    if (note) notes.push(`${label(t)}: ${note}`);
  }

  if (!ready.length) {
    const latest = [...running.filter((t) => t.version), ...ran].sort(byVersion).at(-1) ?? running[0] ?? null;
    // A train running is a busy path, never "idle"; the key is the running trains alone, so the phone hears it once.
    const line = running.length ? busyLine(running, all) : `idle: no ready train${latest ? ` (the last train, ${label(latest)}, has arrived)` : ''}`;
    return { outcome: 'idle', busy: running.length > 0, train: null, line, saw: sawLine(ready, null), conditions: [], arrivals, unarrived, notes, latest: latest?.number ?? null, idleKey: `idle:${running.map((t) => t.number).join(',') || 'none'}` };
  }

  const gateFor = gateOnce(gate);
  // A `ready` train the board shows started is running in all but its line: green would start it twice.
  const started = ready.filter((t) => t.status && t.status !== 'Todo');
  const c1 = () =>
    running.length || started.length || unreadable.length
      ? fail('1', 'no train running', [...running.map((t) => `${label(t)} is running${t.why ? ` (${t.why})` : ''}`), ...started.map((t) => `${label(t)} says ready, but its ${statusSaid()} is ${t.status}: it has started (set its line with \`--set-state ${t.number} running\`)`), ...unreadable.map((t) => `${label(t)}'s **State:** line says "${t.stateWord}", no train state: it may be running (fix its line, or \`--set-state ${t.number} <state>\`)`)].join('; '))
      : ok('1', 'no train running', 'no train is running');
  const c6 = (t) => {
    const weeklyIgnored = weeklyWindowOf(t.body).ignored;
    const on = account(t);
    const g = gateFor(weeklyIgnored, on);
    const says = `the gate${on ? ` on its Claude account ${on}` : ''} says`;
    if (!weeklyIgnored) return g.go ? ok('6', 'the gate', `${says} GO (the 5-hour and the weekly window)`) : fail('6', 'the gate', `${says} ${g.text}`);
    const why = `the weekly window is ignored for ${label(t)}: its issue says so, the owner's business decision (#738)`;
    notes.push(`${label(t)}: its issue says **Weekly window:** ${WEEKLY_IGNORED}, so the gate was asked without the weekly window for it, and for it alone; the 5-hour window holds`);
    return g.go ? ok('6', 'the gate', `${says} GO (the 5-hour window; ${why})`) : fail('6', 'the gate', `${says} ${g.text} (${why})`);
  };

  // The owner's go is the dispatcher's only authority to start a conductor: `ready` ahead of it is red.
  const go = (c) => {
    const boxes = goBoxes(c.body);
    if (!boxes) return fail('G', "the owner's go", `${label(c)} has no "## Before the start: the owner's go" section, so its go cannot be read`);
    if (!boxes.some((b) => !isAuthority(b.name))) return fail('G', "the owner's go", `the "Before the start: the owner's go" section of ${label(c)} has no box${boxes.length ? ' but Authority, which decides the merges alone (#1981)' : ''}`);
    const open = boxes.map((b, i) => (b.ticked || isAuthority(b.name) ? null : i + 1)).filter(Boolean);
    if (open.length) return fail('G', "the owner's go", `the owner's go is not complete: box${open.length > 1 ? 'es' : ''} ${open.join(', ')} of ${boxes.length} unticked`);
    const g = recordedGo(c.number, grant, owners);
    return (g.ok ? ok : fail)('G', "the owner's go", `the owner's go is ticked (${goCount(boxes)})${g.text}`);
  };

  const previousOf = (c) => previousTrain(all, c, { state: (t) => t.effective });
  const rowed = (c) => all.filter((t) => t.row && t !== c).map((t) => ({ t, number: t.number, version: t.row.version, state: t.row.state }));
  // #2311: the journal's own previous train and last finished one, so a body that left them can never pass for them.
  const previousByRow = (c) => previousTrain(rowed(c), { t: c, number: c.number, version: c.row?.version ?? c.version, state: c.row?.state ?? c.state })?.t ?? null;
  const lastByRow = (c) => rowed(c).filter((r) => (r.state === 'arrived' || r.state === 'closed') && r.version).sort(byVersion).at(-1)?.t ?? null;
  // A deployment's first train: none has run, runs or holds an unreadable line, and the read was whole.
  const firstTrain = (c) => cut == null && whole && all.every((t) => t === c || FORMING.includes(t.effective));
  const noEarlier = `no earlier train was found, so its arrival cannot be checked${cut ? `; the search for open trains returned ${cut.returned} of ${cut.count}, so an earlier one may be past it` : ''}${whole ? '' : '; the closed trains or the board were read only in part, so an earlier one may be past them'}`;

  // A migration with no ledger row holds the line whether or not its tail was marked, first train included.
  const c5 = (prev) => {
    const why = [];
    let held = [];
    if (prev) {
      try {
        held = tails(prev.number).filter((s) => s.open && blocksNextTrain(s.body));
        if (held.length) why.push(`${held.map((s) => `#${s.number}`).join(', ')}, a manual tail of ${label(prev)}, is marked **Blocks:** next train`);
      } catch (error) {
        held = null;
        why.push(`the manual tails of ${label(prev)} could not be read (${reason(error)})`);
      }
    }
    let pending = null;
    try {
      pending = pendingMigrations(ledger());
      const files = pending.off ? '' : pendingText(pending);
      if (files) {
        const fix = 'apply them by hand (CLAUDE.md: dev first, then production) and record each with `supabase migration repair --status applied <version>`';
        // Tails that could not be read are said above: no tail is claimed missing.
        why.push(
          !prev || held === null || held.length
            ? `migration files with no ledger row (${files}): ${fix}`
            : `migration files with no ledger row (${files}), and no open manual tail of ${label(prev)} carries **Blocks:** next train: a migration tail holds the next train (#1037), so file it as a sub-issue of ${label(prev)} with that line on its own, then ${fix}`,
        );
      }
    } catch (error) {
      why.push(`the migration ledger could not be read (${reason(error)}), so an unapplied migration cannot be ruled out`);
    }
    if (why.length) return fail('5', 'no tail blocks it', why.join('; '));
    const ledgerSaid = pending?.off ? 'the migration ledger is not read here (RT_LEDGER_OFF=1)' : 'every migration file has a ledger row on dev and production';
    return ok('5', 'no tail blocks it', `${prev ? `no open manual tail of ${label(prev)} is marked **Blocks:** next train` : 'no previous train, so no manual tail'}, and ${ledgerSaid}`);
  };

  const c4 = (c) => {
    const what = 'what its cars depend on';
    if (c.carsRefused) return fail('4', what, refusedCars(c));
    const own = new Set([c.number, ...planOrder(c.body), ...c.cars.map((x) => x.number)]);
    const external = [...new Set([...dependsOn(c.body).values()].flat())].filter((n) => !own.has(n)).sort((x, y) => x - y);
    if (!external.length) return ok('4', what, 'no car depends on an issue outside the train');
    const named = external.map((n) => `#${n}`).join(', ');
    try {
      const states = issues(external);
      const open = external.filter((n) => !finished(states[n]));
      return open.length ? fail('4', what, `its cars depend on ${open.map((n) => `#${n}${states[n] ? ` (${states[n].status ?? 'no Status'})` : ' (unreadable)'}`).join(', ')}, not finished`) : ok('4', what, `what its cars depend on outside the train is finished: ${named}`);
    } catch (error) {
      return fail('4', what, `${named}, which its cars depend on, could not be read (${reason(error)})`);
    }
  };

  const standard = (c) => {
    const prev = previousOf(c);
    const out = [c1(), go(c)];
    if (!c.version) out.push(fail('2', 'the previous train arrived', `${label(c)} has no readable **Version:** line, so it has no place in the order`));
    else if (!prev) out.push(firstTrain(c) ? ok('2', 'the previous train arrived', 'no earlier train: the first train of this deployment') : fail('2', 'the previous train arrived', noEarlier));
    else if (prev.effective === 'arrived' || prev.effective === 'closed') out.push(ok('2', 'the previous train arrived', `the previous train, ${label(prev)}, has arrived`));
    else out.push(fail('2', 'the previous train arrived', `the previous train, ${label(prev)}, has not arrived: it is ${prev.effective}${prev.why ? ` (${prev.why})` : ''}`));

    out.push(...journalHold(c, [prev, previousByRow(c)]));
    out.push(blockers.length ? fail('3', 'no `blocks-trains`', `open \`blocks-trains\`: ${blockers.map((b) => `#${b.number}`).join(', ')}`) : ok('3', 'no `blocks-trains`', 'no open issue has the label `blocks-trains`'));

    out.push(c4(c), c5(prev));
    out.push(c6(c));
    return out;
  };

  const ambulance = (a) => {
    const last = ran.at(-1) ?? null;
    const again = last?.kind === 'ambulance' && !ambulanceAfterAmbulance(a.body);
    const openCars = a.cars.filter((x) => x.open).length;
    return [
      c1(),
      go(a),
      again ? fail('A2', 'not right after an Ambulance', `the last train to run, ${label(last)}, was an Ambulance: tick "Ambulance after Ambulance: yes" on ${label(a)} to run another`) : ok('A2', 'not right after an Ambulance', last?.kind === 'ambulance' ? `the last train, ${label(last)}, was an Ambulance, and the box "Ambulance after Ambulance: yes" is ticked` : 'the last train to run was no Ambulance'),
      openCars ? ok('A3', 'a decision list', `${openCars} open car${openCars > 1 ? 's' : ''}`) : fail('A3', 'a decision list', a.carsRefused ? refusedCars(a) : `an empty decision list: ${label(a)} has no open car (sub-issue), so there is nothing to run`),
      ...journalHold(a, [last, lastByRow(a)]),
      c6(a),
    ];
  };

  const failing = (conditions) => conditions.filter((x) => !x.ok);
  const reasons = (conditions) => failing(conditions).map((x) => `${x.id}. ${x.text}`).join('; ');
  const decide = (blockersFirst) => (blockersFirst.length ? `; its step 0 decides the open \`blocks-trains\` first: ${blockersFirst.map((b) => `#${b.number}`).join(', ')}` : '');

  const c = ready[0];
  const saw = (train, passed = null) => sawLine(ready, train, passed);
  // #2213: the tick tries activation before it dispatches, so the pending train's release is not fixed by its go.
  const window = (n, starting = false) => {
    const text = upgrade?.({ running: running[0]?.number ?? null, ready: n, starting });
    return text ? { upgrade: text } : {};
  };
  if (c.kind === 'ambulance') {
    const conditions = ambulance(c);
    if (!failing(conditions).length) return { outcome: 'ambulance', train: c.number, ...window(c.number, true), line: `#${c.number} 🚑 ambulance: ${nameOf(c)} may start (${goWords(conditions, ',')} no train running, the gate says GO)${decide(blockers)}`, saw: saw(c), conditions, arrivals, unarrived, notes, blockers: blockers.map((b) => b.number) };
    return { outcome: 'red', train: c.number, ...window(c.number), line: `#${c.number} 🔴 red: ${reasons(conditions)}`, saw: saw(c), conditions, arrivals, unarrived, notes };
  }
  const conditions = standard(c);
  if (!failing(conditions).length) return { outcome: 'green', train: c.number, ...window(c.number, true), line: `#${c.number} 🟢 green: ${nameOf(c)} may start (${goWords(conditions, '')} and all six conditions hold)`, saw: saw(c), conditions, arrivals, unarrived, notes };

  // Red for the line: the first ready Ambulance may still go past it.
  const a = ready.find((t) => t !== c && t.kind === 'ambulance');
  if (a) {
    const passing = ambulance(a);
    if (!failing(passing).length) return { outcome: 'ambulance', train: a.number, ...window(a.number, true), passed: c.number, passedReasons: reasons(conditions), line: `#${a.number} 🚑 ambulance: ${nameOf(a)} may start past ${label(c)}'s red (${goWords(passing, ',')} no train running, the gate says GO)${decide(blockers)}`, saw: saw(a, c), conditions: passing, arrivals, unarrived, notes, blockers: blockers.map((b) => b.number) };
    return { outcome: 'red', train: c.number, ...window(c.number), line: `#${c.number} 🔴 red: ${reasons(conditions)}; the Ambulance ${label(a)} is red too: ${reasons(passing)}`, saw: saw(c), conditions, also: { train: a.number, conditions: passing }, arrivals, unarrived, notes };
  }
  const when = running.length && !started.length && !unreadable.length && failing(conditions).every((x) => x.id === '1' || (x.id === '2' && running.includes(previousOf(c)))) ? `; it starts when ${running.map((t) => `#${t.number}`).join(' and ')} ${running.length > 1 ? 'arrive' : 'arrives'}` : ''; // #876
  return { outcome: 'red', train: c.number, ...window(c.number), line: `#${c.number} 🔴 red: ${reasons(conditions)}${when}`, saw: saw(c), conditions, arrivals, unarrived, notes };
}

const shortLabel = (t) => [`#${t.number}`, t.shortName || t.version].filter(Boolean).join(' ');

/** A car the table names that is no sub-issue is not done: nothing says it is. Null: its cars were refused. */
export function carsDone(t) {
  if (t.carsRefused) return null;
  const open = new Map((t.cars ?? []).map((c) => [c.number, c.open]));
  const planned = planOrder(t.body);
  const list = planned.length ? planned : [...open.keys()];
  return { done: list.filter((n) => open.get(n) === false).length, total: list.length };
}

/** Null when there is none. */
function nextAfter(running, trains) {
  const top = running.filter((t) => t.version).sort(byVersion).at(-1)?.version ?? null;
  return trains.filter((t) => t.effective === 'draft' && t.version && (!top || compare(t.version, top) > 0)).sort(byVersion)[0] ?? null;
}

export function busyLine(running, trains) {
  const each = running.map((t) => {
    const c = carsDone(t);
    return `${shortLabel(t)} running${c?.total ? ` (car ${c.done}/${c.total})` : ''}`;
  });
  const next = nextAfter(running, trains);
  return `path busy: ${each.join(', ')}. ${next ? `Next draft: ${shortLabel(next)} (waits for the go).` : 'Next: none ready.'}`;
}

/** A vehicle discovery misses entirely is the one thing this line cannot name. */
export function sawLine(ready, train, passed = null) {
  if (!ready.length) return 'ready: none';
  const list = ready.map((t) => `${label(t)}${t.foundBy === 'title' ? ' [by its title alone]' : ''}`).join(', ');
  const forWhom = train ? `; the signal is for #${train.number}${passed ? `, an Ambulance past #${passed.number}` : ''}` : '';
  return `ready, lowest version first: ${list}${forWhom}`;
}

export function hiddenNote(t, { on = boardOn() } = {}) {
  const key = t.itemId ? 'its board "Train state" is unset' : 'it is not on the board';
  // Cut by characters, never inside an emoji.
  const chars = [...String(t.title ?? '')];
  const title = chars.length > 60 ? `${chars.slice(0, 59).join('').trimEnd()}…` : chars.join('');
  const found = `Only its title, "${title}", did, and a title that does not start with "${TITLE_WORD}" would have hidden it.`;
  if (!on || t.index === 'journal') return `!! ${label(t)} is ready, and the journal's trains, the index the dispatcher finds a vehicle by${on ? '' : ' with no board'}, did not find it: it is not in the journal's trains. ${found} \`signal.mjs --set-state ${t.number} ready\` records it`;
  return `!! ${label(t)} is ready, and the board's "Train state", the key the dispatcher finds a vehicle by, did not find it: ${key}. ${found} Set the key: \`signal.mjs --set-state ${t.number} ready\` (#1071)`;
}

/** The fallback that finds a vehicle the key misses, never the key. */
export const TITLE_WORD = 'Autopilot';
export const SEARCH_SIZE = 50;

/**
 * #2311: discovery without a body (the journal's trains; the board's own key with the journal off), then a body by
 * number for each train `want` picks from it; an `Autopilot …` title is the fallback, said loudly. A failed read names its call.
 * @param {{ gh?: Runner, tracker?: IssueTracker, board?: string | null, read?: typeof querySync, want?: (rows: any[]) => number[], journal?: boolean, pause?: ((ms: number) => unknown) | null }} [o]
 */
export function readAll({ gh = hostRunner, tracker = restTracker(timedGh(gh)), board = boardId({ gh }), read = querySync, want = signalWant(), journal = board == null || !qualityOff(), pause = null } = {}) {
  const call = timedGh(gh);
  const d = { ...discovery(call, { tracker, board, read, journal, valuesOf: (item) => boardOf({ projectItems: { nodes: [item] } }, board), title: TITLE_WORD, size: SEARCH_SIZE }), place: headOf };
  const issues = settledBodies(tracker, want, d, { read, pause: journal ? pause : null });
  const numbers = [...new Set([...d.rows.keys(), ...d.titled.keys(), ...issues.keys()])].filter((n) => issues.get(n));
  const items = board == null ? null : boards.boardItems(call, numbers);
  if (board == null) primeStatuses(numbers, { read });
  const trains = numbers.map((n) => vehicleOf(issues.get(n), { board, read, journal, d, items })).filter((t) => t != null).map((t) => withCars(t, tracker));
  const unkeyed = trains.filter((t) => journal && t.foundBy === 'title' && !['ready', 'draft', 'arrived', 'closed'].includes(t.state)).map((t) => `${label(t)} is ${t.state}, and the journal's trains did not find it: only its title did. \`signal.mjs --set-state ${t.number} ${t.state === UNREADABLE ? '<state>' : t.state}\` records it`);
  // A full closed page: a train may be past it.
  return { trains, blockers: openBlockers(tracker), cut: null, whole: !d.full, warnings: [staleNote(d.found), ...unkeyed].filter(Boolean).map((w) => `!! ${w}`) };
}

/** An issue read as a train, or null: one titled so with no State line is no vehicle (#408). */
function vehicleOf(issue, { board, read, journal, d, items }) {
  const n = Number(issue.number);
  if (d.titled.has(n) && !headOf(issue.body).stateWord) return null;
  if (items) issue.projectItems = items.get(n);
  const t = { ...trainOf(issue, { board, index: board == null ? d.rows : null, read }), foundBy: d.titled.has(n) ? 'title' : journal ? 'journal' : 'board', index: journal ? 'journal' : 'board', ...(journal && d.rows.has(n) ? { row: d.rows.get(n) } : {}) };
  return t.state ? t : null;
}

/** #2216: the sub-issues of a vehicle not closed, the ones the signal counts; a closed one's are never read. */
function withCars(t, tracker) {
  if (t.state === 'closed') return t;
  const { value, refused } = unlessElsewhere(() => valueOf(tracker.carsOf(t.number, ['number', 'state'])));
  return refused ? { ...t, cars: [], carsRefused: refused } : { ...t, cars: value.map((s) => ({ number: s.number, open: s.state === 'OPEN' })) };
}

/** #2311: a train whose body and journal row disagree holds the start: the candidate, and the trains its conditions read. */
function journalHold(c, others) {
  const said = [...new Set([c, ...others].filter(Boolean))].map((t) => [t, disagreement(t)]).filter(([, d]) => d.length);
  if (!said.length) return [];
  return [fail('J', 'the journal agrees', said.map(([t, d]) => `${label(t)}: ${d.join('; ')}`).join('; ') + `: the body and the journal's row disagree, so the train behind it may not be the one the journal knows; \`signal.mjs --set-state <N> <state>\` records the line (\`--force\` to move the journal back)`)];
}

/** Each comment's first line. @param {number} train @param {IssueTracker} tracker */
const readComments = (train, tracker) => valueOf(tracker.comments(Number(train))).map((c) => c.body.split('\n')[0]);

/** @param {number} train @param {{ gh?: Runner, tracker?: IssueTracker }} [o] */
export function readTails(train, { gh, tracker = trackerOf(gh) } = {}) {
  return valueOf(tracker.carsOf(Number(train), ['number', 'state', 'body', 'bodyRevision'])).map(({ state, ...n }) => ({ ...n, open: state === 'OPEN' }));
}

/**
 * The rows say what the signal read: ingest.mjs parses nothing itself. A train whose cars are refused has its line alone, so
 * the rows it has stay as they are.
 */
export function readInputs({ gh = hostRunner, tracker = undefined, board = boardId({ gh }), pick = (trains) => trains, want = undefined } = {}) {
  return pick(readAll({ gh, tracker, board, ...(want ? { want } : {}) }).trains).map((t) => {
    const said = { train: t.number, line: t.stateFrom === 'line' ? t.state : null };
    const { value, refused } = unlessElsewhere(() => readTails(t.number, { gh, tracker }));
    if (refused) return { ...said, refused };
    return { ...said, go: goBoxes(t.body), weekly: weeklyWindowLine(weeklyWindowOf(t.body)), tails: value.map((s) => ({ issue: s.number, open: s.open, blocks: blocksNextTrain(s.body) })) };
  });
}

/** Each one's state, asked as an issue and, where the tracker has no such issue, as a pull request; one that is neither throws. @param {number[]} numbers @param {Pick<import('../lib/code-host/hosts.mjs').Ports, 'tracker' | 'codeHost'>} ports */
function statesOf(numbers, { tracker, codeHost }) {
  const issues = valueOf(tracker.issuesOf(numbers, ['number', 'state'])).map(valueOf);
  const rest = numbers.filter((_, i) => !issues[i]);
  const prs = rest.length ? valueOf(codeHost.prsOf(rest, ['number', 'state'])).map(valueOf) : [];
  return Object.fromEntries(numbers.map((n, i) => [n, issues[i] ?? here(n, { ok: true, value: prs[rest.indexOf(n)] })]));
}

/** @param {number[]} numbers @param {{ gh?: Runner, ports?: Parameters<typeof statesOf>[1], board?: string | null, read?: typeof querySync }} [o] */
export function readIssues(numbers, { gh, ports = undefined, board = boardId({ gh }), read = querySync } = {}) {
  const nodes = board == null ? statesOf(numbers, ports ?? portsOf(productRepo(), { gh })) : boards.statesOnBoard(numbers, { gh });
  if (board == null) primeStatuses(numbers, { read });
  const out = {};
  for (const n of numbers) if (nodes[n]) out[n] = { open: nodes[n].state === 'OPEN', status: boardOf(nodes[n], board, null, { read }).Status ?? null };
  return out;
}

/** @typedef {{ gh?: Runner, tracker?: IssueTracker, on?: boolean }} OneTrain */

/** A train's issue in the shape `trainOf` reads, its cars left out; with a board its items and the node id that puts it there. @param {number} train @param {OneTrain} [o] @returns {any} */
const issueAlone = (train, { gh, tracker = trackerOf(gh), on = boardOn() } = {}) => ({ ...here(train, tracker.issue(Number(train), ['number', 'title', 'state', 'body'])), ...(on ? boards.onBoards(train, { gh }) : {}) });

/** @param {number} train @param {OneTrain} [o] @returns {any} */
export function readTrain(train, { gh, tracker = trackerOf(gh), on } = {}) {
  return { ...issueAlone(train, { gh, tracker, on }), subIssues: { nodes: valueOf(tracker.carsOf(Number(train), ['number', 'state'])) } };
}

/** The gate answers now: no wait on a rate limit. @type {Runner} */
const ghNow = (args, input, opts) => hostRunner(args, input, { ...opts, waits: [], timeout: 20_000 });

/** Over REST, which still answers while GraphQL is limited; throws, and the gate keeps its reserve. */
export function readWeeklyWindow(train, { gh = ghNow } = {}) {
  return weeklyWindowOf(here(train, restTracker(gh).issue(Number(train), ['body'])).body);
}

export const weeklyWindowLine = (w) => (w.ignored ? WEEKLY_IGNORED : w.line == null ? 'default' : `other ${w.word ?? '(no word)'}`);

/**
 * Forward only unless `force`; a forced move to a state not above the line's is the one row that may lower the
 * journal's furthest state. A body changed during the lint is checked again, up to LINT_TRIES. #2616: with `rowFirst`
 * the board's writes are the answer's `toBoard`, for a caller that awaits the row before them.
 */
export function setState(train, state, { gh = hostRunner, tracker = trackerOf(gh), force = false, fields = null, write = record, lint = null, board: boardNode = null, read = querySync, rowFirst = false } = {}) {
  if (!STATES.includes(state)) throw new Error(`not a train state: ${state} (one of ${STATES.join(', ')})`);
  let issue = issueAlone(train, { gh, tracker });
  let t;
  let board;
  for (let tries = 1; ; tries += 1) {
    board = boardNode ?? boardId({ gh });
    t = trainOf(issue, { board, read });
    if (t.state && STATES.indexOf(state) < STATES.indexOf(t.state) && !force) throw new Error(`#${train} is ${t.state}; moving it back to ${state} needs --force`);
    // Forming holds its Kind line to the allowlist, --force or not; a train that has run is never stopped by it.
    const ran = RAN.includes(t.state);
    const refused = FORMING.includes(state) && !ran ? kindRefusal(issue.body, train) : null;
    if (refused) throw new Error(refused);
    // A train already `ready` re-asserted is no new go.
    if (!(state === 'ready' && !ran && t.state !== 'ready' && !force && lint)) break;
    const red = lint(train);
    if (red) throw new Error(red);
    const again = issueAlone(train, { gh, tracker });
    if ((again.body ?? '') === (issue.body ?? '')) break;
    if (tries >= LINT_TRIES) throw new Error(`#${train}'s issue changed while its make-up was checked, ${tries} times running: nothing written; run it again once the issue holds still (#1451)`);
    issue = again;
  }
  const body = withState(issue.body, state);
  if (body !== issue.body) valueOf(tracker.editIssue(Number(train), { body }));
  const journal = journalState(train, state, t, { force, write });
  const moved = { from: t.state, to: state, line: body !== issue.body, journal };
  if (board == null) return { ...moved, board: 'no board' };
  // A failure after the line moved is thrown, the line's row on the error.
  const toBoard = () => {
    try {
      const item = t.itemId || addToBoard(issue, { gh, ...(boardNode ? { board: boardNode } : {}) });
      if (t.boardState !== state || !t.itemId) setOption(item, 'Train state', state, { gh, ...(boardNode ? { board: boardNode } : {}), ...(fields ? { fields } : {}) });
      return t.itemId ? 'the board' : 'put on the board';
    } catch (error) {
      // The line has moved and its row is on its way: the caller that catches this still awaits it.
      if (error && typeof error === 'object') error.journal = journal;
      throw error;
    }
  };
  return rowFirst ? { ...moved, toBoard } : { ...moved, board: toBoard() };
}

const readSaved = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** Throws only when the trains cannot be read at all; every failed write is a warning, and the signal stands. */
export function tick({ post = false, gh = hostRunner, ports = undefined, gate = (o) => runGate(o), account = (t) => lineAccount(t.body, t.number, process.env), ledger = () => readLedger(), now = new Date(), dir = undefined, notify = notifyCmd, conductor = (n) => conductorOf(n, { now, dir }), read = querySync, write = record, owners = ownersNow(), pause = sleepSync } = {}) {
  const boardNode = boardId({ gh });
  const on = boardNode != null;
  const { tracker, codeHost } = ports ?? portsOf(productRepo(), { gh });
  const file = stateFile(dir);
  const saved = readSaved(file);
  // #2311: the trains on the way at the tick before are read whatever their place, so an arrival by hand is never lost.
  const { trains, blockers, cut, whole, warnings: said = [] } = readAll({ gh, tracker: ports?.tracker, board: boardNode, read, want: signalWant(saved), pause });
  const warnings = [...said];
  // A vehicle the key misses may be past the page.
  if (cut != null) warnings.push(`!! the search for open issues titled "${TITLE_WORD} …" counts ${cut.count} and returned ${cut.returned}: a vehicle the ${on ? "board's key" : "journal's index"} misses may be past them`);
  const journal = [];
  const moved = [];
  let fields = null;
  const board = () => (fields ??= readFields({ gh }));
  const result = signal({
    trains,
    blockers,
    cut,
    whole,
    comments: (n) => readComments(n, tracker),
    tails: (n) => readTails(n, { tracker }),
    issues: (ns) => readIssues(ns, { gh, ports: { tracker, codeHost }, board: boardNode, read }),
    ledger,
    gate,
    account,
    grant: grantReader(read, { tracker }),
    owners,
    upgrade: upgradeReader(),
    arrive: post
      ? (t) => {
          try {
            journal.push(setState(t.number, 'arrived', { gh, tracker, write, read, ...(on ? { fields: board() } : {}) }).journal);
            return { ok: true };
          } catch (error) {
            // A failure carrying the line's row came after the State line moved: its arrival push is owed now.
            if (error?.journal) {
              journal.push(error.journal);
              moved.push(t.number);
            }
            return { ok: false, error: reason(error) };
          }
        }
      : null,
  });
  warnings.push(...result.notes, ...(owners == null && result.conditions.some((x) => x.id === 'G') ? [OWNERS_UNSET] : []));

  // The trains the journal keys, a board's too (#2311).
  const lines = journalLines(trains, result.arrivals, { post, write });
  warnings.push(...lines.warnings);
  journal.push(...lines.rows);
  for (const t of (on ? trains : []).filter((x) => x.stateFrom === 'line' && x.boardState !== x.state && !result.arrivals.includes(x.number))) {
    const where = t.itemId ? `the board's Train state says ${t.boardState ?? 'nothing'}` : 'it is not on the board';
    if (!post || !t.itemId) {
      warnings.push(`${label(t)}: its State line says ${t.state}, but ${where}${t.itemId ? ' (--post sets the board to the line)' : ''}`);
      continue;
    }
    try {
      setOption(t.itemId, 'Train state', t.state, { gh, fields: board() });
      warnings.push(`${label(t)}: the board's Train state was ${t.boardState ?? 'unset'}; set to its line, ${t.state}`);
    } catch (error) {
      warnings.push(`${label(t)}: the board's Train state (${t.boardState ?? 'unset'}) disagrees with its line (${t.state}) and could not be set (${reason(error)})`);
    }
  }

  if (post && result.train != null) {
    const t = trains.find((x) => x.number === result.train);
    const light = LIGHTS[result.outcome];
    // With no board the signal comment carries the light.
    if (on && !t?.itemId) warnings.push(`#${result.train} is not on the board: no Signal set`);
    else if (on && t.signal !== light) {
      try {
        setOption(t.itemId, 'Signal', light, { gh, fields: board() });
      } catch (error) {
        warnings.push(`#${result.train}: the Signal field was not set (${reason(error)}${/no field/.test(reason(error)) ? '; make it once with --ensure-field' : ''})`);
      }
    }
    try {
      upsertComment(result.train, MARK, commentBody(result, { trains, now }), { tracker });
    } catch (error) {
      warnings.push(`#${result.train}: the signal comment was not written (${reason(error)})`);
    }
  }

  const byHand = arrivedByHand(trains, saved);
  for (const t of byHand) warnings.push(`${label(t)} reads arrived, set by hand since the tick before: its arrival is recorded now`);
  // Those whose board write failed after the line moved too: the next tick reads them as arrived already.
  const arrivedTrains = trains.filter((x) => result.arrivals.includes(x.number) || moved.includes(x.number) || byHand.includes(x));
  if (post) {
    const notice = idleNotice(saved, result);
    let delivered = false;
    if (notice) {
      let failed = false;
      if (result.latest != null) {
        try {
          upsertComment(result.latest, IDLE_MARK, `${IDLE_MARK}\n### 🚦 Train signal: ${result.busy ? 'path busy' : 'idle'}\n\n${notice.message}\n\n<sub>${FOOTER} Changed ${utcMinute(now)}.</sub>`, { tracker });
          delivered = true;
        } catch (error) {
          failed = true;
          warnings.push(`the idle notice was not posted on #${result.latest} (${reason(error)})`);
        }
      }
      // ntfy shows `**` as typed.
      const pushed = notify(plainPush(notice.message), { kind: 'idle' });
      if (pushed) delivered = true;
      else if (pushed === false) failed = true;
      if (!delivered && !failed) {
        delivered = true;
        warnings.push(`the idle notice: ${PUSH_OFF}, and no issue to post it on; said once`);
      } else if (!delivered) warnings.push(`the idle notice reached no channel${pushed === null ? ` (${PUSH_OFF})` : ''}; the next tick tries again`);
    }
    const next = { ...nextSaved(saved, result, { notice, delivered, now }), ...stallStep(result, { saved, post, tracker, notify, conductor, now, warnings }), onTheWay: onTheWay(trains, arrivedTrains) };
    if (!next.onTheWay.length) delete next.onTheWay;
    if (JSON.stringify(next) !== JSON.stringify(saved)) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(next));
      } catch (error) {
        warnings.push(`${file} was not written (${reason(error)})`);
      }
    }
  }
  else stallStep(result, { saved, post, tracker, notify, conductor, now, warnings });
  // The verdict and its own writes never wait for the posting step.
  const missing = on ? unposted(trains) : [];
  if (!post) for (const t of missing) warnings.push(`${label(t)}: it has no Train on the board, so Train Guard does not show it (--post puts it there, as \`train-board.mjs --train ${t.number} --post\` does)`);
  return { ...result, warnings, unposted: missing, arrivedTrains, journal: Promise.all(journal) };
}

/** Whatever the posting step does, it only adds warnings. @param {{ post?: boolean, tickImpl?: typeof tick, postImpl?: typeof postUnposted, manualImpl?: typeof arrivalManual, closeOut?: Parameters<typeof arrivalStep>[1]['closeOut'] } & Parameters<typeof tick>[0]} [options] */
export async function run({ post = false, tickImpl = tick, postImpl = postUnposted, manualImpl = arrivalManual, closeOut, ...opts } = {}) {
  const ticked = tickImpl({ post, ...opts });
  // Sent before the script may exit; they never reject.
  await ticked.journal;
  // After the rows, so Train Guard's reading sees the train arrived.
  const pushed = Array.isArray(ticked.arrivedTrains) ? await arrivalStep(ticked.arrivedTrains, { post, file: stateFile(opts.dir), notify: opts.notify ?? ((m) => notifyCmd(m, { kind: 'arrival' })), now: opts.now ?? new Date(), gh: opts.gh ?? hostRunner, manualImpl, cars: carsDone, closeOut }) : [];
  const r = pushed.length ? { ...ticked, warnings: [...ticked.warnings, ...pushed] } : ticked;
  if (!post || !r.unposted?.length) return r;
  let said;
  try {
    said = await postImpl(r.unposted);
  } catch (error) {
    said = [`Train Guard's posting step failed (${reason(error)}); the next tick tries again`];
  }
  return { ...r, warnings: [...r.warnings, ...said] };
}

/**
 * A move the journal did not record failed, with a board too (#1990). #1846: `refresh` rewrites the snapshot
 * once the row is written; what it says is a warning, never a failed move.
 * @param {number} train @param {() => any} move @param {{ refresh?: () => Promise<string | null> }} [o]
 */
export async function moveAnswer(train, move, { refresh = async () => null } = {}) {
  try {
    const r = move();
    const j = await r.journal;
    const said = moveLine(train, { ...r, board: r.board ?? r.toBoard() }, j);
    return said.ok ? { code: 0, line: said.line, ...(await afterMove(j, refresh)) } : { code: EXIT.error, line: said.line };
  } catch (error) {
    // A board that failed after the line moved: the line's row goes out all the same; the first line whole, past reason()'s 160.
    return { code: EXIT.error, line: boardFailed(train, String(error?.message ?? error).split('\n')[0], await error?.journal) };
  }
}

export const summaryOf = (r) => ({ outcome: r.outcome, signal: LIGHTS[r.outcome] ?? null, train: r.train, line: r.line, saw: r.saw ?? null, failing: (r.conditions ?? []).filter((x) => !x.ok).map((x) => ({ id: x.id, text: x.text })), also: r.also ? { train: r.also.train, failing: r.also.conditions.filter((x) => !x.ok).map((x) => ({ id: x.id, text: x.text })) } : null, passed: r.passed ?? null, arrivals: r.arrivals ?? [], warnings: r.warnings ?? [] });

const USAGE = 'usage: signal.mjs [--post] [--json]\n       signal.mjs --set-state <train> <draft|ready|running|arrived|closed> [--force]\n       signal.mjs --ensure-field\n       signal.mjs --weekly-window <train>\n       signal.mjs --arrival <train>\n';

if (isMain(import.meta.url)) {
  let a;
  let positionals;
  try {
    ({ values: a, positionals } = parseArgs({ allowPositionals: true, options: { post: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, 'set-state': { type: 'string' }, force: { type: 'boolean', default: false }, 'ensure-field': { type: 'boolean', default: false }, 'weekly-window': { type: 'string' }, 'body-file': { type: 'string' }, arrival: { type: 'string' } } }));
  } catch (error) {
    process.stderr.write(`${reason(error)}\n${USAGE}`);
    process.exit(EXIT.usage);
  }
  // A read: it stands first and takes no flag that writes. --body-file is the gate's tests' stand-in.
  if (a['weekly-window'] != null || a['body-file'] != null) {
    if (!/^\d+$/.test(a['weekly-window'] ?? '') || positionals.length || a.post || a.json || a.force || a['ensure-field'] || a['set-state'] != null || a.arrival != null) {
      process.stderr.write(USAGE);
      process.exit(EXIT.usage);
    }
    try {
      console.log(weeklyWindowLine(a['body-file'] != null ? weeklyWindowOf(fs.readFileSync(a['body-file'], 'utf8')) : readWeeklyWindow(Number(a['weekly-window']))));
      process.exit(0);
    } catch (error) {
      console.log(`unreadable: ${reason(error)}`);
      process.exit(EXIT.error);
    }
  }
  if (a.arrival != null) {
    if (!/^\d+$/.test(a.arrival) || positionals.length || a.post || a.json || a.force || a['ensure-field'] || a['set-state'] != null) {
      process.stderr.write(USAGE);
      process.exit(EXIT.usage);
    }
    try {
      const n = Number(a.arrival);
      console.log(trainArrivalLine(trainOf(readTrain(n)), await arrivalManual(n), { cars: carsDone }));
      process.exit(0);
    } catch (error) {
      console.log(`unreadable: ${reason(error)}`);
      process.exit(EXIT.error);
    }
  }
  if (a['ensure-field']) {
    try {
      const { created, field } = ensureSignalField();
      console.log(`== Signal field ${created ? 'made' : 'already there'}: ${field.id} (${(field.options ?? []).map((o) => `${o.name} ${o.id}`).join(', ')})`);
      process.exit(0);
    } catch (error) {
      console.log(`== the Signal field was not made: ${reason(error)}`);
      process.exit(EXIT.error);
    }
  }
  if (a['set-state'] != null) {
    const [state] = positionals;
    if (!/^\d+$/.test(a['set-state']) || !STATES.includes(state) || positionals.length !== 1) {
      process.stderr.write(USAGE);
      process.exit(EXIT.usage);
    }
    // The dispatcher stops --set-state at 5 minutes: the board's rate-limit waits end well inside them.
    const r = await moveAnswer(Number(a['set-state']), () => setState(Number(a['set-state']), state, { gh: ghWithin(2 * 60_000), rowFirst: true, force: a.force, lint: (n) => makeUpRefusal(n) }), { refresh: refreshAfter(Number(a['set-state']), state, { observe: (at = new Date()) => observationOf(tick({ post: false, gh: ghWithin(2 * 60_000), now: at }), at) }) });
    console.log(moveSaid(Number(a['set-state']), state, r));
    process.exit(r.code);
  }
  if (positionals.length) {
    process.stderr.write(USAGE);
    process.exit(EXIT.usage);
  }
  try {
    // The dispatcher stops a tick at 15 minutes, and the posting step has 3 of its own (POST_BUDGET_MS).
    const r = await run({ post: a.post, gh: ghWithin(8 * 60_000), closeOut: closeOutChild });
    if (r.saw) process.stderr.write(`== ${r.saw}\n`);
    process.stderr.write(`== ${configuredLine()}\n`);
    const off = await checksHere();
    const [held, decided, pushes] = [heldSaid(off), decidedSaid(off), pushesOff()];
    if (held) process.stderr.write(`!! checks off with no owner decision (a train does not start on them): ${held}\n`);
    if (decided) process.stderr.write(`== checks off by the owner's decision: ${decided}\n`);
    if (pushes) process.stderr.write(`== ${pushes}\n`);
    for (const w of r.warnings) process.stderr.write(`== ${w}\n`);
    console.log(a.json ? JSON.stringify(summaryOf(r)) : r.line);
    process.exit(EXIT[r.outcome]);
  } catch (error) {
    const line = `signal unreadable: ${reason(error)}`;
    console.log(a.json ? JSON.stringify({ outcome: 'error', signal: null, train: null, line }) : line);
    process.exit(EXIT.error);
  }
}
