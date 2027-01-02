#!/usr/bin/env node
// @ts-check
//   node train/activate.mjs --tick [--deployment <name>] | --check [--tag v<version>]        (rational-trains/train/activate.mjs in a product's copy)
// This deployment's dispatcher worktree moves to origin/main (or the release tag --tag names, #949) only once that release is prepared in a candidate checkout,
// migrated against staged settings, checked and smoked; then it is switched, installed and recorded, or rolled back whole.
// A release below the installed one is a rollback (#953), never a tick's; a tag rolled back to is held until a later release.
// --tick runs inside dispatch.sh's lock, --check anywhere else. --check ACTIVATES, as a tick does: it is no dry run (#1163).
// Its last line is one JSON line. 0 activated or current, 1 a step failed (the installed release kept), 2 usage, 3 something runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { compareVersions, TAG } from '../ci/copy-refresh.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { takeOwnGit } from '../lib/code-host/own-git.mjs';
import { isMain } from '../lib/main.mjs';
import { activationFile, activationHolder, activationLock, clearPendingNames, deploymentOf, heldBy, holdLock, markActivation, readJson, stateDir, tickLock, trainLock, writePendingNames } from '../lib/files.mjs';
import { layWorktree, moveLaid } from '../lib/lay-worktree.mjs';
import { holdWithin, letGo } from '../lib/lock.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { REHEARSAL, rehearsalProfile } from '../lib/plugin-refresh.mjs';
import { runtimeVerdict } from '../lib/runtime.mjs';
import { COPIED, copyDir, withEntry } from '../lib/session-hook-install.mjs';
import { ENV_FILE, isNewer, PENDING_NAMES, primaryCheckout, PRODUCT_FILE, readIfThere } from '../lib/settings.mjs';
import { configFolders, takeBack } from '../lib/skill-pointers.mjs';
import { commandRoot, productRoot, systemRoot } from '../lib/system-root.mjs';
import { bridgedDown, bridgeRefusal, keepMigrated, keepRolledBack, ledgerFile, namesOut, rangeArgs, readLedger, restoreOwned, rollbackBridges, valueBridges } from '../lib/update-migrations.mjs';
import { installedAt, layCandidate, moveBack, targetAt, wayBack } from './activate-lay.mjs';
import { quote } from '../lib/command-result.mjs';
import { moveTickMinute, placesOf } from './dispatch-cron.mjs';
import { isHealthHold, PAUSED } from './dispatch-pause.mjs';
import { hubFiles, hubLaid, hubRecord, hubStep, hubUnits, relaunchHub, restoreHubUnits, retireLegacy, watchdogFiles } from './machine.mjs';
import { LAUNCHER_SINCE } from './schedule-command.mjs';
import { followed } from './schedule-move.mjs';
import { digestOf, pullBack, REFRESH_UNKILLED, TICK_READER } from './update-migrate.mjs';
import { checkMarks, keepLocally, LOCAL_SETTINGS, localFiles, markLine, MIGRATE, runCommand, settingsStep, smokeStep } from './update-trial.mjs';
import { readUpgrade } from './upgrade-record.mjs';

const USAGE = 'node train/activate.mjs --tick [--deployment <name>] | --check [--tag v<version>]   (--check activates, as a tick does: it is no dry run)';
const CANDIDATE = 'candidate';
const HEALTH = 'train/update-health.mjs';
const REFRESH = 'lib/plugin-refresh.mjs';
/** Three checks, a real failure's second run 60 s later, the dispatcher's dry run the longest. */
const HEALTH_LIMIT_MS = 30 * 60_000;
export const HEALTH_FILE = 'health.json';
/** #1101: every deployment's cron line starts in the same second, and one that activates nothing holds the machine's lock for seconds. */
export const TICK_WAIT_MS = 5 * 60_000;
const STAGE = 'rational-trains-activation';
const SHA = /^[0-9a-f]{40}$/;
/** The step a failed activation's record names. */
const STEPS = Object.freeze({ fetch: 'reading origin/main', restore: "the rollback's restore", candidate: 'the candidate checkout', lay: 'laying the release', names: "the candidate's names", runtime: 'the runtime', prepare: 'the staged migration', check: 'the deployment check', smoke: 'the smoke', switch: 'the switch', install: 'the machine step', record: 'the record' });
/** The installed release's own installers, run again after a rollback that reached the install; true: on Claude's HOME (#1484). */
const INSTALLERS = Object.freeze(/** @type {[string, string, boolean][]} */ ([['train/machine.mjs', '--watchdog', false], ['lib/skills.mjs', '--pointers', true], ['lib/session-hook-install.mjs', '--install', true]]));

/**
 * @typedef {import('./update-trial.mjs').Run} Run
 * @typedef {keyof typeof STEPS} Step
 * @typedef {{ version: string | null, sha: string | null }} Release
 * @typedef {{ version: string | null, sha: string, at: string, caller: string }} Good
 * @typedef {Release & { step: Step, why: string, at: string }} Failure
 * @typedef {Failure & { from: Release, migrated: string | null, commands: string[] }} Unfinished  a failure whose way back failed too: from, the release that way led to; migrated, the ledger's once its files were put back; commands, the way back by hand
 * @typedef {Partial<Good> & { rolledBack?: string, failed?: Failure, unfinished?: Unfinished }} Record  rolledBack: the release a tag's rollback left, held until a later one (#953)
 * @typedef {'tick' | 'update' | 'install' | 'check'} Caller
 * @typedef {{ verdict: string, line: string, paused?: string | null }} Health
 * @typedef {{ code: 0 | 1 | 3, state: 'activated' | 'current' | 'none' | 'failed' | 'busy', caller: Caller, version?: string | null, sha?: string | null, from?: Release, step?: Step, why?: string, health?: Health | null, did: string[], left: string[], lines: string[] }} Activation
 * @typedef {Omit<Activation, 'caller' | 'lines' | 'did' | 'left'> & { did?: string[], left?: string[] }} Outcome
 * @typedef {{ file: string, bytes: Buffer | null, mode: number, claude?: boolean }} Saved  claude: a Claude folder's settings.json
 * @typedef {{ live: string, staged: string, was: string | null }} Staged  was: the live file's digest as the staging read it
 * @typedef {{ from: string, to: string }} Range
 * @typedef {{ caller: Caller, run: Run, home: string, deployment: string | null, now: () => Date, wt: string, pauses: string, lines: string[], end: (r: Outcome) => Activation, tag?: string, keepNames?: boolean }} Given  pauses: the dispatcher's state folder; tag: the release tag activated in place of origin/main; keepNames: the pending names are the caller's to clear (#1041)
 * @typedef {Given & { git: (dir: string, args: string[]) => import('./update-trial.mjs').Ran, env: NodeJS.ProcessEnv, claude: NodeJS.ProcessEnv, here: string, head: string,
 *   installed: Release, pinned: boolean, pin: import('../lib/pin.mjs').Pin | null, laid: boolean, open: Unfinished | null, stands: string, state: string, record: string, cand: string, ledger: string, target: Release, step: Step, saved: Saved[],
 *   switched: boolean, installing: boolean, stage: string, did: string[], left: string[], down: boolean, tickMoved?: boolean, scheduleBack?: boolean, restored: string[], hub: import('./machine.mjs').HubUnits }} Pass one activation's state as it goes
 *   pinned: the installed commit names its release by a pin; pin: the target commit's; laid: the commit the worktree stands at does
 *   open: the unfinished activation the worktree is left in; `head` and `installed` are then the release it began from, so this one is that one over again
 *   stands: the worktree's own commit, `head` but for an unfinished activation's
 *   down: a rollback, the target below the installed release; restored: the files its restore wrote, put back on a failure;
 *   hub: the Factory Center hub's units before the install, put back with its files (#2011)
 *   env: on the ticks' HOME; claude: the Claude installers' env, on the env's own HOME where RT_TICKS_HOME sets the ticks' apart (#1484)
 */

