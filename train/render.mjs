// @ts-check
// No tool reads a train's state out of a markdown body: a ticked box is an event ingested once into the journal,
// and the renderer puts the box back as the row says.
import { manualStepRow, ofRepo, query, trainEventRow, TRAIN_STATES } from '../quality/journal.mjs';
import { portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { config } from '../lib/config.mjs';
import { bqIso, utcMinute } from '../lib/time.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { hostHere } from './gh-bounded.mjs';
import { TAIL_MARK, tailLines } from './manual-tail.mjs';
import { stepName } from './holds.mjs';
import { kindLines, kindOf } from './step-kind.mjs';

/** @typedef {{ train: number, state: string | null, stateAt: string | null, kind: string | null, shortName: string | null, version: string | null }} TrainRow */
/** @typedef {{ stepId: string, train: number, status: 'open' | 'done' | 'dropped', issue: number | null, ordinal: number | null, title: string | null, why: string | null, blocks: string | null, owner: string | null, ts: string | null, recordedAt: string | null, source: string | null, kind: string | null }} Step */
/** @typedef {{ trains: Map<number, TrainRow>, steps: Map<number, Step[]> }} Journal */

/** @typedef {import('../lib/code-host/port.mjs').IssueTracker} IssueTracker */
/** Whose issues a close-out is among: the tracker, else `repo`'s through the caller's own runner. @typedef {{ gh?: import('../lib/code-host/hosts.mjs').Runner, repo?: string, tracker?: IssueTracker }} Asked */

/** @param {Asked} o @returns {IssueTracker} */
export const trackerOf = ({ gh, repo = config().repo, tracker }) => tracker ?? portsAt(hostHere(), repo, { gh }).tracker;

const STATUSES = ['open', 'done', 'dropped'];

/** BigQuery's epoch seconds or an ISO string as ISO; null for nothing. */
export const isoOf = bqIso;

/** @param {unknown} v */
const text = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());

/** @param {unknown} v */
const int = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** @param {Record<string, any>} r @param {Set<number>} wanted @returns {TrainRow | null} */
function trainRowOf(r, wanted) {
  const train = int(r?.train_issue);
  // Every row of trains_latest has a state: a row without one is not such a row.
  if (train == null || !wanted.has(train) || !TRAIN_STATES.includes(String(r.state))) return null;
  const state = String(r.state);
  return { train, state, stateAt: isoOf(r.state_at), kind: text(r.kind), shortName: text(r.short_name), version: text(r.version) };
}

/** @param {Record<string, any>} r @param {Set<number>} wanted @returns {Step | null} */
export function stepOf(r, wanted) {
  const train = int(r?.train_issue);
  const status = String(r?.status);
  if (train == null || !wanted.has(train) || !text(r.step_id) || !STATUSES.includes(status)) return null;
  return {
    stepId: String(r.step_id),
    train,
    status: /** @type {Step['status']} */ (status),
    issue: int(r.issue),
    ordinal: int(r.ordinal),
    title: text(r.title),
    why: text(r.why),
    blocks: text(r.blocks),
    owner: text(r.owner),
    ts: isoOf(r.ts),
    recordedAt: isoOf(r.recorded_at),
    source: text(r.source),
    kind: text(r.kind),
  };
}

/**
 * Throws when it cannot read, which is never the same as "no row"; this deployment's rows alone. A caller that writes
 * from them reads `from: 'write'` (#1339).
 * @param {number[]} trains
 * @param {{ token?: string | null, queryImpl?: (sql: string, opts: any) => Promise<Record<string, any>[]> } & import('../quality/journal.mjs').From} [opts]
 * @returns {Promise<Journal>}
 */
export async function readJournal(trains, { token = null, queryImpl = query, from = 'read' } = {}) {
  const wanted = new Set((trains ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0));
  /** @type {Journal} */
  const out = { trains: new Map(), steps: new Map() };
  if (!wanted.size) return out;
  if (queryImpl === query && !token) throw new Error('no token for the journal');
  const list = [...wanted].sort((a, b) => a - b).join(',');
  const [trainRows, stepRows] = await Promise.all([
    queryImpl(`SELECT train_issue, state, state_at, kind, short_name, version FROM \`{{project}}.{{dataset}}.trains_latest\` WHERE train_issue IN (${list}) AND ${ofRepo()}`, { token, from }),
    queryImpl(`SELECT * FROM \`{{project}}.{{dataset}}.manual_steps_latest\` WHERE train_issue IN (${list}) AND ${ofRepo()} ORDER BY train_issue, issue, ordinal, step_id`, { token, from }),
  ]);
  if (!Array.isArray(trainRows) || !Array.isArray(stepRows)) throw new Error('the journal gave no rows');
  fill(out, trainRows, stepRows, wanted);
  return out;
}

