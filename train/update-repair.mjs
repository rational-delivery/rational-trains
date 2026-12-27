// @ts-check
// #2678: a stopped update's own trial as the workspace of a session's repair: where it stands, the repair recorded beside what the
// update made (update-trial.mjs's Kept), and what a resumed run asks of a completed one. docs/designs/updating.md
import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { globRe } from '../lib/glob.mjs';
import { ENV_FILE, NONE, PRODUCT_FILE, testGlobList } from '../lib/settings.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { COPY_FILE } from '../lib/system-root.mjs';
import { readOnMain } from './queue-holds.mjs';
import { keepRun, keptRun, runCommand, trialOf, trialPlace } from './update-trial.mjs';

/**
 * @typedef {import('./update-trial.mjs').Run} Run
 * @typedef {import('./update-trial.mjs').Kept} Kept
 * @typedef {{ path: string, branch: string, primary: string, kept: Kept }} Workspace
 * @typedef {(args: string[]) => { status: number | null, stdout: string }} Git  in the workspace
 */

/** What no repair changes: the owner's settings, the copy or the pinned release whose checks judge the repair, the ignore line that keeps that release out of git, and what GitHub and Claude Code run or allow by themselves. */
const OWNERS = Object.freeze([PRODUCT_FILE, ENV_FILE, COPY_FILE, PIN_FILE, '.gitignore', `${SYSTEM_DIR}/**`, '.claude/**', '.github/**']);

/**
 * The owner's paths of one product, globs from its root: with the system's, its database's migrations and what its file on origin/main
 * holds for the owner now (#2710), whatever this process's environment says. Throws where that file is not read.
 * @param {string} root its checkout @param {Run} [run] @returns {string[]}
 */
export function ownersPaths(root, run = runCommand) {
  const { value, unread } = readOnMain((args) => run('git', ['-C', root, ...args]), {}, (settings) => ['migrationsDir', 'checkDecisions', 'tripwirePaths'].map((key) => settings.get(key)).map((v) => (v && v !== NONE ? v : null)));
  if (!value) throw new Error(`the owner's paths on origin/main are not read (${unread}), so no repair is held to them`);
  const [migrations, decisions, held] = value;
  return [...OWNERS, ...(migrations ? [`${migrations.replace(/\/+$/, '')}/**`] : []), ...(decisions ? [decisions] : []), ...(testGlobList(held ?? '') ?? [])];
}

/** @param {Run} run @param {string} dir @returns {Git} */
const gitAt = (run, dir) => (args) => run('git', ['-C', dir, ...args]);
/** @param {Git} git */
const headOf = (git) => git(['rev-parse', 'HEAD']).stdout.trim();
/** @param {Git} git @param {string} old @param {string} commit */
const standsOn = (git, old, commit) => git(['merge-base', '--is-ancestor', old, commit]).status === 0;
/** @param {Git} git */
function edited(git) {
  const r = git(['status', '--porcelain']);
  return r.status !== 0 || Boolean(r.stdout.trim());
}
const short = (/** @type {string} */ commit) => commit.slice(0, 8) || 'none that was read';

/**
 * The trial an update to `version` left for a repair, by what it recorded; null where none is there, or it is no update's.
 * @param {{ root: string, version: string, deployment: string | null, run?: Run }} o @returns {Workspace | null}
 */
