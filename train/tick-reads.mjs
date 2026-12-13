// @ts-check
// What a dispatcher's tick reads besides the signal: a finished train's heartbeat to retire (#2102), the usage windows (#2101).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { heartbeatFile } from './beat-file.mjs';
import { onKey } from './conductor-start.mjs';
import { PAUSED } from './dispatch-pause.mjs';
import { INPUTS_FILE, INPUTS_READ, inputsOf } from './snapshot.mjs';
import { STATE_LINE, stateOf as shownState } from './status/state-line.mjs';
import { isFinished } from './train-states.mjs';
import { ofRepo } from '../quality/journal.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { bqIso } from '../lib/time.mjs';

const RETIRE_MINUTES = 10;
const BEAT = /^heartbeat-(\d+)\.json$/;
export const USAGE_DEADLINE_MS = 30_000;
const USAGE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'usage.mjs');

const firstOf = (/** @type {unknown} */ error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160);

/** @param {string} file */
function jsonOf(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** @param {string} dir @returns {number[]} */
function beatTrains(dir) {
  try {
    return fs
      .readdirSync(dir)
      .map((name) => Number(BEAT.exec(name)?.[1]))
      .filter((n) => n > 0);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * #1990: the state the snapshot shows, the newest State line against the journal's move, in one read for every beat.
 * Throws when the journal cannot be read.
 * @param {string} dir @param {(sql: string) => Record<string, any>[]} read
 */
function journalStates(dir, read) {
  const list = beatTrains(dir).join(', ') || '0';
  const rows = read(
    `SELECT 'move' AS kind, train_issue, state AS value, state_at AS moved_at FROM \`{{project}}.{{dataset}}.trains_latest\` WHERE train_issue IN (${list}) AND ${ofRepo()}
UNION ALL SELECT 'line' AS kind, train_issue, value, said_at AS moved_at FROM \`{{project}}.{{dataset}}.train_inputs\` WHERE input = '${STATE_LINE}' AND train_issue IN (${list}) AND ${ofRepo(null, { raw: true })}`,
  );
  const atOf = (/** @type {Record<string, any> | undefined} */ r) => bqIso(r?.moved_at) ?? '';
  /** @type {Map<number, Record<string, any>>} */
  const newest = new Map();
  for (const r of rows.filter((x) => x.kind === 'line')) if (atOf(r) >= atOf(newest.get(Number(r.train_issue)))) newest.set(Number(r.train_issue), r);
  const inputs = inputsOf(
    [...newest.values()].map((r) => ({ train_issue: r.train_issue, input: STATE_LINE, value: r.value, said_at: r.moved_at })),
    jsonOf(path.join(dir, INPUTS_FILE)),
  );
  let readAt = null;
  try {
    readAt = bqIso(fs.readFileSync(path.join(dir, INPUTS_READ), 'utf8').trim());
  } catch {
    // No whole read stamped yet: a line seen with no time never moves the state.
  }
  const moves = rows.filter((x) => x.kind === 'move');
  return new Map(moves.map((r) => [Number(r.train_issue), shownState({ state: String(r.value), state_at: bqIso(r.moved_at) }, inputs.get(Number(r.train_issue))?.get(STATE_LINE), readAt).state]));
}

/** Read once a tick, only when a beat is old enough to ask about; null for a train the journal has no row of. @param {any} c the dispatcher's config */
export function journalStateOf(c, { read = querySync } = {}) {
  /** @type {Map<number, string> | null} */
  let states = null;
  return (/** @type {number} */ n) => (states ??= journalStates(c.beatDir, read)).get(n) ?? null;
}

/**
 * #2102: a finished train's heartbeat renamed out of the pattern health and the watchdog read (`heartbeat-<N>.done.json`);
 * its state from `stateOf` alone, never the tracker. Whatever could not be read retires nothing.
 * @param {any} c the dispatcher's config @param {{ dry: boolean, now: Date, stateOf: (n: number) => string | null }} o
 */
export function retireBeats(c, { dry, now, stateOf }) {
  const steps = [];
  for (const n of beatTrains(c.beatDir)) {
    const file = heartbeatFile(n, c.beatDir);
    const at = Date.parse(jsonOf(file)?.at ?? '');
    const minutes = Math.floor((now.getTime() - (Number.isFinite(at) ? at : (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? NaN))) / 60_000);
    if (!(minutes >= RETIRE_MINUTES)) continue;
    let state;
    try {
      state = stateOf(n);
    } catch (error) {
      steps.push(`heartbeat-${n}.json kept: #${n}'s state could not be read (${firstOf(error)})`);
      continue;
    }
    if (state == null) steps.push(`heartbeat-${n}.json kept: the journal has no state of #${n}`);
    if (!isFinished(state)) continue;
    const what = `heartbeat-${n}.json (#${n} is ${state}, its last beat ${minutes} min ago)`;
    if (dry) {
      steps.push(`would retire ${what}`);
      continue;
    }
    try {
      fs.renameSync(file, path.join(c.beatDir, `heartbeat-${n}.done.json`));
      steps.push(`RETIRED ${what}`);
    } catch (error) {
      steps.push(`${what} not retired (${firstOf(error)})`);
    }
  }
  return steps;
}

/** The tick's step: never throws, the journal's state unless a test hands its own. @param {any} c the dispatcher's config @param {{ dry: boolean, now: Date, stateOf?: (n: number) => string | null }} o */
export function retireStep(c, { dry, now, stateOf = journalStateOf(c) }) {
  try {
    return retireBeats(c, { dry, now, stateOf });
  } catch (error) {
    return [`no heartbeat retired: ${firstOf(error)}`];
  }
}

/**
 * Its whole process group killed at the deadline: a read past it never writes the cache.
 * @param {string} command @param {string[]} args @param {{ env: NodeJS.ProcessEnv, deadlineMs: number }} o
 * @returns {Promise<{ late?: boolean, error?: Error, stdout: string }>}
 */
function boundedRun(command, args, { env, deadlineMs }) {
  return new Promise((resolve) => {
    let stdout = '';
    const child = spawn(command, args, { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => {
      try {
        process.kill(-Number(child.pid), 'SIGKILL');
      } catch {
        // Gone already: its answer is late, and still not taken.
      }
      resolve({ late: true, stdout });
    }, deadlineMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ error, stdout });
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ stdout });
    });
  });
}

