// @ts-check
// #2303: the train body's revisions as goEdit in signal.mjs walks them: their order, their rewrites and the grant they
// renew, read from the values the tracker gives (#2910) and never from a body's lines.

/** @typedef {import('../lib/code-host/port.mjs').IssueTracker} IssueTracker */
/** @typedef {import('../lib/code-host/port.mjs').Revision} Revision */

/** #2910: the go's or Authority's edit on a tracker with no history of a body: held for `unread`, and `row` its row's value. */
export const NO_HISTORY = Object.freeze({ unread: "the issue tracker keeps no history of a body's edits, so nothing shows who ticked the box; the issue's author is never taken for the one who did", row: 'no history' });

/** #2910: whether the tracker has the go's evidence at all; no issue is asked for, so nothing is sent. @param {Pick<IssueTracker, 'bodiesAt'>} tracker */
export function keepsHistory(tracker) {
  const r = tracker.bodiesAt([], new Date().toISOString());
  return r.ok || /** @type {import('../lib/code-host/port.mjs').Refusal} */ (r).reason !== 'unsupported';
}

/** #2910: with the journal off the boxes alone decide, so a tracker that could not show who ticked them throws. @param {IssueTracker} tracker */
export function mustKeepHistory(tracker) {
  if (!keepsHistory(tracker)) throw new Error(NO_HISTORY.unread);
}

/** #2303: a grant's edit, and the time and digest it recorded, from its id (`<edit>@<time>` for one renewed under the same id) and its row. @param {string | null} known @param {string | null | undefined} grant */
export function knownOf(known, grant) {
  if (known == null) return { known: null, at: NaN, digest: null };
  const at = /@(\S+)$/.exec(known)?.[1] ?? / at (\S+) by /.exec(String(grant ?? ''))?.[1];
  const digest = /^digest ([0-9a-f]{16}) /.exec(String(grant ?? ''))?.[1] ?? /approves plan digest ([0-9a-f]{16})\b/.exec(String(grant ?? ''))?.[1] ?? null;
  return { known, at: Date.parse(String(at)), digest };
}

/** #2303: newest first by the revisions' own times, where every one reads; the tracker's order otherwise. @param {Revision[]} revisions */
export const byTime = (revisions) => (revisions.every((n) => Number.isFinite(Date.parse(n.at))) ? [...revisions].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) : revisions);

/** #2303: a revision written again after its time, which may hold an untick folded into it. @param {Revision} n */
export const rewritten = (n) => (Date.parse(n.writtenAt) > Date.parse(n.at) ? `edit ${n.id} of ${n.at} was written again at ${n.writtenAt}` : null);

/** #2303: a revision's last write, its edit's time or a later rewrite's. @param {Revision} n @returns {string} */
export const lastWrite = (n) => (rewritten(n) ? n.writtenAt : n.at);

/** #2303: a stop this close to the oldest revision read may hang on one an unread page holds. */
const SETTLE_MS = 60_000;

/** #2303: why the edits read lag the body read now, or null. @param {Revision[]} ordered @param {{ body: string }} issue */
export const lagOf = (ordered, issue) => (ordered[0].body !== issue.body ? `the newest edit read (${ordered[0].id}) is not the body read now` : null);

/** #2303: a stop on the last page read, or newer than the oldest revision read by more than SETTLE_MS. @param {number} at @param {Revision[]} ordered @param {boolean} last */
export const settled = (at, ordered, last) => last || !(at - Date.parse(String(ordered.at(-1)?.at)) <= SETTLE_MS);