export function workspaceAt({ root, version, deployment, run = runCommand }) {
  const place = trialPlace({ repo: root, version, deployment });
  const at = trialOf(place, run);
  const kept = at && keptRun(at, run);
  if (!kept || gitAt(run, at)(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() !== place.branch) return null;
  return { path: at, branch: place.branch, primary: place.primary, kept };
}

/** @param {Git} git @param {Kept} kept */
function movedOn(git, { head, repair }) {
  const [left, now] = [repair?.head ?? head, headOf(git)];
  return now === left ? null : `its branch moved on from ${short(left)}, ${repair ? 'where a session left its repair' : 'the last commit the update made'}, to ${short(now)}, a commit of someone else's`;
}

/** Why no session starts in it; null where it is as the update, or the last session, left it. @param {Pick<Workspace, 'path' | 'kept'>} at @param {Run} [run] */
export function unfit({ path, kept }, run = runCommand) {
  const git = gitAt(run, path);
  return movedOn(git, kept) ?? (edited(git) ? `${path} holds changes nobody committed` : null);
}

/** Why its branch on origin is not this trial's alone. @param {Git} git @param {string | null} remote its commit there, '' for none, null for not read */
function besides(git, remote) {
  if (remote === null) return 'its branch on origin was not read';
  return remote && !standsOn(git, remote, 'HEAD') ? `its branch on origin is at ${short(remote)}, a commit of someone else's` : null;
}

/** Why a kept trial is not the update's to remove; null where nobody changed it, here or on origin. @param {Pick<Workspace, 'path' | 'kept'>} at @param {string | null} remote as above @param {Run} [run] */
export const claimed = (at, remote, run = runCommand) => unfit(at, run) ?? besides(gitAt(run, at.path), remote);

/** @param {Workspace} at @param {Kept['repair']} repair @param {Run} run */
const keep = ({ path, kept }, repair, run) => keepRun(path, { ...kept, repair }, run);

/** @param {Workspace} at */
const startOf = ({ kept }) => kept.repair?.start ?? kept.head;

/** A session begins: what it starts from is on record before it does. @param {Workspace} at @param {Run} [run] @returns {() => void} the record as it was, for one that did not start */
export function openRepair(at, run = runCommand) {
  keep(at, { start: startOf(at), head: at.kept.repair?.head ?? at.kept.head, done: false }, run);
  return () => keep(at, at.kept.repair, run);
}

/** The session asks for the update to go on: its commit is the repair. @param {Workspace} at @param {Run} [run] */
export const completeRepair = (at, run = runCommand) => keep(at, { start: startOf(at), head: headOf(gitAt(run, at.path)), done: true }, run);

/** A repair that changed nothing is none. @param {Workspace} at @param {Run} [run] @returns {boolean} whether one is still on record */
export function closeRepair(at, run = runCommand) {
  const { repair } = at.kept;
  const git = gitAt(run, at.path);
  if (!repair || headOf(git) !== repair.start || edited(git)) return Boolean(repair);
  keep(at, undefined, run);
  return false;
}

/** The session's own end: where it leaves the branch, so that a later commit is known for someone else's. @param {Workspace} at @param {Run} [run] */
export function leaveRepair(at, run = runCommand) {
  if (!closeRepair(at, run)) return;
  const { start, head, done } = /** @type {import('./update-trial.mjs').Repair} */ (at.kept.repair);
  const now = headOf(gitAt(run, at.path));
  keep(at, { start, head: now, done: done && now === head }, run);
}

/**
 * Why a repair is not the update's to go on with; null where it is: the one the session completed, on the update's own commit,
 * with nobody else's work beside it and none of the owner's paths in it.
 * @param {{ git: Git, path: string, kept: Kept, remote: string | null, owners: string[] }} o remote: its branch's commit on origin, '' where it has none, null where that was not read
 * @returns {{ why: string, theirs: boolean } | null} theirs: someone else moved the branch, so it is a person's to look at
 */
export function repairRefused({ git, path, kept, remote, owners }) {
  const { start, head, done } = /** @type {import('./update-trial.mjs').Repair} */ (kept.repair);
  const moved = movedOn(git, kept);
  if (moved) return { why: moved, theirs: true };
  if (!done) return { why: `a session began a repair at ${short(start)} and has not completed it`, theirs: false };
  if (start !== kept.head || !standsOn(git, start, head)) return { why: `the repair does not stand on ${short(kept.head)}, the last commit the update made`, theirs: true };
  const beside = besides(git, remote);
  if (beside) return { why: beside, theirs: remote !== null };
  if (edited(git)) return { why: `${path} holds changes nobody committed`, theirs: false };
  const diff = git(['diff', '--name-only', '--no-renames', '-z', start, head]);
  if (diff.status !== 0) return { why: 'what the repair changes was not read', theirs: false };
  const theirs = owners.map(globRe);
  const own = diff.stdout.split('\0').filter((file) => theirs.some((re) => re.test(file)));
  return own.length ? { why: `the repair changes ${own.slice(0, 3).join(', ')}${own.length > 3 ? ` and ${own.length - 3} more` : ''}, which only the owner changes`, theirs: false } : null;
}
