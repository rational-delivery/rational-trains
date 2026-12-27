#!/usr/bin/env node
// node rational-trains/train/lane-budget.mjs --lanes N [--cores C]: the RT_TEST_WORKERS line for each lane's
// brief, cores ÷ lanes, floor 2, never above vite.config.mjs's own pin.
import os from 'node:os';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { oldSwitchName, readSwitch, switchName } from '../lib/env-names.mjs';

/** Must equal the app's vite.config.mjs pin (a test holds the two together). */
export const CONFIG_PIN = '50%';
export const LANE_FLOOR = 2;
export const ENV = switchName('TEST_WORKERS');
/** A product's Vite config on a copy older than #608 reads only this name, so the brief's line sets both. */
const OLD_ENV = oldSwitchName('TEST_WORKERS');

export const coresOf = () => (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length);

/** Vitest 4's getWorkersCountByPercentage. */
export function workersOf(pin, cores = coresOf()) {
  if (typeof pin === 'number') return pin;
  const percent = Number.parseInt(String(pin), 10);
  return Math.max(1, Math.min(cores, Math.round((percent / 100) * cores)));
}

export function laneWorkers({ cores = coresOf(), lanes = 1, pin = CONFIG_PIN } = {}) {
  const own = workersOf(pin, cores);
  const n = Math.floor(Number(lanes));
  if (!(n > 1)) return own;
  return Math.min(Math.max(LANE_FLOOR, Math.floor(cores / n)), own);
}

export function testWorkers(pin, env = process.env, cores = coresOf()) {
  const raw = String((env && readSwitch('TEST_WORKERS', env)) ?? '').trim();
  if (!/^\d+$/.test(raw) || Number(raw) < 1) return pin;
  return Math.min(Number(raw), workersOf(pin, cores));
}

export function budgetLine({ cores = coresOf(), lanes = 1, pin = CONFIG_PIN } = {}) {
  const n = laneWorkers({ cores, lanes, pin });
  const own = workersOf(pin, cores);
  const set = `${ENV}=${n} ${OLD_ENV}=${n}`;
  if (!(Math.floor(Number(lanes)) > 1)) return `${set} (${cores} cores, one lane: the config's own ${pin}, ${own} workers, unchanged)`;
  return `${set} (${cores} cores, ${Math.floor(Number(lanes))} lanes: ${cores} ÷ ${Math.floor(Number(lanes))} = ${Math.floor(cores / Math.floor(Number(lanes)))}, floor ${LANE_FLOOR}, at most the config's own ${own})`;
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { lanes: { type: 'string' }, cores: { type: 'string' } } });
  const lanes = Number(a.lanes);
  const cores = a.cores === undefined ? coresOf() : Number(a.cores);
  if (!Number.isInteger(lanes) || lanes < 1 || !Number.isInteger(cores) || cores < 1) {
    process.stderr.write('usage: lane-budget.mjs --lanes N [--cores C]   (N: the train issue\'s Lanes number)\n');
    process.exit(64);
  }
  console.log(budgetLine({ cores, lanes }));
}