/** A machine with no Claude login has no window to read: its conductor's start says so (#1185). */
const NO_LOGIN = 'FileNotFoundError';

/**
 * #2101: the usage windows read by the tick, train/usage.mjs as the gate runs it (its cache, its journal row), for the
 * account the snapshot shows (`pickAccount`'s, as local-facts.mjs reads it); nothing while paused, with an API key, or
 * with no login. Null when read or not asked, else the tick line's step. Never throws.
 * @param {any} c the dispatcher's config @param {{ deadlineMs?: number }} [o]
 */
export async function usageNow(c, { deadlineMs = USAGE_DEADLINE_MS } = {}) {
  try {
    if (fs.existsSync(path.join(c.stateDir, PAUSED)) || onKey(c)) return null;
    const r = await boundedRun(process.execPath, [USAGE_SCRIPT], { env: { ...c.env, GATE_USAGE_SOURCE: 'dispatcher' }, deadlineMs });
    if (r.late) return `usage not read: no answer in ${deadlineMs / 1000} s`;
    if (r.error) return `usage not read: ${firstOf(r.error)}`;
    const [five = '', , note = ''] = r.stdout.split('\n');
    const why = five.startsWith('? ') ? five.slice(2) : (/: the endpoint said (.*)$/.exec(note)?.[1] ?? (five.trim() ? null : 'no answer'));
    return why && why !== NO_LOGIN ? `usage not read: ${why}` : null;
  } catch (error) {
    return `usage not read: ${firstOf(error)}`;
  }
}

/**
 * The tick's result, its line logged once the windows are read: a window not read is one more step on it.
 * @template {{ line: string }} R
 * @param {any} c @param {R} r
 * @param {{ log: (c: any, line: string) => unknown, usage?: typeof usageNow }} o
 * @returns {Promise<R>}
 */
export async function loggedTick(c, r, { log, usage = usageNow }) {
  const said = await usage(c);
  if (said) r.line = `${r.line}; ${said}`;
  log(c, r.line);
  return r;
}
