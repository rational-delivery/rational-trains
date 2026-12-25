#!/usr/bin/env node
// @ts-check
// node rational-trains/train/lane-stop.mjs --car <n> --pid <p> [--reason ceiling|wait|stuck] [--train <T>]
// Exit 0 stopped, 3 refused (nothing signalled), 64 usage, 1 an error.
// #1588: only a group lane-run.mjs registered for that car at its start, never by its folder (G1).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain, runMain } from '../cloud-reviewer/lib/main.mjs';
import { readJson, stateDir } from '../lib/files.mjs';
import { endTree, leaderOver, processRows, stopOwned, treeOf } from '../lib/supervise.mjs';
import { commandPush, notify } from './notify.mjs';

export const EXIT = Object.freeze({ stopped: 0, error: 1, refused: 3, usage: 64 });
export const REASONS = Object.freeze({ ceiling: 'past its step ceiling', wait: 'a wait the lane watch flagged', stuck: "stuck, by the conductor's call" });
const OVERDUE_MS = 60_000;
const MIN = 60_000;

export const registryOf = (dir = stateDir()) => path.join(dir, 'lane-groups');
/** @param {number} car */
export const ownerOf = (car) => `car:${Number(car)}`;

/** @typedef {{ car: number, pid: number, minutes: number, ceilingMinutes: number | null, overdue: boolean }} LaneGroup */

/**
 * The groups registered for a car whose leader still runs: its age, its ceiling, and whether its supervisor let it pass.
 * @param {{ registry?: string, rows?: import('../lib/supervise.mjs').Row[] | null, now?: number }} [o] @returns {LaneGroup[]}
 */
export function laneGroups({ registry = registryOf(), rows = processRows(), now = Date.now() } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(registry).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const r = readJson(path.join(registry, name), null);
    const car = /^car:([1-9][0-9]*)$/.exec(String(r?.owner ?? ''))?.[1];
    const leader = rows?.find((x) => x.pid === r?.pid);
    const at = Date.parse(r?.at ?? '');
    if (!car || !leader || !r.started || leader.started !== r.started || !Number.isFinite(at)) return [];
    const deadline = Date.parse(r.deadline ?? '');
    const has = Number.isFinite(deadline);
    return [{ car: Number(car), pid: r.pid, minutes: Math.floor((now - at) / MIN), ceilingMinutes: has ? Math.round((deadline - at) / MIN) : null, overdue: has && now > deadline + OVERDUE_MS }];
  });
}

/** @param {number | null} train @param {number} car @param {string} text */
const blockPush = (train, car, text) => notify({ source: 'lane-stop', kind: 'stall', severity: 'action', train, car, text }, { push: commandPush(text, { urgent: true, noTopic: true }) });

/**
 * The car's notice of a stopped group: one journal row and one push, its pid, age and reason alone, never its command.
 * @param {{ train?: number | null, car: number, pid: number, minutes: number | null, reason: string, tell?: typeof blockPush }} o
 */
export function stopNotice({ train = null, car, pid, minutes, reason, tell = blockPush }) {
  const text = `⛔ BLOCK${train ? ` #${train}` : ''} car #${car}: its command group (pid ${pid}${minutes == null ? '' : `, ${minutes} min`}) was stopped, ${reason}. Re-route the car or block it.`;
  try {
    tell(train, car, text);
  } catch (error) {
    process.stderr.write(`lane-stop: the notice was not sent (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]})\n`);
  }
}

/**
 * TERM, then KILL after `graceMs`, to a group registered for `car` and the groups its processes started (PR #1613's C1);
 * refused, it signals nothing and says why. `pid` is the group's leader or a process inside it (#2340).
 * @param {{ car: number, pid: number, reason?: keyof typeof REASONS, train?: number | null, registry?: string, graceMs?: number, now?: number, self?: number, tell?: typeof blockPush }} o
 * @returns {Promise<{ exit: number, line: string }>}
 */
export async function laneStop({ car, pid, reason = 'stuck', train = null, registry = registryOf(), graceMs = 5000, now = Date.now(), self = process.pid, tell = blockPush }) {
  const leader = leaderOver(registry, pid) ?? pid;
  const at = Date.parse(readJson(path.join(registry, `${leader}.json`), null)?.at ?? '');
  const tree = treeOf(leader);
  const r = await stopOwned(registry, { pid: leader, owner: ownerOf(car), graceMs, self });
  if (!r.stopped) return { exit: EXIT.refused, line: `lane-stop: refused for car #${car}: ${r.refused}; nothing was signalled` };
  await endTree(leader, tree, graceMs);
  const minutes = Number.isFinite(at) ? Math.floor((now - at) / MIN) : null;
  stopNotice({ train, car, pid: leader, minutes, reason: REASONS[reason], tell });
  return { exit: EXIT.stopped, line: `lane-stop: car #${car}'s group ${leader} stopped (${r.killed ? 'TERM, then KILL' : 'TERM'}), ${REASONS[reason]}` };
}

/** @param {string | undefined} v */
const whole = (v) => (/^[1-9][0-9]{0,9}$/.test(v ?? '') ? Number(v) : 0);

/** @param {string[]} argv @returns {{ car: number, pid: number, reason: keyof typeof REASONS, train: number | null } | string} the stop, or why it is none */
export function parseStop(argv) {
  const { values: a } = parseArgs({ args: argv, options: { car: { type: 'string' }, pid: { type: 'string' }, reason: { type: 'string' }, train: { type: 'string' } }, strict: true });
  if (!whole(a.car) || !whole(a.pid)) return '--car and --pid are whole numbers above 0';
  if (a.reason != null && !Object.hasOwn(REASONS, a.reason)) return `--reason is one of ${Object.keys(REASONS).join(', ')}`;
  if (a.train != null && !whole(a.train)) return "--train is the train's issue number";
  return { car: whole(a.car), pid: whole(a.pid), reason: /** @type {keyof typeof REASONS} */ (a.reason ?? 'stuck'), train: a.train ? whole(a.train) : null };
}

/** @param {string[]} argv */
async function main(argv) {
  let s;
  try {
    s = parseStop(argv);
  } catch (error) {
    s = /** @type {Error} */ (error).message;
  }
  if (typeof s === 'string') {
    process.stderr.write(`lane-stop: ${s}\n`);
    return EXIT.usage;
  }
  const r = await laneStop(s);
  process.stdout.write(`${r.line}\n`);
  return r.exit;
}

if (isMain(import.meta.url)) {
  runMain('lane-stop', async () => {
    process.exitCode = await main(process.argv.slice(2));
  }, { what: 'nothing was stopped' });
}
