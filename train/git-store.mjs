// @ts-check
import path from 'node:path';

import { firstLine, runner } from '../lib/command-result.mjs';

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: unknown }} Ran
 * @typedef {(cmd: string, args: string[]) => Ran} Run
 * @typedef {{ id: string, path: string }} EmptyObject
 * @typedef {{ branch: string | null, worktree: string | null, why: string }} BrokenRef  worktree: a detached head's
 * @typedef {{ empty: EmptyObject[], broken: BrokenRef[], unread: string | null }} Store  unread: why the branches were not read
 */

/** A loose object's own path: an empty pack/*.keep or a tmp_obj_* is no damage. */
const LOOSE = /\/([0-9a-f]{2})\/([0-9a-f]{38}|[0-9a-f]{62})$/;
const PATHS_SHOWN = 3;

/** @param {unknown} error */
export const reasonOf = (error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);

/** @param {Run} run @param {string} cmd @param {string[]} args @returns {string} */
function answerOf(run, cmd, args) {
  const r = run(cmd, args);
  if (r.status !== 0) throw new Error(firstLine(r));
  return r.stdout;
}

/** The store every worktree of `root` shares; throws where it cannot be read. @param {string} root @param {{ run?: Run }} [o] @returns {EmptyObject[]} */
export function emptyObjects(root, { run = runner } = {}) {
  const common = answerOf(run, 'git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  if (!path.isAbsolute(common)) throw new Error('git named no common folder');
  return answerOf(run, 'find', ['-H', path.join(common, 'objects'), '-type', 'f', '-empty']).split('\n').sort().flatMap((file) => {
    const loose = LOOSE.exec(file);
    return loose ? [{ id: loose[1] + loose[2], path: file }] : [];
  });
}

/** Why the commit at `tip` is broken, null for a sound one. @param {string} root @param {string} tip @param {Set<string>} ids @param {Run} run */
function faultOf(root, tip, ids, run) {
  if (ids.has(tip)) return 'points at an empty commit';
  const r = run('git', ['-C', root, 'rev-list', '--objects', '--max-count=1', tip]);
  // No exit code is a walk that was cut (a time limit, too long an answer), not a broken commit.
  if (r.status == null) throw new Error(firstLine(r));
  if (r.status !== 0) return 'git cannot walk its last commit';
  return r.stdout.split('\n').some((line) => ids.has(line.split(' ')[0])) ? 'the object of a file in its last commit is empty' : null;
}

/** The local branches, then the detached worktree heads. @param {string} root @param {Run} run */
function headsOf(root, run) {
  const branches = answerOf(run, 'git', ['-C', root, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']);
  const worktrees = answerOf(run, 'git', ['-C', root, 'worktree', 'list', '--porcelain']);
  return [
    ...[...branches.matchAll(/^refs\/heads\/(\S+) ([0-9a-f]+)$/gm)].map((m) => ({ branch: m[1], worktree: null, tip: m[2] })),
    ...[...worktrees.matchAll(/^worktree (.+)\nHEAD ([0-9a-f]+)\ndetached$/gm)].map((m) => ({ branch: null, worktree: m[1], tip: m[2] })),
  ];
}

/** @param {string} root @param {EmptyObject[]} empty @param {{ run?: Run }} [o] @returns {BrokenRef[]} */
export function brokenRefs(root, empty, { run = runner } = {}) {
  const ids = new Set(empty.map((o) => o.id));
  /** @type {Map<string, string | null>} */
  const faults = new Map();
  return headsOf(root, run).flatMap(({ tip, ...head }) => {
    if (!faults.has(tip)) faults.set(tip, faultOf(root, tip, ids, run));
    const why = faults.get(tip);
    return why ? [{ ...head, why }] : [];
  });
}

/** Throws where the objects cannot be read; a healthy store costs one find. @param {string} root @param {{ run?: Run }} [o] @returns {Store} */
export function readStore(root, { run = runner } = {}) {
  const empty = emptyObjects(root, { run });
  if (!empty.length) return { empty, broken: [], unread: null };
  try {
    return { empty, broken: brokenRefs(root, empty, { run }), unread: null };
  } catch (error) {
    return { empty, broken: [], unread: reasonOf(error) };
  }
}

/** The count with the first paths, then each broken head; `short` shortens a path. @param {Store} store @param {(file: string) => string} [short] */
export function storeWords({ empty, broken, unread }, short = (file) => file) {
  const paths = empty.slice(0, PATHS_SHOWN).map((o) => short(o.path)).join(', ');
  const heads = broken.map((b) => ({ name: b.branch ? `branch ${b.branch}` : `the detached HEAD of ${short(String(b.worktree))}`, why: b.why }));
  const none = unread ? `the branches not read (${unread})` : 'no branch broken';
  return { count: `${empty.length} empty object(s) (${paths}${empty.length > PATHS_SHOWN ? ', …' : ''})`, heads, none };
}