export { activationFile };

/** The last record, null where none was written; its `sha` is the release this deployment activated last. @param {string} home @param {string | null} deployment @returns {Record | null} */
export const readActivation = (home, deployment) => readJson(activationFile(home, deployment));

/** @param {Record | null} r @returns {Good | null} */
const goodOf = (r) => (typeof r?.sha === 'string' && SHA.test(r.sha) ? { version: r.version ?? null, sha: r.sha, at: r.at ?? '', caller: r.caller ?? '' } : null);

/** @typedef {{ head: string, version: string | null, migrated: string | null, before: () => Release }} Here  before: the release the worktree stood at before `head` */

/** The activation left unfinished with the worktree at its commit, or half way back at the one it began from; null once a machine step passed there, a person's too. @param {Record | null} was @param {Here} here @returns {Unfinished | null} */
function openAt(was, here) {
  const mark = was?.unfinished ?? unmarked(was, here);
  if (!mark || !SHA.test(mark.from?.sha ?? '') || ![mark.sha, mark.from.sha].includes(here.head)) return null;
  return here.migrated === here.version && mark.migrated !== here.version ? null : mark;
}

/** The mark of a record from before it, which names the failure alone. @param {Record | null} was @param {Here} here @returns {Unfinished | null} */
function unmarked(was, { head, before }) {
  if (was?.failed?.sha !== head) return null;
  const { version, sha } = goodOf(was) ?? before();
  return sha === head ? null : { ...was.failed, from: { version, sha }, migrated: version, commands: [] };
}

/** The activation this deployment's worktree is left in, by its record, a release's from before the mark included; null for none. @param {{ home: string, deployment: string | null, wt: string, run?: Run }} o @returns {Unfinished | null} */
export function unfinishedAt({ home, deployment, wt, run = runCommand }) {
  const git = (/** @type {string[]} */ args) => run('git', ['-C', wt, ...args]);
  const before = () => {
    const sha = git(['rev-parse', '-q', '--verify', 'HEAD@{1}']).stdout.trim();
    return { version: installedAt(git, sha).version, sha };
  };
  const migrated = readLedger(ledgerFile(home, deployment)).migrated ?? null;
  return openAt(readActivation(home, deployment), { head: git(['rev-parse', 'HEAD']).stdout.trim(), version: installedAt(git).version, migrated, before });
}

/** @param {string} text */
const firstLine = (text) => String(text ?? '').trim().split('\n')[0];
/** @param {unknown} error */
const messageOf = (error) => firstLine(error instanceof Error ? error.message : String(error));
/** @param {Release} r */
const shown = (r) => `${r.version ?? 'no version'} (${r.sha?.slice(0, 8) ?? 'no commit'})`;
/** @param {{ stdout: string }} r @returns {any} */
const lastJson = (r) => {
  try {
    return JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '');
  } catch {
    return null;
  }
};
/** @param {{ status: number | null, stdout: string, stderr: string }} r */
const said = (r) => `exit ${r.status}: ${firstLine(r.stderr || r.stdout)}`;

/** Renamed into place, so no reader sees half a file; through a link, as the hook's installer writes. @param {string} file @param {Buffer | string} bytes @param {number} mode */
function put(file, bytes, mode) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}`;
  try {
    fs.writeFileSync(tmp, bytes, { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** @param {string} file */
const modeOf = (file) => {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  return st ? st.mode & 0o777 : 0o600;
};

/** #2285: a file already holding these bytes and this mode, which a write would only give a new time. @param {string} file @param {Buffer} bytes @param {number} mode */
const holds = (file, bytes, mode) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true && modeOf(file) === mode && fs.readFileSync(file).equals(bytes);

/** Each regular file as it is, or its absence; a folder there is no file of this snapshot's. @param {string[]} files @returns {Saved[]} */
const snapshot = (files) =>
  [...new Set(files)].flatMap((file) => {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    return st && !st.isFile() ? [] : [{ file, bytes: st ? fs.readFileSync(file) : null, mode: modeOf(file) }];
  });

/** A settings.json's keys and hooks but the session hook's own entry; null for a file that is no JSON object. @param {Buffer | null} bytes */
const besideHook = (bytes) => {
  try {
    const json = bytes == null ? {} : JSON.parse(String(bytes));
    return json && typeof json === 'object' && !Array.isArray(json) ? JSON.stringify(withEntry(json, null)) : null;
  } catch {
    return null;
  }
};

/** A Claude folder's settings.json goes back only while the hook's entry is all that changed in it; a read that fails is the loop's to say. @param {Saved} s */
function puttable({ file, bytes, claude }) {
  if (!claude) return true;
  try {
    const was = besideHook(bytes);
    return was != null && was === besideHook(fs.existsSync(file) ? fs.readFileSync(file) : null);
  } catch {
    return true;
  }
}

/** @param {Saved[]} saved @returns {{ put: string[], failed: string[] }} */
function restore(saved) {
  const kept = saved.filter((s) => !puttable(s));
  /** @type {{ put: string[], failed: string[] }} */
  const r = { put: [], failed: kept.map((s) => `NOT put back: ${s.file} (changed beside the session hook's entry while the activation ran, so it is kept as it is)`) };
  for (const { file, bytes, mode } of saved.filter((s) => !kept.includes(s))) {
    try {
      const now = fs.statSync(file, { throwIfNoEntry: false });
      if (now && !now.isFile()) continue;
      if (bytes == null ? !now : holds(file, bytes, mode)) continue;
      if (bytes == null) fs.rmSync(file);
      else put(file, bytes, mode);
      r.put.push(file);
    } catch (error) {
      r.failed.push(`NOT put back: ${file} (${messageOf(error)})`);
    }
  }
  return r;
}

