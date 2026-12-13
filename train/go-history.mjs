// @ts-check
// #2303: the train body's revisions as goEdit in signal.mjs walks them: their order, their rewrites and the grant they
// renew, read from the values GitHub gives and never from a body's lines.

/** #2303: a grant's edit, and the time and digest it recorded, from its id (`<edit>@<time>` for one renewed under the same id) and its row. @param {string | null} known @param {string | null | undefined} grant */
export function knownOf(known, grant) {
  if (known == null) return { known: null, at: NaN, digest: null };
  const at = /@(\S+)$/.exec(known)?.[1] ?? / at (\S+) by /.exec(String(grant ?? ''))?.[1];
  const digest = /^digest ([0-9a-f]{16}) /.exec(String(grant ?? ''))?.[1] ?? /approves plan digest ([0-9a-f]{16})\b/.exec(String(grant ?? ''))?.[1] ?? null;
  return { known, at: Date.parse(String(at)), digest };
}

/** #2303: newest first by the revisions' own times, where every one reads; GitHub's order otherwise. @param {any[]} nodes */
export const byTime = (nodes) => (nodes.every((n) => Number.isFinite(Date.parse(n.editedAt))) ? [...nodes].sort((a, b) => Date.parse(b.editedAt) - Date.parse(a.editedAt)) : nodes);

/** #2303: a revision GitHub wrote again after its time, which may hold an untick folded into it. @param {any} n */
export const rewritten = (n) => (Date.parse(n.updatedAt) > Date.parse(n.editedAt) ? `edit ${n.id} of ${n.editedAt} was written again at ${n.updatedAt}` : null);

/** #2303: a revision's last write, its edit's time or a later rewrite's. @param {any} n @returns {string} */
export const lastWrite = (n) => (rewritten(n) ? n.updatedAt : n.editedAt);

/** #2303: a stop this close to the oldest revision read may hang on one an unread page holds. */
const SETTLE_MS = 60_000;

/** #2303: why the edits read lag the body read now, or null. @param {any[]} ordered @param {any} issue */
export const lagOf = (ordered, issue) => (ordered[0].diff !== issue.body ? `the newest edit read (${ordered[0].id}) is not the body read now` : null);

/** #2303: a stop on the last page read, or newer than the oldest revision read by more than SETTLE_MS. @param {number} at @param {any[]} ordered @param {boolean} last */
export const settled = (at, ordered, last) => last || !(at - Date.parse(ordered.at(-1).editedAt) <= SETTLE_MS);
