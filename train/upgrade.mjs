#!/usr/bin/env node
// @ts-check
// rt upgrade [--deployment <name> | --all] [--to v<version>] [--dry-run] | rt upgrade --unpin [--deployment <name>] [--dry-run]
//   | rt upgrade --pin [--deployment <name>] [--yes] [--dry-run]
// Moves this machine's deployments to a release, one after another: each by the release's own updater, then its Node link, its
// journal's steps and its catch-up. It lays a release that is not installed. With neither flag, the deployment whose checkout it
// is called in. At its end the Factory Center's hub moves, once, to the newest release a deployment here runs (#2676), then the
// launcher is renewed and the releases nothing uses are removed (#2679). Run again, it goes on from its record (train/upgrade-record.mjs). --from-hub: the hub's own start of it.
// --unpin (#2828): one deployment from its pin back to a committed copy, at the release origin/main pins; no other run starts or ends one.
// --pin (#2829): one from its committed copy to a pin, once train/pin-ready.mjs refuses nothing and a person says that the product's
// other machines are ready; --yes says so. One begun goes on and is asked neither.
// 0 none failed, 1 one failed, the hub's move did, or the run could not start, 2 usage, or a move to a pin refused or not agreed to,
// 3 another run is live, or something runs that a move to a pin waits for. docs/designs/updating.md
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { askTerminal } from '../lib/ask.mjs';
import { isMain } from '../lib/main.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { movedWords, obsoleteOf } from '../lib/deployment-obsolete.mjs';
import { holdLock, readJson, refuseRealHome, stateDir, tailOf, trainLock, upgradeLock, whatRuns } from '../lib/files.mjs';
import { letGo, markHeld, noteOf } from '../lib/lock.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { ownGitEnv } from '../lib/code-host/own-git.mjs';
import { repoSettings } from '../lib/primary.mjs';
import { primaryCheckout, stateFolder } from '../lib/settings.mjs';
import { installedRelease, releasesDir, SYSTEM_FOLDER, systemRoot } from '../lib/system-root.mjs';
import { rtVersion } from '../lib/version.mjs';
import { ownersViews } from '../quality/views-owner.mjs';
import { bringHub, hubOps } from './catch-up.mjs';
import { quote, runner } from '../lib/command-result.mjs';
import { isLaid } from './fetched-release.mjs';
import { inHand } from './ops/core/upgrade.mjs';
import { childEnv, discover, listed } from './ops/hub.mjs';
import { orcaOffer } from './orca-offer.mjs';
import { copiesOn, install, LAY_MS, NEWEST_MS } from './release-fetch.mjs';
import { prune } from './release-prune.mjs';
import { newestInstalled, olderLaunchers } from './schedule-command.mjs';
import { cloudOf, installedCopy } from './update-changes.mjs';
import { MOVES } from './move-words.mjs';
import { heldLines, holdBoth, kindAt, mainNow, MOVE_SINCE, moveBegun, moveCommand, moveStage, othersOf, strandedTrial, updateTrial } from './update-move.mjs';
import { closeRepair, completeRepair, openRepair, unfit, workspaceAt } from './update-repair.mjs';
import { beginUpgrade, endUpgrade, LATER_STAGES, readUpgrade, savedSession, SESSION_MARK, setEntry, UPDATER_STAGES } from './upgrade-record.mjs';
import { runUpgrade } from './upgrade-start.mjs';

/**
 * @typedef {import('./upgrade-record.mjs').Entry} Entry
 * @typedef {import('./upgrade-record.mjs').Stage} Stage
 * @typedef {import('./upgrade-record.mjs').Waits} Waits
 * @typedef {import('./upgrade-record.mjs').Move} Move
 * @typedef {{ id: string, deployment: string | null, system: string, copy: string, root: string, why: string | null }} Deployment
 *   copy: its dispatcher's worktree, which holds what it runs; root: its primary checkout; why: what keeps it from being read
 * @typedef {{ home: string, env: NodeJS.ProcessEnv, to: string, move: Move | null, code: string, by: import('./upgrade-record.mjs').By, session: string | undefined, lock: number, stopped: NodeJS.Signals | null, child: import('node:child_process').ChildProcess | null }} Run
 *   env: with no deployment's setting in it; move: what `--pin` or `--unpin` takes the deployment to; code: the system whose updater and catch-up run, the target's own but for a move; session: the Claude session that started it (#2678)
 * @typedef {{ code: number | null, ended: string, last: string, json: any }} Ended  ended: how, in words; last: its last line; json: its last JSON line
 * @typedef {{ done: string } | { why: string } | { stage: Stage, from: string, begun: boolean, resumed: boolean }} Plan
 *   begun: an earlier run began it, so its steps since `from` are owed; resumed: to this same release, at its own stage
 */

const USAGE = 'usage: rt upgrade [--deployment <name> | --all] [--to v<version>] [--dry-run]\n       rt upgrade --unpin [--deployment <name>] [--dry-run]\n       rt upgrade --pin [--deployment <name>] [--yes] [--dry-run]';
/** A journal step or a catch-up; the updater's own parts each have their own limit. */
const STEP_MS = 30 * 60_000;
const HOP_MS = 5 * 60_000;
/** The run's exit by train/pin-ready.mjs's: ready, refused, not read, something runs. */
const READY_EXITS = Object.freeze([0, 2, 1, 3]);
/** Another deployment's activation, which the hub's move waits for. */
const ACTIVATION_MS = 10 * 60_000;
const FOLLOW_MS = 500;
const TAIL_BYTES = 4000;
/** The installer runs one at a time, and the hub's own check may be fetching. */
const INSTALLER_BUSY = 'another install ';
const INSTALLER_NAP_MS = 2000;
const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

const say = (/** @type {string} */ line) => console.log(line);
/** What goes on with a deployment. @param {string} id @param {Move | null} [move] */
const resume = (id, move = null) => (move ? moveCommand(move, id) : `rt upgrade --deployment ${id}`);
/** @param {{ root: string }} d @returns {import('./update-move.mjs').Git} */
const gitIn = ({ root }) => (args) => runner('git', ['-C', root, ...args]);
/** The same as the factory's own account where the deployment has one, for what asks origin (#2967); settings of another release's that do not read here leave git as it was. @param {{ root: string }} d @param {NodeJS.ProcessEnv} env @returns {import('./update-move.mjs').Git} */
const asFactoryIn = ({ root }, env) => (args) => runner('git', ['-C', root, ...args], { env: /** @type {Record<string, string>} */ (ownGitEnv({ env, settings: () => repoSettings(root, env), cwd: root, unread: true })) });
/** @param {string} dir */
const real = (dir) => (fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir));
/** @param {{ home: string, to: string }} u @param {string[]} rel */
const inRelease = (u, ...rel) => path.join(releasesDir(u.home), u.to, SYSTEM_FOLDER, ...rel);
/** @param {Deployment} d */
const runsNow = (d) => rtVersion(path.join(d.system, 'VERSION'));