/**
 * #1101: a tick waits for the machine's lock, `waitMs` or TICK_WAIT_MS; every other caller takes it at once. Refused, the
 * words name its holder by its note (#1163). @param {string} home @param {Caller} caller @param {number} [waitMs] @returns {{ fd: number, why?: undefined } | { fd: null, why: string }}
 */
function holdMachine(home, caller, waitMs = caller === 'tick' ? TICK_WAIT_MS : 0) {
  const lock = activationLock(home);
  const fd = waitMs <= 0 ? holdLock(lock) : holdWithin(lock, waitMs);
  if (fd != null) return { fd };
  return { fd: null, why: `an activation runs: it holds ${lock}${waitMs > 0 ? `, still after ${Math.round(waitMs / 1000)} s of waiting` : ''}; ${heldBy(activationHolder(home))}` };
}

/**
 * One activation of this deployment's dispatcher worktree, under the tick's lock (the tick's own with `inTick`, else taken here,
 * without waiting) and the machine's activation lock, which a tick waits `waitMs` for; a train in dispatch-lock.json activates
 * nothing (D1 of #961). The release's health check runs once the machine's lock is let go, under the tick's (#1163).
 * @param {{ caller: Caller, inTick?: boolean, run?: Run, env?: NodeJS.ProcessEnv, home?: string, deployment?: string | null, now?: () => Date, tag?: string, keepNames?: boolean, waitMs?: number }} o
 * @returns {Activation}
 */
export function activate({ caller, inTick = false, run = runCommand, env = process.env, home = env.RT_TICKS_HOME || env.HOME || os.homedir(), deployment = deploymentOf(env), now = () => new Date(), tag, keepNames = false, waitMs }) {
  /** @type {string[]} */
  const lines = [];
  /** @param {Outcome} r @returns {Activation} */
  const end = (r) => {
    if (r.state === 'busy' || r.state === 'none') lines.push(`activation: nothing activated, ${r.why}`);
    return { did: [], left: [], ...r, caller, lines };
  };
  const places = placesOf({ env, home, deployment, checkout: () => env.DISPATCH_CHECKOUT || primaryCheckout(productRoot(env)) || productRoot(env) });
  const wt = places.worktree;
  if (!fs.existsSync(wt)) return end({ code: 0, state: 'none', why: `no dispatcher worktree here (${wt})` });
  fs.mkdirSync(places.stateDir, { recursive: true });
  const tick = tickLock(places.stateDir);
  fs.mkdirSync(path.dirname(activationLock(home)), { recursive: true });
  /** @type {number | null} */
  let own = null;
  try {
    own = holdLock(tick);
    if (own == null && !inTick) return end({ code: 3, state: 'busy', why: `a dispatcher's tick runs: it holds ${tick}` });
    // #1101: before the machine's lock, so a deployment whose train runs never holds it from the others.
    const train = trainLock(places.stateDir);
    if (fs.existsSync(train)) return end({ code: 3, state: 'busy', why: `train #${readJson(train)?.train ?? '?'} runs (${train}): a train keeps the versions it started on, and the tick runs the installed release until it ends` });
    const machine = holdMachine(home, caller, waitMs);
    if (machine.fd == null) return end({ code: 3, state: 'busy', why: machine.why });
    /** @type {{ x: Pass, r: Activation }} */
    let held;
    try {
      markActivation(machine.fd, { caller: `the activation (${caller})`, deployment, now: now() });
      held = activateHeld({ caller, run, home, deployment, now, wt, pauses: places.stateDir, lines, end, keepNames, ...(tag ? { tag } : {}) }, env);
    } finally {
      letGo(machine.fd);
    }
    return withHealth(held);
  } finally {
    if (own != null) fs.closeSync(own);
  }
}

/**
 * Everything under the machine's lock: the candidate's checks before the switch, and a rollback of every local file, the
 * ledger and the installed release's units, pointers and hook on any failure; the journal's additive changes stay (D2 of
 * #961). Once activated, its candidate gone, each account's plugin to its pin.
 * @param {Given} given @param {NodeJS.ProcessEnv} env @returns {{ x: Pass, r: Activation }}
 */
function activateHeld(given, env) {
  const x = passOf(given, env);
  const r = activateOnce(x);
  if (r.state === 'activated') {
    refreshPlugin(x);
    moveHub(x);
  }
  if (r.state === 'activated' || r.state === 'current') x.lines.push(...moveSchedule(x, {}, r));
  return { x, r };
}

/**
 * The activated release's own health check (#948), whose verdict never rolls it back; a current release whose unknown check
 * left the health hold on is checked again (#1046 L4). @param {{ x: Pass, r: Activation }} held @returns {Activation}
 */
function withHealth({ x, r }) {
  if (r.state !== 'activated' && (r.state !== 'current' || !heldUnknown(x.pauses, x.head))) return r;
  const health = checkHealth({ wt: x.wt, run: x.run, env: x.env });
  if (!health) return r;
  x.lines.push(...health.lines);
  return { ...r, health: { verdict: health.verdict, line: health.line, paused: health.paused } };
}

/** @param {Pass} x @returns {Activation} */
function activateOnce(x) {
  try {
    const target = readTarget(x);
    endWayBack(x);
    const same = target === x.head && !x.open;
    layInstalled(x);
    if (same) return current(x);
    const held = holdOf(x);
    if (held && x.open) throw new Error(held);
    // #1045 L15: --install keeps the release the hold leaves installed; a target below it stays a person's rollback.
    if (held && x.caller === 'install' && !x.down) {
      x.lines.push(`activation: current, ${held}`);
      return x.end({ code: 0, state: 'current', version: x.installed.version, sha: x.installed.sha });
    }
    if (held) return x.end({ code: 0, state: 'none', why: held, version: x.installed.version, sha: x.installed.sha });
    const range = rangeOf(x);
    cut(x);
    if (x.down) restoreDown(x);
    const candidate = prepare(x, range);
    validate(x, candidate.view);
    install(x, range, candidate.there, candidate.files);
    x.lines.push(...x.left.map((l) => `left for a person: ${l}`), `activation: ${shown(x.target)} activated, from ${shown(x.installed)}`);
    return x.end({ code: 0, state: 'activated', version: x.target.version, sha: x.target.sha, from: x.installed, did: x.did, left: x.left });
  } catch (error) {
    return failed(x, messageOf(error));
  } finally {
    dropCandidate(x);
  }
}

