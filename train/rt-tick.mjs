#!/usr/bin/env node
// @ts-check
// rt tick --checkout <the dispatcher's worktree>
// The schedule's way into a pinned product (docs/designs/train-dispatcher.md): lays the release the worktree pins where its
// rational-trains/ is gone or differs, then runs that release's own dispatch.sh --tick, and lays the primary checkout's after it.
// Exits as dispatch.sh does; 0 where another tick runs; 1 with a FAILED line in the dispatcher's log; 2 usage.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { placesOf } from './dispatch-cron.mjs';
import { obsoleteOf, skipLine } from '../lib/deployment-obsolete.mjs';
import { deploymentOf, tickLock } from '../lib/files.mjs';
import { laidCheck } from '../lib/laid.mjs';
import { layWorktree } from '../lib/lay-worktree.mjs';
import { holdWithin } from '../lib/lock.mjs';
import { isDeployment, isMainModule, MACHINE_NAMES, noticesToStderr, OLD_MACHINE_NAMES, primaryCheckout } from '../lib/settings.mjs';
import { installationOf, systemFolderOf } from '../lib/system-root.mjs';

/** @typedef {{ home: string, env: NodeJS.ProcessEnv }} Where */
/** @typedef {{ log: string, stateDir: string, beatDir: string }} Places */

const USAGE = "usage: rt tick --checkout <dir>, the dispatcher's worktree";

/** @param {string} dir */
const isCheckout = (dir) => fs.existsSync(path.join(dir, '.git'));

/** @param {unknown} error */
const whyOf = (error) => (error instanceof Error ? error.message : String(error)).trim().replace(/\s*\n\s*/g, ' ');

/** The deployment the worktree's settings name; by its folder's name where it is gone or they cannot be read, so a failure is never another deployment's. @param {string} dir @param {NodeJS.ProcessEnv} env @returns {string | null} */
function deploymentAt(dir, env) {
  try {
    if (isCheckout(dir)) return deploymentOf(env, dir);
  } catch {
    // dispatch.sh refuses such settings in its own words.
  }
  const before = [MACHINE_NAMES, OLD_MACHINE_NAMES].map((n) => `${n.dispatcher}-`).find((p) => path.basename(dir).startsWith(p));
  const name = env.RT_DEPLOYMENT?.trim() || (before && path.basename(dir).slice(before.length));
  return isDeployment(name) ? /** @type {string} */ (name) : null;
}

/** dispatch.sh's own line, in the dispatcher's log and on the output. @param {Places} places @param {string} text */
function logLine({ log }, text) {
  const line = `${new Date().toISOString().slice(0, 19)}Z | - | - | - | ${text}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.appendFileSync(log, `${line}\n`);
  } catch (error) {
    console.error(`rt tick: ${log} was not written (${whyOf(error)})`);
  }
}

/** The pinned release laid in the worktree, under the tick's lock where it differs; or why no tick runs now, null for none. @param {string} dir @param {Places} places @param {Where} o @returns {string | null} */
function laidFor(dir, { stateDir }, { home, env }) {
  const held = installationOf(dir);
  if (held?.kind !== 'pin' || laidCheck(dir, held.pin).state === 'ok') return null;
  // As dispatch.sh reads it.
  const wait = /^[1-9]\d{0,4}$/.test(env.DISPATCH_TICK_WAIT ?? '') ? Number(env.DISPATCH_TICK_WAIT) : 0;
  fs.mkdirSync(stateDir, { recursive: true });
  const fd = holdWithin(tickLock(stateDir), wait * 1000);
  if (fd === null) return `skipped: the previous tick still runs${wait ? ` after ${wait} s of waiting (${env.DISPATCH_KICK || 'a kicked tick'})` : ''}`;
  try {
    layWorktree(dir, { home, env });
  } finally {
    fs.closeSync(fd);
  }
  return null;
}

/** @typedef {(script: string, env: NodeJS.ProcessEnv) => { status: number | null, signal?: string | null, error?: Error }} Start */
/** @type {Start} */
const startScript = (script, env) => spawnSync('bash', [script, '--tick'], { stdio: 'inherit', env });

/** @param {string} dir @param {NodeJS.ProcessEnv} env @param {Start} start @returns {number} */
function ticked(dir, env, start) {
  const script = path.join(dir, systemFolderOf(dir), 'train', 'dispatch.sh');
  if (!fs.existsSync(script)) throw new Error(`${script} is not there to run`);
  const r = start(script, env);
  if (r.status === null) throw new Error(`${script} did not end by itself (${r.error?.message ?? r.signal})`);
  return r.status;
}

/** To the error output alone: a line after the tick's own in the log would read as the last tick. @param {string} dir @param {Where} o */
function layPrimary(dir, o) {
  try {
    const primary = primaryCheckout(dir);
    if (primary && fs.realpathSync(primary) !== fs.realpathSync(dir)) layWorktree(primary, o);
  } catch (error) {
    console.error(`rt tick: the primary checkout: ${whyOf(error)}`);
  }
}

/** One tick of the worktree `dir`, and its exit. @param {string} dir @param {Partial<Where> & { start?: Start }} [o] */
export function rtTick(dir, { env = process.env, home = env.HOME || os.homedir(), start = startScript } = {}) {
  const places = placesOf({ env, home, checkout: () => dir, deployment: deploymentAt(dir, env) });
  let code;
  try {
    const mark = obsoleteOf(places.beatDir);
    if (mark) return (logLine(places, skipLine('tick', places.beatDir, mark)), 0);
    if (!isCheckout(dir)) throw new Error(`${dir} is no git checkout: --checkout names the dispatcher's worktree`);
    const none = laidFor(dir, places, { home, env });
    if (none) return (logLine(places, none), 0);
    code = ticked(dir, env, start);
  } catch (error) {
    logLine(places, `FAILED: rt tick: ${whyOf(error)}`);
    return 1;
  }
  layPrimary(dir, { home, env });
  return code;
}

/** @param {string[]} argv @returns {string | undefined} */
function checkoutIn(argv) {
  try {
    return parseArgs({ args: argv, options: { checkout: { type: 'string' } } }).values.checkout;
  } catch {
    return undefined;
  }
}

/** @param {string[]} argv @param {Parameters<typeof rtTick>[1]} [o] */
export function main(argv, o) {
  const dir = checkoutIn(argv);
  if (!dir) return (console.error(USAGE), 2);
  noticesToStderr();
  return rtTick(path.resolve(dir), o);
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