/** The machine's deployments by its schedule, and a line for each obsolete one. @param {{ home: string, env: NodeJS.ProcessEnv }} o @returns {{ live: Deployment[], left: { id: string, line: string }[] }} */
function deploymentsOn({ home, env }) {
  const { projects, unread } = discover({ home, env });
  if (unread.length) throw new Error(`which deployments run here is not known: ${unread.join('; ')}`);
  const marked = projects.map((p) => ({ p, mark: obsoleteOf(stateFolder(home, p.deployment)) }));
  return {
    left: marked.flatMap(({ p, mark }) => (mark ? [{ id: p.id, line: `${p.id}: left out, obsolete: it ${movedWords(mark)}` }] : [])),
    live: marked.filter(({ p, mark }) => !mark && p.from === 'schedule').map(({ p }) => {
      const copy = p.checkout ?? '';
      const d = { id: p.id, deployment: p.deployment, system: p.system ?? '', copy, root: primaryCheckout(copy) ?? copy };
      const why = !p.checkout ? listed(p).why : runsNow({ ...d, why: null }) ? null : `${path.join(d.system, 'VERSION')} names no release`;
      return { ...d, why };
    }),
  };
}

/** What runs at a deployment, as it waits for it; a move's is no `run`, which a hub would go on after. @param {{ home: string, env: NodeJS.ProcessEnv, move: Move | null }} u @param {Deployment} d @returns {Waits | null} */
function busyWith({ home, env, move }, { deployment }) {
  const reasons = whatRuns({ home, env, deployment });
  if (!reasons.length) return null;
  const lock = trainLock(stateDir(home, deployment));
  const train = fs.existsSync(lock) ? Number(readJson(lock)?.train) || null : null;
  return { for: move ? 'other' : 'run', what: train ? `train #${train}` : reasons[0].split(':')[0].replace(/ runs$/, ''), train };
}

/** The release a product's checkout holds, as the updater reads it; null where it is not read, which the updater then says itself. @param {string} root */
function heldIn(root) {
  try {
    const copy = installedCopy(root);
    return copy.state === 'copy' ? copy.version : null;
  } catch {
    return null;
  }
}

/**
 * What keeps the updater from a deployment now: something that runs, or a checkout past the target, which the updater, going by
 * the checkout, would roll back; a move goes by main. @param {{ home: string, env: NodeJS.ProcessEnv, to: string, move: Move | null }} u @param {Deployment} d @returns {Waits | null}
 */
function heldBy(u, d) {
  const busy = busyWith(u, d);
  if (busy || u.move) return busy;
  const merged = heldIn(d.root);
  if (merged === null || compareReleases(merged, u.to) <= 0) return null;
  return { for: 'other', what: `${merged}, past ${u.to} and in its checkout already, to be activated by its next tick`, train: null };
}

/**
 * Where a deployment goes on. One on the target or past it with nothing begun is done, and none goes back. What was begun owes
 * every step from the release that ran before, one a tick has activated by itself too: past the target, the steps after an
 * activation; else its own stage while its release still runs there, or the updater, which finds its own pull request.
 * @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} last @param {string} to @param {Move | null} [move] @returns {Plan}
 */
export function planOf(d, last, to, move = null) {
  if (d.why) return { why: d.why };
  const runs = /** @type {string} */ (runsNow(d));
  if (move) return movePlan(d, last, { runs, to, move });
  const was = last?.move ? undefined : last;
  const past = compareReleases(runs, to);
  const begun = was && was.state !== 'updated' && (was.stage !== null || (was.from ?? runs) !== runs) ? was : null;
  if (!begun) return past >= 0 ? { done: runs } : { stage: 'trial', from: runs, begun: false, resumed: false };
  const from = begun.from ?? runs;
  if (past > 0) return { stage: LATER_STAGES[0], from, begun: true, resumed: true };
  const later = LATER_STAGES.some((s) => s === begun.stage);
  const same = begun.to === to && (!later || past === 0);
  return { stage: same && begun.stage ? begun.stage : 'trial', from, begun: true, resumed: same };
}

/**
 * A move's part: the updater, which finds what an earlier run left by itself, or the catch-up where that alone is owed.
 * @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was @param {{ runs: string, to: string, move: Move }} o @returns {Plan}
 */
function movePlan(d, was, { runs, to, move }) {
  const open = was && was.state !== 'updated' ? was : null;
  if (open?.move !== move || open.stage === null) return { stage: 'trial', from: runs, begun: false, resumed: false };
  const caught = open.stage === 'catch-up' && open.to === to && moveBegun(d, gitIn(d), was) === move;
  return { stage: caught ? 'catch-up' : 'trial', from: open.from ?? runs, begun: true, resumed: true };
}

/** The whole lines a log gained since the last call. @param {string} file @param {number} at */
function follow(file, at) {
  let rest = Buffer.alloc(0);
  return () => {
    const fd = fs.openSync(file, 'r');
    try {
      const more = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - at));
      at += fs.readSync(fd, more, 0, more.length, at);
      const all = Buffer.concat([rest, more]);
      const cut = all.lastIndexOf(10) + 1;
      rest = all.subarray(cut);
      return all.subarray(0, cut).toString('utf8').split('\n').filter(Boolean);
    } finally {
      fs.closeSync(fd);
    }
  };
}