/** @param {Given} given @param {NodeJS.ProcessEnv} env @returns {Pass} */
function passOf(given, env) {
  const { run, home, deployment, wt } = given;
  const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => run('git', ['-C', dir, ...args]);
  const here = systemFolderOf(wt);
  const head = git(wt, ['rev-parse', 'HEAD']).stdout.trim();
  const state = stateDir(home, deployment);
  const ticks = { ...env, HOME: home, RT_DEPLOYMENT: deployment ?? '' };
  const inWorktree = (/** @type {string[]} */ args) => git(wt, args);
  const { version, pinned } = installedAt(inWorktree);
  const open = unfinishedAt(given);
  return {
    ...given,
    git,
    env: ticks,
    claude: env.RT_TICKS_HOME && env.HOME && env.HOME !== home ? { ...ticks, HOME: env.HOME, RT_TICKS_HOME: home } : ticks,
    here,
    head: open?.from.sha ?? head,
    installed: open?.from ?? { version, sha: SHA.test(head) ? head : null },
    pinned: open ? installedAt(inWorktree, String(open.from.sha)).pinned : pinned,
    pin: null,
    laid: pinned,
    open,
    stands: head,
    state,
    record: activationFile(home, deployment),
    cand: path.join(state, CANDIDATE),
    ledger: ledgerFile(home, deployment),
    target: { version: null, sha: null },
    step: 'fetch',
    saved: [],
    switched: false,
    installing: false,
    stage: '',
    did: [],
    left: [],
    down: false,
    restored: [],
    hub: {},
  };
}

/**
 * origin/main's commit, or x.tag's as origin has it (a local tag that differs fails the fetch), its release kept in x.target,
 * from a worktree the tick would run: detached and clean. @param {Pass} x
 */
function readTarget(x) {
  const { git, wt, tag } = x;
  if (git(wt, ['symbolic-ref', '-q', 'HEAD']).status === 0) throw new Error(`${wt} is on a branch; the dispatcher's worktree must be detached`);
  const status = git(wt, ['status', '--porcelain']);
  if (status.status !== 0 || status.stdout.trim()) throw new Error(`${wt} has local changes, or its status could not be read (git -C ${wt} status): a person looks at them, nobody discards them`);
  const [ref, name] = tag ? [`refs/tags/${tag}:refs/tags/${tag}`, `refs/tags/${tag}`] : ['main', 'origin/main'];
  const fetched = git(wt, ['fetch', '-q', 'origin', ref]);
  if (fetched.status !== 0) throw new Error(`git fetch failed (${firstLine(fetched.stderr)})`);
  const sha = git(wt, ['rev-parse', '--verify', '-q', `${name}^{commit}`]).stdout.trim();
  const at = SHA.test(sha) ? targetAt(inWt(x), sha) : null;
  if (!at) throw new Error(`${tag ?? name} (${sha.slice(0, 12) || 'unreadable'}) holds no system: no ${PIN_FILE}, and no VERSION in ${SYSTEM_DIR}/ nor at its root`);
  x.target = { version: at.version, sha };
  x.pin = at.pin;
  x.down = x.installed.version != null && compareVersions(at.version, x.installed.version) < 0;
  return sha;
}

/** @param {Pass} x */
const inWt = (x) => (/** @type {string[]} */ args) => x.git(x.wt, args);

/** @param {Pass} x @returns {import('./activate-lay.mjs').Laying} */
const laying = (x) => ({ home: x.home, env: x.env, log: (line) => x.lines.push(`the release: ${line}`) });

/** The worktree's folder as its pin has it, laid again where it is not. Where another commit waits a failure is a line alone, since that one may mend it. @param {Pass} x */
function layInstalled(x) {
  if (!x.laid) return;
  try {
    layWorktree(x.wt, laying(x));
  } catch (error) {
    if (x.open || x.target.sha !== x.head) return void x.lines.push(`the installed release: ${messageOf(error)}`);
    x.step = 'lay';
    throw error;
  }
}

/** #953: why this activation leaves the installed release: a tick never rolls back, and a tag rolled back to holds. @param {Pass} x @returns {string | null} */
function holdOf(x) {
  // The worktree stands there already: what is left is to end it, whoever began it.
  if (x.open && x.stands === x.target.sha) return null;
  if (x.down && (x.caller === 'tick' || x.caller === 'install')) return `${x.tag ?? 'origin/main'}'s ${shown(x.target)} is below the installed ${shown(x.installed)}: a rollback is a person's, ${x.here ? `node ${x.here}/train/update.mjs --machine` : `node train/update.mjs --to v${x.target.version}`} (#953)`;
  const past = readActivation(x.home, x.deployment)?.rolledBack;
  if (x.tag || typeof past !== 'string' || compareVersions(String(x.target.version), past) > 0) return null;
  return `${shown(x.installed)} is held, rolled back from v${past}, until a release later than v${past} (#953)`;
}

const TICK_SINCE = '0.8.7';

/** @param {Pass} x @param {boolean} back */
const moveTick = (x, back) => moveTickMinute({ home: x.home, deployment: x.deployment, crontab: x.env.DISPATCH_CRONTAB || 'crontab', back });

/** #2260: the tick moved back to 4-59/20, which the older copy's check reads as its own. @param {Pass} x */
function tickBack(x) {
  const moved = moveTick(x, true);
  x.tickMoved = true;
  if (typeof moved === 'string') x.did.push(`the rollback's tick: ${moved}`);
  else x.left.push(`the rollback's tick: ${moved.left}`);
}

/**
 * The schedule's command by what the worktree holds now, or, `back`, the script an older release's check and installers read. A
 * failure is left and undoes nothing: the next activation, a current one too, tries again.
 * @param {Pass} x @param {{ back?: boolean, ownTick?: boolean }} [o] @param {{ did: string[], left: string[] }} [r] @returns {string[]} its line, none where nothing moved
 */
function moveSchedule(x, o, r = x) {
  const moved = followed({ home: x.home, deployment: x.deployment, worktree: x.wt, env: x.env, ...o });
  if (!moved) return [];
  (moved.left ? r.left : r.did).push(`the schedule: ${moved.line}`);
  return [`the schedule: ${moved.line}`];
}

/** #2260: a failed activation's tick where the installed release keeps it: a rollback's move undone, an update's 0.8.7 step reversed. @param {Pass} x @returns {string[]} */
export function tickUndo(x) {
  const crossed = tickCrossed(x);
  if (!x.tickMoved && !crossed) return [];
  const pull = crossed ? pullBack({ home: x.home, deployment: x.deployment, env: x.env }) : [];
  return [tickPutBack(x), ...pull];
}

