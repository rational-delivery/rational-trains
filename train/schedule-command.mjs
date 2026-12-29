// @ts-check
// Which command a deployment's schedule runs (docs/designs/train-dispatcher.md): its worktree's own dispatch.sh --tick, or the
// launcher's rt tick where the worktree pins its release. It imports nothing that leads to dispatch-cron.mjs, which reads it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { firstLine, runner } from '../lib/command-result.mjs';
import { INSTALL_LAUNCHER } from './watch/schedule-line.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { installationOf, releasesDir, systemFolderOf } from '../lib/system-root.mjs';

/** The first release that answers `rt tick` and whose every tool reads a line that runs it. */
export const LAUNCHER_SINCE = '0.8.11';

/** @param {string} file */
export function runs(file) {
  try {
    fs.accessSync(file, fs.constants.R_OK | fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The launcher under either name bin/install.sh lays it by. @param {string} home */
const launchersIn = (home) => ['rt', 'rational-trains'].map((name) => path.join(home, '.local', 'bin', name));

/** The installed launcher, by the line that tells it from another program named rt; null for none. @param {string} home */
export const launcherOf = (home) => launchersIn(home).find((file) => runs(file) && /^# @rt-launcher@$/m.test(fs.readFileSync(file, 'utf8'))) ?? null;

/** A launcher's own number; null for a file that is not ours, a link among them, and for one that says none. @param {string} file */
export function launcherAt(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const text = fs.readFileSync(file, 'utf8');
  const number = /^# @rt-launcher@$/m.test(text) ? /^ *launcher=(\d+)$/m.exec(text) : null;
  return number && Number(number[1]);
}

/** The installed launchers whose number is below that of `from`, a release's own bin/rt. @param {string} home @param {string} from @returns {{ file: string, has: number, next: number }[]} */
export function olderLaunchers(home, from) {
  const next = launcherAt(from);
  return launchersIn(home).flatMap((file) => {
    const has = launcherAt(file);
    return next !== null && has !== null && has < next ? [{ file, has, next }] : [];
  });
}

/** By its manifest, as bin/rt finds the release it runs; null with none. @param {string} home @returns {string | null} */
export function newestInstalled(home) {
  const dir = releasesDir(home);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  return names.filter((name) => isRelease(name) && fs.existsSync(path.join(dir, name, 'manifest.json'))).sort(compareReleases).at(-1) ?? null;
}

/** A pin of an older release keeps the script: that release's own tools take the launcher's line for unread. @param {string} worktree */
export function ticksByLauncher(worktree) {
  const held = installationOf(worktree);
  return held?.kind === 'pin' && compareReleases(held.release, LAUNCHER_SINCE) >= 0;
}

/** What cron gives a job where its crontab sets none. */
const CRON_PATH = '/usr/bin:/bin';

/** A crontab's own NAME=value lines as cron reads them: nothing expanded, one pair of quotes off, the last of a name kept. @param {string[]} lines @returns {Record<string, string>} */
const crontabVars = (lines) => Object.fromEntries(lines.flatMap((line) => {
  const [, , name, value] = /^\s*(["']?)([A-Za-z_]\w*)\1\s*=(.*)$/.exec(line) ?? [];
  return name ? [[name, value.trim().replace(/^(["'])(.*)\1$/, '$2')]] : [];
}));

/** @typedef {{ home: string, PATH?: string, run?: (cmd: string, args: string[], options?: any) => any }} Job  PATH: the schedule's own, as pathOf gives it */

/**
 * The PATH cron runs the job at `at` of its crontab's `lines` with: the job's own, an expansion in it made by sh in cron's
 * environment and never this process's, else the last PATH= line's above it; undefined for neither, cron's default.
 * @param {string[]} lines @param {number} at @param {readonly import('./watch/schedule-line.mjs').Assignment[]} assignments the job's own @param {Job} job @returns {string | undefined}
 */
export function pathOf(lines, at, assignments, { home, run = runner }) {
  const above = crontabVars(lines.slice(0, at));
  const own = assignments.findLast((a) => a.name === 'PATH');
  if (!own) return above.PATH;
  if (own.value !== null) return own.value;
  const words = assignments.map((a) => a.raw.replaceAll('\\%', '%')).join(' ');
  const given = Object.entries({ HOME: home, SHELL: '/bin/sh', PATH: CRON_PATH, ...above, LOGNAME: os.userInfo().username }).map(([name, value]) => `${name}=${value}`);
  const r = run('/usr/bin/env', ['-i', ...given, '/bin/sh', '-c', `${words}; printf %s "$PATH"`], { timeout: 30_000 });
  if (r.status !== 0) throw new Error(`the crontab line's PATH is not one sh can expand (${firstLine(r)})`);
  return r.stdout;
}

/** What the launcher lacks to start a tick, with its cure; null for nothing. dispatch.sh looks for Node past its PATH, and rt does not. @param {Job} job @returns {string | null} */
function launcherLacks({ home, PATH = CRON_PATH, run = runner }) {
  const [rt, newest] = [launcherOf(home), newestInstalled(home)];
  if (!rt) return `the launcher is not in ${path.join(home, '.local', 'bin')}. Install it: ${INSTALL_LAUNCHER}`;
  if (!newest || compareReleases(newest, LAUNCHER_SINCE) < 0) return `rt tick needs release ${LAUNCHER_SINCE} or later installed, and ${newest ? `the newest here is ${newest}` : 'none is'}. Install it: ${INSTALL_LAUNCHER}`;
  const r = run(rt, ['version'], { env: { HOME: home, PATH, RT_VERSION: newest }, timeout: 30_000 });
  const node = /^node +(.*?)(?:: curl .*)?$/m.exec(r.stdout)?.[1] ?? firstLine(r);
  return r.status === 0 && /^\d/.test(node) ? null : `on the schedule's PATH, ${PATH}, rt has no Node to start on (${node}). Link one into a folder of that PATH`;
}

/**
 * The command's words. `why`: a pinned worktree keeps its script, which works while its release is laid, since the launcher cannot
 * run here; null where the words are what the worktree asks for. `lacks`: that reason alone.
 * @param {Job & { worktree: string, script?: string, launcher?: boolean }} o @returns {{ words: string[], why: string | null, lacks: string | null }}
 */
export function scheduleCommand({ worktree, script = path.join(worktree, systemFolderOf(worktree), 'train', 'dispatch.sh'), launcher = ticksByLauncher(worktree), ...job }) {
  const lacks = launcher ? launcherLacks(job) : null;
  if (launcher && !lacks) return { words: [String(launcherOf(job.home)), 'tick', '--checkout', worktree], why: null, lacks };
  return { words: [script, '--tick'], why: lacks && `the schedule runs ${script}, not rt tick: ${lacks}. The next activation then moves the schedule`, lacks };
}