/** @param {string} line @returns {any} undefined: no JSON object */
function jsonOf(line) {
  try {
    return line.startsWith('{') ? JSON.parse(line) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One command of a deployment, everything it says into its log. It writes there itself and keeps the run's lock, so a run
 * killed over it neither cuts it short nor lets a second run start beside it.
 * @param {Run} u @param {Deployment} d @param {string[]} command @param {{ cwd?: string, env?: NodeJS.ProcessEnv, limitMs?: number, onLine?: (line: string) => void }} [o] @returns {Promise<Ended>}
 */
async function step(u, d, [cmd, ...args], { cwd = u.home, env = u.env, limitMs = STEP_MS, onLine = () => {} } = {}) {
  const log = logOf(u, d);
  fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 });
  const out = fs.openSync(log, 'a', 0o600);
  fs.writeSync(out, `$ ${[cmd, ...args].map(quote).join(' ')}\n`);
  const lines = follow(log, fs.fstatSync(out).size);
  /** @type {Ended} */
  const ended = { code: null, ended: '', last: '', json: undefined };
  const read = () => {
    for (const line of lines()) {
      ended.last = line;
      ended.json = jsonOf(line) ?? ended.json;
      onLine(line);
    }
  };
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', out, out, u.lock] });
  u.child = child;
  const tick = setInterval(read, FOLLOW_MS);
  let late = false;
  const limit = limitMs ? setTimeout(() => (late = child.kill('SIGKILL')), limitMs) : undefined;
  const { code, signal, error } = await new Promise((resolve) => {
    child.once('error', (e) => resolve({ code: null, signal: null, error: e }));
    child.once('exit', (c, s) => resolve({ code: c, signal: s, error: null }));
  });
  clearInterval(tick);
  clearTimeout(limit);
  u.child = null;
  fs.closeSync(out);
  if (u.stopped) process.exit(128 + os.constants.signals[u.stopped]);
  read();
  return { ...ended, code, ended: error ? `it did not start: ${error.message}` : late ? `it did not end in ${limitMs / 60_000} minutes and was stopped` : signal ? `${signal} ended it` : `exit ${code}` };
}

/** @param {{ home: string }} u @param {Deployment} d */
const logOf = (u, d) => refuseRealHome(path.join(stateDir(u.home, d.deployment), 'upgrade.log'));

/** Why a step stopped, by its own last words. @param {Ended} r */
const stopOf = (r) => scrub(typeof r.json?.left?.[0] === 'string' ? r.json.left[0] : r.last && !r.json ? `${r.ended}: ${r.last}` : r.ended);

/** @param {Run} u @param {Deployment} d @param {Partial<Entry>} next */
function set(u, d, next) {
  const { since: _since, ...was } = entryOf(u, d);
  const log = logOf(u, d);
  setEntry(u.home, d.id, { ...was, ...next, tail: fs.existsSync(log) ? scrub(tailOf(log, TAIL_BYTES)) : null });
}

/** @param {Run} u @param {Deployment} d @returns {Entry} */
const entryOf = (u, d) => /** @type {Entry} */ (readUpgrade(u.home)?.deployments[d.id]);

/** @param {Run} u @param {Deployment} d @param {Stage} stage */
function begins(u, d, stage) {
  const { state, stage: was } = entryOf(u, d);
  if (state === 'running' && was === stage) return;
  set(u, d, { state: 'running', stage, waits: null, why: null, command: null });
  say(`${d.id}: ${stage}`);
}

/** What the updater left waiting: exit 3 is something that runs here, and the rest of a pull request is its owner's (#2673). @param {Run} u @param {Deployment} d @param {number | null} code @param {any} out @returns {Waits} */
function waitsOf(u, d, code, out) {
  if (code === 3) return busyWith(u, d) ?? { for: u.move ? 'other' : 'run', what: out.why, train: null };
  if (out.stage === 'activation' || !out.pr) return { for: 'other', what: out.why, train: null };
  return { for: 'owner', what: code === 0 ? `your merge of PR #${out.pr}` : out.why, train: null };
}

/** The stages before a merge, whose failure may leave the update's trial for a session to repair (#2678). */
const REPAIRED = Object.freeze(UPDATER_STAGES.slice(0, UPDATER_STAGES.indexOf('merge') + 1));
/** @param {Run} u @param {Deployment} d */
const trialAt = (u, d) => workspaceAt({ root: d.root, version: u.to, deployment: d.deployment });

/** Whether the session at work on it started this run. @param {Run} u @param {Deployment} d */
const itsOwn = (u, d) => u.session !== undefined && entryOf(u, d).session?.id === u.session;

/** What a session left in the trial, before anything is run or waited for: its own run's commits are its repair. @param {Run} u @param {Deployment} d */
function repairSaid(u, d) {
  const at = u.move ? null : trialAt(u, d);
  if (at?.kept.repair) (itsOwn(u, d) ? completeRepair : closeRepair)(at);
}

/** Its own session goes on after a run that stopped short, so what it commits next is a repair again. @param {Run} u @param {Deployment} d */
function repairAgain(u, d) {
  const at = !u.move && itsOwn(u, d) && inHand(readUpgrade(u.home)?.deployments[d.id]) ? trialAt(u, d) : null;
  if (at && !at.kept.repair && !unfit(at)) openRepair(at);
}

/** A failure's own trial, on record for the button that hands it over; a move keeps none. @param {Run} u @param {Deployment} d @param {Partial<Entry>} ended @returns {Partial<Entry>} */
function withTrial(u, d, ended) {
  const at = !u.move && ended.state === 'failed' && REPAIRED.some((s) => s === (ended.stage ?? entryOf(u, d).stage)) ? trialAt(u, d) : null;
  return { ...ended, trial: at && { path: at.path, branch: at.branch } };
}

/** The release's updater on this checkout, its state read from its last line and never from its exit. @param {Run} u @param {Deployment} d @returns {Promise<Partial<Entry>>} */
async function update(u, d) {
  /** @type {string[]} */
  const links = [];
  const r = await step(u, d, [process.execPath, path.join(u.code, 'train', 'update.mjs'), '--root', d.root, ...(u.move ? ['--move', u.move] : ['--to', `v${u.to}`]), '--unattended', '--json'], {
    limitMs: 0,
    onLine: (line) => {
      const stage = UPDATER_STAGES.find((s) => line === `stage: ${s}`);
      if (stage) begins(u, d, stage);
      links.push(...(line.match(/https?:\/\/[^\s)]+\/pull\/\d+/g) ?? []));
    },
  });
  const out = r.json;
  const stage = UPDATER_STAGES.find((s) => s === out?.stage);
  if (!stage || !['updated', 'waiting', 'failed'].includes(out.state)) return { state: 'failed', why: `the updater ended with no answer: ${stopOf(r)}`, command: resume(d.id, u.move) };
  const had = entryOf(u, d).pr;
  const pr = out.pr ? { number: out.pr, url: links.find((l) => l.endsWith(`/pull/${out.pr}`)) ?? (had?.number === out.pr ? had.url : null) } : had;
  // Its own command starts the updater alone, and this one goes on after it too.
  const command = out.state === 'updated' ? null : out.command && !/\bupdate\.mjs\b/.test(out.command) ? out.command : resume(d.id, u.move);
  return { state: out.state, stage, pr, why: out.why, command, waits: out.state === 'waiting' ? waitsOf(u, d, r.code, out) : null };
}