/** @param {Journal} out @param {Record<string, any>[]} trainRows @param {Record<string, any>[]} stepRows @param {Set<number>} wanted */
function fill(out, trainRows, stepRows, wanted) {
  for (const r of trainRows) {
    const row = trainRowOf(r, wanted);
    if (row) out.trains.set(row.train, row);
  }
  for (const r of stepRows) {
    const step = stepOf(r, wanted);
    if (!step) continue;
    if (!out.steps.has(step.train)) out.steps.set(step.train, []);
    /** @type {Step[]} */ (out.steps.get(step.train)).push(step);
  }
}

// BigQuery types a bare NULL as INT64 in a UNION ALL, so its padding is cast to the column's type in the views.
const TAIL_COLUMNS = {
  state: 'STRING', state_at: 'TIMESTAMP', short_name: 'STRING', version: 'STRING', step_id: 'STRING', status: 'STRING', issue: 'INT64', ordinal: 'INT64',
  title: 'STRING', why: 'STRING', blocks: 'STRING', owner: 'STRING', ts: 'TIMESTAMP', recorded_at: 'TIMESTAMP', source: 'STRING', kind: 'STRING', pr: 'INT64',
};

/** @param {string} list the trains, comma-joined @returns {{ bigquery: string, sqlite: string }} */
function tailJournalSql(list) {
  const text = (/** @type {boolean} */ typed) => {
    const pad = (/** @type {string} */ c, /** @type {string} */ type) => (typed ? `CAST(NULL AS ${type}) AS ${c}` : `NULL AS ${c}`);
    const branch = (/** @type {string} */ src, /** @type {string[]} */ have, /** @type {string} */ from, distinct = '') =>
      `SELECT ${distinct}'${src}' AS src, train_issue, ${Object.entries(TAIL_COLUMNS).map(([c, type]) => (have.includes(c) ? c : pad(c, type))).join(', ')} FROM ${from}`;
    return [
      branch('train', ['state', 'state_at', 'kind', 'short_name', 'version'], `\`{{project}}.{{dataset}}.trains_latest\` WHERE train_issue IN (${list}) AND ${ofRepo()}`),
      branch('step', ['step_id', 'status', 'issue', 'ordinal', 'title', 'why', 'blocks', 'owner', 'ts', 'recorded_at', 'source', 'kind'], `\`{{project}}.{{dataset}}.manual_steps_latest\` WHERE train_issue IN (${list}) AND ${ofRepo()}`),
      branch('car', ['pr'], `\`{{project}}.{{dataset}}.cars_latest\` WHERE train_issue IN (${list}) AND ${ofRepo()}`, 'DISTINCT '),
    ].join('\nUNION ALL\n') + '\nORDER BY train_issue, issue, ordinal, step_id';
  };
  return { bigquery: text(true), sqlite: text(false) };
}

/**
 * #1332: readJournal's rows and each train's stored car PRs (`readManual`'s `stored`), in one query for every train.
 * Throws when it cannot read, as readJournal does.
 * @param {number[]} trains
 * @param {{ token?: string | null, queryImpl?: (sql: { bigquery: string, sqlite: string }, opts: any) => Promise<Record<string, any>[]> }} [opts]
 * @returns {Promise<{ journal: Journal, prs: Map<number, number[]> }>}
 */
export async function readTailJournal(trains, { token = null, queryImpl = query } = {}) {
  const wanted = new Set((trains ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0));
  /** @type {{ journal: Journal, prs: Map<number, number[]> }} */
  const out = { journal: { trains: new Map(), steps: new Map() }, prs: new Map() };
  if (!wanted.size) return out;
  if (queryImpl === query && !token) throw new Error('no token for the journal');
  const rows = await queryImpl(tailJournalSql([...wanted].sort((a, b) => a - b).join(',')), { token });
  if (!Array.isArray(rows)) throw new Error('the journal gave no rows');
  const of = (/** @type {string} */ src) => rows.filter((r) => r?.src === src);
  fill(out.journal, of('train'), of('step'), wanted);
  for (const r of of('car')) {
    const train = int(r.train_issue);
    if (train == null || !wanted.has(train)) continue;
    out.prs.set(train, [...(out.prs.get(train) ?? []), Number(r.pr)]);
  }
  return out;
}

