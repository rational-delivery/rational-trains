#!/usr/bin/env node
// @ts-check
// rt upgrade [--deployment <name> | --all] [--to v<version>] [--dry-run]
// Moves this machine's deployments to a release, one after another: each by the release's own updater, then its Node link, its
// journal's steps and its catch-up. It lays a release that is not installed. With neither flag, the deployment whose checkout it
// is called in. At its end the Factory Center's hub moves, once, to the newest release a deployment here runs (#2676), then the
// launcher is renewed and the releases nothing uses are removed (#2679). Run again, it goes on from its record (train/upgrade-record.mjs). --from-hub: the hub's own start of it.
// 0 none failed, 1 one failed, the hub's move did, or the run could not start, 2 usage, 3 another run is live. docs/designs/updating.md
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { movedWords, obsoleteOf } from '../lib/deployment-obsolete.mjs';
import { holdLock, readJson, refuseRealHome, stateDir, tailOf, trainLock, upgradeLock, whatRuns } from '../lib/files.mjs';
import { letGo, markHeld, noteOf } from '../lib/lock.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { primaryCheckout, stateFolder } from '../lib/settings.mjs';
import { installedRelease, releasesDir, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { rtVersion } from '../lib/version.mjs';
import { ownersViews } from '../quality/views-owner.mjs';
import { bringHub, hubOps } from './catch-up.mjs';
import { quote } from './command-result.mjs';
import { isLaid } from './fetched-release.mjs';
import { inHand } from './ops/core/upgrade.mjs';
import { childEnv, discover, listed } from './ops/hub.mjs';
import { copiesOn, install, LAY_MS, NEWEST_MS } from './release-fetch.mjs';
import { prune } from './release-prune.mjs';
import { cloudOf, installedCopy } from './update-changes.mjs';
import { closeRepair, completeRepair, openRepair, unfit, workspaceAt } from './update-repair.mjs';
import { beginUpgrade, endUpgrade, LATER_STAGES, readUpgrade, savedSession, SESSION_MARK, setEntry, UPDATER_STAGES } from './upgrade-record.mjs';
import { runUpgrade } from './upgrade-start.mjs';

/**
 * @typedef {import('./upgrade-record.mjs').Entry} Entry
 * @typedef {import('./upgrade-record.mjs').Stage} Stage
 * @typedef {import('./upgrade-record.mjs').Waits} Waits
 * @typedef {{ id: string, deployment: string | null, system: string, copy: string, root: string, why: string | null }} Deployment
 *   copy: its dispatcher's worktree, which holds what it runs; root: its primary checkout; why: what keeps it from being read
 * @typedef {{ home: string, env: NodeJS.ProcessEnv, to: string, by: import('./upgrade-record.mjs').By, session: string | undefined, lock: number, stopped: NodeJS.Signals | null, child: import('node:child_process').ChildProcess | null }} Run
 *   env: with no deployment's setting in it; session: the Claude session that started it (#2678)
 * @typedef {{ code: number | null, ended: string, last: string, json: any }} Ended  ended: how, in words; last: its last line; json: its last JSON line
 * @typedef {{ done: string } | { why: string } | { stage: Stage, from: string, begun: boolean, resumed: boolean }} Plan
 *   begun: an earlier run began it, so its steps since `from` are owed; resumed: to this same release, at its own stage
 */

const USAGE = 'usage: rt upgrade [--deployment <name> | --all] [--to v<version>] [--dry-run]';
/** A journal step or a catch-up; the updater's own parts each have their own limit. */
const STEP_MS = 30 * 60_000;
const HOP_MS = 5 * 60_000;
/** Another deployment's activation, which the hub's move waits for. */
const ACTIVATION_MS = 10 * 60_000;
const FOLLOW_MS = 500;
const TAIL_BYTES = 4000;
/** The installer runs one at a time, and the hub's own check may be fetching. */
const INSTALLER_BUSY = 'another install ';
const INSTALLER_NAP_MS = 2000;
const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

const say = (/** @type {string} */ line) => console.log(line);
/** @param {string} id */
const resume = (id) => `rt upgrade --deployment ${id}`;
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

/** What runs at a deployment, as it waits for it. @param {{ home: string, env: NodeJS.ProcessEnv }} u @param {Deployment} d @returns {Waits | null} */
function busyWith({ home, env }, { deployment }) {
  const reasons = whatRuns({ home, env, deployment });
  if (!reasons.length) return null;
  const lock = trainLock(stateDir(home, deployment));
  const train = fs.existsSync(lock) ? Number(readJson(lock)?.train) || null : null;
  return { for: 'run', what: train ? `train #${train}` : reasons[0].split(':')[0].replace(/ runs$/, ''), train };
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
 * the checkout, would roll back. @param {{ home: string, env: NodeJS.ProcessEnv, to: string }} u @param {Deployment} d @returns {Waits | null}
 */
function heldBy(u, d) {
  const busy = busyWith(u, d);
  if (busy) return busy;
  const merged = heldIn(d.root);
  if (merged === null || compareReleases(merged, u.to) <= 0) return null;
  return { for: 'other', what: `${merged}, past ${u.to} and in its checkout already, to be activated by its next tick`, train: null };
}

/**
 * Where a deployment goes on. One on the target or past it with nothing begun is done, and none goes back. What was begun owes
 * every step from the release that ran before, one a tick has activated by itself too: past the target, the steps after an
 * activation; else its own stage while its release still runs there, or the updater, which finds its own pull request.
 * @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was @param {string} to @returns {Plan}
 */
export function planOf(d, was, to) {
  if (d.why) return { why: d.why };
  const runs = /** @type {string} */ (runsNow(d));
  const past = compareReleases(runs, to);
  const begun = was && was.state !== 'updated' && (was.stage !== null || (was.from ?? runs) !== runs) ? was : null;
  if (!begun) return past >= 0 ? { done: runs } : { stage: 'trial', from: runs, begun: false, resumed: false };
  const from = begun.from ?? runs;
  if (past > 0) return { stage: LATER_STAGES[0], from, begun: true, resumed: true };
  const later = LATER_STAGES.some((s) => s === begun.stage);
  const same = begun.to === to && (!later || past === 0);
  return { stage: same && begun.stage ? begun.stage : 'trial', from, begun: true, resumed: same };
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
  if (code === 3) return busyWith(u, d) ?? { for: 'run', what: out.why, train: null };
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
  const at = trialAt(u, d);
  if (at?.kept.repair) (itsOwn(u, d) ? completeRepair : closeRepair)(at);
}

/** Its own session goes on after a run that stopped short, so what it commits next is a repair again. @param {Run} u @param {Deployment} d */
function repairAgain(u, d) {
  const at = itsOwn(u, d) && inHand(readUpgrade(u.home)?.deployments[d.id]) ? trialAt(u, d) : null;
  if (at && !at.kept.repair && !unfit(at)) openRepair(at);
}

/** A failure's own trial, on record for the button that hands it over. @param {Run} u @param {Deployment} d @param {Partial<Entry>} ended @returns {Partial<Entry>} */
function withTrial(u, d, ended) {
  const at = ended.state === 'failed' && REPAIRED.some((s) => s === (ended.stage ?? entryOf(u, d).stage)) ? trialAt(u, d) : null;
  return { ...ended, trial: at && { path: at.path, branch: at.branch } };
}

/** The release's updater on this checkout, its state read from its last line and never from its exit. @param {Run} u @param {Deployment} d @returns {Promise<Partial<Entry>>} */
async function update(u, d) {
  /** @type {string[]} */
  const links = [];
  const r = await step(u, d, [process.execPath, inRelease(u, 'train', 'update.mjs'), '--root', d.root, '--to', `v${u.to}`, '--unattended', '--json'], {
    limitMs: 0,
    onLine: (line) => {
      const stage = UPDATER_STAGES.find((s) => line === `stage: ${s}`);
      if (stage) begins(u, d, stage);
      links.push(...(line.match(/https?:\/\/[^\s)]+\/pull\/\d+/g) ?? []));
    },
  });
  const out = r.json;
  const stage = UPDATER_STAGES.find((s) => s === out?.stage);
  if (!stage || !['updated', 'waiting', 'failed'].includes(out.state)) return { state: 'failed', why: `the updater ended with no answer: ${stopOf(r)}`, command: resume(d.id) };
  const had = entryOf(u, d).pr;
  const pr = out.pr ? { number: out.pr, url: links.find((l) => l.endsWith(`/pull/${out.pr}`)) ?? (had?.number === out.pr ? had.url : null) } : had;
  // Its own command starts the updater alone, and this one goes on after it too.
  const command = out.state === 'updated' ? null : out.command && !/\bupdate\.mjs\b/.test(out.command) ? out.command : resume(d.id);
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
  const r = await step(u, d, [process.execPath, inRelease(u, 'train', 'catch-up.mjs'), '--repo', d.root, '--to', u.to]);
  return r.code === 0 ? null : stopOf(r);
}

/** What follows an activation, in order, each null once done, else why it stopped. @type {Record<typeof LATER_STAGES[number], (u: Run, d: Deployment, from: string) => Promise<string | null>>} */
const LATER = {
  'node-link': linkNode,
  'journal-tables': (u, d, from) => journal(u, d, from, 'journal-tables'),
  'journal-views': (u, d, from) => journal(u, d, from, 'journal-views'),
  'catch-up': catchUp,
};

/** The stages from `at` on, a journal's only where it is BigQuery or that is not read. @param {{ env: NodeJS.ProcessEnv }} u @param {Deployment} d @param {number} at */
const laterOf = (u, d, at) => LATER_STAGES.slice(at).filter((s) => !s.startsWith('journal-') || cloudOf(d.copy, u.env) !== false);

/** One deployment from where it stands to its end, or to what it waits for. @param {Run} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
async function upgradeOne(u, d, was) {
  const plan = planOf(d, was, u.to);
  if (!('stage' in plan)) return set(u, d, settled(d, plan));
  const { stage, from, resumed } = plan;
  if (!resumed) fs.rmSync(logOf(u, d), { force: true });
  let at = LATER_STAGES.findIndex((s) => s === stage);
  if (at < 0) {
    repairSaid(u, d);
    const waits = heldBy(u, d);
    if (waits) return set(u, d, { state: 'waiting', waits, command: resume(d.id) });
    begins(u, d, stage);
    const ended = await update(u, d);
    if (ended.state !== 'updated') {
      set(u, d, withTrial(u, d, ended));
      return repairAgain(u, d);
    }
    set(u, d, { pr: ended.pr, trial: null });
    at = 0;
  }
  for (const next of laterOf(u, d, at)) {
    begins(u, d, next);
    const why = await LATER[next](u, d, from);
    if (why) return set(u, d, { state: 'failed', why, command: resume(d.id) });
  }
  set(u, d, { state: 'updated', stage: null, to: runsNow(d) ?? u.to });
}

/** The end of a deployment with nothing to run. @param {Deployment} d @param {{ done: string } | { why: string }} plan @returns {{ state: 'updated' | 'failed', why: string | null, command: string | null }} */
const settled = (d, plan) => ('done' in plan ? { state: 'updated', why: null, command: null } : { state: 'failed', why: plan.why, command: resume(d.id) });

/** @param {Entry} e */
const waitWords = ({ waits, pr }) => `waiting${waits?.for === 'other' ? ':' : ' for'} ${waits?.what}${pr?.url && waits?.for === 'owner' ? ` (${pr.url})` : ''}`;

/** An entry in words, by its state. @param {Entry} e @returns {Record<Entry['state'], string>} */
const wordsOf = (e) => ({
  queued: 'not begun',
  running: `at ${e.stage}`,
  updated: `updated, on ${e.to}${e.note ? `; ${e.note}` : ''}`,
  waiting: waitWords(e),
  failed: `failed${e.stage ? ` at ${e.stage}` : ''}: ${e.why}${e.stage ? `; its log: ${e.log}` : ''}`,
});

/** @param {string} id @param {Entry} e */
function endLine(id, e) {
  const itself = e.state === 'waiting' && e.waits?.for === 'run' && e.by === 'person' ? '; once it has ended a running hub goes on by itself, or' : ';';
  const then = e.command === resume(id) ? '' : `, then ${resume(id)}`;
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
  const blank = { stage: null, from: null, to: u.to, by: u.by, waits: null, pr: null, why: null, command: null, note: null, log: logOf(u, d), tail: null, trial: null, session: savedSession(own) };
  if ('done' in plan) return { ...blank, ...settled(d, plan), from: plan.done, to: plan.done };
  const kept = was && { pr: was.pr, note: was.note, tail: was.tail };
  if ('why' in plan) return { ...blank, ...(was?.state === 'updated' ? {} : { ...kept, stage: was?.stage ?? null }), from: was?.from ?? null, to: was?.to ?? u.to, ...settled(d, plan) };
  return { ...blank, ...(plan.resumed ? kept : {}), stage: plan.begun ? plan.stage : null, state: 'queued', from: plan.from };
}

/** Before the run's end is on record: the hub it starts reads this run as live, and starts none beside it. @param {Run} u @returns {Promise<boolean>} */
async function moveHub({ home, env }) {
  const hub = await bringHub({ home, dryRun: false, inPage: false, ops: hubOps({ home, env, waitMs: ACTIVATION_MS }) }).catch((error) => ({ ok: false, line: error instanceof Error ? error.message : String(error) }));
  if (hub) say(`the Factory Center hub: ${scrub(hub.line)}`);
  return hub?.ok !== false;
}

/** A launcher's own number; null for a file that is not ours, a link among them, and for one that says none. @param {string} file */
function launcherAt(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const text = fs.readFileSync(file, 'utf8');
  const number = /^# @rt-launcher@$/m.test(text) ? /^ *launcher=(\d+)$/m.exec(text) : null;
  return number && Number(number[1]);
}

/** The launcher under each of its names, brought to the release's newer one by a rename, so a sh that runs the old file reads on in it. @param {string} home @param {string} release its system folder @returns {string[]} */
export function renewLauncher(home, release) {
  const from = path.join(release, 'bin', 'rt');
  const next = launcherAt(from);
  return ['rt', 'rational-trains'].flatMap((name) => {
    const file = path.join(home, '.local', 'bin', name);
    const has = launcherAt(file);
    if (next === null || has === null || has >= next) return [];
    const beside = path.join(path.dirname(refuseRealHome(file)), `.${name}.${process.pid}`);
    try {
      fs.copyFileSync(from, beside);
      fs.chmodSync(beside, 0o755);
      fs.renameSync(beside, file);
    } finally {
      fs.rmSync(beside, { force: true });
    }
    return [`${file}: launcher ${has} → ${next}`];
  });
}

/** After a run in which no deployment failed: neither of these is ever the upgrade's failure. @param {Run} u @param {boolean} moved the hub too */
function tidy(u, moved) {
  try {
    if (moved) renewLauncher(u.home, inRelease(u)).forEach(say);
  } catch (error) {
    say(`the launcher stays as it was: ${error instanceof Error ? error.message : error}`);
  }
  for (const line of prune({ home: u.home, env: u.env, held: true }).lines) say(`rt prune: ${scrub(line)}`);
}

/** A deployment whose failed update a session has in hand is that session's alone to run (#2678). @param {{ session: string | undefined }} u @param {Deployment[]} asked @param {Record<string, import('./upgrade-record.mjs').Shown>} before */
function mayRun({ session }, asked, before) {
  const theirs = asked.filter(({ id }) => inHand(before[id]) && before[id].session?.id !== session);
  for (const { id } of theirs) say(`${id}: a Claude session works on it since ${before[id].session?.since}, and nothing was run for it: ${before[id].session?.attach}`);
  return asked.filter((d) => !theirs.includes(d));
}

/** @param {{ home: string, env: NodeJS.ProcessEnv, to: string, by: Run['by'], session: string | undefined, picks: Deployment[], all: Deployment[] }} o @returns {Promise<number>} */
async function upgradeAll({ picks: asked, all, ...o }) {
  const file = refuseRealHome(upgradeLock(o.home));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = holdLock(file);
  if (lock == null) return (console.error(`rt upgrade: ${liveRun(o.home) ?? 'another run has just ended: run this again'}`), 3);
  markHeld(lock, { to: o.to, by: o.by, since: new Date().toISOString() });
  /** @type {Run} */
  const u = { ...o, lock, stopped: null, child: null };
  endOnSignal(u);

  const before = readUpgrade(u.home)?.deployments ?? {};
  const picks = mayRun(u, asked, before);
  if (asked.length && !picks.length) return (letGo(lock), 3);
  const plans = picks.map((d) => ({ d, was: before[d.id], plan: planOf(d, before[d.id], u.to) }));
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

  const ended = picks.map((d) => ({ id: d.id, e: entryOf(u, d) }));
  for (const { id, e } of ended) say(endLine(id, e));
  return !moved || ended.some(({ e }) => e.state === 'failed') ? 1 : 0;
}

/** @param {{ home: string, env: NodeJS.ProcessEnv, to: string }} u @param {Deployment} d @param {import('./upgrade-record.mjs').Shown | undefined} was */
function planLine(u, d, was) {
  const plan = planOf(d, was, u.to);
  if ('done' in plan) return `${d.id}: on ${plan.done} already, nothing to run`;
  if ('why' in plan) return `${d.id}: cannot start: ${plan.why}`;
  const later = LATER_STAGES.findIndex((s) => s === plan.stage);
  const waits = later < 0 ? heldBy(u, d) : null;
  const words = { 'node-link': 'the Node link', 'journal-tables': "its journal's tables", 'journal-views': 'and views, where this hop names them', 'catch-up': 'the catch-up' };
  const after = laterOf(u, d, Math.max(0, later)).map((s) => words[s]);
  const steps = [...(later < 0 ? [`its update (${UPDATER_STAGES.slice(UPDATER_STAGES.findIndex((s) => s === plan.stage)).join(', ')})`] : []), ...after].join(', ');
  return `${d.id}: ${plan.from} → ${u.to}${waits ? `, waiting for ${waits.what} as it stands now` : ''}${plan.resumed ? `, going on from ${plan.stage}` : ''}: ${steps}`;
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

/** @param {string[]} argv */
function argsOf(argv) {
  try {
    const { values: a } = parseArgs({ args: argv, options: { deployment: { type: 'string' }, all: { type: 'boolean' }, to: { type: 'string' }, 'dry-run': { type: 'boolean' }, checkout: { type: 'string' }, 'from-hub': { type: 'boolean' } } });
    const to = a.to?.replace(/^v/, '');
    return (a.all && a.deployment !== undefined) || (to !== undefined && !isRelease(to)) ? null : { ...a, to };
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

/** @param {NonNullable<ReturnType<typeof argsOf>>} a @param {{ picks: Deployment[], live: Deployment[] }} on @returns {Promise<number>} */
async function start(a, { picks, live }) {
  const home = os.homedir();
  const { RT_VERSION: named, [SESSION_MARK]: session, ...env } = childEnv(process.env);
  const dry = Boolean(a['dry-run']);
  const busy = dry ? null : liveRun(home);
  if (busy) return (console.error(`rt upgrade: ${busy}`), 3);
  const u = { home, env, to: await targetOf({ home, env }, a.to) };
  const before = readUpgrade(home)?.deployments ?? {};
  const idle = picks.every((d) => 'done' in planOf(d, before[d.id], u.to));
  if (!idle) await lay(u, dry);
  if (!idle && handsOver(home, u.to, named)) {
    const flags = ['dry-run', 'from-hub'].filter((f) => a[/** @type {'dry-run' | 'from-hub'} */ (f)]).map((f) => `--${f}`);
    return runUpgrade({ ...u, env: { ...env, [SESSION_MARK]: session }, args: [...(a.all ? ['--all'] : ['--deployment', picks[0].id]), ...flags] });
  }
  if (!dry) return upgradeAll({ ...u, by: a['from-hub'] ? 'hub' : 'person', session, picks, all: live });
  for (const d of picks) say(planLine(u, d, before[d.id]));
  say('--dry-run: nothing was changed');
  return 0;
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
