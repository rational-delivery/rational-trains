#!/usr/bin/env node
// @ts-check
// node rational-trains/train/done-ids.mjs --new <car>    a fresh Done-when ID for that car, checked against its journal rows
// node rational-trains/train/done-ids.mjs --car <car> --train <train>    the release queue's verdict on this checkout's HEAD; exit 1 when it holds
// A car's Done-when items and their IDs (#1509), read from the body the signal hands ingest.mjs; nothing else reads them.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';

import { portsOf, productRepo } from '../lib/code-host/hosts.mjs';
import { isMain } from '../lib/main.mjs';
import { gcloudToken, query } from '../quality/journal.mjs';
import { doneIdsRefusal } from './queue-done-ids.mjs';

/** @typedef {{ id: string, kind: 'test' | 'no test', reason: string | null }} DoneId */

export const ID = /^(\d+)-([0-9a-f]{6})$/;
export const NO_SECTION = 'no Done when section';
const NO_ID = 'an item with no ID';
export const DONE_INPUT = /^car:\d+:done(?:_ids|_revision|:.+)$/;
const REASON_WORDS = 3;
const DRAWS = 100;

const DONE_HEADING = /^\s{0,3}#{1,6}\s+Done when\b/i;
const DONE_BOLD = /^\s*\*\*Done when:?\*\*:?\s*$/i;
const HEADING = /^\s{0,3}#{1,6}\s/;
const BOLD_LINE = /^\s*\*\*[^*]+\*\*:?\s*$/;
const ITEM = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const CHECKBOX = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\[[ xX]\]\s/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const LEAD = /^\[([^\]\s]+)\](?!\()/;
const ANY_ID = /\[(\d+-[0-9a-f]{6})\]/g;
const NO_TEST = /\s·\s*no test:\s*(.*)$/i;

const clip = (/** @type {string} */ s, n = 50) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** An unclosed comment hides the rest, as GitHub renders it. @param {string} body */
const uncommented = (body) => String(body ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, (m) => m.replace(/[^\n]/g, ''));

/** The lines under the Done-when heading up to the next one, fenced lines blank; null with no heading. @param {string} body */
function sectionOf(body) {
  /** @type {string | null} */
  let open = null;
  const lines = uncommented(body)
    .split('\n')
    .map((line) => {
      const mark = FENCE.exec(line)?.[1];
      // A fence closes only on its own character, at least as long: a shorter or other one inside is its text.
      if (open && mark?.[0] === open[0] && mark.length >= open.length) open = null;
      else if (!open && mark) open = mark;
      else if (!open) return line.replace(/\r$/, '');
      return '';
    });
  const start = lines.findIndex((l) => DONE_HEADING.test(l) || DONE_BOLD.test(l));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => HEADING.test(l) || BOLD_LINE.test(l));
  return end < 0 ? rest : rest.slice(0, end);
}

/** Each item's text over its continuation lines, a nested checklist item its own; null with no section. @param {string} body @returns {string[] | null} */
function itemsOf(body) {
  const section = sectionOf(body);
  if (!section) return null;
  /** @type {string[]} */
  const items = [];
  /** @type {Open} */
  const at = { base: -1, gap: false, parent: -1, child: null };
  for (const line of section) {
    const m = ITEM.exec(line);
    const indent = line.length - line.trimStart().length;
    if (m && (at.base < 0 || m[1].length <= at.base)) {
      at.base = m[1].length;
      at.parent = items.push(m[2].trim()) - 1;
      at.child = null;
    } else if (m && CHECKBOX.test(line)) at.child = (items.push(m[2].trim()), indent);
    else if (items.length && line.trim() && (!at.gap || indent > at.base)) items[ownerOf(at, Boolean(m), indent, items.length - 1)] += ` ${line.trim()}`;
    at.gap = !line.trim();
  }
  return items;
}

/** @typedef {{ base: number, gap: boolean, parent: number, child: number | null }} Open `child`: the open nested checklist item's indent (#1671) */

/** A continuation line's item: the open nested one, or its parent once a bullet or a paragraph dedents to it. @param {Open} at @param {boolean} bullet @param {number} indent @param {number} last */
function ownerOf(at, bullet, indent, last) {
  if (at.child != null && (bullet || at.gap) && indent <= at.child) at.child = null;
  return at.child == null ? at.parent : last;
}

/** What is wrong with an item's leading ID; null when it is the car's own and new. @param {string} text @param {number} car @param {DoneId[]} ids */
function leadProblem(text, car, ids) {
  const lead = LEAD.exec(text)?.[1];
  if (!lead) return `${NO_ID}: "${clip(text)}"`;
  const m = ID.exec(lead);
  if (!m || !/[a-f]/.test(m[2])) return `[${clip(lead, 20)}] is no ID: the car's number, a hyphen, then 6 lowercase hex characters, a letter among them`;
  if (Number(m[1]) !== Number(car)) return `[${lead}] is #${m[1]}'s ID, not #${car}'s`;
  return ids.some((x) => x.id === lead) ? `[${lead}] is on two items` : null;
}

/** An item whose leading ID leadProblem passed. @param {string} text @returns {{ id: DoneId, problems: string[] }} */
function itemOf(text) {
  const id = String(LEAD.exec(text)?.[1]);
  const all = [...text.matchAll(ANY_ID)].map((x) => `[${x[1]}]`);
  const reason = NO_TEST.exec(text.slice(id.length + 2))?.[1].replace(/[\s.]+$/, '') ?? null;
  const short = reason != null && reason.split(/\s+/).filter(Boolean).length < REASON_WORDS;
  const said = reason ? `with "${clip(reason, 30)}", under ${REASON_WORDS} words` : 'with no reason';
  const problems = [...(all.length > 1 ? [`two IDs on one item: ${all.join(', ')}`] : []), ...(short ? [`[${id}] says "no test:" ${said}`] : [])];
  return { id: { id, kind: reason == null ? 'test' : 'no test', reason }, problems };
}