/** #2260: an update from below 0.8.7 to it or later, whose tick step the activation took. @param {Pass} x */
export const tickCrossed = (x) => !x.down && x.installing && compareVersions(String(x.installed.version), TICK_SINCE) < 0 && compareVersions(String(x.target.version), TICK_SINCE) >= 0;

/** @param {Pass} x */
export function tickPutBack(x) {
  try {
    const moved = moveTick(x, !x.down);
    return `the tick: ${typeof moved === 'string' ? moved : moved.left}`;
  } catch (error) {
    return `the tick is NOT put back (${messageOf(error)}): ${x.wt}/train/dispatch.sh --install`;
  }
}

/**
 * #953 G11: the settings records of every entry newer than the target put back, before any older code writes the ledger
 * (#952's bridge); what it writes, and the ledger, are put back as they were if the activation fails. @param {Pass} x
 */
function restoreDown(x) {
  x.step = 'restore';
  const above = String(x.target.version);
  const envFile = path.join(primaryCheckout(x.wt) ?? x.wt, ENV_FILE);
  const bridges = rollbackBridges(String(x.installed.version), above);
  const values = valueBridges(String(x.installed.version), above);
  const refused = bridgeRefusal(x.env, values, above);
  if (refused) throw new Error(refused);
  const machine = values.length ? [envFile, ...localFiles(x.env, x.deployment).map((l) => l.file)] : [];
  x.restored = [x.ledger, ...(bridges.length || values.length ? [envFile] : []), ...machine.slice(1), ...readLedger(x.ledger).history.filter((r) => compareVersions(r.entry, above) > 0).map((r) => r.file)];
  saveOnce(x, snapshot(x.restored));
  const r = restoreOwned({ ledger: x.ledger, update: null, above });
  if (!r.ok) throw new Error(String(r.why));
  if (compareVersions(above, TICK_SINCE) < 0) {
    tickBack(x);
    x.did.push(...pullBack({ home: x.home, deployment: x.deployment, env: x.env }));
  }
  if (compareVersions(above, LAUNCHER_SINCE) < 0) {
    x.scheduleBack = true;
    moveSchedule(x, { back: true, ownTick: false });
  }
  x.lines.push(...r.lines.map((l) => `the rollback's restore: ${l}`));
  x.did.push(`the settings newer than ${above}: ${r.restored.length} record(s) restored${r.left.length ? `, ${r.left.length} left` : ''}`);
  x.left.push(...r.left.map((l) => `${l}: put it back by hand, its record is in ${x.ledger}`));
  // #1415 G1, #2158: after the restore, so a line it puts back is never written twice; the installed release's product file names them.
  const conf = readIfThere(path.join(x.wt, PRODUCT_FILE)) ?? '';
  for (const b of bridges) {
    const kept = keepLocally({ values: namesOut(conf, PRODUCT_FILE, b.names).values, read: envFile, write: envFile, deployment: x.deployment, env: x.env });
    if (kept) x.did.push(`the rollback's bridge (${b.version}): ${kept}`);
  }
  // #2168: last, over the files as the restore and the bridges above left them, before the older loader reads any.
  for (const file of machine) {
    const next = bridgedDown(readIfThere(file) ?? '', file, values);
    if (!next) continue;
    put(file, next.text, modeOf(file));
    x.did.push(...next.changed.map((c) => `the rollback's bridge (${values[0].version}): ${file}: ${c}`));
  }
}

/** Only the installed release whose machine step passed, never the fetched one. @param {Pass} x @param {string} at @returns {Good | null} */
function baseline(x, at) {
  const { version, sha } = x.installed;
  return sha && version && readLedger(x.ledger).migrated === version ? { version, sha, at, caller: x.caller } : null;
}

/** @param {Pass} x */
function current(x) {
  const was = readActivation(x.home, x.deployment);
  const good = goodOf(was);
  // #2210: a failure the head already runs past stands no more; the rollback's hold stays.
  const ended = was?.failed ? { ...good, ...(typeof was.rolledBack === 'string' ? { rolledBack: was.rolledBack } : {}) } : null;
  const adopted = good?.sha === x.head ? ended : baseline(x, x.now().toISOString());
  if (adopted) put(x.record, `${JSON.stringify(adopted)}\n`, 0o644);
  x.lines.push(`activation: current, ${shown(x.target)}${adopted ? `; recorded in ${x.record}` : ''}`);
  return x.end({ code: 0, state: 'current', version: x.target.version, sha: x.target.sha });
}

/** From a range an update left open, else the last migrated release, else the installed one; never short of the target. @param {Pass} x @returns {Range} */
function rangeOf(x) {
  const l = readLedger(x.ledger);
  const from = l.update?.from ?? l.migrated ?? x.installed.version;
  if (!from) throw new Error(`the installed release's version is not known: ${path.join(x.wt, x.here, 'VERSION')} reads none, and ${x.ledger} names none`);
  const to = String(x.target.version);
  return { from, to: compareVersions(to, from) < 0 && !x.down ? from : to };
}

/** The target commit beside the installed one, with the release it pins; nothing live has changed yet, a rollback's settings neither. @param {Pass} x */
function cut(x) {
  x.step = 'candidate';
  dropCandidate(x);
  const added = x.git(x.wt, ['worktree', 'add', '-q', '-f', '--detach', x.cand, String(x.target.sha)]);
  if (added.status !== 0) throw new Error(`git worktree add failed (${firstLine(added.stderr)})`);
  if (!x.pin) return;
  x.step = 'lay';
  layCandidate(x.cand, x.pin, laying(x));
}

/** @param {Pass} x @param {Range} range */
function prepare(x, range) {
  const { git, run, cand } = x;
  const there = systemFolderOf(cand);
  const sys = path.join(cand, there);
  const env = { ...x.env, RT_PRODUCT_ROOT: cand };
  x.step = 'names';
  pendNames(x, sys, env);
  x.step = 'runtime';
  const runtime = runtimeVerdict({ tree: sys, run });
  x.lines.push(runtime.line);
  if (!runtime.ok) throw new Error(`${runtime.reason}: ${runtime.fix}`);
  x.step = 'prepare';
  const tool = path.join(sys, MIGRATE);
  if (!fs.existsSync(tool)) throw new Error(`the candidate has no ${path.join(there, MIGRATE)}`);
  x.stage = path.join(git(cand, ['rev-parse', '--absolute-git-dir']).stdout.trim(), STAGE);
  const p = run(process.execPath, [tool, '--prepare', '--stage', x.stage, ...rangeArgs(range, String(x.target.version))], { cwd: cand, env });
  const out = lastJson(p);
  if (p.status !== 0 || out?.ok !== true || !Array.isArray(out.files)) throw new Error(out?.why ?? said(p));
  /** @type {Staged[]} */
  const files = out.files;
  if (!files.every((f) => f.was === null || typeof f.was === 'string')) throw new Error(`the candidate's ${MIGRATE} --prepare names no state its staging read`);
  x.lines.push(...(out.steps ?? []).map((/** @type {string} */ s) => `the staged migration: ${s}`));
  return { there, files, view: { ...env, [LOCAL_SETTINGS]: out.localDir } };
}

