// @ts-check
// What an activation does with a product's pin: the release a commit names, that release laid in the candidate, and the
// dispatcher's worktree put back where it was (docs/designs/machine-state.md).
import { lay, underLayLock } from '../lib/lay.mjs';
import { layWorktree, moveLaid } from '../lib/lay-worktree.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { systemAt } from '../lib/system-at.mjs';
import { SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { firstLine, quote } from '../lib/command-result.mjs';

/** @typedef {import('../lib/pin.mjs').Pin} Pin */
/** @typedef {(args: string[]) => { status: number | null, stdout: string, stderr: string }} Git  git in the dispatcher's worktree */
/** @typedef {{ home: string, env: NodeJS.ProcessEnv, log: (line: string) => void }} Laying  home: the one the releases are installed under */

/** @param {Git} git @returns {import('../lib/system-at.mjs').Show} */
const showIn = (git) => (rev, file) => {
  const r = git(['show', `${rev}:${file}`]);
  return r.status === 0 ? r.stdout : null;
};

/** @param {Git} git @param {string} rev */
const tracksFolder = (git, rev) => git(['ls-tree', '--name-only', rev, '--', SYSTEM_FOLDER]).stdout.trim() !== '';

/** The release a commit names, and its pin; null for none. A pin that does not read throws, and so does one beside a committed copy. @param {Git} git @param {string} sha @returns {{ version: string, pin: Pin | null } | null} */
export function targetAt(git, sha) {
  const held = systemAt(showIn(git), sha);
  if (!held?.release) return null;
  if (held.pin && tracksFolder(git, sha)) throw new Error(`${sha.slice(0, 12)} holds ${PIN_FILE} and tracks ${SYSTEM_FOLDER}/ too, and only one of them can name the release: take the folder out of git (git rm -r --cached ${SYSTEM_FOLDER}), or take ${PIN_FILE} out`);
  return { version: held.release, pin: held.pin };
}

/** The release a commit names, by its pin where it has one, never by a folder that may be gone or older. @param {Git} git @param {string} [rev] @returns {{ version: string | null, pinned: boolean }} pinned: by a pin alone, its folder laid */
export function installedAt(git, rev = 'HEAD') {
  try {
    const held = systemAt(showIn(git), rev);
    return { version: held?.release ?? null, pinned: held?.kind === 'pin' && !tracksFolder(git, rev) };
  } catch {
    return { version: null, pinned: false };
  }
}

/** The pinned release in the candidate, checked, before any of its code runs. @param {string} dir @param {Pin} pin @param {Laying} o */
export function layCandidate(dir, pin, o) {
  try {
    lay(dir, pin, o);
  } catch (cause) {
    throw new Error(`release ${pin.release} is not laid in the candidate: ${/** @type {Error} */ (cause).message}`, { cause });
  }
}

/** @typedef {{ wt: string, head: string, pinned: boolean, laid: boolean, git: Git } & Laying} Back  pinned: `head` names its release by a pin alone; laid: the commit it leaves does */

/** @param {Back} o */
function goBack({ wt, head, pinned, laid, git, ...o }) {
  const must = (/** @type {string[]} */ ...args) => {
    const r = git(args);
    if (r.status !== 0) throw new Error(firstLine(r));
    return r.stdout.trim();
  };
  // A move that failed is back by itself, or never left: another checkout could only fail.
  if (must('rev-parse', 'HEAD') === head) {
    if (pinned) layWorktree(wt, o);
    const changes = must('status', '--porcelain');
    if (changes) throw new Error(`it has local changes, an edit or what a stopped git left: ${changes.split('\n')[0]}`);
  } else if (!pinned && must('ls-tree', '--name-only', head, '--', PIN_FILE)) {
    // moveLaid() lays what a pin names, and never over the copy this commit tracks beside it.
    underLayLock(wt, () => {
      must('checkout', '-q', '--detach', head);
      if (laid) must('clean', '-fdxq', '--', SYSTEM_FOLDER);
    }, o);
  } else moveLaid(wt, head, git, o);
}

/** The commands that take the worktree to `head` by hand, none of which discards a local change. @param {Pick<Back, 'wt' | 'head' | 'pinned' | 'laid' | 'git'>} o */
export function wayBack({ wt, head, pinned, laid, git }) {
  const own = `git -C ${quote(wt)}`;
  const changed = git(['status', '--porcelain']).stdout.trim() !== '';
  const there = git(['rev-parse', 'HEAD']).stdout.trim() === head;
  const move = [`${own} checkout --detach ${head}`, ...(laid && !pinned ? [`${own} clean -fdx -- ${SYSTEM_FOLDER}`] : [])];
  return [...(changed ? [`${own} stash push -u -m rt-dispatcher`] : []), ...(there && changed ? [] : move), ...(pinned ? [`rt lay --root ${quote(wt)}`] : [])].join(' && ');
}

/**
 * The worktree back at `head` with the release it had, and the line that says so; where it is not, why and wayBack()'s commands. It never throws.
 * @param {Back} o @returns {{ back: boolean, line: string }}
 */
export function moveBack(o) {
  const at = o.head.slice(0, 8);
  try {
    goBack(o);
    return { back: true, line: `the dispatcher's worktree is back at ${at}` };
  } catch (error) {
    return { back: false, line: `the dispatcher's worktree is NOT back at ${at} (${/** @type {Error} */ (error).message}): ${wayBack(o)}` };
  }
}
