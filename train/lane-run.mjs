#!/usr/bin/env node
// @ts-check
// node rational-trains/train/lane-run.mjs --car <n> [--timeout <duration> | --lane] [--in <dir>] -- <command> [args…]
// --in: the command's working folder, so a step that must run in the car's worktree needs no `cd … &&` (#2110).
// Exit 124 at RT_STEP_CEILING_MIN or the shorter --timeout, 126 or 127 the command cannot run, 64 usage, else the command's.
// #1588: the deadline is this process's timer, never a heartbeat (G2); the group is registered for the car (G1).
// #1736: --lane is a whole lane, its driver's steps each under a lane-run.mjs of their own: registered, no deadline.
// #1605: TERM, INT or HUP ends the group as lane-stop.mjs does before lane-run exits by it; a SIGKILL cannot be caught.
// #2286: the hooks go in before the group starts, so a signal at its registration finds them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain, runMain } from '../lib/main.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { durationOf, endTree, superviseGroup, tiedTo, TIMED_OUT } from '../lib/supervise.mjs';
import { ownerOf, registryOf, stopNotice } from './lane-stop.mjs';

const USAGE = 64;
const isDir = (/** @type {string} */ dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
const GRACE_MS = 5000;

/** @param {string[]} argv @returns {{ car: number, timeoutMs: number | null, lane?: true, cwd?: string, command: string, args: string[] } | string} the run, or why it is none */
export function parseRun(argv) {
  const cut = argv.indexOf('--');
  if (cut < 0 || cut === argv.length - 1) return 'the command goes after --';
  const { values: a } = parseArgs({ args: argv.slice(0, cut), options: { car: { type: 'string' }, timeout: { type: 'string' }, lane: { type: 'boolean', default: false }, in: { type: 'string' } }, strict: true });
  if (!/^[1-9][0-9]{0,9}$/.test(a.car ?? '')) return "--car is the car's issue number";
  if (a.lane && a.timeout != null) return '--lane has no deadline, so no --timeout: each step under it keeps its own';
  const timeoutMs = a.timeout == null ? null : durationOf(a.timeout);
  if (timeoutMs === 0 || (a.timeout != null && timeoutMs == null)) return '--timeout is a duration above 0 (90s, 10m, 1h)';
  if (a.in != null && !isDir(a.in)) return `--in is a folder to run the command in, and ${a.in} is none`;
  return { car: Number(a.car), timeoutMs, ...(a.lane ? { lane: true } : {}), ...(a.in != null ? { cwd: path.resolve(a.in) } : {}), command: argv[cut + 1], args: argv.slice(cut + 2) };
}

/**
 * The command to its end or its deadline; at the ceiling, the car's notice. What is left of its group when it ends is
 * stopped too, TERM then KILL after the grace, with the groups it started when its deadline stopped it (C1).
 * @param {string[]} argv @param {{ env?: NodeJS.ProcessEnv, registry?: string, stdio?: import('node:child_process').StdioOptions, notice?: typeof stopNotice, ceilingMs?: number }} [o]
 * @returns {Promise<number>} the exit
 */
export async function main(argv, { env = process.env, registry = registryOf(), stdio = 'inherit', notice = stopNotice, ceilingMs = Number(loadSettings({ env }).get('stepCeilingMinutes')) * 60_000 } = {}) {
  let run;
  try {
    run = parseRun(argv);
  } catch (error) {
    run = /** @type {Error} */ (error).message;
  }
  if (typeof run === 'string') {
    process.stderr.write(`lane-run: ${run}\n`);
    return USAGE;
  }
  if (!(ceilingMs > 0)) throw new Error('RT_STEP_CEILING_MIN is not set: settings.defaults.conf carries it');
  const atCeiling = !run.lane && (run.timeoutMs == null || run.timeoutMs >= ceilingMs);
  const limitMs = run.lane ? 0 : atCeiling ? ceilingMs : /** @type {number} */ (run.timeoutMs);
  const started = Date.now();
  /** @type {ReturnType<typeof superviseGroup> | undefined} */
  let group;
  const release = tiedTo(() => group?.pgid ?? 0, { tree: true, seen: () => group?.state.tree ?? [], registry, graceMs: GRACE_MS });
  try {
    group = superviseGroup(run.command, run.args, { stdio, env, ...(run.cwd ? { cwd: run.cwd } : {}), limitMs, graceMs: GRACE_MS, owner: ownerOf(run.car), registry, tree: true });
  } catch (error) {
    release();
    throw error;
  }
  const { child, pgid, state } = group;
  const { car } = run;
  if (run.lane) process.stderr.write(`lane-run: car #${car}'s lane runs as group ${pgid}, with no step deadline; stop it with lane-stop.mjs --car ${car} --pid ${pgid}\n`);
  /** @type {number} */
  const exit = await new Promise((resolve) => {
    child.once('error', (e) => {
      process.stderr.write(`lane-run: the command cannot run: ${e.message}\n`);
      resolve(/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT' ? 127 : 126);
    });
    child.once('exit', (code, signal) => resolve(state.timedOut ? TIMED_OUT : (code ?? 128 + (signal ? os.constants.signals[signal] : 0))));
  });
  await endTree(pgid, state.tree, GRACE_MS);
  release();
  if (state.timedOut) {
    const minutes = Math.floor((Date.now() - started) / 60_000);
    process.stderr.write(`lane-run: car #${car}'s command stopped after ${minutes} min at ${atCeiling ? 'RT_STEP_CEILING_MIN' : 'its --timeout'}\n`);
    if (atCeiling) notice({ car, pid: pgid, minutes, reason: 'at its step ceiling (RT_STEP_CEILING_MIN)' });
  }
  return exit;
}

if (isMain(import.meta.url)) {
  runMain('lane-run', async () => {
    process.exitCode = await main(process.argv.slice(2));
  }, { what: 'the command did not run' });
}