/** The installer, once no other install runs. @param {{ home: string, env: NodeJS.ProcessEnv }} u @param {string[]} args @param {number} timeout @param {string} [version] */
async function installer({ home, env }, args, timeout, version) {
  for (const end = Date.now() + LAY_MS; ; await new Promise((r) => setTimeout(r, INSTALLER_NAP_MS))) {
    const r = install(args, timeout, { home, env, version });
    if (!r.why?.startsWith(INSTALLER_BUSY) || Date.now() > end) return r;
  }
}

/** The stable link to the Node of the newest release that is both installed and run by a deployment here. @param {Run} u */
async function linkNode(u) {
  const newest = copiesOn(u).filter((v) => isLaid(u.home, v)).toSorted(compareReleases).at(-1);
  return newest ? (await installer(u, ['--link-node'], LAY_MS, newest)).why : null;
}

/** @param {Run} u @param {Deployment} d */
const inCopy = (u, d) => ({ ...u.env, RT_PRODUCT_ROOT: d.copy });

/** The words of the hop's own step, by the copy the deployment runs now, null where it asks none of this journal. @param {Run} u @param {Deployment} d @param {string} from @param {Stage} id @returns {{ why: string } | { argv: string[] | null }} */
function hopStep(u, d, from, id) {
  if (cloudOf(d.copy, u.env) === null) return { why: 'whether its journal is BigQuery is not read: its settings do not load' };
  const r = spawnSync(process.execPath, [path.join(d.system, 'train', 'update-changes.mjs'), '--hop', '--json', '--from', `v${from}`, '--to', `v${runsNow(d)}`], { cwd: d.copy, env: inCopy(u, d), encoding: 'utf8', timeout: HOP_MS, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    if (r.status === 0) return { argv: JSON.parse(r.stdout).you.find((/** @type {any} */ s) => s.id === id)?.argv ?? null };
  } catch {}
  return { why: `what this hop asks of its journal is not read: ${scrub(r.error?.message ?? (r.stderr.trim().split('\n').at(-1) || `exit ${r.status ?? r.signal}`))}` };
}

/**
 * The hop's tables or views, by the deployment's own copy, which the activation has brought to the release. The views of a
 * shared journal are its first deployment's, by the installer's own rule (#2681): there they are said, not run.
 * @param {Run} u @param {Deployment} d @param {string} from @param {'journal-tables' | 'journal-views'} id @returns {Promise<string | null>} why it stopped
 */
async function journal(u, d, from, id) {
  const asked = hopStep(u, d, from, id);
  if ('why' in asked) return asked.why;
  if (!asked.argv) return null;
  const there = { cwd: d.copy, env: inCopy(u, d) };
  if (id === 'journal-views') {
    const plan = await step(u, d, [process.execPath, path.join(d.system, 'quality', 'journal-install.mjs'), '--views', '--diff'], there);
    const theirs = plan.json?.owner ? `its journal's views are ${ownersViews(plan.json.owner)}` : plan.json?.refused ? String(plan.json.left?.[0]) : null;
    if (theirs) {
      set(u, d, { note: theirs });
      say(`${d.id}: ${theirs}`);
      return null;
    }
    if (plan.code !== 0) return `whose its journal's views are is not read: ${stopOf(plan)}`;
  }
  const r = await step(u, d, asked.argv, there);
  return r.code === 0 && !r.json?.held ? null : stopOf(r);
}

/** @param {Run} u @param {Deployment} d */
async function catchUp(u, d) {
  const r = await step(u, d, [process.execPath, path.join(u.code, 'train', 'catch-up.mjs'), '--repo', d.root, '--to', u.to]);
  return r.code === 0 ? null : stopOf(r);
}

/** What follows an activation, in order, each null once done, else why it stopped. @type {Record<typeof LATER_STAGES[number], (u: Run, d: Deployment, from: string) => Promise<string | null>>} */
const LATER = {
  'node-link': linkNode,
  'journal-tables': (u, d, from) => journal(u, d, from, 'journal-tables'),
  'journal-views': (u, d, from) => journal(u, d, from, 'journal-views'),
  'catch-up': catchUp,
};

/** The stages from `at` on, a journal's only where it is BigQuery or that is not read; of a move, which changes no release, the catch-up alone. @param {{ env: NodeJS.ProcessEnv, move: Move | null }} u @param {Deployment} d @param {number} at */
const laterOf = (u, d, at) => LATER_STAGES.slice(at).filter((s) => (u.move ? s === 'catch-up' : !s.startsWith('journal-') || cloudOf(d.copy, u.env) !== false));

/** One deployment from where it stands to its end, or to what it waits for. @param {Run} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
async function upgradeOne(u, d, was) {
  const plan = planOf(d, was, u.to, u.move);
  if (!('stage' in plan)) return set(u, d, settled(d, plan, u.move));
  const { stage, from, resumed } = plan;
  if (!resumed) fs.rmSync(logOf(u, d), { force: true });
  let at = LATER_STAGES.findIndex((s) => s === stage);
  const there = at < 0 && u.move !== null && holdBoth(d, gitIn(d), u.move);
  if (at < 0) {
    repairSaid(u, d);
    const waits = heldBy(u, d);
    if (waits) return set(u, d, { state: 'waiting', waits, command: resume(d.id, u.move) });
    begins(u, d, stage);
    const ended = await update(u, d);
    if (ended.state !== 'updated') {
      set(u, d, withTrial(u, d, ended));
      return repairAgain(u, d);
    }
    set(u, d, { pr: ended.pr, trial: null });
    at = 0;
  }
  for (const next of there ? [] : laterOf(u, d, at)) {
    begins(u, d, next);
    const why = await LATER[next](u, d, from);
    if (why) return set(u, d, { state: 'failed', why, command: resume(d.id, u.move) });
  }
  set(u, d, { state: 'updated', stage: null, to: runsNow(d) ?? u.to });
}

/** The end of a deployment with nothing to run. @param {Deployment} d @param {{ done: string } | { why: string }} plan @param {Move | null} move @returns {{ state: 'updated' | 'failed', why: string | null, command: string | null }} */
const settled = (d, plan, move) => ('done' in plan ? { state: 'updated', why: null, command: null } : { state: 'failed', why: plan.why, command: resume(d.id, move) });

/** @param {Entry} e */
const waitWords = ({ waits, pr }) => `waiting${waits?.for === 'other' ? ':' : ' for'} ${waits?.what}${pr?.url && waits?.for === 'owner' ? ` (${pr.url})` : ''}`;

/** An entry in words, by its state. @param {Entry} e @returns {Record<Entry['state'], string>} */
const wordsOf = (e) => ({
  queued: 'not begun',
  running: `at ${e.stage}`,
  updated: `${e.move ? `on ${MOVES[e.move].holds} of` : 'updated, on'} ${e.to}${e.note ? `; ${e.note}` : ''}`,
  waiting: waitWords(e),
  failed: `failed${e.stage ? ` at ${e.stage}` : ''}: ${e.why}${e.stage ? `; its log: ${e.log}` : ''}`,
});

/** @param {string} id @param {Entry} e */
function endLine(id, e) {
  const itself = e.state === 'waiting' && e.waits?.for === 'run' && e.by === 'person' ? '; once it has ended a running hub goes on by itself, or' : ';';
  const again = resume(id, e.move);
  const then = e.command === again ? '' : `, then ${again}`;
  return `${id}: ${wordsOf(e)[e.state]}${e.command ? `${itself} run: ${e.command}${then}` : ''}`;
}

/** Who else holds the run's lock, by its note. @type {Readonly<Record<string, string>>} */
const OTHERS = Object.freeze({ prune: 'rt prune runs', session: 'a session is being started on a failed update, or ends' });
/** @param {any} note the lock's */
const otherSaid = (note) => (note && !note.gone && OTHERS[note.by] ? `${OTHERS[note.by]}, process ${note.pid}: nothing was started; run this again once it ends` : null);
/** The run that holds the lock, named; null while none does. @param {string} home */
function liveRun(home) {
  const lock = upgradeLock(home);
  const fd = fs.existsSync(lock) ? holdLock(lock) : null;
  if (fd != null) fs.closeSync(fd);
  if (fd != null || !fs.existsSync(lock)) return null;
  const note = noteOf(lock);
  const other = otherSaid(note);
  if (other) return other;
  const at = Object.entries(readUpgrade(home)?.deployments ?? {}).find(([, e]) => ['running', 'stopped'].includes(e.state) && e.stage);
  const where = at ? `, ${at[0]} at ${at[1].stage}` : '';
  if (note?.gone) return `the last run's process ${note.pid} is gone, but the step it started still runs${where}: nothing was started; run this again once it ends`;
  return `a run is live already: to ${note?.to ?? 'a release'}, since ${note?.since ?? 'an unknown time'}, process ${note?.pid ?? 'unknown'}${where}: nothing was started`;
}

/** @typedef {{ d: Deployment, was: import('./upgrade-record.mjs').Shown | undefined, plan: Plan }} Planned */

/** A signal reaches the step first, and what it leaves on record then reads as stopped. @param {Run} u */
function endOnSignal(u) {
  for (const signal of SIGNALS) {
    process.on(signal, () => {
      u.stopped = signal;
      if (!u.child?.kill(signal)) process.exit(128 + os.constants.signals[signal]);
    });
  }
}

/** Its entry as the run begins: one with nothing to run is at its end already, and what an earlier run left owed stays. @param {Run} u @param {Planned} p @returns {Omit<Entry, 'since'>} */
function firstEntry(u, { d, was, plan }) {
  const own = u.session !== undefined && was?.session?.id === u.session ? { ...was.session, said: null, endedAt: null } : null;
  const blank = { stage: null, from: null, to: u.to, by: u.by, waits: null, pr: null, why: null, command: null, note: null, log: logOf(u, d), tail: null, trial: null, session: savedSession(own), move: u.move };
  if ('done' in plan) return { ...blank, ...settled(d, plan, u.move), from: plan.done, to: plan.done };
  const kept = was && { pr: was.pr, note: was.note, tail: was.tail };
  if ('why' in plan) {
    // What an earlier run left owed is still its own kind, an update's or a move's.
    const move = was && was.state !== 'updated' ? was.move : u.move;
    return { ...blank, ...(was?.state === 'updated' ? {} : { ...kept, stage: was?.stage ?? null }), from: was?.from ?? null, to: was?.to ?? u.to, move, ...settled(d, plan, move) };
  }
  return { ...blank, ...(plan.resumed ? kept : {}), stage: plan.begun ? plan.stage : null, state: 'queued', from: plan.from };
}

/** Before the run's end is on record: the hub it starts reads this run as live, and starts none beside it. @param {Run} u @returns {Promise<boolean>} */
async function moveHub({ home, env }) {
  const hub = await bringHub({ home, dryRun: false, inPage: false, ops: hubOps({ home, env, waitMs: ACTIVATION_MS }) }).catch((error) => ({ ok: false, line: error instanceof Error ? error.message : String(error) }));
  if (hub) say(`the Factory Center hub: ${scrub(hub.line)}`);
  return hub?.ok !== false;
}

/** The launcher under each of its names, brought to the release's newer one by a rename, so a sh that runs the old file reads on in it. @param {string} home @param {string} release its system folder @returns {string[]} */
export function renewLauncher(home, release) {
  const from = path.join(release, 'bin', 'rt');
  return olderLaunchers(home, from).map(({ file, has, next }) => {
    const beside = path.join(path.dirname(refuseRealHome(file)), `.${path.basename(file)}.${process.pid}`);
    try {
      fs.copyFileSync(from, beside);
      fs.chmodSync(beside, 0o755);
      fs.renameSync(beside, file);
    } finally {
      fs.rmSync(beside, { force: true });
    }
    return `${file}: launcher ${has} → ${next}`;
  });
}

/** After a run in which no deployment failed: neither of these is ever the upgrade's failure. @param {Run} u @param {boolean} moved the hub too */
function tidy(u, moved) {
  try {
    if (moved && !u.move) renewLauncher(u.home, inRelease(u)).forEach(say);
  } catch (error) {
    say(`the launcher stays as it was: ${error instanceof Error ? error.message : error}`);
  }
  for (const line of prune({ home: u.home, env: u.env, held: true }).lines) say(`rt prune: ${scrub(line)}`);
}

/** The line of a move that a run without its flag leaves as it is; null for none begun. @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
function moveLeft(d, was) {
  const move = d.why ? null : moveBegun(d, gitIn(d), was);
  return move && `${d.id}: its move ${MOVES[move].way} is begun and not ended, and nothing was run for it: ${resume(d.id, move)} ends it`;
}

/**
 * The line of an update that a move leaves as it is, null for none: a move's entry would take the place of what it still owes here,
 * and a move's trial the place of its trial. A deployment rolled back below that update's start owes it nothing (#2850).
 * @param {{ to: string }} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was
 */
function updateLeft({ to }, d, was) {
  const runs = runsNow(d);
  const owes = was && !was.move && was.state !== 'updated' && was.from !== null && (to !== runs || compareReleases(runs, was.from) > 0);
  if (owes) return `${d.id}: its update from ${was.from} to ${was.to} is begun and not ended, and nothing was run for it: ${resume(d.id)} ends it first`;
  const trial = updateTrial(d, gitIn(d));
  return trial && `${d.id}: an update's trial, ${trial.branch}, is in ${trial.worktree}, and nothing was run for it: ${resume(d.id)} goes on with it, or drop it first: ${trial.drop}`;
}

/** @param {{ to: string, move: Move | null }} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
const leftAsItIs = (u, d, was) => (u.move ? updateLeft(u, d, was) : moveLeft(d, was));

/** The line of a failed update that another session than this run's has in hand, which is that session's alone to run (#2678); null for none. @param {{ session: string | undefined }} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
function sessionHas(u, d, was) {
  const session = inHand(was) ? /** @type {import('./upgrade-record.mjs').Shown} */ (was).session : null;
  if (!session || session.id === u.session) return null;
  return `${d.id}: a Claude session works on it since ${session.since}, and nothing was run for it: ${session.attach}`;
}

