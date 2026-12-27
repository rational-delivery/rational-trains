// @ts-check
// bin/install.sh, called from Node: it alone reads a release's source, checks the release and lays it under ~/.local.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { systemRoot } from './system-root.mjs';

/** @typedef {{ home: string, env: NodeJS.ProcessEnv, version?: string }} Install */

const INSTALL = path.join(systemRoot(), 'bin', 'install.sh');
export const NEWEST_MS = 3 * 60_000;
export const LAY_MS = 30 * 60_000;
/** How the installer's own words begin where another install holds its lock; train/upgrade.mjs waits by the same. */
const BUSY = 'another install ';
const NAP_MS = 2000;

/** The installer's words without a mirror's login, which ends at the last @ before the path, as curl reads it. @param {string} text */
export const noLogin = (text) => text.replace(/\/\/[^/\s]+@/g, '//');

/** Its own words for a stop. @param {string} text */
const whyOf = (text) => noLogin((text.trim().split('\n').at(-1) ?? '').replace(/^install\.sh: /, ''));

/** The installer alone reads a release's source and lays it. A killed one's lock is taken over by the next. @param {string[]} args @param {number} timeout @param {Install} o @returns {{ out: string, why: string | null }} */
export function install(args, timeout, { home, env, version }) {
  const r = spawnSync('sh', [INSTALL, ...args], { env: { ...env, HOME: home, RT_VERSION: version ?? '' }, encoding: 'utf8', timeout, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
  const late = /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code === 'ETIMEDOUT';
  if (late) return { out: '', why: `the download did not end in ${timeout / 60_000} minutes and was stopped` };
  if (r.error) return { out: '', why: r.error.message };
  return { out: r.stdout.trim(), why: r.status === 0 ? null : whyOf(r.stderr) || `bin/install.sh exited ${r.status ?? r.signal}` };
}

/** install() once no other install runs, for a caller that cannot await: the thread sleeps between tries. @param {string[]} args @param {number} timeout @param {Install} o */
export function installInTurn(args, timeout, o) {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const end = performance.now() + LAY_MS; ; Atomics.wait(nap, 0, 0, NAP_MS)) {
    const r = install(args, timeout, o);
    if (!r.why?.startsWith(BUSY) || performance.now() > end) return r;
  }
}