// The one body reader kept: step 7 is the input device's edge, read to turn boxes into rows, once each.

export const stepMark = (/** @type {string} */ id) => `<!-- step ${id} -->`;
const MARK = /<!--\s*step\s+([0-9]+:[\w.-]+)\s*-->/;
const PARENT = /^[-*+]\s+\[([ xX])\]\s+\*\*7\.(?!\d)/;
const BOX = /^(\s+)[-*+]\s+\[([ xX])\]\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;

/** Matched as a number, so train 70 never takes train 700's close-out. @param {unknown} title */
export function closeOutTrain(title) {
  const m = String(title ?? '').match(/^\s*Close-out:\s*train\s*#(\d+)\b/i);
  return m ? Number(m[1]) : null;
}

/** @param {string} raw */
function boxTitle(raw) {
  const plain = String(raw ?? '')
    .replace(MARK, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\*\*|__|`/g, '')
    .trim();
  const first = plain.split(/(?<=[.!?])\s/)[0].replace(/[.:]$/, '').trim();
  return first.length > 120 ? `${first.slice(0, 119).trimEnd()}…` : first;
}

/**
 * @typedef {{ line: number, indent: string, ticked: boolean, raw: string, title: string, id: string | null, none: boolean }} Box
 * @typedef {{ found: boolean, parentTicked: boolean, answered: boolean, parent: number, end: number, boxes: Box[] }} StepSeven
 */

/** Each line as rendered, its comments cut, and whether a fence holds it. @param {string[]} lines */
function shown(lines) {
  let inComment = false;
  let inFence = false;
  return lines.map((raw) => {
    let rest = raw.replace(/\r$/, '');
    let out = '';
    while (rest) {
      const at = rest.indexOf(inComment ? '-->' : '<!--');
      if (at < 0) {
        if (!inComment) out += rest;
        break;
      }
      if (!inComment) out += rest.slice(0, at);
      rest = rest.slice(at + (inComment ? 3 : 4));
      inComment = !inComment;
    }
    const fenced = inFence || FENCE.test(out);
    if (FENCE.test(out)) inFence = !inFence;
    return { out, fenced };
  });
}

/** `answered` false only for a step 7 that says nothing; `found` false for a body with no step-7 box. @param {unknown} body @returns {StepSeven} */
export function stepSeven(body) {
  const lines = String(body ?? '').split('\n');
  const seen = shown(lines);
  let parent = -1;
  seen.forEach((s, i) => {
    if (!s.fenced && PARENT.test(s.out)) parent = i;
  });
  if (parent < 0) return { found: false, parentTicked: false, answered: false, parent: -1, end: -1, boxes: [] };
  const parentTicked = /\[[xX]\]/.test(/** @type {RegExpMatchArray} */ (seen[parent].out.match(PARENT))[0]);
  let end = parent + 1;
  while (end < lines.length) {
    const s = seen[end];
    // A line that is not indented ends the block (step 8, a heading, a paragraph); a fence's own lines do not.
    if (!s.fenced && s.out.trim() !== '' && !/^\s/.test(s.out)) break;
    end++;
  }
  /** @type {Box[]} */
  const found = [];
  for (let i = parent + 1; i < end; i++) {
    if (seen[i].fenced) continue;
    const m = seen[i].out.match(BOX);
    if (!m) continue;
    const raw = lines[i].replace(/\r$/, '');
    const id = raw.match(MARK)?.[1] ?? null;
    const title = boxTitle(m[3]);
    found.push({ line: i, indent: m[1], ticked: m[2] !== ' ', raw, title, id, none: /^none\b/i.test(title) });
  }
  const depth = Math.min(...found.map((b) => b.indent.length));
  const boxes = found.filter((b) => b.indent.length === depth);
  const answered = parentTicked || boxes.some((b) => !b.none) || boxes.some((b) => b.none && b.ticked);
  let last = end;
  while (last > parent + 1 && lines[last - 1].trim() === '') last--;
  return { found: true, parentTicked, answered, parent, end: last, boxes };
}

const STEP = /^[-*+]\s+\[([ xX])\]\s+\*\*(\d+[a-z]?)\.(?!\d)/;

/** The close-out's numbered boxes (`0`, `0b`, `7`…), outside fences and comments; `done` when ticked or "not needed". @param {unknown} body */
export function closeOutSteps(body) {
  return shown(String(body ?? '').split('\n'))
    .filter((s) => !s.fenced && STEP.test(s.out))
    .map((s) => {
      const m = /** @type {RegExpMatchArray} */ (s.out.match(STEP));
      return { id: m[2], done: m[1] !== ' ' || /\bnot needed\b/i.test(s.out) };
    });
}

/**
 * One search for all of them when `train` is null; several for one train: the newest. Throws when they cannot be read.
 * @param {{ train?: number | null } & Asked} [o]
 * @returns {Map<number, { number: number, title: string, body: string, open: boolean }>}
 */
export function readCloseOuts({ train = null, ...asked } = {}) {
  const list = valueOf(trackerOf(asked).issues({ state: 'all', title: `Close-out: train #${train == null ? '' : Number(train)}` }, ['number', 'title', 'body', 'state']));
  /** @type {Map<number, { number: number, title: string, body: string, open: boolean }>} */
  const out = new Map();
  for (const i of list) {
    const t = closeOutTrain(i.title);
    if (t == null || (train != null && t !== Number(train))) continue;
    const had = out.get(t);
    if (!had || i.number > had.number) out.set(t, { number: i.number, title: i.title, body: i.body, open: i.state === 'OPEN' });
  }
  return out;
}

/** @param {number} train @param {number} closeOut */
const unansweredNote = (train, closeOut) => `#${Number(train)}: close-out #${Number(closeOut)}'s step 7 was never answered (its box is unticked and lists no step): write each of the owner's steps as a box under it, or tick its "none" box`;

/** A step recorded with `--add` is an answer. @param {{ train: number, closeOut: number, body: string, steps?: Step[] | null }} o */
export function unansweredOf({ train, closeOut, body, steps = [] }) {
  const seven = stepSeven(body);
  return seven.found && !seven.answered && !(steps ?? []).length ? unansweredNote(train, closeOut) : null;
}

/** @param {Step} s */
const boxed =(s) => (s.status === 'open' ? ' ' : 'x');

/** @param {Step} s @param {string} indent */
const renderBox = (s, indent) => `${indent}- [${boxed(s)}] ${s.title ?? s.stepId}${s.status === 'dropped' ? ` (dropped${s.why ? `: ${s.why}` : ''})` : ''} ${stepMark(s.stepId)}`;

/** @param {Box} box @param {Step} s */
function rerender(box, s) {
  const words = box.raw.replace(MARK, '').replace(/\s+$/, '');
  const ticked = words.replace(/^(\s+[-*+]\s+)\[[ xX]\]/, `$1[${boxed(s)}]`);
  const dropped = s.status === 'dropped' && !/\bdropped\b/i.test(ticked) ? ` (dropped${s.why ? `: ${s.why}` : ''})` : '';
  return `${ticked}${dropped} ${stepMark(s.stepId)}`;
}

/** The settings check's own lines go, rendered again from each step's text as it reads now. @param {unknown} body */
const withoutTail = (body) => String(body ?? '').split('\n').filter((l) => !l.includes(TAIL_MARK)).join('\n');

/**
 * Pure. A box with no id becomes a row; a newly ticked `open` step is a `done` row and a `box_ticked` event, once.
 * @param {{ train: number, closeOut: number, body: string, steps: Step[], now?: string, source?: string }} o
 */
export function ingestSteps({ train, closeOut, body: given, steps, now = new Date().toISOString(), source = 'ingest' }) {
  const body = withoutTail(given);
  const seven = stepSeven(body);
  /** @type {Record<string, any>[]} */
  const stepRows = [];
  /** @type {Record<string, any>[]} */
  const eventRows = [];
  const mine = (steps ?? []).filter((s) => s.train === Number(train));
  const known = new Map(mine.map((s) => [s.stepId, s]));
  if (!seven.found) return { seven, rows: { manual_steps: stepRows, train_events: eventRows }, steps: mine, body: given, added: 0, ticked: 0 };
  const lines = String(body).split('\n');
  const prefix = `${Number(closeOut)}:7.`;
  // A marker from another train's close-out is read as unmarked: its row would change that train's step silently.
  const ownId = (/** @type {Box} */ box) => (box.id && (known.has(box.id) || box.id.startsWith(prefix)) ? box.id : null);
  const used = new Set([...seven.boxes.map(ownId), ...mine.map((s) => s.stepId)].filter((id) => id?.startsWith(prefix)).map((id) => Number(String(id).slice(prefix.length))));
  let next = 1;
  const fresh = () => {
    while (used.has(next)) next++;
    used.add(next);
    return next;
  };
  /** @type {Map<string, Step>} */
  const folded = new Map(known);
  const write = (/** @type {Step} */ s, /** @type {string | null} */ why = null) => {
    stepRows.push(manualStepRow({ train: s.train, step: s.stepId, status: s.status, issue: s.issue, ordinal: s.ordinal, title: s.title, why, blocks: s.blocks, owner: s.owner, ts: s.ts, kind: s.kind, source, recordedAt: now }));
    folded.set(s.stepId, s);
  };
  let added = 0;
  let ticked = 0;
  const inBody = new Set();
  // A box with no id whose step is recorded already takes back its step's id by its words, so a retry records it once.
  const claimed = new Set(seven.boxes.map(ownId).filter(Boolean));
  const unmarked = mine.filter((s) => s.stepId.startsWith(prefix) && !claimed.has(s.stepId));
  const recordedFor = (/** @type {Box} */ box) => {
    const at = unmarked.findIndex((s) => s.title === box.title);
    return at < 0 ? null : unmarked.splice(at, 1)[0].stepId;
  };
  const blockOf = (/** @type {number} */ i) => lines.slice(seven.boxes[i].line, seven.boxes[i + 1]?.line ?? seven.end).join('\n');
  for (const [i, box] of seven.boxes.entries()) {
    if (box.none) continue;
    const id = ownId(box) ?? recordedFor(box) ?? `${prefix}${fresh()}`;
    inBody.add(id);
    const row = known.get(id);
    if (!row) {
      const ordinal = id.startsWith(prefix) ? Number(id.slice(prefix.length)) || null : null;
      write({ stepId: id, train: Number(train), status: box.ticked ? 'done' : 'open', issue: Number(closeOut), ordinal, title: box.title, why: null, blocks: null, owner: 'owner', ts: null, recordedAt: now, source, kind: kindOf(blockOf(i)) });
      added++;
    } else if (row.status === 'open') {
      // #972: the make-up lints the journal's title, so an open step's words edited on the close-out are recorded.
      const edited = row.title != null && boxTitle(row.title) !== box.title;
      // #1050: an open step is classed again from its whole block on every sync and on its tick; a legacy NULL stays unknown.
      const kind = row.kind == null ? null : kindOf(blockOf(i), row);
      if (box.ticked) {
        write({ ...row, status: 'done', ts: now, recordedAt: now, source, kind }, 'ticked on the close-out');
        eventRows.push(trainEventRow({ train: Number(train), stage: 'box_ticked', key: id, ts: now, detail: row.title ?? id, link: null, source, recordedAt: now }));
        ticked++;
      } else if (edited || kind !== (row.kind ?? null)) {
        write({ ...row, title: box.title, recordedAt: now, source, kind }, 'edited on the close-out');
      }
    }
    const s = /** @type {Step} */ (folded.get(id));
    // A line rewritten keeps its \r, so a second run finds nothing to change.
    lines[box.line] = `${rerender({ ...box }, s)}${lines[box.line].endsWith('\r') ? '\r' : ''}`;
  }
  const depth = seven.boxes[0]?.indent ?? '  ';
  const missing = [...folded.values()].filter((s) => !inBody.has(s.stepId)).sort((a, b) => (a.issue ?? 0) - (b.issue ?? 0) || (a.ordinal ?? 0) - (b.ordinal ?? 0) || a.stepId.localeCompare(b.stepId));
  const cr = lines[seven.parent]?.endsWith('\r') ? '\r' : '';
  const checks = tailChecks(seven, lines, folded, missing, depth, cr);
  if (missing.length) lines.splice(seven.end, 0, ...missing.map((s) => `${renderBox(s, depth)}${cr}`));
  checks.forEach(([at, more]) => lines.splice(at, 0, ...more));
  const finished = folded.size ? [...folded.values()].every((s) => s.status !== 'open') : seven.boxes.some((b) => b.none && b.ticked);
  if (!seven.parentTicked && finished) lines[seven.parent] = lines[seven.parent].replace(/^([-*+]\s+)\[ \]/, '$1[x]');
  const out = lines.join('\n');
  return { seven, rows: { manual_steps: stepRows, train_events: eventRows }, steps: [...folded.values()], body: out, added, ticked };
}

/**
 * Each open step's whole text (its continuation lines and fences too) read against the registry, as [line, lines]
 * from the last: a journal-only step's after its box at the end.
 * @param {StepSeven} seven @param {string[]} lines @param {Map<string, Step>} folded @param {Step[]} missing @param {string} depth @param {string} cr
 * @returns {[number, string[]][]}
 */
function tailChecks(seven, lines, folded, missing, depth, cr) {
  /** @type {[number, string[]][]} */
  const out = [];
  const checked = (/** @type {Step} */ s, /** @type {string} */ text, /** @type {string} */ indent) => [...(s.status === 'open' ? tailLines(text, indent) : []), ...kindLines(s, indent)].map((l) => `${l}${cr}`);
  missing.forEach((s, i) => out.push([seven.end + i + 1, checked(s, s.title ?? '', `${depth}  `)]));
  seven.boxes.forEach((box, i) => {
    const s = box.none ? null : folded.get(lines[box.line].match(MARK)?.[1] ?? '');
    if (!s) return;
    let end = seven.boxes[i + 1]?.line ?? seven.end;
    while (end > box.line + 1 && lines[end - 1].trim() === '') end--;
    out.push([end, checked(s, lines.slice(box.line, end).join('\n'), `${box.indent}  `)]);
  });
  return out.filter(([, more]) => more.length).sort((a, b) => b[0] - a[0]);
}

/** Throws when it cannot be read. @param {{ number: number } & Asked} o */
export function bodyNow({ number, ...asked }) {
  const now = valueOf(trackerOf(asked).issue(number, ['body']));
  if (!now) throw new Error(`close-out #${Number(number)} could not be read again`);
  return now.body;
}

/**
 * Writes nothing when the body changed since `read`, so a tick from the phone is not erased; throws when a read or the write fails.
 * @param {{ number: number, read: string, body: string } & Asked} o
 */
export function writeCloseOut({ number, read, body, ...asked }) {
  const tracker = trackerOf(asked);
  if (bodyNow({ number, tracker }) !== String(read)) return { edited: false, changed: true };
  valueOf(tracker.editIssue(number, { body }));
  return { edited: true, changed: false };
}

/** @param {number} number */
export const changedMeanwhile = (number) => `close-out #${Number(number)} changed while it was rendered (a tick from the phone?): not written over, the next run renders it`;

/** @param {Step} s */
export const placeOf = (s) => (s.issue == null ? 'the journal' : s.issue === s.train ? `the train issue #${s.issue}` : `close-out #${s.issue}`);

/** @param {Step[]} steps */
export function openSteps(steps) {
  /** @type {Map<string, Step[]>} */
  const groups = new Map();
  for (const s of steps ?? []) {
    const at = placeOf(s);
    if (!groups.has(at)) groups.set(at, []);
    /** @type {Step[]} */ (groups.get(at)).push(s);
  }
  return [...groups]
    .map(([at, all]) => {
      const open = all.filter((s) => s.status === 'open');
      return open.length ? `${at}: ${open.length} of ${all.length} step${all.length === 1 ? '' : 's'} open (${open.map(stepName).join(', ')})` : null;
    })
    .filter(/** @returns {x is string} */ (x) => x != null);
}

const GLYPH = { open: '☐', done: '☑', dropped: '☒' };

/** Glyphs, not boxes: a box in a comment the tools rewrite would be a tick nobody reads. @param {{ row: TrainRow | null, steps: Step[] }} o */
export function journalBlock({ row, steps }) {
  if (!row && !(steps ?? []).length) return '';
  const head = row ? [`**${row.state ?? 'no state'}**${row.stateAt ? ` since ${utcMinute(row.stateAt)}` : ''}`, row.version ? `v${row.version}` : null, row.kind && row.kind !== 'standard' ? row.kind : null].filter(Boolean).join(' · ') : 'no state recorded';
  const all = steps ?? [];
  const open = all.filter((s) => s.status === 'open').length;
  const lines = [`**The journal** (#947): ${head} · manual steps: ${all.length ? `${open} of ${all.length} open` : 'none recorded'}`];
  for (const s of all) lines.push(`- ${GLYPH[s.status]} ${s.title ?? s.stepId} — ${s.status}${s.status === 'dropped' && s.why ? `: ${s.why}` : ''} (\`${s.stepId}\`, ${placeOf(s)})`);
  if (open) lines.push('', `<sub>Tick a step on its close-out (step 7), or \`node ${systemPrefix()}train/manual-step.mjs --train <N> --done <step>\`; \`--list\` shows them.</sub>`);
  return `${lines.join('\n')}\n`;
}
