// @ts-check
// The release queue's holds at the start into a train branch, in order; each throws its stop with `step: 'start'` (#1980). Last, an
// unattended update's own, right before its merge into main (#2710): the product file as origin/main gives it then.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings, PRODUCT_FILE } from '../lib/settings.mjs';
import { autopilotState, unattendedMerge } from './autopilot.mjs';

/** @typedef {(o: Record<string, any>) => Promise<void> | void} Hold */
/** @typedef {(args: string[]) => { status: number | null, stdout: string, stderr: string }} Git */

/** @param {unknown} text */
const firstOf = (text) => String(text).trim().split('\n')[0];

/**
 * What the product file on origin/main says, fetched first: never a checkout's, which may be behind main or hold an edit nobody merged.
 * @template T @param {Git} git @param {NodeJS.ProcessEnv} env @param {(settings: import('../lib/settings.mjs').Settings, plain: (text: string) => string) => T} read  plain: a text naming the file as the product does
 * @returns {{ value: T, unread: null } | { value: null, unread: string }}
 */
export function readOnMain(git, env, read) {
  let conf = git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  if (conf.status === 0) conf = git(['show', `origin/main:${PRODUCT_FILE}`]);
  if (conf.status !== 0) return { value: null, unread: firstOf(conf.stderr) || `git exited ${conf.status}` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'product-on-main-'));
  const plain = (/** @type {string} */ text) => text.replaceAll(`${dir}${path.sep}`, '');
  try {
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), conf.stdout);
    return { value: read(loadSettings({ env, root: null, repoRoot: dir, localDir: null }), plain), unread: null };
  } catch (error) {
    return { value: null, unread: plain(firstOf(/** @type {Error} */ (error).message)) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The deployment's merge permission as origin/main gives it now (#2673). @param {Git} git @param {NodeJS.ProcessEnv} env @returns {{ allowed: boolean, why: string }} */
export function permissionOnMain(git, env) {
  const { value, unread } = readOnMain(git, env, (settings, plain) => {
    const { allowed, why } = unattendedMerge(autopilotState(settings));
    return { allowed, why: plain(why) };
  });
  return value ?? { allowed: false, why: `RT_AUTOPILOT not read (${unread})` };
}

/**
 * An unattended update's hold, after every wait of the queue and right before its merge: a permission taken back, or not read, stops it,
 * `run.withheld` its reason, left in `file` for the updater that started the queue. @param {string} file @param {NodeJS.ProcessEnv} [env]
 */
export const permissionHold = (file, env = process.env) => (/** @type {{ sh: (cmd: string, args: string[]) => string, run: { withheld?: string }, log: (line: string) => void }} */ { sh, run, log }) => {
  const { allowed, why } = permissionOnMain((args) => {
    try {
      return { status: 0, stdout: sh('git', args), stderr: '' };
    } catch (error) {
      const { stderr, message } = /** @type {Error & { stderr?: string }} */ (error);
      return { status: 1, stdout: '', stderr: stderr || message };
    }
  }, env);
  log(`== the merge permission, read again on origin/main: ${allowed ? 'it stands' : 'withheld'}, by ${why}`);
  if (allowed) return;
  run.withheld = why;
  fs.writeFileSync(file, why);
  throw new Error(`withheld with nobody at the terminal, by origin/main's ${why}`);
};

/**
 * Its lane's hand-over (#2620), its reviews (#1732), its Done-when IDs (#1510), its locked test (#1741), then the tripwire
 * (#1980): the owner is asked only about a car the other holds let through.
 * @param {{ handOver?: Hold, reviews?: Hold | null, doneIds?: Hold, lockedTests?: Hold, tripwire?: Hold, pr: number, issue: number, train: number, target: string, head: string, base: string,
 *   files: string[], sh: (cmd: string, args: string[]) => string, tracker?: import('../lib/code-host/port.mjs').IssueTracker, ci?: import('../lib/code-host/port.mjs').Ci, log: (line: string) => void, dryRun?: boolean }} o
 */
export async function startHolds({ handOver, reviews, doneIds, lockedTests, tripwire, pr, issue, train, target, head, base, files, sh, tracker, ci, log, dryRun }) {
  await handOver?.({ car: issue, pr, target, head, sh, log });
  await reviews?.({ pr, head, base, changed: files, git: (/** @type {string[]} */ args) => sh('git', args), log });
  await doneIds?.({ car: issue, train, head, sh, tracker, log });
  await lockedTests?.({ car: issue, train, head, sh, log });
  await tripwire?.({ car: issue, train, pr, base, head, files, sh, ci, log, dryRun });
}
