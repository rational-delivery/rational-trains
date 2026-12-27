// @ts-check
// The dispatcher's schedule as it is read (#2118): its minutes, the crontab, the LaunchAgents. What writes it is
// train/dispatch-cron.mjs's; the line's own shape is train/watch/schedule-line.mjs's.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

import { firstLine, runner } from './command-result.mjs';
import { readProgram, scheduleLine, unreadLine } from '../train/watch/schedule-line.mjs';
import { agentsOf, looseAgent, minutesOf } from './launchd.mjs';
import { platformOf } from './platform.mjs';

/** A command's runner, `runner` or an update's own: a schedule or a worktree's lock is read and written through either. @typedef {(cmd: string, args: string[], o?: { input?: string, timeout?: number, env?: Record<string, string> }) => { status: number | null, stdout: string, stderr: string }} Run */

export const SCHEDULE = '4-59/20 * * * *';

/** #2260: a named deployment's tick minute, from its name, never the first's 4; every 20 minutes still. @param {string | null} [deployment] */
export const scheduleOf = (deployment = null) => {
  if (deployment == null) return SCHEDULE;
  const from = (4 + 1 + (createHash('sha256').update(deployment).digest().readUInt32BE(0) % 19)) % 20;
  return `${from}-59/20 * * * *`;
};

/** @param {string | null | undefined} text */
export const linesOf = (text) => {
  const lines = String(text ?? '').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/** #2127: an installed agent as written or as a person's editor left it; null for no file, throws what it cannot read. @param {string} file */
export function installedAgent(file) {
  if (!fs.existsSync(file)) return null;
  const agent = looseAgent(fs.readFileSync(file, 'utf8'));
  if (agent.env !== undefined && (typeof agent.env !== 'object' || Array.isArray(agent.env) || !Object.values(agent.env).every((v) => typeof v === 'string'))) throw new Error('its EnvironmentVariables are not names to strings');
  return agent;
}

/** Each agent as the line cron would run, so every reader of the crontab reads one shape (rt#191); an unread one as unread (#2127). @param {string} home */
function agentLines(home) {
  return agentsOf(home, 'dispatcher').flatMap(({ deployment, file, agent: strict }) => {
    const scheduled = minutesOf(scheduleOf(deployment)).join(',');
    let agent = strict;
    try {
      agent ??= installedAgent(file);
    } catch (error) {
      return [unreadLine(`the LaunchAgent ${file} is not read (${error instanceof Error ? error.message : error})`, deployment)];
    }
    if (typeof agent?.log !== 'string' || !readProgram(agent.program)) return [unreadLine(`the LaunchAgent ${file} runs no dispatch.sh --tick or rt tick --checkout with a log`, deployment)];
    if (agent.minutes?.some((m) => !Number.isInteger(m))) return [unreadLine(`the LaunchAgent ${file} runs on a calendar of more than minutes`, deployment)];
    const minutes = Array.isArray(agent.minutes) ? agent.minutes.join(',') : '-';
    return [scheduleLine({ schedule: minutes === scheduled ? scheduleOf(deployment) : `${minutes} * * * *`, program: agent.program, log: agent.log, deployment })];
  });
}

/** @param {{ crontab: string }} c @param {Run} run */
export function readCrontab(c, run) {
  const r = run(c.crontab, ['-l'], { timeout: 30_000 });
  if (r.status === 0) return r.stdout;
  if (/no crontab/i.test(r.stderr)) return '';
  throw new Error(`crontab -l failed (${firstLine(r)})`);
}

/** @param {any} c its home and crontab @param {Run} [run] @returns {string} */
export const readSchedule = (c, run = runner) => (platformOf() === 'darwin' ? agentLines(c.home).map((l) => `${l}\n`).join('') : readCrontab(c, run));
