#!/usr/bin/env node
// @ts-check
// node rational-trains/train/pin-ready.mjs [--root DIR]: whether a product can move from its committed copy to a pin of this code's
// release, each refusal with what clears it, and what other machines need first. It changes nothing but a fetch of origin/main and a
// worktree of its own in the temporary folder, removed at its end.
// 0 ready; 1 refused; 2 usage, or not read; 3 ready, but something runs here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { ownGitEnv } from '../lib/code-host/own-git.mjs';
import { firstLine, quote, runner } from '../lib/command-result.mjs';
import { movedWords, obsoleteOf } from '../lib/deployment-obsolete.mjs';
import { whatRuns } from '../lib/files.mjs';
import { PIN_FILE, PIN_SINCE } from '../lib/pin.mjs';
import { compareReleases } from '../lib/release.mjs';
import { linesOf, readSchedule } from '../lib/schedule.mjs';
import { isMainModule, loadSettings, primaryCheckout, stateFolder } from '../lib/settings.mjs';
import { productRoot, releasesDir, SYSTEM_FOLDER, systemFolderOf, systemRoot } from '../lib/system-root.mjs';
import { savedNights } from '../lib/test-executor/schedule.mjs';
import { ledgerFile, ledgerRefused, readLedger } from '../lib/update-migrations.mjs';
import { rtVersion } from '../lib/version.mjs';
import { unfinishedAt } from './activate.mjs';
import { installedSettings, ownLine } from './dispatch-cron.mjs';
import { isLaid } from './fetched-release.mjs';
import { FIRST } from './ops/hub-address.mjs';
import { discover } from './ops/hub.mjs';
import { installer, OTHERS, startRefusals, tool } from './pin-start.mjs';
import { launcherOf, olderLaunchers, scheduleCommand } from './schedule-command.mjs';
import { MACHINE_AGAIN } from './update.mjs';

/** @typedef {import('./pin-start.mjs').Refusal} Refusal */
/** @typedef {{ refusals: Refusal[], waits: string[], notices: string[], others: readonly string[] }} Ready */
/** @typedef {{ primary: string, home: string, env: NodeJS.ProcessEnv, run: typeof runner, settings: ReturnType<typeof loadSettings>, deployment: string | null, own: string }} At  primary: the product's primary checkout; own: this code's release */

const USAGE = `usage: node ${SYSTEM_FOLDER}/train/pin-ready.mjs [--root DIR]`;
const NO_RELEASE = '0.0.0';

/** @param {string} dir */
const real = (dir) => (fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir));
/** @param {string} root */
const releaseIn = (root) => rtVersion(path.join(root, SYSTEM_FOLDER, 'VERSION'));
/** @param {At} at */
const inPrimary = ({ primary }) => `cd ${quote(primary)} &&`;
/** @param {At} at @param {string} release */
const upgrade = ({ home, deployment }, release) => `${path.basename(launcherOf(home) ?? 'rt')} upgrade --deployment ${deployment ?? FIRST} --to v${release}`;

/**
 * `read` in a worktree of the fetched origin/main, never in the person's checkout. No hook of the product runs for it.
 * @template T @param {At} at @param {(main: string) => T} read @returns {T}
 */
