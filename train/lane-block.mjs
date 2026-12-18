#!/usr/bin/env node
// @ts-check
// node rational-trains/train/lane-block.mjs --train T [--car C] --block "why" | --refused "words"   a stop that waits for the owner, before any PR or hand-back
// node rational-trains/train/lane-block.mjs --train T [--car C] --clear                               its recovery; both rewrite the snapshot at once
// node rational-trains/train/lane-block.mjs --refresh                                                 the snapshot alone, as a cleared GitHub limit asks
import { parseArgs } from 'node:util';

import { deploymentOf, stateDir, underTest } from '../lib/files.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { refreshNow } from './car-result.mjs';
import { clearStops, recordStop, stopId } from '../lib/stops.mjs';

const USAGE = 'usage: lane-block.mjs --train T [--car C] (--block "why" | --refused "words" | --clear) | --refresh';
const WHOLE = /^[1-9]\d*$/;
const WORDS_MAX = 200;

/** The station's snapshot rewritten in a process of its own (#994's), never from a test. @param {NodeJS.ProcessEnv} env */
const refresh = (env) => (underTest(process.env) ? undefined : refreshNow(env));

/** @param {number} train @param {number | null} car */
const clearLine = (train, car) => `\`train/lane-block.mjs --train ${train}${car ? ` --car ${car}` : ''} --clear\` ends this wait`;

/** @param {string[]} argv @returns {{ err: string } | { refresh: true } | { train: number, car: number | null, kind: 'blocked' | 'refused' | null, words: string }} */
function argsOf(argv) {
  let a;
  try {
    a = parseArgs({ args: argv, options: { train: { type: 'string' }, car: { type: 'string' }, block: { type: 'string' }, refused: { type: 'string' }, clear: { type: 'boolean' }, refresh: { type: 'boolean' } } }).values;
  } catch (error) {
    return { err: `lane-block: ${/** @type {Error} */ (error).message}\n${USAGE}` };
  }
  if (a.refresh && argv.length === 1) return { refresh: true };
  const said = [a.block, a.refused, a.clear].filter((v) => v !== undefined);
  const words = String(said[0] ?? '').replace(/\s+/g, ' ').trim().slice(0, WORDS_MAX);
  if (!WHOLE.test(a.train ?? '') || !WHOLE.test(a.car ?? '1') || said.length !== 1 || a.refresh || (!a.clear && !words)) return { err: USAGE };
  return { train: Number(a.train), car: a.car ? Number(a.car) : null, kind: a.clear ? null : a.block !== undefined ? 'blocked' : 'refused', words };
}

/** @param {string[]} argv @param {{ env?: NodeJS.ProcessEnv, dir?: string, now?: Date, after?: (env: NodeJS.ProcessEnv) => unknown }} [o] @returns {{ code: number, out?: string, err?: string }} */
export function run(argv, { env = process.env, dir, now = new Date(), after = refresh } = {}) {
  const a = argsOf(argv);
  if ('err' in a) return { code: 64, err: a.err };
  if ('refresh' in a) {
    after(env);
    return { code: 0 };
  }
  const { train, car, kind, words } = a;
  const at = dir ?? stateDir(undefined, deploymentOf(env));
  if (!kind) {
    const gone = clearStops((s) => s.kind !== 'limit' && s.train === train && s.car === car, { dir: at });
    if (gone.length) after(env);
    return { code: 0, out: JSON.stringify({ cleared: gone.map(stopId) }) };
  }
  const who = car ? '' : kind === 'blocked' ? 'the conductor stopped: ' : "the conductor's command was refused: ";
  const action = kind === 'blocked' ? `clear the block's cause, then the conductor restarts the work; ${clearLine(train, car)}` : `rule on the refused command: the conductor re-routes it, or it is run by hand; ${clearLine(train, car)}`;
  const file = recordStop({ kind, deployment: deploymentOf(env) ?? null, train, car, tool: null, what: `${who}${words}`, since: now.toISOString(), action, pid: null }, { dir: at });
  after(env);
  return { code: 0, out: JSON.stringify({ recorded: file }) };
}

if (isMainModule(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
