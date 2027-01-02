#!/usr/bin/env node
// node rational-trains/train/heartbeat.mjs --train 616 [--lane 1=613 --lane 2=606] [--order 613,606,611] [--post]
// Never fails the session: the file is written even when the board cannot be read, since the beat says the conductor
// is alive. The load: IT ONLY REPORTS: it kills nothing, stops no lane and changes no budget; the gate holds a car.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { factoryAccount, portsAt, productHost, valueOf } from '../lib/code-host/hosts.mjs';
import { hostRunner, restTracker } from './gh-bounded.mjs';
import { settled } from './push-verdict.mjs';
import { chainReading, hostGap, readClock, sleptText, slewOf } from './host-clock.mjs';
import { runner } from '../lib/command-result.mjs';
import { readStore, reasonOf, storeWords } from './git-store.mjs';
import { coresOf, laneWorkers } from './lane-budget.mjs';
import { boardOn } from '../quality/board.mjs';
import { primeStatuses, readStatus, writtenStatuses } from '../quality/statuses.mjs';
import { updateTrainStatus } from '../quality/train-status.mjs';
import { heartbeatFile, lanesFile, parseOrder, stateDir } from './beat-file.mjs';
import { heartbeatLeases } from './lease.mjs';
import { parkedCars } from './queue-authority.mjs';
import { heldPast } from './queue-held.mjs';
import { config } from '../lib/config.mjs';
import { HANDED_ON, loadSettings, namesOf } from '../lib/settings.mjs';
import { productRoot } from '../lib/system-root.mjs';
import { readJson } from '../lib/files.mjs';
import { accountsOf, pickAccount } from './usage.mjs';
import { writeSnapshot } from './snapshot.mjs';
import { notifyCmd } from './signal.mjs';
import { closeoutFailing, readTrainReviews } from '../quality/train-reviews.mjs';
import { FAILURES, fixPushes, loopLine, loopPast } from '../cloud-reviewer/lib/ladder.mjs';
import { cachedRounds } from '../cloud-reviewer/lib/round-loader.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';
import { branchPushes } from '../quality/reviews.mjs';
import { isMain } from '../lib/main.mjs';
import { NAMES } from '../lib/reviewers.mjs';
import { pushUnanswered, watchLanes, watchLines } from './lane-watch.mjs';

export { heartbeatFile, lanesFile };

/** Null with one account, or with none readable. @param {NodeJS.ProcessEnv} [env] @returns {string | null} */
export function accountNow(env = process.env) {
  try {
    const accounts = accountsOf(env);
    return accounts.length > 1 ? pickAccount(accounts, { configDir: env.CLAUDE_CONFIG_DIR ?? null, env }).name : null;
  } catch {
    return null;
  }
}


