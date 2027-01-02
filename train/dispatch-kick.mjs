// What asks the dispatcher for a tick (dispatch.sh --kick, #1013) and the settings it runs by. It imports nothing that
// leads to dispatch.mjs or snapshot.mjs: say.mjs kicks through it, and the status server loads say.mjs (#2337).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { factoryAccount, hostFor } from '../lib/code-host/hosts.mjs';
import { runner } from '../lib/command-result.mjs';
import { installedSettings, noSchedule, placesOf, staleLine, taggedLines } from './dispatch-cron.mjs';
import { linesOf, readSchedule } from '../lib/schedule.mjs';
import { PAUSED } from './dispatch-pause.mjs';
import { startTick, waitedTick } from './kick-tick.mjs';
import { launcherOf, runs, scheduleCommand } from './schedule-command.mjs';
import { configuredRoles, settingsOf, systemDefault } from './settings.mjs';
import { conductorClaude } from '../lib/config.mjs';
import { jobEnv, platformOf } from '../lib/platform.mjs';
import { loadFacts } from '../lib/product.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { productRoot, systemFolderOf, systemPrefix } from '../lib/system-root.mjs';
import { QUALITY_OFF, qualityOff } from '../quality/record.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function primaryOf(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  const common = String(r.stdout ?? '').trim();
  if (r.status !== 0 || path.basename(common) !== '.git') throw new Error(`no primary checkout found from ${dir}; set DISPATCH_CHECKOUT`);
  return path.dirname(common);
}

/** DISPATCH_STATE_DIR moves the dispatcher's own files only: the heartbeats are read where heartbeat.mjs writes them. */
export function config(env = process.env) {
  const home = env.HOME || os.homedir();
  let primary = null;
  const primaryCheckout = () => (primary ??= env.DISPATCH_CHECKOUT || primaryOf(productRoot()));
  // Read when first asked for: a refused value stops the tick with its FAILED line, never a default in its place.
  let settings = null;
  const s = () => (settings ??= settingsOf(env));
  let roles = null;
  const places = Object.getOwnPropertyDescriptors(placesOf({ env, home, checkout: primaryCheckout }));
  const c = {
    env,
    home,
    get checkout() {
      return primaryCheckout();
    },
    /** The repo's refs are shared. */
    get repo() {
      return env.DISPATCH_CHECKOUT || productRoot();
    },
    get source() {
      return env.DISPATCH_SOURCE || productRoot();
    },
    git: env.DISPATCH_GIT || 'git',
    tmux: env.DISPATCH_TMUX || 'tmux',
    ps: env.DISPATCH_PS || 'ps',
    get claude() {
      return s().get('claudeCommand') || conductorClaude({ home, env }) || path.join(home, '.local', 'bin', 'claude');
    },
    get roles() {
      return (roles ??= configuredRoles({ settings: s() }));
    },
    get carIdentity() {
      const settings = s();
      return loadFacts({ env, settings }).get('carTokenFile') != null || factoryAccount(hostFor({ settings: s }), { env, settings }) != null;
    },
    crontab: env.DISPATCH_CRONTAB || 'crontab',
    /** The code host's tool, by name or path. */
    get gh() {
      return env.DISPATCH_GH || hostFor({ settings: s }).needs.tools[0];
    },
    signal: env.DISPATCH_SIGNAL ? [env.DISPATCH_SIGNAL] : [process.execPath, path.join(HERE, 'signal.mjs')],
    gate: env.DISPATCH_GATE ? [env.DISPATCH_GATE] : ['bash', path.join(HERE, 'gate.sh'), '--check'],
    startCheckMs: /^\d+$/.test(env.DISPATCH_START_CHECK_MS ?? '') ? Number(env.DISPATCH_START_CHECK_MS) : 5000,
    // Whole minutes, one or more: zero would close a conductor in the middle of a sentence.
    get idleMinutes() {
      return Number(s().get('idleMinutes'));
    },
    get stalledMinutes() {
      return Number(s().get('stalledMinutes'));
    },
    get nudgeMinutes() {
      return Number(s().get('nudgeMinutes'));
    },
    get promptMinutes() {
      return Number(s().get('promptMinutes'));
    },
    get loopMinutes() {
      return Number(s().get('loopMinutes'));
    },
    get kickWaitSeconds() {
      return Number(s().get('kickWaitSeconds'));
    },
  };
  return Object.defineProperties(c, places);
}

/** dispatch.sh reads the pause and the tick lock by these names. */
export const filesOf = (c) => ({ lock: path.join(c.stateDir, 'dispatch-lock.json'), paused: path.join(c.stateDir, PAUSED), state: path.join(c.stateDir, 'dispatch-state.json') });

