// @ts-check
// The one place that decides whether a tree just cut needs its release laid: git gives a new
// worktree the tracked files only, and a pinned product tracks none of rational-trains/ (docs/designs/train-lanes.md).
import fs from 'node:fs';
import path from 'node:path';

import { refuseRealHome } from './files.mjs';
import { fileAt, LAID_MANIFEST, manifestOf } from './laid.mjs';
import { drop, isOwn, lay, underLayLock } from './lay.mjs';
import { PIN_FILE } from './pin.mjs';
import { installationOf, SYSTEM_FOLDER } from './system-root.mjs';
import { firstLine, quote, runner } from './command-result.mjs';

/** @typedef {{ log?: (line: string) => void, home?: string, env?: NodeJS.ProcessEnv, waitMs?: number }} Options  log: lay()'s own lines, each replaced edit among them; waitMs: how long a move waits for a lay that runs there */
/** @typedef {(args: string[]) => { status: number | null, stdout: string, stderr: string, error?: string | null }} Git  git in the worktree that moves */

const toStderr = (/** @type {string} */ line) => void process.stderr.write(`${line}\n`);

/**
 * The release `dir`'s own pin names, laid in it: its one line. Null, with nothing written, in the system's own tree and a committed copy.
 * @param {string} dir @param {Options} [o] @returns {string | null}
 */
export function layWorktree(dir, { log = toStderr, home, env } = {}) {
  let what = 'the pinned release';
  try {
    const held = installationOf(dir);
    if (held?.kind !== 'pin') return null;
    what = `release ${held.release}`;
    return `release ${lay(dir, undefined, { home, env, log }).release} is laid in ${dir}`;
  } catch (cause) {
    throw new Error(`${what} is not laid in ${dir} (rt lay --root ${quote(dir)} lays it): ${/** @type {Error} */ (cause).message}`, { cause });
  }
}

/**
 * `move` with the laid folder out of its way, gone once that succeeds: git leaves an ignored folder, and what the release has and a
 * committed copy has not would stay as somebody's changes. A move that throws has the very folder back, its packages with it.
 * @param {string} dir @param {() => void} move
 */
function withoutLaid(dir, move) {
  const [folder, aside] = [path.join(dir, SYSTEM_FOLDER), `${path.resolve(dir)}.laid`].map((p) => refuseRealHome(p));
  fs.rmSync(aside, { recursive: true, force: true });
  if (!fs.existsSync(folder)) return move();
  fs.renameSync(folder, aside);
  try {
    move();
  } catch (error) {
    fs.rmSync(folder, { recursive: true, force: true });
    fs.renameSync(aside, folder);
    throw error;
  }
  fs.rmSync(aside, { recursive: true, force: true });
}

/**
 * What a lay left in `dir` where git has taken a committed copy over it: each file the laid manifest names that git does not track, and
 * that manifest, both gone. A file it does not name is somebody's own, and stays. Nothing in a checkout with a pin.
 * @param {string} dir @param {Pick<Options, 'env' | 'waitMs'>} [o] @returns {string[]} what is gone, from the product's root
 */
export function clearLaid(dir, o = {}) {
  const laid = () => (fs.existsSync(path.join(dir, PIN_FILE)) ? null : manifestOf(fileAt(path.join(dir, LAID_MANIFEST))));
  if (!laid()) return [];
  return underLayLock(dir, () => {
    const files = Object.keys(laid()?.files ?? {});
    const r = runner('git', ['-C', dir, 'ls-files', '-z', '--', SYSTEM_FOLDER]);
    if (r.status !== 0) throw new Error(`what git tracks of ${path.join(dir, SYSTEM_FOLDER)} is not read (${firstLine(r)}): nothing of the laid release is deleted`);
    const tracked = new Set(r.stdout.split('\0'));
    const gone = [...files.filter(isOwn), LAID_MANIFEST].filter((rel) => !tracked.has(rel) && fs.existsSync(path.join(dir, rel)));
    for (const rel of gone) drop(dir, rel);
    return gone;
  }, o);
}

/**
 * The worktree `dir`, whose local changes its caller has refused, moved to `to` with the release that commit pins, or back at the
 * commit and the release it had where the move or the lay fails. Each checkout runs under the lay's lock where a side of it has a
 * pin, and a lock not given leaves the worktree as it is.
 * @param {string} dir @param {string} to @param {Git} git @param {Options & { by?: string[] }} [o] by: the git command that takes a commit
 */
export function moveLaid(dir, to, git, { by = ['checkout', '-q', '--detach'], ...o } = {}) {
  const must = (/** @type {string[]} */ ...args) => {
    const r = git(args);
    if (r.status !== 0) throw new Error(firstLine(r));
    return r.stdout.trim();
  };
  const commit = (/** @type {string} */ ref) => must('rev-parse', '--verify', `${ref}^{commit}`);
  const pinned = () => fs.existsSync(path.join(dir, PIN_FILE));
  // Beside a pin the folder may still be a committed copy: set aside, git keeps its unchanged files deleted.
  const tracked = () => must('ls-files', '--', SYSTEM_FOLDER) !== '';
  const move = (/** @type {string} */ sha, /** @type {boolean} */ toPin) => {
    const act = () => void must(...by, sha);
    const go = () => (pinned() && !toPin && !tracked() ? withoutLaid(dir, act) : act());
    if (pinned() || toPin) underLayLock(dir, go, o);
    else go();
  };

  const [was, wasPinned] = [commit('HEAD'), pinned()];
  // By its id: a fetch may move the branch between the reading of its pin and the move.
  const sha = commit(to);
  const toPin = must('ls-tree', '--name-only', sha, '--', PIN_FILE) !== '';
  try {
    move(sha, toPin);
    layWorktree(dir, o);
  } catch (cause) {
    const { message, busy } = /** @type {Error & { busy?: boolean }} */ (cause);
    const why = `${dir} did not move to ${to} (${message})`;
    if (busy) throw new Error(why, { cause });
    try {
      if (commit('HEAD') !== was) move(was, wasPinned);
      layWorktree(dir, o);
    } catch (error) {
      throw new Error(`${why}, nor is it back as it was: ${/** @type {Error} */ (error).message}`, { cause });
    }
    throw new Error(why, { cause });
  }
}
