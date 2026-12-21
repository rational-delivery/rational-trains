// @ts-check
// #2307: the stops that wait for the owner, one file each in the state folder: written by their producers (quality/gh.mjs,
// train/lane-block.mjs), read by the snapshot alone, which the views read.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { holdWords } from '../quality/gh/limit.mjs';
import { deploymentOf, readJson, stateDir, underTest } from './files.mjs';

/** One file a stop, so two writers never rewrite one file. */
export const STOPS_DIR = 'stops';
const SNAPSHOT_FILE = 'snapshot.json';
const KINDS = Object.freeze(['blocked', 'refused', 'limit']);

/**
 * The host-neutral contract a producer writes and the snapshot alone reads; `pid` names the process a `limit` stands in,
 * gone with it.
 * @typedef {{ kind: 'blocked' | 'refused' | 'limit', deployment: string | null, train: number | null, car: number | null, tool: string | null, what: string, since: string, action: string, pid: number | null }} Stop
 */

/** @param {Pick<Stop, 'kind' | 'train' | 'car' | 'pid'>} s */
export const stopId = (s) => (s.kind === 'limit' ? `limit-${s.pid}` : `${s.kind}-${s.train}-${s.car ?? 'train'}`);

/** @param {string} dir @param {string} id */
const fileOf = (dir, id) => path.join(dir, STOPS_DIR, `${id}.json`);

/** @param {any} s @returns {s is Stop} */
const valid = (s) => KINDS.includes(s?.kind) && typeof s.what === 'string' && typeof s.since === 'string' && typeof s.action === 'string' && (s.train === null || Number.isInteger(s.train));

/** A stop said again is a new one, its `since` now: an older one a hand-back ended never hides it. @param {Stop} stop @param {{ dir?: string }} [o] */
export function recordStop(stop, { dir = stateDir() } = {}) {
  const file = fileOf(dir, stopId(stop));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, JSON.stringify(stop));
  fs.renameSync(part, file);
  return file;
}

/** @param {(s: Stop) => boolean} which @param {{ dir?: string }} [o] @returns {Stop[]} the stops cleared */
export function clearStops(which, { dir = stateDir() } = {}) {
  const gone = readStops(dir).filter(({ stop }) => which(stop));
  for (const { file } of gone) fs.rmSync(file, { force: true });
  return gone.map(({ stop }) => stop);
}