export function readJson(file) {
  try {
    return { exists: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (error) {
    return { exists: error?.code !== 'ENOENT', value: null };
  }
}

export const KICK_WAIT_SECONDS = Number(systemDefault('kickWaitSeconds'));

/** Cron's environment, nothing of the session that asked: a conductor's CLAUDECODE and TMUX must not reach the next one; `installed`, the schedule's own PATH and settings (#2127). */
export function kickEnv(c, train = null, platform = platformOf(), installed = {}) {
  const PATH = platform === 'darwin' ? jobEnv({ home: c.home, platform }).PATH : '/usr/bin:/bin';
  // #1185: macOS finds Claude's Keychain login by $USER; without it the conductor starts logged out.
  const USER = c.env.USER || c.env.LOGNAME || os.userInfo().username;
  const out = { HOME: c.home, USER, LOGNAME: c.env.LOGNAME || USER, SHELL: '/bin/sh', PATH };
  for (const [k, v] of Object.entries(c.env)) if (k.startsWith('DISPATCH_') && k !== 'DISPATCH_TICK_LOCKED' && v != null) out[k] = v;
  // A deployment named in the environment stays this tick's, and so does a journal switched off.
  for (const [k, v] of [['RT_DEPLOYMENT', c.env.RT_DEPLOYMENT], [QUALITY_OFF, qualityOff(c.env) ? '1' : null]]) if (v) out[k] = v;
  out.DISPATCH_TICK_WAIT = String(c.kickWaitSeconds);
  out.DISPATCH_KICK = train ? `kicked by #${train}'s conductor after its retrospective (#1013)` : 'kicked by hand (--kick, #1013)';
  return Object.fromEntries(Object.entries({ ...out, ...installed }).filter(([, v]) => v != null && v !== ''));
}

export { launcherOf };

/** What a kick starts: the launcher in a pinned worktree, whose laid folder may be gone, where it finds a Node on the kick's PATH; else the script; or why neither can run. @param {any} c @param {string | undefined} PATH @param {typeof runner} run @returns {{ words: string[] } | { why: string }} */
function tickCommand(c, PATH, run) {
  const script = path.join(c.worktree, `${systemPrefix()}train/dispatch.sh`);
  const pinned = systemFolderOf(c.worktree) !== '' && fs.existsSync(path.join(c.worktree, PIN_FILE));
  const { words, lacks } = scheduleCommand({ home: c.home, worktree: c.worktree, script, launcher: pinned, PATH, run });
  if (words[0] !== script || runs(script)) return { words };
  return { why: `${script} is not there to run${lacks ? `, nor can the launcher that lays it: ${lacks}` : ''}` };
}

/** In the background and cron's environment, so the conductor neither waits for it nor lends it its session; `wait`, in the foreground. */
export function kick(c, { run = runner, start = startTick, train = null, wait = false } = {}) {
  const p = readJson(filesOf(c).paused);
  if (p.exists) return { ok: !wait, kicked: false, text: `paused${p.value?.at ? ` since ${p.value.at}` : ''}${p.value?.reason ? ` (${p.value.reason})` : ''}: no tick kicked; nothing starts until --resume` };
  let tagged, installed;
  try {
    const schedule = readSchedule(c, run);
    tagged = taggedLines(schedule, c.deployment);
    installed = installedSettings(c, tagged, linesOf(schedule), run);
  } catch (error) {
    return { ok: false, kicked: false, text: `no tick kicked: ${error.message}` };
  }
  if (!tagged.length) return { ok: false, kicked: false, text: `no tick kicked: the dispatcher is not installed (${noSchedule(c)}; the owner runs ${systemPrefix()}train/dispatch.sh --install)` };
  const stale = staleLine(c, tagged);
  const env = kickEnv(c, train, platformOf(), installed);
  const command = tickCommand(c, env.PATH, run);
  if ('why' in command) return { ok: false, kicked: false, text: `no tick kicked: ${command.why}${stale ? `; ${stale}` : ''}` };
  fs.mkdirSync(path.dirname(c.cronLog), { recursive: true });
  if (wait) return waitedTick(command.words, env, c, stale);
  const pid = start(command.words, env, c.cronLog);
  return { ok: true, kicked: true, text: `kicked: the dispatcher's tick runs now in the background (pid ${pid ?? '?'}), as cron's does${train ? `, for #${train}` : ''}; it waits up to ${c.kickWaitSeconds / 60} min for a tick already running, and its line lands in ${c.log}${stale ? `. But ${stale}` : ''}` };
}