/** Why a deployment is not this run's; null where it is. One whose move or update is begun is not the other's (#2828). @param {{ to: string, session: string | undefined, move: Move | null }} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
const notOurs = (u, d, was) => sessionHas(u, d, was) ?? leftAsItIs(u, d, was);

/** @param {Parameters<typeof notOurs>[0]} u @param {Deployment[]} asked @param {Record<string, import('./upgrade-record.mjs').Shown>} before */
function mayRun(u, asked, before) {
  return asked.filter((d) => {
    const left = notOurs(u, d, before[d.id]);
    if (left) say(left);
    return !left;
  });
}

/** What a move with a pull request asks of the product's other machines. @param {Run} u @param {Deployment} d */
function teammates(u, d) {
  const others = entryOf(u, d).pr ? othersOf(u.move) : [];
  return others.length ? ['What your teammates do:', ...others.map((line) => `  ${line}`)] : [];
}

/** Whether a run that a person made for this deployment alone left it on the newest release here. @param {Run & { plain: boolean }} u @param {Deployment} d */
const endedNewest = (u, d) => u.plain && entryOf(u, d).state === 'updated' && runsNow(d) === newestInstalled(u.home);

/** The one line that names the move to a pin at the end of such a run; it never starts one. @param {Run & { plain: boolean }} u @param {Deployment} d */
function pinOffer(u, d) {
  const offered = endedNewest(u, d) && compareReleases(u.to, MOVE_SINCE) >= 0 && kindAt(d.copy) === 'copy';
  return offered ? [`${d.id}: it holds the system as a committed copy; ${resume(d.id, 'pin')} --dry-run shows its move to a pin`] : [];
}

