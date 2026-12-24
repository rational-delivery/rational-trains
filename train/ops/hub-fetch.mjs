// @ts-check
// The hub's own `rt check` (#2674): a child, one minute after the hub's start, then every six hours; an hour after a failed one.
import { execFile } from 'node:child_process';
import path from 'node:path';

import { NOT_KNOWN, whatRuns } from '../../lib/files.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { readRecord } from '../fetched-release.mjs';

const MINUTE = 60_000;
const FIRST_MS = MINUTE;
const EVERY_MS = 6 * 60 * MINUTE;
const JITTER_MS = 30 * MINUTE;
const RETRY_MS = 60 * MINUTE;
/** How often the hub asks whether a check is due. */
export const LOOK_MS = MINUTE / 2;

/** @typedef {{ ok: boolean, line: string }} Checked line: its last line */

/** @param {{ home: string, env: NodeJS.ProcessEnv }} o @returns {Promise<Checked>} */
const startCheck = ({ home, env }) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(systemRoot(), 'train', 'release-fetch.mjs')], { cwd: home, env }, (error, stdout, stderr) => {
    const said = (error ? stderr : stdout).trim().split('\n').at(-1);
    resolve({ ok: !error, line: said || error?.message || 'it said nothing' });
  });
});

/** A failed check waits its hour across a restart of the hub, and never longer, whatever the clock did since. @param {string} home @param {number} now */
function firstAt(home, now) {
  const { failure } = readRecord(home);
  return Math.max(now + FIRST_MS, failure ? Math.min(Date.parse(failure.at), now) + RETRY_MS : 0);
}

/**
 * Why no check starts now: one deployment's RT_RELEASE_FETCH=off holds for the machine, and settings that do not read may say it.
 * @param {{ home: string, env: NodeJS.ProcessEnv, bare: NodeJS.ProcessEnv, checkouts: () => string[] }} o @returns {string | null}
 */
function heldBy({ home, env, bare, checkouts }) {
  try {
    const all = [loadSettings({ env }), ...checkouts().map((root) => loadSettings({ env: bare, root, repoRoot: root }))];
    if (all.some((s) => s.get('releaseFetch') === 'off')) return 'RT_RELEASE_FETCH=off';
  } catch (error) {
    return `whether RT_RELEASE_FETCH is off is not read: ${error instanceof Error ? error.message : error}`;
  }
  return whatRuns({ home, env: bare, deployment: null }).find((why) => why.startsWith('a release runs') || why === NOT_KNOWN) ?? null;
}

/**
 * The hub's look, called every LOOK_MS: it starts a check that is due, one at a time.
 * @param {{ home: string, env: NodeJS.ProcessEnv, bare: NodeJS.ProcessEnv, checkouts: () => string[], log: (line: string) => void,
 *   now?: () => number, random?: () => number, start?: typeof startCheck }} o  bare: env with no setting in it, for a child and for another deployment
 */
export function fetcher({ log, now = Date.now, random = Math.random, start = startCheck, ...o }) {
  let at = firstAt(o.home, now());
  let running = false;
  /** @type {string | null} */
  let told = null;
  return async () => {
    if (running || now() < at) return;
    const held = heldBy(o);
    if (held && held !== told) log(`rt check waits: ${held}`);
    told = held;
    if (held) return;
    running = true;
    try {
      const { ok, line } = await start({ home: o.home, env: o.bare });
      at = now() + (ok ? EVERY_MS + random() * JITTER_MS : RETRY_MS);
      log(ok ? `rt check: ${line}` : `${line}; tried again in an hour`);
    } finally {
      running = false;
    }
  };
}
