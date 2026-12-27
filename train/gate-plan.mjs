#!/usr/bin/env node
// @ts-check
// node rational-trains/train/gate-plan.mjs --train <T> --car <N> [--lane k] [--lanes-running K] [--stand-in <file>]
// exit 0 passes (its last line `cap: N|none`), 2 refuses (a `WAIT: ` line), 1 unreadable. From the journal and the lease
// store, never the issue body (#1581): a dependency not Done, or the train's lane cap full. lease.mjs admit decides the cap.
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { statusesOf } from '../quality/board-fields.mjs';
import { statusesSql } from '../quality/journal-statuses.mjs';
import { gcloudToken, query } from '../quality/journal.mjs';
import { capOf, deploymentOf, expired, fullReason, leases, storeOf, trainInputs } from './lease.mjs';

/** @typedef {import('./lease.mjs').Ask} Ask */

/** @type {Ask} */
const journalRead = (sql) => query(sql, { token: gcloudToken(), from: 'write' });

/** @param {string | undefined} said */
const numbers = (said) => String(said ?? '').split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);

/**
 * A closed sub-issue counts as Done: manual work done, or a car dropped by hand (car-state.mjs boardStatus).
 * @param {{ train: number, car: number, ask?: Ask }} o
 * @returns {Promise<{ recorded: boolean, depends: { car: number, status: string }[], cap: number | null }>}
 */
export async function readPlan({ train, car, ask = journalRead }) {
  const inputs = await trainInputs(train, { ask });
  const depends = numbers(inputs.get(`plan:${car}:depends`));
  const closed = new Set(numbers(inputs.get('subs_closed')));
  const moves = depends.length ? statusesOf(await ask(statusesSql(depends)), depends) : new Map();
  return { recorded: inputs.has('roster'), depends: depends.map((n) => ({ car: n, status: closed.has(n) ? 'Done' : (moves.get(n)?.status ?? 'Todo') })), cap: capOf(inputs) };
}

/**
 * The preflight count; the final one is lease.mjs admit's, under the train's lock.
 * @param {{ cap: number | null, all: Awaited<ReturnType<typeof leases>>, train: number, car: number, lane: string, deployment: string | null, nowMs: number }} o
 */
function capCheck({ cap, all, train, car, lane, deployment, nowMs }) {
  const live = all.filter((l) => l.deployment === deployment && l.lease && l.lease.train === train && !expired(l.lease, nowMs));
  const own = live.some((l) => l.lane === lane && l.lease?.car === car);
  const others = live.filter((l) => l.lane !== lane).map((l) => ({ lane: l.lane, lease: /** @type {import('./lease.mjs').Lease} */ (l.lease) }));
  return { running: live.filter((l) => l.lease?.car !== car).length, others, full: cap != null && !own && others.length >= cap };
}

/** @param {string} file @returns {Ask} */
const standIn = (file) => {
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  return async (sql) => (typeof sql === 'object' ? (s.inputs ?? []) : (s.moves ?? []));
};

/** @param {string[]} argv */
function argsOf(argv) {
  try {
    const { values: a } = parseArgs({ args: argv, options: { train: { type: 'string' }, car: { type: 'string' }, lane: { type: 'string', default: '1' }, 'lanes-running': { type: 'string', default: '0' }, 'stand-in': { type: 'string' } } });
    const o = { train: Number(a.train), car: Number(a.car), said: Number(a['lanes-running']), lane: String(a.lane), standIn: a['stand-in'] };
    return [o.train, o.car].every((n) => Number.isInteger(n) && n > 0) && Number.isInteger(o.said) && o.said >= 0 ? o : null;
  } catch {
    return null;
  }
}

/**
 * @param {{ train: number, car: number, said: number, lane: string, standIn?: string, ask?: Ask, store?: import('./lease.mjs').Store | null, now: () => number, out: (line: string) => void }} o
 * @returns {Promise<string | null>} the refusal, or null
 */
async function judge({ train, car, said, lane, standIn: file, ask = file ? standIn(file) : undefined, store: given, now, out }) {
  const store = given === undefined ? storeOf() : given;
  const plan = await readPlan({ train, car, ask });
  if (!plan.recorded) return `plan: train #${train}'s plan is not in the journal (no roster row): the station's next tick records it; run the gate again then`;
  for (const d of plan.depends) out(`plan: car #${car} depends on #${d.car}: ${d.status}`);
  const waiting = plan.depends.filter((d) => d.status !== 'Done');
  if (waiting.length) return `depends on: car #${car} waits for ${waiting.map((d) => `#${d.car} (${d.status})`).join(', ')}; run the gate again once ${waiting.length === 1 ? 'it is' : 'they are'} Done`;
  if (store) {
    const c = capCheck({ cap: plan.cap, all: await leases({ store }), train, car, lane, deployment: deploymentOf(), nowMs: now() });
    if (c.running !== said) out(`plan: --lanes-running says ${said}, the leases hold ${c.running} lane(s) of train #${train}: the count decides the cap`);
    out(plan.cap == null ? `plan: train #${train} records no Lanes: number: no cap` : `plan: ${c.others.length} of train #${train}'s ${plan.cap} lane(s) held by its other cars`);
    if (c.full) return fullReason({ train, cap: /** @type {number} */ (plan.cap), held: c.others });
  } else out('plan: leases off: the lane cap is not counted here');
  out(`cap: ${plan.cap ?? 'none'}`);
  return null;
}

/**
 * @param {string[]} argv
 * @param {{ ask?: Ask, store?: import('./lease.mjs').Store | null, now?: () => number, out?: (line: string) => void }} [o]
 */
export async function main(argv, { ask, store, now = Date.now, out = (line) => process.stdout.write(`${line}\n`) } = {}) {
  const a = argsOf(argv);
  if (!a) {
    process.stderr.write('usage: gate-plan.mjs --train <T> --car <N> [--lane k] [--lanes-running K] [--stand-in <file>]\n');
    return 64;
  }
  const why = await judge({ ...a, ask, store, now, out }).catch((/** @type {any} */ error) => ({ unreadable: String(error?.message ?? error).split('\n')[0].slice(0, 200) }));
  if (typeof why === 'object' && why) {
    out(`plan: unreadable (${why.unreadable})`);
    return 1;
  }
  if (why) out(`WAIT: ${why}`);
  return why ? 2 : 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
