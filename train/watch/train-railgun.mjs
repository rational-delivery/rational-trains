// @ts-check
// The live speed column of train-watch: read only, decides nothing, in no prompt or brief (the anti-Goodhart rule).
// The same pieces as v_railgun (railgun.mjs's classes and rate(), the journal's GO and ready), with now for ready.
// One word a cell, never `0` for a car with nothing to show.
import { formatCommits, linesByClass, rate } from '../../quality/railgun.mjs';
import { ofRepo } from '../../quality/journal.mjs';
import { bqIso } from '../../lib/time.mjs';

export const MOMENTS_TTL_MS = 5 * 60_000;
const NO_FIGURE = '—';

/** lib/time.mjs bqIso, under the name this file has always exported. */
export const iso = bqIso;

/** Null when that cannot be told. @param {Record<string, any>} node @param {readonly string[]} listed @returns {number | null} */
export function formatCount(node, listed = formatCommits()) {
  const commits = node?.commits?.nodes;
  if (!Array.isArray(commits)) return null;
  const mine = new Set(listed);
  const n = commits.filter((c) => mine.has(String(c?.commit?.oid ?? '').toLowerCase())).length;
  return n > 0 || Number(node.commits.totalCount ?? commits.length) <= commits.length ? n : null;
}

/** Null for no node (the PR was not in the answer). @param {Record<string, any> | null | undefined} node @param {readonly string[]} [listed] */
export function diffOf(node, listed = formatCommits()) {
  if (!node || !Number(node.number)) return null;
  const files = node.files?.nodes ?? [];
  return {
    pr: Number(node.number),
    state: String(node.state ?? ''),
    createdAt: iso(node.createdAt),
    mergedAt: iso(node.mergedAt),
    byClass: linesByClass(files),
    partial: Number(node.files?.totalCount ?? files.length) > files.length,
    format: formatCount(node, listed),
  };
}

/** This deployment's rows alone: a car issue number is its repository's. @param {number[]} issues */
export function momentsSql(issues) {
  const details = [...new Set(issues.filter((n) => Number.isInteger(n) && n > 0))].map((n) => `'#${n}'`);
  if (!details.length) return null;
  return `SELECT stage, detail, ts FROM \`{{project}}.{{dataset}}.car_events_latest\` WHERE stage IN ('status_in_progress', 'status_ready') AND detail IN (${details.join(', ')}) AND ${ofRepo()}`;
}

/**
 * As v_railgun picks them: GO the last status_in_progress at or before its first PR opened, ready the first after GO.
 * @param {Array<Record<string, any>>} rows
 * @param {number} issue
 * @param {string | null} prOpenedAt
 */
export function carMoments(rows, issue, prOpenedAt = null) {
  const mine = (stage) => (rows ?? []).filter((r) => r.stage === stage && r.detail === `#${issue}`).map((r) => iso(r.ts)).filter(Boolean).sort();
  const opened = prOpenedAt ? Date.parse(prOpenedAt) : Infinity;
  const go = mine('status_in_progress').filter((t) => Date.parse(String(t)) <= opened).at(-1) ?? null;
  const ready = go ? mine('status_ready').find((t) => Date.parse(String(t)) > Date.parse(go)) ?? null : null;
  return { go, ready };
}

/** @param {{ diff: ReturnType<typeof diffOf>, moments: { go: string | null, ready: string | null } | null, now: string }} o */
export function carFigure({ diff, moments, now }) {
  if (!diff) return { cell: NO_FIGURE, net: null };
  if (!moments) return { cell: 'unread', net: null };
  if (!moments.go) return { cell: 'no GO', net: null };
  // A reformat is no written code: no figure live, and the journal's has the car's own code apart from it.
  if (diff.format) return { cell: 'format', net: null };
  if (diff.partial) return { cell: 'partial', net: null };
  // Net is GO → ready; until ready, now. A car that merged with no ready event has no net in the view either.
  const end = moments.ready ?? (diff.mergedAt ? null : now);
  if (!end) return { cell: 'no ready', net: null };
  const net = rate(diff.byClass.code.add, moments.go, end);
  if (net == null) return { cell: '<5 min', net: null };
  return { cell: `RG ${Math.round(net)} l/h`, net };
}