/** The first snapshot of a file is the one a rollback restores. @param {Pass} x @param {Saved[]} saved */
function saveOnce(x, saved) {
  const mine = new Set(x.saved.map((s) => s.file));
  x.saved.push(...saved.filter((s) => !mine.has(s.file)));
}

/** The candidate's names, so the installed loader takes a key it adds (as update.mjs records them, #560). @param {Pass} x @param {string} sys @param {NodeJS.ProcessEnv} env */
function pendNames(x, sys, env) {
  const file = path.join(x.state, PENDING_NAMES);
  const n = x.run(process.execPath, [path.join(sys, 'lib/settings.mjs'), '--names'], { cwd: x.cand, env });
  const out = lastJson(n);
  if (n.status !== 0 || !Array.isArray(out?.names) || !Array.isArray(out?.was)) throw new Error(`lib/settings.mjs --names printed no names (${said(n)})`);
  // #961 L5: an open update's newer names stay, unsnapshotted so no rollback touches them; clearPendingNames keeps them.
  const open = readJson(file)?.version;
  if (typeof open === 'string' && isNewer(open, String(x.target.version))) return;
  x.saved.push(...snapshot([file]));
  writePendingNames(x.home, x.deployment, { version: String(x.target.version), names: out.names, was: out.was });
}

/** The machine's one session hook copy, each file it holds or its installer lays, and each Claude folder's settings.json. @param {Pass} x @returns {Saved[]} */
function hookFiles(x) {
  const home = String(x.claude.HOME);
  const dir = copyDir(home);
  const held = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))) : [];
  let folders = [path.join(home, '.claude')];
  try {
    folders = configFolders(x.claude);
  } catch {
    // A loader that refuses a line reads no account list: ~/.claude alone.
  }
  return [...snapshot([...held, ...COPIED.map((f) => path.join(dir, f))]), ...snapshot(folders.map((f) => path.join(f, 'settings.json'))).map((s) => ({ ...s, claude: true }))];
}

/** The candidate's check against the installed one's, a newly red item alone blocking, then its smoke, both on the staged view. @param {Pass} x @param {NodeJS.ProcessEnv} view */
function validate(x, view) {
  x.step = 'check';
  const checked = settingsStep(checkMarks(x.wt, x.run, x.env), checkMarks(x.cand, x.run, view), { down: x.down, root: x.cand, env: x.env, deployment: x.deployment });
  x.lines.push(...checked.lines);
  if (!checked.ok) throw new Error(checked.blocking.map(markLine).join('; ') || checked.lines[0]);
  x.step = 'smoke';
  const smoke = smokeStep(x.cand, x.run, view);
  x.lines.push(...smoke.lines);
  if (!smoke.ok) throw new Error(smoke.lines[0]);
}

/**
 * The switch, the staged files made live with their ledger, then the release's own machine step, which takes the lock this run
 * holds as its own; the record last. A file changed since the staging read it stops it first: its staged copy would undo the
 * change. What a rollback restores is read here, the staged files as the staging read them, before anything is installed.
 * @param {Pass} x @param {Range} range @param {string} there @param {Staged[]} files
 */
function install(x, range, there, files) {
  const sha = String(x.target.sha);
  x.step = 'switch';
  const live = snapshot(files.map((f) => f.live));
  const moved = files.filter((f) => digestOf(live.find((s) => s.file === f.live)?.bytes) !== f.was).map((f) => f.live);
  if (moved.length) throw new Error(`changed while the activation ran, so its staged copy is stale: ${moved.join(', ')}; run it again`);
  saveOnce(x, [...live, ...snapshot([x.ledger, ...watchdogFiles({ home: x.home, deployment: x.deployment }), ...hubFiles({ home: x.home })]), ...hookFiles(x)]);
  x.hub = hubUnits({ home: x.home, run: x.run });
  x.switched = true;
  moveLaid(x.wt, sha, inWt(x), laying(x));
  x.step = 'install';
  x.installing = true;
  for (const f of files) {
    const bytes = fs.readFileSync(f.staged);
    if (!holds(f.live, bytes, modeOf(f.live))) put(f.live, bytes, modeOf(f.live));
  }
  if (x.down) x.lines.push(...pointersBack(x));
  const m = x.run(process.execPath, [path.join(x.wt, there, MIGRATE), '--machine', '--held', ...rangeArgs(range, String(x.target.version))], { cwd: x.wt, env: { ...x.claude, RT_PRODUCT_ROOT: x.wt, [TICK_READER]: '1' } });
  const out = lastJson(m);
  x.did.push(...(out?.did ?? []));
  x.left.push(...(out?.left ?? []));
  x.lines.push(...m.stdout.trim().split('\n').slice(0, -1).filter(Boolean), ...x.did);
  if (m.status !== 0 || out?.ok !== true) throw new Error(out?.why ?? said(m));
  (x.down ? keepRolledBack : keepMigrated)(x.ledger, range.to);
  if (!x.keepNames) clearPendingNames(x.home, x.deployment, x.target.version);
  x.step = 'record';
  const rolledBack = holdTo(x);
  put(x.record, `${JSON.stringify({ version: x.target.version, sha, at: x.now().toISOString(), caller: x.caller, ...(rolledBack ? { rolledBack } : {}) })}\n`, 0o644);
  x.did.push(...retireLegacy({ home: x.home, run: x.run }));
  if (rolledBack) x.did.push(`the hold: ${x.tag} stays activated until a release later than v${rolledBack}; a tick keeps it, an update to v${rolledBack} or later ends it`);
}

/** #953: the release a tag holds below, the newest one left: a second rollback keeps the first one's bar, a tag below it too (#1045 S1). @param {Pass} x @returns {string | null} */
function holdTo(x) {
  if (!x.tag) return null;
  const was = readActivation(x.home, x.deployment)?.rolledBack;
  const bar = [...(typeof was === 'string' ? [was] : []), ...(x.down && x.installed.version ? [x.installed.version] : [])].sort(compareVersions).at(-1);
  return bar && compareVersions(String(x.target.version), bar) < 0 ? bar : null;
}

