// @ts-check
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** #1865: the Factory Center's own client, which a restart of its server renews, is never a session's. */
export const FACTORY_CLIENT = 'rt-factory-center';

/**
 * A cache outside every state folder, which the status server only reads: one file per process, each naming the state folder it
 * serves, removed when its session ends. @param {string} home @param {NodeJS.ProcessEnv} [env]
 */
export const sessionsFolder = (home, env = process.env) => path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'rt-mcp-sessions');

/** @param {string} folder @param {number} pid */
const fileOf = (folder, pid) => path.join(folder, `${pid}.json`);

/**
 * When a process started, as the system tells it: a pid reused by another process has another start. Null for no such process.
 * @param {number} pid @returns {string | null}
 */
export function startOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 22, counted after the command's closing parenthesis, which may hold spaces.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch {
    const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0 ? r.stdout.trim() || null : null;
  }
}

/** @param {string} folder @param {{ pid: number, version: string | null, client: string | null, state: string }} s */
export function recordSession(folder, { pid, version, client, state }) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(fileOf(folder, pid), JSON.stringify({ pid, start: startOf(pid), version, client, state, at: new Date().toISOString() }));
}

/** @param {string} folder @param {number} pid */
export const forgetSession = (folder, pid) => fs.rmSync(fileOf(folder, pid), { force: true });

/**
 * The live sessions' servers of one state folder, the Factory Center's own left out. A record whose process ended, by a signal
 * too, or whose pid another process now holds, is removed unless `keep`; a file that does not parse is passed over.
 * @param {string} folder @param {string} state @param {(pid: number) => string | null} [start] @param {{ keep?: boolean }} [o] @returns {{ pid: number, version: string | null }[]}
 */
export function openSessions(folder, state, start = startOf, { keep = false } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(folder).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
      if (!Number.isInteger(s?.pid)) return [];
      if (s.start == null || start(s.pid) !== s.start) {
        if (!keep) forgetSession(folder, s.pid);
        return [];
      }
      return s.state === state && s.client !== FACTORY_CLIENT ? [{ pid: s.pid, version: typeof s.version === 'string' ? s.version : null }] : [];
    } catch {
      return [];
    }
  });
}

/** A process's folder, as the system tells it; null where it is not read. @param {number} pid @returns {string | null} */
export function cwdOf(pid) {
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    const r = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000 });
    return (r.status === 0 && /^n(.+)$/m.exec(r.stdout)?.[1]) || null;
  }
}

/**
 * #2211: the open sessions whose status MCP runs other code than `copy`, each with the folder its server runs in, which decides the
 * copy a reconnect loads. Reads only: `keep`, so a dry run removes no record either.
 * @param {string} folder @param {string} state @param {string} copy @param {{ start?: (pid: number) => string | null, where?: (pid: number) => string | null }} [o]
 * @returns {{ pid: number, version: string | null, dir: string | null }[]}
 */
export const sessionsBehind = (folder, state, copy, { start = startOf, where = cwdOf } = {}) =>
  openSessions(folder, state, start, { keep: true })
    .filter((s) => s.version !== copy)
    .sort((a, b) => a.pid - b.pid)
    .map((s) => ({ ...s, dir: where(s.pid) }));

/**
 * #1865: a server the product's copy runs says its version while it serves, outside the state folder it only reads; a write that
 * fails says nothing. Its state folder's module loads here, never at the top: the session hook's copy holds this file alone.
 * @param {string | null} version @returns {Promise<{ hello: (msg: any) => void, end: () => void } | null>}
 */
export async function sessionRecorder(version) {
  try {
    const { stateDir } = await import('../../lib/files.mjs');
    const state = stateDir();
    const dir = sessionsFolder(os.homedir());
    const quiet = (/** @type {() => void} */ act) => {
      try {
        act();
      } catch {
        // the Components line reads this session as not open
      }
    };
    let told = false;
    return {
      hello: (msg) => {
        if (told) return;
        told = true;
        quiet(() => recordSession(dir, { pid: process.pid, version, client: String(msg.params?.clientInfo?.name ?? '') || null, state }));
      },
      end: () => quiet(() => forgetSession(dir, process.pid)),
    };
  } catch {
    return null;
  }
}