/**
 * As v_railgun_trains works it out, with the peak of cars at once beside it: two lanes double a train's figure.
 * @param {Array<{ issue: number, closed?: boolean, merged?: boolean, diff: ReturnType<typeof diffOf>, moments: { go: string | null, ready: string | null } | null }>} cars
 * @param {{ now: string, momentsRead: boolean }} o
 */
export function trainLine(cars, { now, momentsRead }) {
  const head = 'train: Railgun Speed';
  if (!momentsRead) return `${head} ${NO_FIGURE} (the journal could not be read: no GO is known)`;
  // A car closed without merging is in no figure; one the table reads as merged stays in even with its diff unread.
  const merged = (c) => Boolean(c.diff?.mergedAt || c.merged);
  const going = cars.filter((c) => c.moments?.go && (merged(c) || !c.closed));
  if (!going.length) return `${head} ${NO_FIGURE} (no car has a GO yet)`;
  const first = going.map((c) => String(c.moments?.go)).sort()[0];
  const open = cars.some((c) => !c.closed && !merged(c));
  const last = going.map((c) => c.diff?.mergedAt).filter(Boolean).sort().at(-1) ?? null;
  const end = open ? now : last;
  const unseen = going.filter((c) => !c.diff).length;
  // Its lines are out and said beside it; its clock and merge time stay in.
  const formatted = going.filter((c) => c.diff?.format).length;
  const partial = going.filter((c) => c.diff?.partial && !c.diff.format).length;
  const apart = formatted ? `${formatted} car${formatted === 1 ? '' : 's'} with a reformat commit, ${formatted === 1 ? 'its' : 'their'} lines apart` : '';
  if (formatted && unseen + partial + formatted === going.length) return `${head} ${NO_FIGURE} (no car's own lines are visible here: ${apart}${unseen + partial ? `, ${unseen + partial} not readable yet` : ''})`;
  // A 0 made of nothing is no figure: with no car's lines visible, the line says so.
  if (unseen + partial === going.length) return `${head} ${NO_FIGURE} (no car's lines are visible yet: ${going.length} car${going.length === 1 ? '' : 's'} with a GO, none with a readable diff)`;
  // A merged car with no readable diff, or a diff read before its merge: no figure, no clock, no peak, and a note.
  const stale = going.filter((c) => merged(c) && c.diff && (!c.diff.partial || c.diff.format) && !c.diff.mergedAt).length;
  const mergedUnseen = stale > 0 || going.some((c) => merged(c) && (!c.diff || (c.diff.partial && !c.diff.format)));
  const lines = going.reduce((s, c) => s + (c.diff && !c.diff.partial && !c.diff.format ? c.diff.byClass.code.add + c.diff.byClass.tests.add : 0), 0);
  const speed = rate(lines, first, end);
  const hours = end ? (Date.parse(end) - Date.parse(first)) / 3_600_000 : null;
  // At each car's GO: the cars that had started and not yet merged, itself included (v_railgun_trains' overlap).
  const peak = mergedUnseen ? '?' : Math.max(...going.map((a) => going.filter((b) => String(b.moments?.go) <= String(a.moments?.go) && (!b.diff?.mergedAt || b.diff.mergedAt > String(a.moments?.go))).length));
  const notes = [unseen && `${unseen} car${unseen === 1 ? "'s" : "s'"} lines not visible yet`, partial && `${partial} diff${partial === 1 ? '' : 's'} too large to read here`, stale && `${stale} merged car${stale === 1 ? "'s" : "s'"} merge time not read yet`, apart].filter(Boolean);
  const figure = mergedUnseen ? NO_FIGURE : speed == null ? `${NO_FIGURE} (under 5 minutes)` : `${Math.round(speed)} l/h`;
  return `${head}${open ? ' so far' : ''}: ${figure} · ${lines} lines of code and tests in ${hours == null || mergedUnseen ? '?' : hours.toFixed(1)} h, first GO → ${open ? 'now' : 'last merge'} · ${going.length} car${going.length === 1 ? '' : 's'} with a GO, peak ${peak} at once${notes.length ? ` · ${notes.join(', ')}` : ''}`;
}

export function momentsFresh(cached, issues, now) {
  if (!cached) return false;
  const age = Date.parse(now) - Date.parse(cached.at ?? '');
  return Number.isFinite(age) && age >= 0 && age < MOMENTS_TTL_MS && issues.every((n) => (cached.issues ?? []).includes(n));
}