/** A temp file, then a rename: a reader never sees half a heartbeat. */
export function writeWhole(file, value) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Math.random().toString(36).slice(2)}`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

/** Null when it is neither. */
export function parseLane(text) {
  const m = String(text).match(/^\s*(\d+)\s*=\s*#?(\d+)\s*$/);
  return m ? [m[1], Number(m[2])] : null;
}

export function nextLanes(previous, named, statuses) {
  const lanes = { ...previous, ...named };
  for (const [lane, car] of Object.entries(lanes)) if (statuses[car] === 'Done') delete lanes[lane];
  return lanes;
}

/**
 * #2136: a lane's car the read copy calls Done, read again by `fresh`: `lanes` keeps an unread one's lane, `seen` (the
 * summary's) takes every Status read again and the copy's for an unread one.
 */
async function doneConfirmed(lanes, statuses, fresh) {
  const cars = Object.values(lanes).map(Number).filter((car) => statuses[car] === 'Done');
  if (!fresh || !cars.length) return { lanes: statuses, seen: statuses };
  const again = await fresh(cars).catch(() => null);
  if (!again) return { lanes: { ...statuses, ...Object.fromEntries(cars.map((car) => [String(car), 'unread'])) }, seen: statuses };
  return { lanes: { ...statuses, ...again }, seen: { ...statuses, ...again } };
}

/** With no board, the write store's Statuses (#2107); with a board its own read is current. */
const journalFresh = () => (boardOn() ? null : async (cars) => writtenStatuses(cars));

export function summary(statuses, lanes) {
  const cars = Object.keys(statuses).map(Number);
  const done = cars.filter((c) => statuses[c] === 'Done').length;
  const laneOf = Object.fromEntries(Object.entries(lanes).map(([lane, car]) => [car, lane]));
  const moving = cars.filter((c) => statuses[c] === 'In Progress' || statuses[c] === 'Ready for Deployment');
  const inProgress = byLane(moving.map((c) => ({ car: c, status: statuses[c], lane: laneOf[c] ?? null })));
  return { done, total: cars.length, inProgress, line: beatLine(done, cars.length, inProgress) };
}

const byLane = (inProgress) => [...inProgress].sort((x, y) => (x.lane != null ? Number(x.lane) : Infinity) - (y.lane != null ? Number(y.lane) : Infinity) || Number(x.car) - Number(y.car));

const beatLine = (done, total, inProgress) => `${done} of ${total} done; ${inProgress.length ? `in progress: ${inProgress.map((p) => `#${p.car}${p.lane != null ? ` (lane ${p.lane})` : ''}${p.status === 'Ready for Deployment' ? ' ready' : ''}${p.loop != null ? ` ${loopLine(p.loop)}` : ''}`).join(', ')}` : 'nothing in progress'}`;

/**
 * #2157: each in-progress car whose open PR's branch took more pushes after its last counted round than
 * RT_CAR_FIX_PUSHES_MAX, with its count; a count within it, or unknown, is absent. Never throws.
 * @param {number[]} cars @param {{ gh?: (args: string[]) => string, repo?: string, rounds?: (pr: number) => any[], pushes?: (branch: string) => any[] | null, max?: number | null }} [o]
 * @returns {Record<number, number>}
 */
export function carLoops(cars, { gh = hostRunner, repo, rounds = cachedRounds, pushes = (branch) => branchPushes({ repo: repo ?? config().repo, branch, gh }), max = null } = {}) {
  try {
    const wanted = cars.map(Number);
    if (!wanted.length) return {};
    const open = valueOf(portsAt(productHost(), repo ?? config().repo, { gh }).codeHost.prs({ state: 'open', own: true }, ['number', 'branch']));
    const limit = max ?? Number(loadSettings().get('carFixPushesMax'));
    /** @type {Record<number, number>} */
    const out = {};
    for (const p of open) {
      const car = carIssueOf({ branch: p.branch });
      if (!car || !wanted.includes(car)) continue;
      const c = fixPushes({ rounds: rounds(p.number), pushes: pushes(p.branch) });
      if (loopPast(c, limit)) out[car] = Number(c.count);
    }
    return out;
  } catch (error) {
    process.stderr.write(`heartbeat: the cars' fix pushes were not counted (${String(error?.message ?? error).split('\n')[0]}); the beat goes on\n`);
    return {};
  }
}

/** @param {ReturnType<typeof summary>} s @param {{ gh: (args: string[]) => string, loops?: (cars: number[]) => Record<number, number> | Promise<Record<number, number>> }} o */
async function withLoops(s, { gh, loops }) {
  const counts = await (loops ?? ((cars) => carLoops(cars, { gh })))(s.inProgress.map((p) => p.car));
  const inProgress = s.inProgress.map((p) => (counts[Number(p.car)] != null ? { ...p, loop: counts[Number(p.car)] } : p));
  return { ...s, inProgress, line: beatLine(s.done, s.total, inProgress) };
}

/** Never throws. */
export function hostSince(previous, clock, { from = previous?.at ?? null, to = new Date().toISOString() } = {}) {
  try {
    // A reading that is no reading is not kept: the next beat then has nothing to compare, and says nothing.
    if (!Number.isFinite(clock?.wallMs) || !Number.isFinite(clock?.monoMs)) return { clock: null, slept: null };
    const before = previous?.clock ?? null;
    const gap = hostGap(before, clock, { slew: before?.slew ?? 0 });
    const kept = { ...clock, slew: slewOf(gap, before?.slew ?? null) };
    // Another boot: no sleep to name, and the load's count must not take the time between as running.
    return { clock: kept, slept: gap?.sleptMs > 0 ? { from, to, sleptMs: gap.sleptMs } : null, ...(gap?.restarted ? { restarted: true } : {}) };
  } catch (error) {
    process.stderr.write(`heartbeat: the host's clocks were not compared (${String(error?.message ?? error).split('\n')[0]}); the beat goes on\n`);
    return { clock: null, slept: null };
  }
}

export const MAX_OVER_STEP_MS = 30 * 60 * 1000;

const readLoad = () => ({ avg: os.loadavg(), cores: coresOf() });

/** Never throws and acts on nothing; null when the reading is no reading. */
export function loadSince(previous, reading, { lanes = 0, now = new Date(), slept = null, restarted = false } = {}) {
  try {
    const [l1, l5, l15] = (reading?.avg ?? []).map(Number);
    const cores = Number(reading?.cores);
    if (![l1, l5, l15].every(Number.isFinite) || !(cores > 0)) return null;
    const n = Math.max(1, Math.floor(Number(lanes)) || 1);
    const before = Number(previous?.load?.overCoresMs) || 0;
    const since = previous?.at ? now.getTime() - new Date(previous.at).getTime() : NaN;
    const step = l15 > cores && !slept && !restarted && Number.isFinite(since) && since > 0 ? Math.min(since, MAX_OVER_STEP_MS) : 0;
    return { l1, l5, l15, cores, lanes: n, workers: laneWorkers({ cores, lanes: n }), overCoresMs: before + step };
  } catch (error) {
    process.stderr.write(`heartbeat: the load was not read (${String(error?.message ?? error).split('\n')[0]}); the beat goes on\n`);
    return null;
  }
}

export function loadText(load) {
  if (!load) return '';
  const f = (x) => x.toFixed(1);
  const lanes = load.lanes > 1 ? `${load.lanes} lanes × ${load.workers} test workers` : `one lane, ${load.workers} test workers`;
  const over = load.overCoresMs > 0 ? `; above the core count for ${Math.round(load.overCoresMs / 60000)} min of this train` : '';
  return `load ${f(load.l1)} ${f(load.l5)} ${f(load.l15)} / ${load.cores} cores; ${lanes}${over}`;
}

const BILLING_STREAK = 3;
const HOST_COMMAND = fileURLToPath(new URL('host.mjs', import.meta.url));

/** Whether the factory has an account of its own there; one that cannot be read is one too, and its own call then says why. @param {ReturnType<typeof productHost>} host */
function actsAsItself(host) {
  try {
    return factoryAccount(host) !== null;
  } catch {
    return true;
  }
}

/** The one command, which gets its token when it runs (#2960), under what named the product, the deployment and its account here. @param {string[]} args */
const ownCommand = (args) => ['env', ...HANDED_ON.flatMap((name) => (process.env[name] ? [`${name}=${process.env[name]}`] : [])), process.execPath, HOST_COMMAND, ...args];

/** What the installed watchdog, which holds no port, says of a train on the host: an issue's address, and the command that comments (#2914). @param {string} repo owner/name @param {number | string} train */
export function hostWords(repo, train, host = productHost()) {
  const comment = host.argv(repo).comment(train);
  return { issue: host.templates(repo).issue, comment: actsAsItself(host) ? ownCommand(comment.slice(1)) : comment };
}

export const pushedFile = (train, dir) => path.join(dir, `reviewer-push-${Number(train)}.json`);

function billingMessage(train, f) {
  const name = `${NAMES[f.key] ?? f.key}${f.closeOut ? ' (close-out)' : ''}`;
  const where = f.closeOut ? `${f.cars} briefs in a row of the close-out` : `${f.cars} cars in a row, since car ${f.from}`;
  const list = f.closeOut ? 'RT_CLOSEOUT_REVIEWERS' : 'RT_CAR_REVIEWERS';
  return `Train #${Number(train)}: ${name} failed for billing on ${where} (${FAILURES[f.why]}). Top its account up, or take it out of ${list}. ${f.gating ? 'It gates: its cars wait for it.' : 'It does not gate: its failures hold nothing.'}`;
}

/** #736: one push per train and reviewer, said once: a channel that took it, or none by choice, is not asked again. Never throws. */
export function billingPushes(train, failing, { dir = stateDir(), notify = notifyCmd } = {}) {
  try {
    const sent = readJson(pushedFile(train, dir), []);
    const id = (f) => `${f.key}${f.closeOut ? ' close-out' : ''}`;
    const due = (failing ?? []).filter((f) => (f.why === 'balance' || f.why === 'quota') && f.cars >= BILLING_STREAK && !sent.includes(id(f)));
    const said = due.filter((f) => settled(notify(billingMessage(train, f), { kind: 'billing' }))).map(id);
    if (said.length) writeWhole(pushedFile(train, dir), [...sent, ...said]);
    return said;
  } catch (error) {
    process.stderr.write(`heartbeat: the reviewers' push was not sent (${String(error?.message ?? error).split('\n')[0]}); the beat goes on\n`);
    return [];
  }
}

const called = (value) => (typeof value === 'function' ? value() : value);

/** Null when the reading throws. */
const taken = (value) => {
  try {
    return typeof value === 'function' ? value() : value;
  } catch (error) {
    process.stderr.write(`heartbeat: a clock was not read (${String(error?.message ?? error).split('\n')[0]}); the beat goes on\n`);
    return null;
  }
};

const lanesSetting = (trainLanes, previous) => (Number.isInteger(trainLanes) && trainLanes > 0 ? trainLanes : Number.isInteger(previous?.trainLanes) ? previous.trainLanes : null);
const orderSetting = (order, previous) => (Array.isArray(order) && order.length ? order : Array.isArray(previous?.order) ? previous.order : null);

/** The lane watch's share of a beat (#1585): its flags kept, its lines said, an unanswered flag pushed. */
function laneWatchOf(laneWatch, train, { previous, dir, ...o }) {
  if (!laneWatch) return { part: {}, lines: [], push: () => [] };
  const kept = laneWatch(Number(train), { ...o, dir });
  return { part: { laneWatch: kept }, lines: watchLines(kept), push: (push) => pushUnanswered(Number(train), kept.flags, previous?.laneWatch?.flags ?? [], { dir, ...(push ? { push } : {}) }) };
}

const STORE_TIMEOUT_MS = 30_000;
const productStore = () => readStore(productRoot(), { run: (cmd, args) => runner(cmd, args, { timeout: STORE_TIMEOUT_MS }) });

/** The shared git store's share of a beat (#2335): its empty objects kept, its lines said. Never throws. @param {(() => import('./git-store.mjs').Store) | null} read */
function gitStoreOf(read) {
  try {
    const store = read?.();
    if (!store?.empty.length) return { part: {}, lines: [] };
    const { count, heads, none } = storeWords(store);
    return { part: { gitStore: store }, lines: heads.length ? heads.map((h) => `${count}; ${h.name} broken: ${h.why}`) : [`${count}; ${none}`] };
  } catch (error) {
    return { part: {}, lines: [`not read (${reasonOf(error)})`] };
  }
}

/** #1873: a car held at the queue since before the last beat is held past one heartbeat. @param {{ at?: string } | null} previous */
const lastBeat = (previous) => (previous?.at ? { since: previous.at } : {});

/** By default both are taken after the board is read: a host that froze during the read would date them before the sleep. */
export async function beat(train, { named = {}, post = false, gh = hostRunner, tracker = null, readStatusImpl = readStatus, primeImpl = primeStatuses, statusImpl = updateTrainStatus, dir = stateDir(), now: givenNow = () => new Date(), clock: givenClock = readClock, load: givenLoad = readLoad, trainLanes = null, order = null, leasesImpl = (/** @type {{ train: number, statuses: Record<string, string> | null, since?: string }} */ { since, ...o }) => heartbeatLeases({ ...o, parked: () => parkedCars(o.train), held: async () => heldPast(o.train, since, { dir }), fresh: boardOn() ? null : async (cars) => writtenStatuses(cars) }), account = accountNow, systemName = () => namesOf(config).name, notify = notifyCmd, closeOut = (t) => closeoutFailing(readTrainReviews(t)), laneWatch = null, gitStore = null, blockPush = null, fresh = journalFresh(), loops = null } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const previous = readJson(heartbeatFile(train, dir), null);
  // Read before the board: a missing rational-trains.env is said as itself, never taken for an unreadable board.
  const repo = config().repo;
  const lists = tracker ?? restTracker(gh);
  /** @type {ReturnType<typeof summary> & { error?: string, account?: string, slept?: ReturnType<typeof hostSince>['slept'], load?: ReturnType<typeof loadSince>, leases?: string[], watch?: string[], store?: string[] }} */
  let s;
  /** Null when the board could not be read. */
  let read = null;
  try {
    const subs = valueOf(lists.carsOf(Number(train), ['number'])).map((c) => c.number);
    if (!boardOn()) primeImpl(subs);
    const statuses = Object.fromEntries(subs.map((n) => [n, readStatusImpl(n, { gh }).status ?? 'Todo']));
    read = statuses;
    const held = readJson(lanesFile(train, dir), {});
    const confirmed = await doneConfirmed({ ...held, ...named }, statuses, fresh);
    const lanes = nextLanes(held, named, confirmed.lanes);
    const counted = summary(confirmed.seen, lanes);
    s = await withLoops(counted, { gh, loops });
    writeWhole(lanesFile(train, dir), lanes);
  } catch (error) {
    // An unreadable board is not a silent conductor: the beat keeps the last summary and a lane named now.
    const lanes = { ...readJson(lanesFile(train, dir), {}), ...named };
    if (Object.keys(named).length) writeWhole(lanesFile(train, dir), lanes);
    // A lane's car not in the last summary is in progress too, so the watchdog can still see a stall.
    const laneCars = Object.entries(lanes).map(([lane, car]) => ({ car: Number(car), status: 'In Progress', lane }));
    const was = previous ?? { done: 0, total: 0, inProgress: [], line: 'no summary yet' };
    const inProgress = byLane([...(was.inProgress ?? []), ...laneCars.filter((p) => !(was.inProgress ?? []).some((q) => Number(q.car) === p.car))]);
    const added = inProgress.length > (was.inProgress ?? []).length;
    const line = added ? beatLine(was.done, was.total, inProgress) : String(was.line).replace(/ \(board unreadable\)$/, '');
    s = { done: was.done, total: was.total, inProgress, line: `${line} (board unreadable)`, error: String(error?.message ?? error).split('\n')[0] };
  }
  const store = gitStoreOf(gitStore);
  // Taken only now: the file's `at` and its reading are of one moment, neither from before a sleep in the board's read.
  const now = taken(givenNow) ?? new Date();
  const clock = taken(givenClock);
  const host = hostSince(previous, clock, { to: now.toISOString() });
  const lanesSet = lanesSetting(trainLanes, previous);
  const held = Object.keys(readJson(lanesFile(train, dir), {})).length;
  const load = loadSince(previous, taken(givenLoad), { lanes: lanesSet ?? held, now, slept: host.slept, restarted: Boolean(host.restarted) });
  const runOrder = orderSetting(order, previous);
  const sinceOf = new Map((previous?.inProgress ?? []).filter((p) => p?.since).map((p) => [Number(p.car), p.since]));
  const inProgress = (s.inProgress ?? []).map((p) => ({ ...p, since: sinceOf.get(Number(p.car)) ?? now.toISOString() }));
  const watched = laneWatchOf(laneWatch, train, { previous, dir, lanes: readJson(lanesFile(train, dir), {}), inProgress, now });
  const acct = called(account);
  // The installed watchdog reads no settings: its push's display name comes from here (#470), and its link and comment (#2914).
  const name = systemName();
  const file = { train: Number(train), at: now.toISOString(), repo, host: hostWords(repo, train), ...(name ? { systemName: name } : {}), ...s, inProgress, notifiedAt: null, ...(host.clock ? { clock: host.clock } : {}), ...(host.slept ? { slept: host.slept } : {}), ...(lanesSet ? { trainLanes: lanesSet } : {}), ...(load ? { load } : {}), ...(runOrder ? { order: runOrder } : {}), ...(acct ? { account: acct } : {}), ...watched.part, ...store.part };
  writeWhole(heartbeatFile(train, dir), file);
  s.watch = watched.lines;
  s.store = store.lines;
  watched.push(blockPush);
  if (acct) s.account = acct;
  if (host.slept) s.slept = host.slept;
  if (load) s.load = load;
  // Never fails the beat.
  try {
    const lines = await leasesImpl({ train: Number(train), statuses: read, ...lastBeat(previous) });
    if (lines.length) s.leases = lines;
  } catch (error) {
    s.leases = [`not reached (${reasonOf(error)}); they run out by themselves after their TTL`];
  }
  try {
    chainReading(clock, { dir, by: { by: 'heartbeat', train: Number(train) } });
  } catch (error) {
    process.stderr.write(`heartbeat: the host's chain of readings was not kept (${String(error?.message ?? error).split('\n')[0]}); the beat goes on\n`);
  }
  if (post) {
    let failing = [];
    try {
      failing = (await statusImpl(train, { post: true, beat: file }))?.failing ?? [];
    } catch (error) {
      s.line += ` (status comment not refreshed: ${String(error?.message ?? error).split('\n')[0]})`;
    }
    const closing = taken(() => closeOut(Number(train))) ?? [];
    billingPushes(train, [...failing, ...closing], { dir, notify });
  }
  return s;
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, lane: { type: 'string', multiple: true, default: [] }, post: { type: 'boolean', default: false }, 'train-lanes': { type: 'string' }, order: { type: 'string' } } });
  const trainLanes = a['train-lanes'] === undefined ? null : Number(a['train-lanes']);
  const order = a.order === undefined ? null : parseOrder(a.order);
  if (!Number(a.train) || (trainLanes !== null && !(Number.isInteger(trainLanes) && trainLanes > 0)) || (a.order !== undefined && !order)) {
    process.stderr.write('usage: heartbeat.mjs --train N [--lane 1=613 ...] [--train-lanes L] [--order 613,606,...] [--post]\n');
    process.exit(2);
  }
  const parsed = a.lane.map((l) => [l, parseLane(l)]);
  for (const [l] of parsed.filter(([, p]) => !p)) process.stderr.write(`heartbeat: --lane ${l} is not <lane>=<car>; ignored\n`);
  const named = Object.fromEntries(parsed.filter(([, p]) => p).map(([, p]) => p));
  try {
    const s = await beat(Number(a.train), { named, post: a.post, trainLanes, order, laneWatch: watchLanes, gitStore: productStore });
    console.log(`== heartbeat #${a.train}: ${s.line}${s.load ? `; ${loadText(s.load)}` : ''}${s.account ? `; Claude account ${s.account}` : ''}${s.slept ? `; the host slept for ${sleptText(s.slept.sleptMs)} since the last beat (${s.slept.from} to ${s.slept.to})` : ''}`);
    for (const line of s.leases ?? []) console.log(`== lease: ${line}`);
    for (const line of s.store ?? []) console.log(`!! git store: ${line}`);
    for (const line of s.watch ?? []) console.log(`== lane watch: ${line}`);
  } catch (error) {
    console.log(`== heartbeat #${a.train} failed (${String(error?.message ?? error).split('\n')[0]}); the session goes on`);
  }
  await writeSnapshot({ by: 'heartbeat', train: Number(a.train) });
}
