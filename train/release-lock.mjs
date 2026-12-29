// @ts-check
// The release queue's locks (#2824): one release at a time into one target of one repository, and beside them the machine's
// release.lock, held shared, since an older release's queue takes that one alone.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { releaseLock, stateRoot } from '../lib/files.mjs';
import { hold } from '../lib/lock.mjs';
import { isTrainBranch } from './queue-release-review.mjs';

/** @typedef {{ pr: number, cwd: string, since: string, pid: number, gone: boolean }} Holder */
/** @typedef {{ letGo: () => void }} Held */

/** A look at what runs (whatRuns) holds release.lock for a moment: no wait worth a line. */
const GRACE_S = 0.5;

/** GitHub's owner and repository names ignore case, its branches do not; the digest keeps two keys of one spelling apart. @param {string} repo @param {string} target @param {string} [home] */
export function targetLock(repo, target, home = os.homedir()) {
  const key = `${repo.toLowerCase()} ${target}`;
  const digest = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  return path.join(stateRoot(home), `release-${key.toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 120)}-${digest}.lock`);
}

/** EPERM is one that runs as someone else. @param {unknown} pid @param {(pid: number, signal: 0) => unknown} [kill] */
export function running(pid, kill = (p, s) => process.kill(p, s)) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error)?.code === 'EPERM';
  }
}

/** @param {() => string} branchOf @param {number} pr */
function readBranch(branchOf, pr) {
  try {
    return branchOf();
  } catch (error) {
    throw new Error(`start: PR #${pr}'s branch could not be read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}), so whether a train branch's lock is needed is not known: run the queue again`);
  }
}

const noteFile = (/** @type {string} */ lock) => `${lock}.json`;

/** `gone` when the note names an ended process: SIGKILL never removes its note. @param {string} lock @param {{ alive?: (pid: unknown) => boolean | null }} [o] @returns {Holder | null} */
export function holder(lock, { alive = running } = {}) {
  let note;
  try {
    note = JSON.parse(fs.readFileSync(noteFile(lock), 'utf8'));
  } catch {
    return null;
  }
  return { ...note, gone: alive(note?.pid) === false };
}

/** @param {Holder | null} h */
export const heldBy = (h) => (!h ? '' : h.gone ? `; its note names PR #${h.pr} (pid ${h.pid}, since ${h.since}), a run that has ended, so the note is stale and the holder unnamed` : ` by PR #${h.pr} (${h.cwd}) since ${h.since}`);

/** @param {string} lock @param {number} pr @param {(line: string) => void} log @returns {string} the note's file */
function writeNote(lock, pr, log) {
  const before = holder(lock);
  if (before?.gone) log(`== a stale lock note from PR #${before.pr} (pid ${before.pid}, since ${before.since}) is replaced: that run ended without removing it`);
  fs.writeFileSync(noteFile(lock), JSON.stringify({ pr, cwd: process.cwd(), since: new Date().toISOString(), pid: process.pid }));
  return noteFile(lock);
}

/**
 * Every lock one release needs, or null when one was not free within `waitS`, the limit of them all. The order is the same in
 * every queue, so no two wait on each other in a ring: its target's, then, for a train's own release, its train branch's (a car
 * merged there meanwhile would change the tree under test), then release.lock.
 * @param {{ repo: string, target: string, pr: number, waitS: number, branchOf: () => string, home?: string, log?: (line: string) => void }} o
 * @returns {Promise<Held | null>}
 */
export async function takeRelease({ repo, target, pr, waitS, branchOf, home = os.homedir(), log = (line) => void process.stdout.write(`${line}\n`) }) {
  const deadline = performance.now() + waitS * 1000;
  const left = () => Math.max(0, (deadline - performance.now()) / 1000);
  /** @type {{ fd: number, note: string | null, at: () => string }[]} */
  const held = [];
  const letGo = () => {
    for (const { fd, note } of held.splice(0).reverse()) {
      try {
        if (note) fs.rmSync(note, { force: true });
      } catch {
        // The note is advisory; its pid ends with this run.
      }
      fs.closeSync(fd);
    }
  };
  /** @param {() => string} at @param {(h: Holder | null) => string} waitsFor @param {boolean} [shared] */
  const take = async (at, waitsFor, shared = false) => {
    const file = at();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let fd = await hold(file, { waitS: Math.min(GRACE_S, left()), shared });
    if (fd == null) {
      log(`== ${waitsFor(holder(file))}; waiting up to ${Math.ceil(left())} s`);
      fd = await hold(file, { waitS: left(), shared });
    }
    if (fd == null) {
      log('== the release lock was not free in time; nothing was released');
      return false;
    }
    held.push({ fd, note: null, at });
    if (!shared) held[held.length - 1].note = writeNote(file, pr, log);
    return true;
  };
  const takeTarget = (/** @type {string} */ branch, /** @type {string} */ whose) => take(() => targetLock(repo, branch, home), (h) => `${whose} release lock (${branch} of ${repo}) is held${heldBy(h)}`);
  const inPlace = () => held.every(({ fd, at }) => fs.statSync(at(), { throwIfNoEntry: false })?.ino === fs.fstatSync(fd).ino);
  /** @returns {Promise<boolean>} */
  const takeAll = async () => {
    if (!(await takeTarget(target, "this target's"))) return false;
    const branch = isTrainBranch(target) ? target : readBranch(branchOf, pr);
    if (branch !== target && isTrainBranch(branch) && !(await takeTarget(branch, "the train branch's"))) return false;
    const all = await take(() => releaseLock(stateRoot(home)), (h) => `the machine's release lock is held by an older release of Rational Trains on this machine${heldBy(h).replace(/^ by /, ', ')}`, true);
    if (!all || inPlace()) return all;
    // A --move-state, which release.lock now keeps out, missed a lock made in the old folder while it ran.
    letGo();
    return takeAll();
  };
  let taken = false;
  try {
    taken = await takeAll();
  } finally {
    if (!taken) letGo();
  }
  return taken ? { letGo } : null;
}
