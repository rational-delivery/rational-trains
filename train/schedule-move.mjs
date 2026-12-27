#!/usr/bin/env node
// @ts-check
// node train/schedule-move.mjs --after-tick --worktree <dir> --deployment <name, empty for the first>
// Moves a deployment's schedule between its worktree's dispatch.sh --tick and the launcher's rt tick, by what the worktree holds
// (docs/designs/train-dispatcher.md). --after-tick is what a tick that launchd runs hands the move to: loading its own agent
// again would end that tick. 0 moved, or nothing to move; 1 left as it was; 2 usage.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { tickLock } from '../lib/files.mjs';
import { agentFile, agentState, labelOf, looseAgent, readAgent } from '../lib/launchd.mjs';
import { holdWithin } from '../lib/lock.mjs';
import { isMainModule, noticesToStderr } from '../lib/settings.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { quote, runner } from '../lib/command-result.mjs';
import { asLaunchd, onMac, ownLine, placesOf, reloadAgent, stoppedAgent, writeCrontab } from './dispatch-cron.mjs';
import { linesOf, readCrontab } from '../lib/schedule.mjs';
import { newestInstalled, pathOf, scheduleCommand, ticksByLauncher } from './schedule-command.mjs';
import { keptEnv, readProgram, readScheduleLine, runsIn, withProgram } from './watch/schedule-line.mjs';

/** @typedef {import('./dispatch-cron.mjs').Run} Run */
/** @typedef {{ home: string, deployment: string | null, worktree: string, env?: NodeJS.ProcessEnv, run?: Run }} Where */
/** @typedef {Required<Where> & { launcher: boolean, dry: boolean, back: boolean, ownTick: boolean }} Ask  launcher: the form the schedule is to have */
/** @typedef {string | { left: string } | null} Moved  what was done; `left`: what was not, and why; null: nothing to move */

const USAGE = 'usage: node train/schedule-move.mjs --after-tick --worktree <dir> --deployment <name, empty for the first>';
/** A tick's activation alone waits half an hour for its release's health check. */
const TICK_LIMIT_MS = 60 * 60_000;

/** @param {unknown} error */
const whyOf = (error) => (error instanceof Error ? error.message : String(error)).trim().split('\n')[0];

/** @param {string[]} words */
const shown = (words) => words.map(quote).join(' ');

/** Read, this worktree's, and of the other form. @param {import('./watch/schedule-line.mjs').Read | { unread: string } | null} read @param {Ask} ask */
const toMove = (read, { worktree, launcher }) => read !== null && 'script' in read && runsIn(read, worktree) && (read.launcher !== null) !== launcher;

/** @param {Ask} ask @returns {Moved} */
function moveLines(ask) {
  const { deployment, env, run, dry, launcher, back } = ask;
  const c = { crontab: env.DISPATCH_CRONTAB || 'crontab' };
  let before;
  try {
    before = linesOf(readCrontab(c, run));
  } catch (error) {
    // A committed copy asks for nothing here: rt tick ticks one too.
    return launcher || back ? { left: `the crontab is not read (${whyOf(error)}): the next activation moves its line` } : null;
  }
  const moves = (/** @type {string} */ line) => ownLine(line, deployment) && toMove(readScheduleLine(line), ask);
  const first = before.findIndex(moves);
  if (first < 0) return null;
  const { words, why } = scheduleCommand({ ...ask, PATH: pathOf(before, first, keptEnv(before[first])?.assignments ?? [], ask) });
  if (why) return { left: why };
  if (!dry) writeCrontab(c, run, `${before.map((line) => (moves(line) ? withProgram(line, words) : line)).join('\n')}\n`);
  return `${dry ? 'would move' : 'moved'} the crontab line to ${shown(words)}`;
}

/** @param {string} text @returns {import('../lib/launchd.mjs').Agent | null} */
function looselyRead(text) {
  try {
    return looseAgent(text);
  } catch {
    return null;
  }
}

/** @param {Ask} ask @returns {Moved} */
function moveAgent(ask) {
  const { home, deployment, run, dry, ownTick } = ask;
  const label = labelOf('dispatcher', deployment);
  const file = agentFile(home, label);
  if (!fs.existsSync(file)) return null;
  const had = fs.readFileSync(file, 'utf8');
  const read = looselyRead(had);
  if (!toMove(readProgram(read?.program, deployment), ask)) return null;
  const { words, why } = scheduleCommand({ ...ask, PATH: read?.env?.PATH });
  if (why) return { left: why };
  const agent = readAgent(had);
  if (!agent) return { left: `the LaunchAgent ${file} is not read as written: dispatch.sh --install writes its command` };
  const stopped = stoppedAgent(label, run);
  if (stopped) return { left: `the LaunchAgent ${label} is ${stopped}: its command moves once dispatch.sh --install loads it` };
  if (dry) return `would move the LaunchAgent ${label} to ${shown(words)}`;
  if (ownTick) return handOff(ask, `the LaunchAgent ${label} moves to ${shown(words)} once this tick ends`);
  reloadAgent({ home, had, agent: { ...agent, program: words }, run });
  return `moved the LaunchAgent ${label} to ${shown(words)}`;
}