/** The health check's own hold, by its token, is the dispatcher's pause. @param {string} pauses @param {unknown} token */
export function healthHeld(pauses, token) {
  const p = readJson(path.join(pauses, PAUSED));
  return typeof token === 'string' && isHealthHold(p) && p.token === token;
}

/** @param {string} pauses @param {string} sha */
const heldUnknown = (pauses, sha) => {
  /** @type {{ sha?: string, verdict?: string, token?: string | null } | null} */
  const kept = readJson(path.join(pauses, HEALTH_FILE));
  return kept?.sha === sha && kept.verdict === 'health_unknown' && healthHeld(pauses, kept.token);
};

/**
 * #948: the activated release's own health check, from its worktree, once its record is written; null where it has none.
 * A check that printed no verdict is unknown: it pauses nothing.
 * @param {{ wt: string, run?: Run, env: NodeJS.ProcessEnv }} o @returns {Health & { lines: string[] } | null}
 */
export function checkHealth({ wt, run = runCommand, env }) {
  const tool = path.join(wt, systemFolderOf(wt), HEALTH);
  if (!fs.existsSync(tool)) return null;
  /** @type {import('./update-trial.mjs').Ran} */
  let r;
  try {
    r = run(process.execPath, [tool, '--worktree', wt], { cwd: wt, env: { ...env, RT_PRODUCT_ROOT: wt }, timeout: HEALTH_LIMIT_MS });
  } catch (error) {
    r = { status: null, stdout: '', stderr: messageOf(error) };
  }
  const out = lastJson(r);
  const lines = r.stdout.trim().split('\n').slice(0, -1).filter(Boolean);
  if (typeof out?.verdict !== 'string' || typeof out.line !== 'string') {
    const line = `health: unknown, ${HEALTH} printed no verdict (${said(r)})`;
    return { verdict: 'health_unknown', line, paused: null, lines: [...r.stdout.trim().split('\n').filter(Boolean), line] };
  }
  return { verdict: out.verdict, line: out.line, paused: out.paused ?? null, lines };
}

/**
 * #950: each Claude account's plugin to the activated release's pin, once its record is written: a rollback restores each
 * account's settings.json, never its marketplace and installations, so no rollback has a refresh to undo. Unkilled, as the
 * machine step runs it; a failure is left.
 * @param {Pass} x
 */
function refreshPlugin(x) {
  // #953: a rollback's refresh is this controller's own, since an older release has none or never moves a plugin down.
  const tool = path.join(x.down ? systemRoot() : path.join(x.wt, systemFolderOf(x.wt)), REFRESH);
  const again = `node ${x.down ? path.join(commandRoot(), REFRESH) : tool} --refresh${x.down ? ` --rollback --root ${x.wt}` : ''}`;
  if (!fs.existsSync(tool)) return void (x.down && x.left.push(`the plugin's refresh: not run, ${tool} is not there; from a checkout of v${x.installed.version}: ${again}`));
  const profile = rehearsalProfile(x.deployment, x.claude);
  if (REHEARSAL.test(x.deployment ?? '') && !profile) return void x.lines.push(`the plugin's refresh: not run, ${x.deployment} is a rehearsal deployment and this activation runs outside its isolated profile, so no account of this machine follows its pin (#1033)`);
  // #1041: the controller's own tool loads only under the root that holds it, never the dispatcher's worktree.
  const r = x.run(process.execPath, [tool, '--refresh', ...(x.down ? ['--rollback'] : []), '--root', x.wt, ...(profile ? ['--config-dir', profile] : [])], { cwd: x.wt, env: { ...x.claude, RT_PRODUCT_ROOT: x.down ? productRoot() : x.wt }, ...REFRESH_UNKILLED });
  const line = firstLine(r.stdout.trim().split('\n').at(-1) || r.stderr) || `exit ${r.status}`;
  x.lines.push(line);
  if (r.status === 0) x.did.push(line);
  else x.left.push(`${line}: ${again}, once it is fixed`);
}

/**
 * #2676: the machine's hub to the newest release a deployment here runs, once this one's is on record: its failure puts the hub back
 * and undoes no activation. A live rt upgrade moves it itself, after its last deployment.
 * @param {Pass} x
 */
function moveHub(x) {
  try {
    if (!hubLaid({ home: x.home, run: x.run })) return;
    if (readUpgrade(x.home)?.live) return void x.lines.push('the hub: left to the rt upgrade that runs, which moves it at its end');
    const r = hubStep({ home: x.home, env: { ...x.env, DISPATCH_WORKTREE: x.wt }, deployment: x.deployment, run: x.run });
    x.lines.push(...r.lines.map((l) => `the hub: ${l}`));
    if (!r.ok || (r.left && !r.kept)) x.left.push(`the hub: ${r.lines.at(-1)}`);
  } catch (error) {
    x.left.push(`the hub: not moved (${messageOf(error)})`);
  }
}

/** @param {Pass} x */
function dropCandidate(x) {
  if (fs.existsSync(x.cand)) x.git(x.wt, ['worktree', 'remove', '--force', x.cand]);
  for (const dir of [x.cand, x.stage].filter(Boolean)) fs.rmSync(dir, { recursive: true, force: true });
}

/** #2865: before the older release's own pointers are laid. A failure stops no way back. @param {Pass} x @returns {string[]} */
function pointersBack(x) {
  try {
    return takeBack({ env: x.claude, run: /** @type {any} */ (x.run) }) ?? [];
  } catch (error) {
    return [`NOT taken back: the skill pointers (${messageOf(error)})`];
  }
}

/** @param {Pass} x */
const reinstall = (x) =>
  INSTALLERS.flatMap(([script, flag, claude]) => {
    const file = path.join(x.wt, x.here, script);
    if (!fs.existsSync(file)) return [];
    const r = x.run(process.execPath, [file, flag, '--held'], { cwd: x.wt, env: { ...(claude ? x.claude : x.env), RT_PRODUCT_ROOT: x.wt } });
    const last = firstLine(String(r.stdout || r.stderr).trim().split('\n').at(-1) ?? '');
    return [`${r.status === 0 ? 'laid again' : 'NOT laid again'} by ${path.join(x.here, script)} ${flag}: ${last || `exit ${r.status}`}`];
  });

/** Those installers for a person, where the worktree is not back: its own are another release's, and would write over the restored files. @param {Pass} x */
const installersByHand = (x) => `cd ${quote(x.wt)} && ${INSTALLERS.map(([script, flag]) => `node ${path.join(x.here, script)} ${flag}`).join(' && ')}`;

