// @ts-check
// What the fakes share (#2905): each call recorded, then refused as the world says or answered, and comments kept on a row.
import { attempt, unsupported } from '../port.mjs';

/** @typedef {import('../port.mjs').Refusal['op']} AnyOp */
/** @typedef {import('../port.mjs').Comment} Comment */
/**
 * `fail` makes an operation throw before it acts: `timeout` as a runner that stopped it at its limit, `error` as any other,
 * other words as the runner's own. `lacks`: the operations this host does not have.
 * @typedef {{ fail?: Partial<Record<AnyOp, string>>, lacks?: readonly AnyOp[] }} Faults
 */
/** @typedef {<T>(op: AnyOp, args: unknown[], fn: () => T) => import('../port.mjs').Result<T>} Answer */

export const AT = '2026-01-01T00:00:00Z';
/** @type {import('../port.mjs').Account} */
export const ACCOUNT = Object.freeze({ id: '1', login: 'owner', email: 'owner@tracker.example' });

/** @param {AnyOp} op @param {string} kind */
function failure(op, kind) {
  if (kind === 'timeout') return Object.assign(new Error(`${op} did not finish in time and was stopped`), { timedOut: true });
  return new Error(kind === 'error' ? `${op} failed` : kind);
}

/**
 * Each answer is a copy, so one read before a write stays as it was read.
 * @param {Faults} world @param {<T>(op: AnyOp, fn: () => T) => T} [over] @returns {{ calls: unknown[][], answer: Answer }}
 */
export function answering(world, over = (_op, fn) => fn()) {
  /** @type {unknown[][]} */
  const calls = [];
  return {
    calls,
    answer: (op, args, fn) => {
      calls.push([op, ...args]);
      if (world.lacks?.includes(op)) return unsupported(op);
      return attempt(op, () => {
        const kind = world.fail?.[op];
        if (kind) throw failure(op, kind);
        return structuredClone(over(op, fn));
      });
    },
  };
}

/** @template R @template {keyof R} F @param {R} row @param {readonly F[]} fields @returns {Pick<R, F>} */
export const picked = (row, fields) => /** @type {Pick<R, F>} */ (Object.fromEntries(fields.map((f) => [f, row[f]])));

/** @template {{ number: number }} R @param {readonly R[] | undefined} rows @param {number} n @param {string} what @returns {R} */
export function rowOf(rows, n, what) {
  const found = rows?.find((r) => r.number === Number(n));
  if (!found) throw new Error(`no ${what} #${n}`);
  return found;
}

/** A clock whose every reading is a second later. */
export function ticking() {
  let t = Date.parse(AT);
  return () => new Date((t += 1000)).toISOString();
}

/**
 * The comments kept on rows: a pull request's, an issue's, a discussion's, each by the world's account. `kind` opens each id,
 * so an issue's and a discussion's never meet.
 * @param {{ kind?: string, rows: () => { url?: string, comments?: Comment[] }[], login: string, now: () => string }} o
 */
export function commentary({ kind = 'comment', rows, login, now }) {
  let made = 0;
  const unused = () => {
    do made += 1;
    while (rows().some((r) => r.comments?.some((c) => c.id === `${kind}-${made}`)));
    return `${kind}-${made}`;
  };
  const holder = (/** @type {string} */ id) => {
    const row = rows().find((r) => r.comments?.some((c) => c.id === id));
    if (!row?.comments) throw new Error(`no comment ${id}`);
    return { row, comments: row.comments, at: row.comments.findIndex((c) => c.id === id) };
  };
  return Object.freeze({
    add: (/** @type {{ url?: string, comments?: Comment[] }} */ row, /** @type {string} */ body) => {
      const id = unused();
      const url = `${row.url}#${id}`;
      (row.comments ??= []).push({ id, author: login, standing: 'owner', body, url, createdAt: now(), edited: false });
      return { id, url };
    },
    edit: (/** @type {string} */ id, /** @type {string} */ body) => {
      const { comments, at } = holder(id);
      Object.assign(comments[at], { body, edited: true });
      return null;
    },
    remove: (/** @type {string} */ id) => {
      const { comments, at } = holder(id);
      comments.splice(at, 1);
      return null;
    },
  });
}
