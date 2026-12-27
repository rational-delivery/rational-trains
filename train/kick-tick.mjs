// @ts-check
// A kicked tick (dispatch.sh --kick, #1013), the dispatcher's own: in the background as cron's runs, or waited for (#1855).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { firstLine } from '../lib/command-result.mjs';
import { linesOf } from '../lib/schedule.mjs';

/** #1855: a waited tick's own time, past its wait for a running one. */
const TICK_MIN = 20;

/** @param {string[]} words the command and its arguments @param {NodeJS.ProcessEnv} env @param {string} log @returns {number | undefined} */
export function startTick([command, ...args], env, log) {
  const fd = fs.openSync(log, 'a');
  try {
    const child = spawn(command, args, { detached: true, stdio: ['ignore', fd, fd], env, cwd: env.HOME || '/' });
    child.on('error', (error) => process.stderr.write(`== the kicked tick did not start (${error.message})\n`));
    child.unref();
    return child.pid;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * #1855: the tick in the foreground, its output into the cron log as a background tick's goes; done only once its
 * ingestion saved the configuration's run (ingest.mjs's `go-config.json`, in the state folder) while it was waited for.
 * @param {string[]} words the command and its arguments @param {NodeJS.ProcessEnv} env @param {{ cronLog: string, kickWaitSeconds: number, beatDir: string }} c @param {string | null} stale
 */
export function waitedTick([command, ...args], env, c, stale) {
  // A second early: a filesystem that keeps whole seconds.
  const since = Date.now() - 1000;
  const r = spawnSync(command, args, { env, cwd: env.HOME || '/', encoding: 'utf8', timeout: (c.kickWaitSeconds + TICK_MIN * 60) * 1000, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    fs.appendFileSync(c.cronLog, `${r.stdout ?? ''}${r.stderr ?? ''}`);
  } catch {
    // The tick's own line is in the dispatcher's log all the same.
  }
  const line = linesOf(r.stdout).at(-1) ?? firstLine(r);
  const saved = (fs.statSync(path.join(c.beatDir, 'go-config.json'), { throwIfNoEntry: false })?.mtimeMs ?? 0) >= since;
  const how = r.status !== 0 ? `stopped (exit ${r.status ?? 'none'})` : saved ? 'ended' : "ended with no configuration run saved, so its ingestion did not read the configuration (a skipped tick, or GitHub or the journal unread)";
  return { ok: r.status === 0 && saved, kicked: true, text: `ticked: the dispatcher's tick ran now, as cron's does, and ${how}: ${line}${stale ? `. But ${stale}` : ''}` };
}