/** From an installed release, since the next tick may lay the worktree's folder again; in a session of its own, which outlives the tick's job. @param {Ask} ask @param {string} what @returns {Moved} */
function handOff({ home, deployment, worktree, env }, what) {
  const tool = path.join(releasesDir(home), newestInstalled(home) ?? 'none', SYSTEM_FOLDER, 'train', 'schedule-move.mjs');
  if (!fs.existsSync(tool)) return { left: `${what} only by dispatch.sh --install: ${tool} is not there to do it` };
  const { cronLog } = placesOf({ env, home, deployment, checkout: () => worktree });
  fs.mkdirSync(path.dirname(cronLog), { recursive: true });
  const fd = fs.openSync(cronLog, 'a');
  try {
    const child = spawn(process.execPath, [tool, '--after-tick', '--worktree', worktree, '--deployment', deployment ?? ''], { detached: true, stdio: ['ignore', fd, fd], cwd: home, env: { ...env, HOME: home, RT_PRODUCT_ROOT: worktree } });
    child.on('error', (error) => console.error(`the schedule: ${tool} did not start (${error.message})`));
    child.unref();
  } finally {
    fs.closeSync(fd);
  }
  return `${what}: its result goes to ${cronLog}`;
}

/**
 * The schedule's command as the worktree's kind asks: `rt tick` for a pin, its own script for anything else. Only the command's
 * words change, and only in a line that is there and runs this worktree.
 * @param {Where & { dry?: boolean, back?: boolean, ownTick?: boolean }} o back: the script whatever it holds, for an older release's
 *   check; ownTick: launchd runs this very agent's tick, so the move waits for its end @returns {Moved}
 */
export function followKind({ home, deployment, worktree, env = process.env, run = runner, dry = false, back = false, ownTick = env.XPC_SERVICE_NAME === labelOf('dispatcher', deployment) }) {
  const ask = { home, deployment, worktree, env, run, dry, back, ownTick, launcher: !back && ticksByLauncher(worktree) };
  return onMac() ? moveAgent(ask) : moveLines(ask);
}

/** followKind for a report: a failure is a line that is left, never thrown. @param {Parameters<typeof followKind>[0]} o @returns {{ line: string, left: boolean } | null} null: nothing to move */
export function followed(o) {
  try {
    const moved = followKind(o);
    return moved && (typeof moved === 'string' ? { line: moved, left: false } : { line: moved.left, left: true });
  } catch (error) {
    return { line: `not moved (${whyOf(error)})`, left: true };
  }
}

/** @param {number} ms */
const nap = (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** followKind once the running tick has let its lock go and its job has ended, the lock held meanwhile. @param {Where & { waitMs?: number, pauseMs?: number }} o @returns {Moved} */
export function afterTick({ waitMs = TICK_LIMIT_MS, pauseMs = 1000, ...o }) {
  const { home, deployment, worktree, env = process.env, run = runner } = o;
  const { stateDir } = placesOf({ env, home, deployment, checkout: () => worktree });
  const late = { left: `the tick still runs after ${Math.round(waitMs / 60_000)} min: the next one moves the schedule` };
  const deadline = performance.now() + waitMs;
  fs.mkdirSync(stateDir, { recursive: true });
  const fd = holdWithin(tickLock(stateDir), waitMs);
  if (fd === null) return late;
  try {
    // rt tick lays the primary checkout's release after dispatch.sh has let the lock go.
    while (agentState({ label: labelOf('dispatcher', deployment), run: asLaunchd(run) }).state === 'running') {
      if (performance.now() >= deadline) return late;
      nap(pauseMs);
    }
    return followKind({ ...o, ownTick: false });
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string[]} argv @returns {{ worktree: string, deployment: string | null } | null} */
function asked(argv) {
  try {
    const { values: a } = parseArgs({ args: argv, options: { 'after-tick': { type: 'boolean' }, worktree: { type: 'string' }, deployment: { type: 'string' } } });
    return a['after-tick'] && a.worktree && a.deployment !== undefined ? { worktree: path.resolve(a.worktree), deployment: a.deployment || null } : null;
  } catch {
    return null;
  }
}

/** @param {string[]} argv @param {Partial<Parameters<typeof afterTick>[0]>} [o] */
export function main(argv, { env = process.env, home = env.HOME || os.homedir(), ...o } = {}) {
  const a = asked(argv);
  if (!a) return (console.error(USAGE), 2);
  noticesToStderr();
  const say = (/** @type {string} */ text) => console.log(`${new Date().toISOString().slice(0, 19)}Z the schedule: ${text}`);
  try {
    const moved = afterTick({ home, env, ...a, ...o });
    say(moved === null ? 'nothing to move' : typeof moved === 'string' ? moved : moved.left);
    return moved === null || typeof moved === 'string' ? 0 : 1;
  } catch (error) {
    say(`not moved (${whyOf(error)})`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
