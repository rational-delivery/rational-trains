// @ts-check
// The Statuses the release queue and the start's check (touches.mjs) compare: the readers that wait for a busy journal (#2711).
import { boardOn } from '../quality/board.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { primeStatuses, readStatus } from '../quality/statuses.mjs';
import { sleepSync } from './gh-bounded.mjs';

/** The release lock is held meanwhile, so the wait is bounded; gate.sh's limit on touches.mjs is above it. @type {import('../quality/journal-sync.mjs').Busy} */
const WAIT = Object.freeze({ forMs: 600_000, everyMs: 5_000, sleep: sleepSync, now: Date.now, log: (line) => void process.stderr.write(`== ${line}\n`) });

/** @param {{ spawn?: typeof import('node:child_process').spawnSync } & Partial<import('../quality/journal-sync.mjs').Busy>} [o] */
export const waitingRead = ({ spawn, ...busy } = {}) => (/** @type {string} */ sql) => querySync(sql, { spawn, busy: { ...WAIT, ...busy } });

/**
 * A readStatus for `cars`. Invariant: one read answers for all of them, over any value cached before, so none keeps a
 * Status from before the wait.
 * @param {number[]} cars
 */
export function waitingStatuses(cars, { on = boardOn(), read = waitingRead() } = {}) {
  if (!on) primeStatuses(cars, { read });
  return (/** @type {number} */ car, /** @type {{ gh?: any }} */ { gh } = {}) => readStatus(car, { gh, on, read });
}