/** Where a move's two checkouts stand and what follows from it for others; for any other run, the move it could make. @param {Run & { plain: boolean }} u @param {Deployment} d */
function afterwards(u, d) {
  if (!u.move) return pinOffer(u, d);
  return [...heldLines(d, gitIn(d), u.move, resume(d.id, u.move)).map((line) => `${d.id}: ${line}`), ...teammates(u, d)];
}

/** @param {Run & { plain: boolean }} u @param {Deployment[]} picks */
function saidAtEnd(u, picks) {
  for (const d of picks) say(endLine(d.id, entryOf(u, d)));
  for (const line of picks.flatMap((d) => afterwards(u, d))) say(line);
  for (const line of orcaOffer({ system: inRelease(u), env: u.env })) say(line);
}

/** @param {Pick<Run, 'home' | 'env' | 'to' | 'move' | 'code' | 'by' | 'session'> & { plain: boolean, picks: Deployment[], all: Deployment[] }} o plain: started by a person, for one deployment @returns {Promise<number>} */
async function upgradeAll({ picks: asked, all, ...o }) {
  const file = refuseRealHome(upgradeLock(o.home));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = holdLock(file);
  if (lock == null) return (console.error(`rt upgrade: ${liveRun(o.home) ?? 'another run has just ended: run this again'}`), 3);
  markHeld(lock, { to: o.to, by: o.by, since: new Date().toISOString() });
  /** @type {Run & { plain: boolean }} */
  const u = { ...o, lock, stopped: null, child: null };
  endOnSignal(u);

  const before = readUpgrade(u.home)?.deployments ?? {};
  const picks = mayRun(u, asked, before);
  if (asked.length && !picks.length) return (letGo(lock), 3);
  const plans = picks.map((d) => ({ d, was: before[d.id], plan: planOf(d, before[d.id], u.to, u.move) }));
  const stands = plans.filter(({ was, plan }) => 'done' in plan && was?.state === 'updated' && was.to === u.to);
  const others = all.filter((d) => !picks.includes(d));
  beginUpgrade(u.home, {
    to: u.to, by: u.by, kept: [...others, ...stands.map(({ d }) => d)].map((d) => d.id),
    queued: Object.fromEntries(plans.filter((p) => !stands.includes(p)).map((p) => [p.d.id, firstEntry(u, p)])),
  });
  for (const { d, was, plan } of plans) if ('stage' in plan) await upgradeOne(u, d, was);
  const moved = await moveHub(u);
  if (!picks.some((d) => entryOf(u, d).state === 'failed')) tidy(u, moved);
  endUpgrade(u.home);
  letGo(lock);

  saidAtEnd(u, picks);
  return !moved || picks.some((d) => entryOf(u, d).state === 'failed') ? 1 : 0;
}

