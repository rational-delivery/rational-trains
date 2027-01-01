// @ts-check
// What an unattended update leaves of its trial where it fails before a merge, and how a later run takes a session's completed
// repair for its own (#2678): update.mjs routes them, update-repair.mjs judges the repair. docs/designs/updating.md
import fs from 'node:fs';
import path from 'node:path';

import { compareVersions } from '../ci/copy-refresh.mjs';
import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { layWorktree } from '../lib/lay-worktree.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { COPY_FILE } from '../lib/system-root.mjs';
import { claimed, ownersPaths, repairRefused } from './update-repair.mjs';
import { movedTitle } from './move-words.mjs';
import { wordOf } from './update-move.mjs';
import { firstOf } from './update-pr.mjs';
import { gitSteps, keepHead, logDiscard, pinWritten } from './update-run.mjs';
import { dropRemote, keptRun, onOrigin, prove, STEPS, trialOf, trialPlace } from './update-trial.mjs';

/**
 * @typedef {import('./update-run.mjs').Here} Here
 * @typedef {import('./update-allow.mjs').Stop} Stop
 * @typedef {{ made?: boolean, released?: import('./update-release.mjs').Release | null, staged?: string[], pin?: boolean, pushed?: boolean }} Made  how far the change had come: its release step ran, its files, the plugin's pin, its branch on origin
 */

/** The release the machine still migrates from: an earlier update's, while its machine step is owed. @param {Here} u @returns {string} */
export const sinceOf = ({ open, stand }) => (open && compareVersions(open.from, stand.from) < 0 ? open.from : stand.from);

/** @param {Here} u */
export const titleOf = (u) => (u.move ? movedTitle(u.move, u.stand.to) : `Rational Trains ${u.from} → ${u.stand.to}${u.stand.down ? ' (rollback)' : ''}`);

/** What git tracks of the system there: a pinned product's pin alone, its laid folder ignored. @param {string} worktree */
const tracked = (worktree) => (fs.existsSync(path.join(worktree, PIN_FILE)) ? [PIN_FILE] : [SYSTEM_DIR, COPY_FILE]);

/** The update's own files committed, none where nothing of them changed; why not, or null. @param {Here} u @param {string[]} staged */
export function commitOwn(u, staged) {
  const { worktree, migrated, skills = [] } = u.t;
  const bad = gitSteps(u, worktree, [['add', ...tracked(worktree), ...staged, ...migrated.files, ...skills]])
    ?? (u.git(worktree, ['diff', '--cached', '--quiet']).status === 0 ? null : gitSteps(u, worktree, [['commit', '-q', '-m', titleOf(u)]]));
  return bad ? `git ${bad.args[0]} failed: ${firstOf(bad.r.stderr || bad.r.stdout)}` : null;
}

/** @param {Here} u */
const clean = (u) => {
  const r = u.git(u.t.worktree, ['status', '--porcelain']);
  return r.status === 0 && !r.stdout.trim();
};

/**
 * A failure before the pull request leaves its trial for a repair, everything the update laid committed on its branch: only with
 * nobody at the terminal, and only where all of it is; a move's never (#2828). @param {Here} u @param {Made} [made] @returns {boolean}
 */
export function retained(u, { made = false, released = null, staged = [], pin = pinWritten(u, u.t) } = {}) {
  if (u.move || !u.o.unattended || u.stand.down || commitOwn(u, staged) || !clean(u)) return false;
  keepHead(u, { pr: null, url: '', checked: false, released, local: u.local, pin: pin || Boolean(u.kept?.pin), back: false, before: u.t.before ?? null, branch: u.t.branch, made, repair: undefined });
  if (keptRun(u.t.worktree, u.run)?.head !== u.kept?.head) return false;
  u.s.did.push(`the trial is kept in ${u.t.worktree} (${u.t.branch}) for a session to repair; this update again ${u.kept?.mended ? 'goes on from the repair in it' : 'starts a fresh one'}`);
  return true;
}

/** The trial a failure kept with no pull request, whatever release it is of; null for none, or one switched to another branch. @param {Here} u @returns {{ worktree: string, branch: string, kept: import('./update-trial.mjs').Kept, mine: boolean } | null} mine: of this update's release */
export function keptTrial(u) {
  const place = trialPlace({ repo: u.root, version: wordOf(u), deployment: u.deployment });
  const worktree = trialOf(place, u.run);
  const kept = worktree && keptRun(worktree, u.run);
  if (!kept || kept.pr !== null) return null;
  const branch = u.git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  return branch === kept.branch ? { worktree, branch, kept, mine: branch === place.branch } : null;
}

/** @param {Here} u @param {string} branch */
export const remoteGone = (u, branch) => u.log(u.git(u.base, ['push', '-q', 'origin', '--delete', branch]).status === 0 ? `deleted the remote branch ${branch}` : `the remote branch ${branch} stays: ${dropRemote(u.base, branch)}`);

/** A kept trial with no repair makes room for a fresh one, its branch on origin with it; why it does not, where someone changed either. @param {Here} u @param {NonNullable<ReturnType<typeof keptTrial>>} at @returns {string | null} */
export function dropKept(u, at) {
  const remote = onOrigin(at.worktree, at.branch, u.run);
  const theirs = claimed({ path: at.worktree, kept: at.kept }, remote, u.run);
  if (theirs) return theirs;
  if (remote) remoteGone(u, at.branch);
  logDiscard(u, at);
  return null;
}

/**
 * A session's repair taken for the update's own: verified (repairRefused), then proved again as a trial is, and its cloud checks
 * owed again. Null where there is none, or once it is. @param {Here} u @param {string | null} remote as onOrigin() reads it @returns {Stop | null}
 */
export function repaired(u, remote) {
  const { kept, t } = u;
  if (!kept?.repair) return null;
  const stop = (/** @type {string} */ why, code = 1) => ({ code, closed: false, why });
  let owners;
  try {
    owners = ownersPaths(u.base, u.run);
  } catch (error) {
    return stop(firstOf(error));
  }
  const refused = repairRefused({ git: (args) => u.git(t.worktree, args), path: t.worktree, kept, remote, owners });
  if (refused) return stop(refused.theirs ? `left as it is: ${refused.why}` : refused.why, refused.theirs ? 2 : 1);
  try {
    // Git shows no edit of a laid release, and its checks judge the repair.
    layWorktree(t.worktree, { home: u.home, env: u.env, log: u.log });
  } catch (error) {
    return stop(firstOf(error));
  }
  const said = `a session's repair, ${kept.repair.start.slice(0, 8)} to ${kept.repair.head.slice(0, 8)}`;
  const proved = prove({ worktree: t.worktree, from: sinceOf(u), to: u.stand.to, before: kept.before ? new Map(kept.before.map((label) => [label, ''])) : null, deployment: u.deployment, run: u.run, env: u.ticks });
  for (const line of proved.lines) u.log(line);
  if (proved.step) return stop(`${said}, checked again, fails at ${STEPS[proved.step]}`);
  Object.assign(t, { migrated: proved.migrated, lines: [said, ...proved.lines] });
  u.local = proved.migrated.localDir;
  const bad = commitOwn(u, []);
  if (bad) return stop(`${said}: ${bad}`);
  keepHead(u, { checked: false, local: u.local, repair: undefined, mended: kept.mended || kept.repair.head !== kept.repair.start });
  if (!clean(u)) return stop(`${said}: checking it left changes in ${t.worktree} that are not the update's`);
  u.s.did.push(`${said}: checked again, and the update's to go on with`);
  return null;
}
