// @ts-check
// rt upgrade by an installed release's own launcher: in this terminal, or detached from a server that may restart under it (#2675).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { refuseRealHome } from '../lib/files.mjs';
import { stateRoot } from '../lib/settings.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { runner, userBus } from '../lib/command-result.mjs';

/** @typedef {{ home: string, env: NodeJS.ProcessEnv, to: string, args: string[] }} Start args: rt upgrade's own, but --to */

/** A unit's stop ends every process of its control group, detached or not; a scope is a group of its own. */
const SCOPE = Object.freeze(['--user', '--scope', '--quiet', '--collect', '--']);

/** @param {Pick<Start, 'home' | 'to' | 'args'>} o */
export const commandOf = ({ home, to, args }) => ['sh', path.join(releasesDir(home), to, SYSTEM_FOLDER, 'bin', 'rt'), 'upgrade', ...args, '--to', `v${to}`];

/** RT_VERSION names the release to its launcher, and tells the run it starts that it is the one asked for. @param {Start} o */
const envOf = ({ env, to }) => /** @type {Record<string, string>} */ ({ ...env, RT_VERSION: to });

/** What goes before a command that must outlive the service that starts it: a scope of its own where a user systemd runs, else nothing. @param {typeof runner} run @param {NodeJS.ProcessEnv} env @returns {string[]} */
export const outliving = (run, env) => (run('systemd-run', [...SCOPE, 'true'], { timeout: 30_000, env: /** @type {Record<string, string>} */ (env) }).status === 0 ? ['systemd-run', ...SCOPE] : []);

/** @param {Start} o @returns {number} its exit */
export function runUpgrade(o) {
  const [cmd, ...args] = commandOf(o);
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: envOf(o) });
  if (r.error) console.error(`rt upgrade: ${r.error.message}`);
  return r.status ?? 1;
}

/**
 * Its lines go to upgrade-run.log in the state root. With no user systemd, as on macOS, a session of its own is enough: it is no
 * part of the service that started it, so it does not take that LaunchAgent's name, by which the hub's move would refuse it (#2676).
 * @param {Start & { run?: typeof runner }} o @returns {Promise<{ pid: number, log: string }>}
 */
export function startUpgrade({ run = runner, ...o }) {
  const env = { ...envOf(o), ...userBus(o.env), XPC_SERVICE_NAME: undefined };
  const before = outliving(run, env);
  const log = refuseRealHome(path.join(stateRoot(o.home), 'upgrade-run.log'));
  fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 });
  const out = fs.openSync(log, 'w', 0o600);
  const [cmd, ...args] = [...before, ...commandOf(o)];
  const child = spawn(cmd, args, { cwd: o.home, detached: true, env, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  child.unref();
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => resolve({ pid: /** @type {number} */ (child.pid), log }));
  });
}