/** The line of a move's own trial that the updater will refuse; null for none. @param {{ move: Move | null }} u @param {Deployment} d */
function cutShort({ move }, d) {
  const cut = move && strandedTrial(d, gitIn(d));
  return cut && `${d.id}: a run cut short left its trial, ${cut.branch}, in ${cut.worktree}, with no pull request on record: drop it first: ${cut.drop}, then ${resume(d.id, move)}`;
}

/** The updater's stages from `at` on, in words. @param {Move | null} move @param {Stage} at */
const updaterSteps = (move, at) => `its ${move ? 'move' : 'update'} (${UPDATER_STAGES.slice(UPDATER_STAGES.findIndex((s) => s === at)).join(', ')})`;

/** Where a run goes on: a move, before its later stages, by what its updater finds there. @param {Pick<Run, 'to' | 'move'>} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was @param {Stage} stage the record's @returns {Stage} */
const goesOnAt = ({ move, to }, d, was, stage) => (move && UPDATER_STAGES.some((s) => s === stage) ? moveStage(d, gitIn(d), was, { move, to }) : stage);

/** @param {Pick<Run, 'home' | 'env' | 'to' | 'move'>} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
const planLine = (u, d, was) => leftAsItIs(u, d, was) ?? cutShort(u, d) ?? stepsLine(u, d, was);

/** @type {typeof planLine} */
function stepsLine(u, d, was) {
  const plan = planOf(d, was, u.to, u.move);
  if ('done' in plan) return `${d.id}: on ${plan.done} already, nothing to run`;
  if ('why' in plan) return `${d.id}: cannot start: ${plan.why}`;
  const later = LATER_STAGES.findIndex((s) => s === plan.stage);
  const waits = later < 0 ? heldBy(u, d) : null;
  const words = { 'node-link': 'the Node link', 'journal-tables': "its journal's tables", 'journal-views': 'and views, where this hop names them', 'catch-up': 'the catch-up' };
  const after = laterOf(u, d, Math.max(0, later)).map((s) => words[s]);
  const at = goesOnAt(u, d, was, plan.stage);
  const steps = [...(later < 0 ? [updaterSteps(u.move, at)] : []), ...after].join(', ');
  if (u.move && !plan.resumed && holdBoth(d, gitIn(d), u.move)) return `${d.id}: on ${MOVES[u.move].holds} of ${u.to} already, nothing to move`;
  return `${d.id}: ${u.move ? `${MOVES[u.move].title}, at` : `${plan.from} →`} ${u.to}${waits ? `, waiting for ${waits.what} as it stands now` : ''}${plan.resumed || at !== plan.stage ? `, going on from ${at}` : ''}: ${steps}`;
}

/** The deployments asked for; a string says why none is. @param {{ all?: boolean, deployment?: string, checkout?: string }} a @param {Deployment[]} live @param {{ id: string }[]} left @returns {Deployment[] | string} */
function picked(a, live, left) {
  if (a.all) return live;
  const names = `name one with --deployment, of ${live.map((d) => d.id).join(', ') || 'none here'}, or give --all for every one`;
  if (a.deployment !== undefined) {
    const one = live.filter((d) => d.id === a.deployment);
    return one.length || left.some((l) => l.id === a.deployment) ? one : `no deployment ${a.deployment} is in this machine's schedule: ${names}`;
  }
  const here = a.checkout && real(primaryCheckout(a.checkout) ?? a.checkout);
  const one = live.filter((d) => here && real(d.root) === here);
  return one.length ? one : `this folder is no deployment's checkout: ${names}`;
}

/** --pin and --unpin each take one deployment, at the release main holds. @param {{ pin?: boolean, unpin?: boolean, all?: boolean, to?: string, 'from-hub'?: boolean }} a */
function badMove(a) {
  const moves = [a.pin, a.unpin].filter(Boolean).length;
  return moves > 1 || (moves === 1 && [a.all, a.to, a['from-hub']].some((given) => given !== undefined));
}

/** @param {string[]} argv */
function argsOf(argv) {
  try {
    const { values: a } = parseArgs({ args: argv, options: { deployment: { type: 'string' }, all: { type: 'boolean' }, to: { type: 'string' }, unpin: { type: 'boolean' }, pin: { type: 'boolean' }, yes: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, checkout: { type: 'string' }, 'from-hub': { type: 'boolean' } } });
    const to = a.to?.replace(/^v/, '');
    return badMove(a) || (a.yes && !a.pin) || (a.all && a.deployment !== undefined) || (to !== undefined && !isRelease(to)) ? null : { ...a, to };
  } catch {
    return null;
  }
}

/** The release asked for, else the newest there is. @param {{ home: string, env: NodeJS.ProcessEnv }} u @param {string | undefined} asked */
async function targetOf(u, asked) {
  if (asked) return asked;
  const { out, why } = await installer(u, ['--newest'], NEWEST_MS);
  if (why !== null || !isRelease(out)) throw new Error(why ?? `the newest release reads ${JSON.stringify(out.slice(0, 40))}, which is no release`);
  return out;
}

/** Lays the release where it is not installed. @param {{ home: string, env: NodeJS.ProcessEnv, to: string }} u @param {boolean} dry */
async function lay(u, dry) {
  if (isLaid(u.home, u.to)) return;
  if (dry) return say(`${u.to} is not installed: it is fetched first`);
  say(`fetching ${u.to}`);
  const { why } = await installer(u, ['--release-only'], LAY_MS, u.to);
  if (why) throw new Error(why);
}

/** Whether the release itself runs its upgrade in place of this code: this is older, or a copy an upgrade may move. RT_VERSION says it was asked to already. @param {string} home @param {string} to @param {string | undefined} named */
function handsOver(home, to, named) {
  const own = rtVersion();
  const later = own ? compareReleases(own, to) : -1;
  return isLaid(home, to) && named?.replace(/^v/, '') !== to && (later < 0 || (later === 0 && !installedRelease()));
}