function inMain({ primary, env, run, settings }, read) {
  const own = ownGitEnv({ env, settings, cwd: primary });
  const git = (/** @type {string[]} */ ...args) => run('git', ['-C', primary, '-c', 'core.hooksPath=/dev/null', ...args], { env: /** @type {any} */ ({ ...own, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined }) });
  const must = (/** @type {string} */ what, /** @type {string[]} */ ...args) => {
    const r = git(...args);
    if (r.status !== 0) throw new Error(`${what} (${firstLine(r)})`);
  };
  must(`origin/main is not fetched in ${primary}`, 'fetch', '-q', 'origin', 'main');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-pin-ready-'));
  const main = path.join(tmp, 'main');
  try {
    must(`no worktree of origin/main is made in ${tmp}`, 'worktree', 'add', '-q', '--detach', main, 'origin/main');
    return read(main);
  } finally {
    git('worktree', 'remove', '--force', main);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The dispatcher's worktree of this deployment and the release it runs, or why this machine's schedule does not run it. @param {At} at @returns {{ release: string, copy: string } | { refusal: Refusal, unread?: boolean }} */
function dispatcherOf({ primary, home, env, run, deployment }) {
  const { projects, unread } = discover({ home, env, run });
  if (unread.length) return { refusal: { why: `whether this machine's schedule runs this deployment is not known: ${unread.join('; ')}`, cure: 'crontab -l' }, unread: true };
  const { checkout, system } = projects.find((p) => p.from === 'schedule' && p.deployment === deployment) ?? {};
  const install = `${quote(path.join(primary, SYSTEM_FOLDER, 'train/dispatch.sh'))} --install`;
  const not = (/** @type {string} */ why) => ({ refusal: { why: `this machine's schedule does not run this deployment: ${why}`, cure: install } });
  const mark = obsoleteOf(stateFolder(home, deployment));
  if (mark) return { refusal: { why: `this machine's schedule does not run this deployment: it ${movedWords(mark)}`, cure: `on that machine: node ${SYSTEM_FOLDER}/train/pin-ready.mjs` } };
  if (!checkout || !system) return not('no line of it names a worktree that git reads');
  if (real(primaryCheckout(checkout) ?? checkout) !== real(primary)) return not(`its line runs ${checkout}, a worktree of another checkout`);
  const release = rtVersion(path.join(system, 'VERSION'));
  return release ? { release, copy: checkout } : not(`${path.join(system, 'VERSION')} names no release`);
}

/** The release that every place is to hold, and the one command that brings them there. @param {At} at @param {ReturnType<typeof dispatcherOf>} dispatcher @param {string} main @returns {Refusal[]} */
function offRelease(at, dispatcher, main) {
  const { primary, home, own } = at;
  const merged = releaseIn(main);
  // Not scheduled here, its worktree is made at origin/main by the cure of that refusal.
  const runs = 'refusal' in dispatcher ? merged : dispatcher.release;
  const places = [...('refusal' in dispatcher ? [] : [{ name: `the dispatcher's worktree ${dispatcher.copy}`, on: runs }]), { name: 'origin/main', on: merged }, { name: `the primary checkout ${primary}`, on: releaseIn(primary) }];
  const off = places.filter(({ on }) => on !== own);
  if (!off.length) return [];
  const said = off.map(({ name, on }) => `${name} is on ${on ?? 'no release'}${on && compareReleases(on, PIN_SINCE) < 0 ? `, older than ${PIN_SINCE}, which stops at a pin` : ''}`);
  const newest = [own, runs ?? NO_RELEASE, merged ?? NO_RELEASE].sort(compareReleases).at(-1) ?? own;
  const installed = isLaid(home, newest) ? path.join(releasesDir(home), newest, SYSTEM_FOLDER) : 'copy' in dispatcher ? path.join(dispatcher.copy, SYSTEM_FOLDER) : undefined;
  const cure = () => {
    if (runs !== newest) return upgrade(at, newest);
    if (merged !== newest) return `${inPrimary(at)} node ${SYSTEM_FOLDER}/train/update.mjs --to v${newest}`;
    if (newest !== own) return `${tool('train/pin-ready.mjs', installed)} --root ${quote(primary)}`;
    return `${tool('train/catch-up.mjs', installed)} --repo ${quote(primary)} --to ${own}`;
  };
  return [{ why: `not on ${own}, the release this check is of: ${said.join('; ')}`, cure: cure() }];
}

/** What the schedule's tick lacks to start by the launcher, on the PATH the schedule gives it. @param {At} at @returns {Refusal[]} */
function tickShort({ primary, home, env, run, deployment }) {
  const c = { home, deployment, crontab: env.DISPATCH_CRONTAB || 'crontab' };
  try {
    const lines = linesOf(readSchedule(c, run));
    const { PATH } = installedSettings(c, lines.filter((l) => ownLine(l, deployment)), lines, run);
    const { lacks } = scheduleCommand({ home, worktree: primary, launcher: true, PATH, run });
    return lacks ? [{ why: `the schedule cannot run rt tick: ${lacks}`, cure: null }] : [];
  } catch (error) {
    return [{ why: `the PATH of the schedule is not read: ${/** @type {Error} */ (error).message}`, cure: 'crontab -l' }];
  }
}

/** @param {At} at @returns {Refusal[]} */
const oldLaunchers = (at) =>
  olderLaunchers(at.home, path.join(systemRoot(), 'bin', 'rt')).map(({ file, has, next }) => ({
    why: `the launcher ${file} has number ${has}, and ${at.own}'s has ${next}`,
    // rt upgrade takes the new one from the installed release, and lays none where nothing else is to move.
    cure: isLaid(at.home, at.own) ? upgrade(at, at.own) : installer(at.own),
  }));

/** What an earlier update or activation left on this machine. @param {At} at @param {ReturnType<typeof dispatcherOf>} dispatcher @returns {Refusal[]} */
function unfinishedHere(at, dispatcher) {
  const file = ledgerFile(at.home, at.deployment);
  const { update, broken } = readLedger(file);
  const open = 'copy' in dispatcher ? unfinishedAt({ home: at.home, deployment: at.deployment, wt: dispatcher.copy }) : null;
  const cure = `${inPrimary(at)} ${MACHINE_AGAIN}`;
  return [
    ...(broken ? [{ why: `whether an update's machine step is owed is not known: ${ledgerRefused(file, broken)}`, cure: null }] : []),
    ...(update ? [{ why: `the machine step of the update ${update.from} → ${update.to} is still owed`, cure }] : []),
    ...(open ? [{ why: `the last activation, of ${open.version ?? 'an unread release'}, is unfinished: ${open.why}`, cure }] : []),
  ];
}

/** @param {At} at @returns {Refusal[]} */
function oldNights({ primary, env, run, settings }) {
  try {
    const { jobs, again } = savedNights({ settings, env, run, crontab: env.DISPATCH_CRONTAB || 'crontab', checkout: primary });
    return jobs.filter(({ lays }) => !lays).map(({ job, lays }) => ({ why: `the nightly job ${job} ${lays === null ? 'has a saved build that cannot be read' : 'has no lay step in its saved build, so each night after the move would fail'}`, cure: again }));
  } catch (error) {
    return [{ why: `whether the nightly jobs lay a pinned release is not known: ${/** @type {Error} */ (error).message}`, cure: `gcloud auth login, then ${tool('train/pin-ready.mjs')} --root ${quote(primary)}` }];
  }
}

/** @param {string} primary @returns {Refusal | null} */
const ownCheckout = (primary) => (systemFolderOf(primary) === '' ? { why: `${primary} is the system's own checkout, which runs its own tree and takes no pin`, cure: `${tool('train/pin-ready.mjs')} --root DIR, DIR a product's checkout` } : null);
/** @param {string} primary @param {string} main @returns {Refusal | null} */
const pinnedAlready = (primary, main) => ([primary, main].some((dir) => fs.existsSync(path.join(dir, PIN_FILE))) ? { why: `the product has a pin already, ${PIN_FILE}: there is nothing to move`, cure: 'rt upgrade, which moves a pin from release to release' } : null);

/**
 * Every reason the product at `root` cannot move to a pin now, what runs here, and what only a person can see to. One that is the
 * system itself, or has its pin, is asked nothing more. Throws where the product or its origin/main is not read.
 * @param {{ root: string, home?: string, env?: NodeJS.ProcessEnv, run?: typeof runner }} o @returns {Ready}
 */
export function pinReady({ root, home = os.homedir(), env = process.env, run = runner }) {
  const primary = primaryCheckout(root);
  if (!primary) throw new Error(`${root} is not the top of a git checkout`);
  const alone = (/** @type {Refusal} */ refusal) => ({ refusals: [refusal], waits: [], notices: [], others: OTHERS });
  const system = ownCheckout(primary);
  if (system) return alone(system);
  const own = rtVersion();
  if (!own) throw new Error(`the release of ${systemRoot()} is not read`);
  const settings = loadSettings({ env, root: primary, repoRoot: primary });
  const deployment = settings.get('deployment') ?? null;
  const at = { primary, home, env, run, settings, deployment, own };
  return inMain(at, (main) => {
    const pinned = pinnedAlready(primary, main);
    if (pinned) return alone(pinned);
    const dispatcher = dispatcherOf(at);
    const start = startRefusals({ main, primary, home, release: own });
    return {
      refusals: [...('refusal' in dispatcher ? [dispatcher.refusal] : []), ...('unread' in dispatcher ? [] : tickShort(at)), ...oldLaunchers(at), ...offRelease(at, dispatcher, main), ...unfinishedHere(at, dispatcher), ...start.refusals, ...oldNights(at)],
      waits: whatRuns({ home, env, deployment }),
      notices: start.notices.map(({ file, line, why }) => `${file}:${line}  ${why}`),
      others: OTHERS,
    };
  });
}

/** @param {Ready} r @returns {string[]} */
function render({ refusals, waits, notices, others }) {
  const verdict = refusals.length ? `not ready: ${refusals.length} refused` : waits.length ? 'ready, once nothing runs here' : 'ready to move to a pin';
  return [
    ...refusals.flatMap(({ why, cure }) => [`refused  ${why}`, ...(cure ? [`         to clear it: ${cure}`] : [])]),
    ...waits.map((w) => `waits    ${w}`),
    ...notices.map((n) => `notice   ${n}`),
    'No command can check these, so see to them before the move is merged:',
    ...others.map((o) => `  - ${o}`),
    verdict,
  ];
}

/** @param {string[]} argv @returns {number} */
function main(argv) {
  try {
    const { root } = parseArgs({ args: argv, options: { root: { type: 'string' } } }).values;
    const ready = pinReady({ root: path.resolve(root ?? productRoot()) });
    console.log(render(ready).join('\n'));
    return ready.refusals.length ? 1 : ready.waits.length ? 3 : 0;
  } catch (error) {
    const { message, code } = /** @type {NodeJS.ErrnoException} */ (error);
    console.error(`pin-ready: ${message}${code?.startsWith('ERR_PARSE_ARGS') ? `\n${USAGE}` : ''}`);
    return 2;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
