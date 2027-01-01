// @ts-check
// A fake tracker's edits of an issue's body (#2905): the go's evidence, and a body as it stood at a moment.
import { AT } from './answers.mjs';

/** @typedef {import('../port.mjs').Revision} Revision */
/** `history` newest first; absent, the body was never edited. @typedef {{ number: number, body: string, author?: string | null, createdAt?: string, history?: Revision[] }} Edited */

/** @param {Edited} issue */
const openedAt = (issue) => issue.createdAt ?? AT;

/** The issue's body from now on, its first edit keeping the body it was opened with as a revision too. @param {Edited} issue @param {{ body: string, author: string, at: string }} edit */
export function edited(issue, { body, author, at }) {
  const opened = openedAt(issue);
  const past = issue.history ?? [{ id: `${issue.number}-0`, at: opened, writtenAt: opened, author: issue.author ?? null, body: issue.body }];
  issue.history = [{ id: `${issue.number}-${past.length}`, at, writtenAt: at, author, body }, ...past];
  issue.body = body;
}

/** @param {Edited} issue @param {{ first?: number, after?: string | null }} [page] @returns {import('../port.mjs').History} */
export function historyOf(issue, { first = 25, after = null } = {}) {
  const all = issue.history ?? [];
  const from = after == null ? 0 : all.findIndex((r) => r.id === after) + 1;
  const revisions = all.slice(from, from + first);
  return { createdAt: openedAt(issue), author: issue.author ?? null, body: issue.body, revisions, next: from + first < all.length ? String(revisions.at(-1)?.id) : null };
}

/** null before the issue was opened; a moment no revision covers, or one whose body the host does not give, throws, never the body of another. @param {Edited} issue @param {string} at @returns {string | null} */
export function bodyAt(issue, at) {
  const t = Date.parse(at);
  if (Number.isNaN(t)) throw new Error(`${at} is no moment to read #${issue.number} at`);
  if (Date.parse(openedAt(issue)) > t) return null;
  if (!issue.history?.length) return issue.body;
  const stood = issue.history.find((r) => Date.parse(r.at) <= t);
  if (stood?.body == null) throw new Error(`the body of #${issue.number} at ${at} is not given`);
  return stood.body;
}