/** The release that runs a move: this installed one, else the newest one here, as a pinned one's own may know no move. @param {string} home */
function moverOf(home) {
  const runs = installedRelease() ? rtVersion() : newestInstalled(home);
  if (runs && compareReleases(runs, MOVE_SINCE) >= 0) return runs;
  throw new Error(`a move runs by release ${MOVE_SINCE} or later, and ${noMover(runs)}: rt upgrade installs the newest one`);
}
const noMover = (/** @type {string | null} */ runs) => (runs ? `the newest installed here is ${runs}` : 'none is installed here');

/** The release a move stays at, by origin/main, and the system that runs it. @param {{ home: string, env: NodeJS.ProcessEnv }} u @param {Deployment} d @param {Move} move */
function moveOf({ home, env }, d, move) {
  if (d.why) throw new Error(`${d.id}: ${d.why}`);
  const runs = moverOf(home);
  return { to: mainNow(asFactoryIn(d, env)).release, move, code: installedRelease() ? systemRoot() : inRelease({ home, to: runs }) };
}

/** @param {{ home: string, env: NodeJS.ProcessEnv }} u @param {string | undefined} asked */
async function updateOf(u, asked) {
  const to = await targetOf(u, asked);
  return { to, move: null, code: inRelease({ home: u.home, to }) };
}

/** Whether a move to a pin is a fresh one, which a refusal may stop; one that is begun, or not this run's, is not. @param {Parameters<typeof notOurs>[0]} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
const freshPin = (u, d, was) => u.move === 'pin' && !notOurs(u, d, was) && moveStage(d, gitIn(d), was, { move: u.move, to: u.to }) === 'trial';

/** What a fresh move to a pin is refused or waits for, said by the release that makes it; the run's exit, 0 where it is ready. @param {{ home: string, env: NodeJS.ProcessEnv, code: string }} u @param {Deployment} d */
function pinReadiness(u, d) {
  const r = spawnSync(process.execPath, [path.join(u.code, 'train', 'pin-ready.mjs'), '--root', d.root], { cwd: u.home, env: u.env, stdio: ['ignore', 'inherit', 'inherit'], timeout: STEP_MS });
  return READY_EXITS[r.status ?? 2] ?? 1;
}

/** What a run would do, said, and nothing begun; the exit is what keeps a fresh move to a pin from it, 0 for any other. @param {Parameters<typeof pinReadiness>[0] & Parameters<typeof notOurs>[0]} u @param {Deployment[]} picks @param {Record<string, import('./upgrade-record.mjs').Shown>} before */
function dryRun(u, picks, before) {
  const unready = freshPin(u, picks[0], before[picks[0].id]) ? pinReadiness(u, picks[0]) : 0;
  for (const d of picks) say(planLine(u, d, before[d.id]));
  say('--dry-run: nothing was changed');
  return unready;
}

/** The exit without a person's word for the machines no command here can check, 0 with it; it is no yes to the merge. @param {boolean} yes @returns {Promise<number>} */
async function othersReady(yes) {
  if (yes) return 0;
  if (process.stdin.isTTY) return (await askTerminal('Every other machine of this product is ready? [y/N] ')) ? 0 : 2;
  console.error('rt upgrade: whether every other machine of this product is ready is asked at a terminal, and there is none here: --yes says that they are');
  return 2;
}

/** The exit of a fresh move to a pin that may not begin; 0 where it may, and for any other run. @param {Parameters<typeof dryRun>[0]} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was @param {boolean} yes */
async function pinStopped(u, d, was, yes) {
  if (!freshPin(u, d, was)) return 0;
  const no = pinReadiness(u, d) || (await othersReady(yes));
  if (no) say('nothing was changed');
  return no;
}

/** @typedef {NonNullable<ReturnType<typeof argsOf>>} Asked */
/** @param {Asked} a @returns {Move | null} */
const moveAsked = (a) => (a.pin ? 'pin' : a.unpin ? 'copy' : null);
/** Who started the run, and whether a person did for one deployment. @param {Asked} a @returns {{ by: Run['by'], plain: boolean }} */
const startedBy = (a) => (a['from-hub'] ? { by: 'hub', plain: false } : { by: 'person', plain: !a.all });

/** @param {Asked} a @param {{ picks: Deployment[], live: Deployment[] }} on @returns {Promise<number>} */
async function start(a, { picks, live }) {
  const home = os.homedir();
  const { RT_VERSION: named, [SESSION_MARK]: session, ...env } = childEnv(process.env);
  const dry = Boolean(a['dry-run']);
  // A move's dry run names a trial that no run holds, with what drops it: a live run's own is not one.
  const move = moveAsked(a);
  const busy = dry && !move ? null : liveRun(home);
  if (busy) return (console.error(`rt upgrade: ${busy}`), 3);
  const u = { home, env, session, ...(move ? moveOf({ home, env }, picks[0], move) : await updateOf({ home, env }, a.to)) };
  const before = readUpgrade(home)?.deployments ?? {};
  const idle = u.move !== null || picks.every((d) => 'done' in planOf(d, before[d.id], u.to) || moveLeft(d, before[d.id]));
  if (!idle) await lay(u, dry);
  if (!idle && handsOver(home, u.to, named)) {
    const flags = ['dry-run', 'from-hub'].filter((f) => a[/** @type {'dry-run' | 'from-hub'} */ (f)]).map((f) => `--${f}`);
    return runUpgrade({ ...u, env: { ...env, [SESSION_MARK]: session }, args: [...(a.all ? ['--all'] : ['--deployment', picks[0].id]), ...flags] });
  }
  if (dry) return dryRun(u, picks, before);
  return (await pinStopped(u, picks[0], before[picks[0].id], Boolean(a.yes))) || upgradeAll({ ...u, ...startedBy(a), picks, all: live });
}

/** @param {NonNullable<ReturnType<typeof argsOf>>} a @returns {Promise<number>} */
async function upgrade(a) {
  const { live, left } = deploymentsOn({ home: os.homedir(), env: process.env });
  const picks = picked(a, live, left);
  if (typeof picks === 'string') return (console.error(`rt upgrade: ${picks}\n${USAGE}`), 2);
  for (const l of left) if (a.all || l.id === a.deployment) say(l.line);
  return picks.length ? start(a, { picks, live }) : (say('no deployment here to upgrade'), 0);
}

/** @param {string[]} argv */
async function main(argv) {
  const a = argsOf(argv);
  if (!a) return (console.error(USAGE), 2);
  try {
    return await upgrade(a);
  } catch (error) {
    console.error(`rt upgrade: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