/** A way back that reached its commit and no further, or whose first command a person ran, is tried again: once it ends, nothing is unfinished. @param {Pass} x */
function endWayBack(x) {
  if (!x.open || x.stands !== x.head || x.open.sha === x.head) return;
  const { back, line } = moveBack({ ...backOf(x), ...laying(x) });
  x.lines.push(String(line));
  if (!back) return;
  x.lines.push(...reinstall(x));
  x.open = null;
  put(x.record, `${JSON.stringify({ ...readActivation(x.home, x.deployment), unfinished: undefined })}\n`, 0o644);
}

/** Where a failure takes the worktree. @param {Pass} x */
const backOf = (x) => ({ wt: x.wt, head: x.head, pinned: x.pinned, laid: x.laid || x.pin !== null, git: inWt(x) });

/** @param {Pass} x @returns {{ back: boolean, lines: string[] }} back: the installed release is the worktree's again */
function rollback(x) {
  const { back, line } = x.switched ? moveBack({ ...backOf(x), ...laying(x) }) : { back: !x.open, line: null };
  const lines = line ? [line] : [];
  // Before the install the pending names and a rollback's restored settings are all this run wrote: any other change is someone else's.
  const pending = path.join(x.state, PENDING_NAMES);
  const was = x.installing ? hubRecord(x.home) : null;
  const r = restore(x.installing ? x.saved : x.saved.filter((s) => s.file === pending || x.restored.includes(s.file)));
  if (r.put.length) lines.push(`put back as they were: ${r.put.join(', ')}`);
  if (x.installing) lines.push(...hubBack(x, r.put, was));
  lines.push(...r.failed, ...tickUndo(x), ...(x.scheduleBack ? moveSchedule(x, { ownTick: false }) : []));
  // What an unfinished activation could not lay again waits for this way back.
  if (x.installing || (x.open && x.switched)) lines.push(...(back ? reinstall(x) : [`NOT laid again: the installers of ${shown(x.installed)}. Once the worktree is back: ${installersByHand(x)}`]));
  return { back, lines };
}

/**
 * #2011: the hub's units as they were once its files are, and the hub started by hand that this install's machine step stopped,
 * which its record names, started again.
 * @param {Pass} x @param {string[]} put @param {import('./machine.mjs').HubRecord | null} was the record before the files went back
 */
function hubBack(x, put, was) {
  const hub = hubFiles({ home: x.home });
  if (!put.some((f) => hub.includes(f))) return [];
  const lines = restoreHubUnits({ home: x.home, units: x.hub, run: x.run });
  if (was?.detached && hubRecord(x.home)?.at !== was.at) lines.push(relaunchHub({ home: x.home, run: x.run, hub: was.detached }));
  return lines.map((l) => `the hub: ${l}`);
}

/**
 * What is unfinished after this failure, for the next activation and every reader: one that never switched leaves what it found, one
 * that switched and is not back is unfinished itself. @param {Pass} x @param {Record | null} was @param {boolean} back @param {Failure} failure @returns {Unfinished | null}
 */
function unfinishedAfter(x, was, back, failure) {
  // A failed fetch proves nothing.
  const found = x.open ?? (failure.sha === null ? was?.unfinished : null) ?? null;
  const commands = () => [wayBack(backOf(x)), ...(x.installing || x.open ? [installersByHand(x)] : [])];
  if (!x.switched) return found && { ...found, commands: found.commands.length ? found.commands : commands() };
  if (back) return null;
  // A newer target the worktree never reached leaves it at the older one.
  const { version, sha, step, why, at } = x.open && inWt(x)(['rev-parse', 'HEAD']).stdout.trim() === x.open.sha ? { ...x.open, ...(failure.sha === x.open.sha ? failure : {}) } : failure;
  return { version, sha, step, why, at, from: x.installed, migrated: readLedger(x.ledger).migrated ?? null, commands: commands() };
}

/** @param {Pass} x @param {string} why @returns {Activation} */
function failed(x, why) {
  const { back, lines } = rollback(x);
  x.lines.push(...lines);
  const at = x.now().toISOString();
  const was = readActivation(x.home, x.deployment);
  const good = goodOf(was) ?? baseline(x, at);
  const failure = { ...x.target, step: x.step, why, at };
  const unfinished = unfinishedAfter(x, was, back, failure);
  if (unfinished && !x.switched) x.lines.push(`still unfinished: the activation of ${shown(unfinished)}, failed at ${STEPS[unfinished.step]} (${unfinished.why}). The next one tries it again; back to ${shown(unfinished.from)} by hand: ${unfinished.commands.join(' ; then ')}`);
  try {
    // A failure that read no target never takes the place of an unfinished one's.
    put(x.record, `${JSON.stringify({ ...good, ...(typeof was?.rolledBack === 'string' ? { rolledBack: was.rolledBack } : {}), failed: (unfinished && failure.sha === null && was?.failed) || failure, ...(unfinished ? { unfinished } : {}) })}\n`, 0o644);
  } catch (error) {
    x.lines.push(`the record is not written (${messageOf(error)})`);
  }
  x.lines.push(`activation: FAILED at ${STEPS[x.step]} (${why}); ${back ? `${shown(x.installed)} stays installed` : `the dispatcher's worktree is NOT back at ${shown(x.installed)}`}`);
  return x.end({ code: 1, state: 'failed', step: x.step, why, version: x.target.version, sha: x.target.sha, from: x.installed, did: x.did, left: x.left });
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  // dispatch.sh's name, empty for the first deployment: a line the installed loader refuses never stops the activation (#934).
  const named = argv.length === 3 && argv[0] === '--tick' && argv[1] === '--deployment' ? { deployment: argv[2] || null } : null;
  const tagged = argv.length === 3 && argv[0] === '--check' && argv[1] === '--tag' && TAG.test(argv[2]) ? { tag: argv[2] } : null;
  /** @type {Caller | null} */
  const caller = argv.length !== 1 && !named && !tagged ? null : argv[0] === '--tick' ? 'tick' : argv[0] === '--check' ? 'check' : null;
  if (!caller) {
    console.error(`usage: ${USAGE}`);
    process.exit(2);
  }
  /** @type {Activation} */
  let r;
  try {
    takeOwnGit({ unread: true });
    r = activate({ caller, inTick: caller === 'tick', ...named, ...tagged });
  } catch (error) {
    r = { code: 1, state: 'failed', caller, why: messageOf(error), did: [], left: [], lines: [`activation: FAILED (${messageOf(error)}); nothing was changed`] };
  }
  for (const line of r.lines) console.log(line);
  console.log(JSON.stringify({ ok: r.code === 0, state: r.state, caller, version: r.version ?? null, sha: r.sha ?? null, step: r.step ?? null, why: r.why ?? null, health: r.health?.verdict ?? null, left: r.left }));
  process.exitCode = r.code;
}