/** @param {string} body @param {number} car @returns {{ ids: DoneId[], problems: string[], section: boolean }} */
export function doneIdsOf(body, car) {
  const items = itemsOf(body);
  if (items == null) return { ids: [], problems: [NO_SECTION], section: false };
  /** @type {DoneId[]} */
  const ids = [];
  /** @type {string[]} */
  const problems = [];
  for (const text of items) {
    const problem = leadProblem(text, car, ids);
    const one = problem ? null : itemOf(text);
    problems.push(...(one ? one.problems : [String(problem)]));
    if (one) ids.push(one.id);
  }
  return { ids, problems, section: true };
}

/**
 * ingest.mjs's rows for one car, under its `car:<n>:` prefix: the count or why none, each ID, and the revision read.
 * @param {string} body @param {number} car @param {string | null} [revision] the body's `bodyRevision`, read with it: compared for equality alone, it moves with an edit of the body and never with a comment elsewhere (#2905)
 * @returns {Record<string, string>}
 */
export function doneValues(body, car, revision = null) {
  const { ids, problems, section } = doneIdsOf(body, car);
  const none = !ids.length && problems.every((p) => p.startsWith(NO_ID));
  const count = !section ? 'no section' : none ? 'none' : problems.length ? `refused: ${problems[0]}` : String(ids.length);
  return {
    done_ids: count,
    ...Object.fromEntries(ids.map((x) => [`done:${x.id}`, x.kind === 'test' ? 'test' : `no test: ${x.reason}`])),
    ...(revision ? { done_revision: String(revision) } : {}),
  };
}

/** A fresh ID: random, so two sessions editing one car never mint the same. @param {number} car @param {{ taken?: Set<string>, random?: () => string }} [o] */
export function newId(car, { taken = new Set(), random = () => crypto.randomBytes(3).toString('hex') } = {}) {
  for (let i = 0; i < DRAWS; i++) {
    const id = `${Number(car)}-${random()}`;
    const m = ID.exec(id);
    if (m && /[a-f]/.test(m[2]) && !taken.has(id)) return id;
  }
  throw new Error(`no free ID for #${car} in ${DRAWS} draws`);
}

/** Every ID the journal ever held for the car, removed ones too: an ID is never reused. @param {number} car @param {{ queryImpl?: typeof query, token?: () => string }} [o] */
export async function takenIds(car, { queryImpl = query, token = gcloudToken } = {}) {
  const prefix = `car:${Number(car)}:done:`;
  const rows = await queryImpl(`SELECT DISTINCT input FROM \`{{project}}.{{dataset}}.train_inputs\` WHERE input LIKE '${prefix}%'`, { token: tokenOr(token), from: 'write' });
  if (!Array.isArray(rows)) throw new Error('the journal gave no rows');
  return new Set(rows.map((r) => String(r.input).slice(prefix.length)));
}

/** A store that needs none (SQLite) reads without it; BigQuery then refuses, and that is the read's error. @param {() => string} token */
export function tokenOr(token) {
  try {
    return token();
  } catch {
    return undefined;
  }
}

const gitSh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });

/** @typedef {import('../lib/code-host/port.mjs').IssueTracker} IssueTracker */

/**
 * The car's revision as its tracker has it now; a throw says what did not give it, so no refusal reads as a list out of date (#2915).
 * @param {IssueTracker} tracker @returns {(car: number) => string}
 */
const revisionNow = (tracker) => (car) => {
  const read = tracker.issue(car, ['bodyRevision']);
  if (read.ok === false) throw new Error(`the tracker refused \`${read.op}\`: ${read.reason}`);
  if (!read.value) throw new Error(`the tracker has no issue #${car}, or does not show it to this account`);
  if (!read.value.bodyRevision) throw new Error("the tracker gives no revision of its body");
  return read.value.bodyRevision;
};

/**
 * `--car`: the queue's own check of this checkout's HEAD (#1510), printed; 1 when it would hold the car.
 * @param {{ car: number, train: number } & Partial<Pick<Parameters<typeof doneIdsRefusal>[0], 'sh' | 'rows' | 'edited' | 'env' | 'tracker'>> & { out?: (line: string) => void }} o
 */
export async function carVerdict({ car, train, sh = gitSh, rows, tracker, edited = revisionNow(tracker ?? portsOf(productRepo()).tracker), env, out = (l) => process.stdout.write(`${l}\n`) }) {
  const why = await doneIdsRefusal({ car, train, head: 'HEAD', sh, rows, edited, env, log: out });
  if (why) out(`done-ids: ${why}`);
  return why ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const usage = 'usage: node rational-trains/train/done-ids.mjs --new <car> | --car <car> --train <train>';
  let a;
  try {
    ({ values: a } = parseArgs({ options: { new: { type: 'string' }, car: { type: 'string' }, train: { type: 'string' } } }));
  } catch {
    a = {};
  }
  const number = (/** @type {unknown} */ v) => /^\d+$/.test(String(v ?? ''));
  const checking = a.car != null || a.train != null;
  if (checking ? !number(a.car) || !number(a.train) || a.new != null : !number(a.new)) {
    process.stderr.write(`${usage}\n`);
    process.exit(2);
  }
  if (checking) process.exitCode = await carVerdict({ car: Number(a.car), train: Number(a.train) });
  else {
    const car = Number(a.new);
    let taken = new Set();
    try {
      taken = await takenIds(car);
    } catch (error) {
      process.stderr.write(`done-ids: #${car}'s journal rows could not be read (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): checked against none\n`);
    }
    console.log(newId(car, { taken }));
  }
}