/** @param {string} dir */
function readStops(dir) {
  let names = /** @type {string[]} */ ([]);
  try {
    names = fs.readdirSync(path.join(dir, STOPS_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  return names.map((n) => ({ file: path.join(dir, STOPS_DIR, n), stop: readJson(path.join(dir, STOPS_DIR, n), null) })).filter((r) => valid(r.stop));
}

/** @param {number} pid */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {any} */ (error)?.code === 'EPERM';
  }
};

/** Every standing stop, oldest first; a limit whose process died is reconciled away here, its file removed. @param {string} dir @param {{ isAlive?: (pid: number) => boolean }} [o] @returns {Stop[]} */
export function standingStops(dir, { isAlive = alive } = {}) {
  const live = (/** @type {Stop} */ s) => s.pid == null || isAlive(s.pid);
  const all = readStops(dir);
  for (const { file, stop } of all) if (!live(stop)) fs.rmSync(file, { force: true });
  return all.map(({ stop }) => stop).filter(live).sort((a, b) => a.since.localeCompare(b.since));
}

/**
 * The snapshot's waits from the standing stops: a lane's or the conductor's on its running train until a newer hand-back,
 * the car's merge or its detaching; a limit on its train, else on `fallback` (the running train, else the next ready). One
 * with no train to hold is no wait.
 * @param {Stop[]} stops @param {{ train: number, state: string, ride?: { sub_issues?: number[] | null } | null, cars?: { car: number, state: string, hand_back?: { at: string | null } | null }[] }[]} trains @param {number | null} fallback
 */
export function stopWaits(stops, trains, fallback) {
  return stops.flatMap((s) => {
    const t = trains.find((x) => x.train === (s.train ?? (s.kind === 'limit' ? fallback : null)));
    if (!t || (s.kind !== 'limit' && t.state !== 'running')) return [];
    const car = s.car == null ? null : (t.cars ?? []).find((c) => c.car === s.car);
    // #2518: membership is read only with the sub-issues; unread, a car not listed may still ride.
    if (s.car != null && !car && Array.isArray(t.ride?.sub_issues)) return [];
    if (car && (['merged', 'closed'].includes(car.state) || String(car.hand_back?.at ?? '') > s.since)) return [];
    return [{ kind: s.kind, train: t.train, car: s.car, what: s.what, since: s.since, action: s.action, stop: stopId(s) }];
  });
}

/** A car's hand-back wait and its stop are one, whatever their kinds. @param {Record<string, any>} x @param {Record<string, any>} w */
const sameStop = (x, w) => x.train === w.train && x.car === w.car && (w.car == null ? x.kind === w.kind : ['blocked', 'refused'].includes(x.kind));

/**
 * #2518 C9: the stop waits `have` does not say yet; one it says already takes its place there when newer, so the newer
 * reason and time show. @param {Record<string, any>[]} waits @param {Record<string, any>[]} have
 */
export function newerStops(waits, have) {
  const added = [];
  for (const w of waits) {
    const i = have.findIndex((x) => sameStop(x, w));
    if (i < 0) added.push(w);
    else if (String(w.since) > String(have[i].since ?? '')) have[i] = w;
  }
  return added;
}

/**
 * #2518 C1: a carried wait list's stop waits give way to the hand-back each stood in for, read again from the carried car,
 * so a stop cleared since never takes the car's hand-back with it. @param {any[]} trains
 * @param {(hand: any, state: string, train: number, car: number) => Record<string, any> | null} handWait
 */
export const carriedWaits = (trains, handWait) => (/** @type {any} */ w) => {
  const c = w?.stop && w.car != null ? trains.find((t) => t?.train === w.train)?.cars?.find((/** @type {any} */ x) => x.car === w.car) : null;
  return !w?.stop ? [w] : [c ? handWait(c.hand_back ?? null, c.state, w.train, w.car) : null].filter((x) => x != null);
};

/** @param {string} dir @param {string} since */
const writtenSince = (dir, since) => String(fs.statSync(path.join(dir, SNAPSHOT_FILE), { throwIfNoEntry: false })?.mtime.toISOString() ?? '') > since;

/** The station's snapshot rewritten in a process of its own, so the sleeping tool never waits on it. @param {NodeJS.ProcessEnv} env */
function stationRefresh(env) {
  // Spawned, never imported: lane-block.mjs reaches gh.mjs through car-result.mjs.
  spawn(process.execPath, [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'train', 'lane-block.mjs'), '--refresh'], { env, detached: true, stdio: 'ignore' }).unref();
}

/**
 * The GitHub limit `quality/gh.mjs` sleeps through, said before the sleep; `clear()` on its answer or its failure, a death
 * reconciled by the reader; `limit` is which one and until when (#2288), `since` an earlier stop's of the same wait. Nothing under a test but in the folder it names. The train is RT_TRAIN, the step context its
 * caller gives.
 * @param {NodeJS.ProcessEnv} env @param {{ dir?: string, now?: () => number, tool?: string, refresh?: (env: NodeJS.ProcessEnv) => void, limit?: Parameters<typeof holdWords>[0], since?: string }} [o] @returns {{ clear: () => void, since: string } | null}
 */
export function limitStop(env, { dir, now = Date.now, tool = path.basename(process.argv[1] ?? 'gh'), refresh = dir ? () => {} : stationRefresh, limit = { kind: null, resource: null, until: null }, since = new Date(now()).toISOString() } = {}) {
  if (!dir && (underTest(process.env) || underTest(env))) return null;
  try {
    const at = dir ?? stateDir(undefined, deploymentOf(env));
    const train = Number(String(env.RT_TRAIN ?? '').replace(/^#/, '')) || null;
    const action = `nothing to run: ${tool} tries again by itself until GH_LIMIT_WAIT_MIN runs out; this leaves once GitHub answers or the tool ends`;
    recordStop({ kind: 'limit', deployment: deploymentOf(env) ?? null, train, car: null, tool, what: holdWords(limit, tool), since, action, pid: process.pid }, { dir: at });
    refresh(env);
    return {
      since,
      clear: () => {
        try {
          clearStops((s) => s.kind === 'limit' && s.pid === process.pid, { dir: at });
          // Only a snapshot written while it stood can show it.
          if (writtenSince(at, since)) refresh(env);
        } catch {
          // a stop left behind is reconciled once its process ends
        }
      },
    };
  } catch {
    return null;
  }
}
