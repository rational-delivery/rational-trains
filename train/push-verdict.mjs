// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import os from 'node:os';

import { ConfigError, loadSettings, MACHINE_DIR, machinePath, OLD_MACHINE_NAMES, parseEnvLines } from '../lib/settings.mjs';

/** @typedef {import('./deployment.mjs').Verdict} Verdict */

const ok = () => ({ ok: true, note: undefined });
const bad = (/** @type {string} */ note) => ({ ok: false, note });

export const NOTIFY_ENV = Object.freeze(['.config', MACHINE_DIR, 'notify.env']);
export const NO_PUSH = 'optional, no push channel (decision 8)';
/** #2378: a push handed to a conductor, pending its receipt; falsy, so a reader that knows only true and null never counts it delivered. */
export const PENDING_PUSH = 0;
/** #2378: a push that needs no further try: anything but a failure, or a hand-off, which is not until its receipt. @param {unknown} pushed */
export const settled = (pushed) => pushed !== false && pushed !== PENDING_PUSH;

/**
 * Both push items ➖ without this deployment's own command, never by the machine's notify.env: another deployment's channel is not
 * this one's answer (#661). @param {{ atLevel: (key: string, level: string) => string | null | undefined }} settings @returns {Verdict | null}
 */
export const pushOff = (settings) => (settings.atLevel('notifyCommand', 'local')?.trim() ? null : { ok: null, note: NO_PUSH });

/** The folder's old name while only it is there, as machinePath reads it: before the update's machine step moves it (#661). @param {string} home @param {string} at */
const folderOf = (home, at) => (!fs.existsSync(path.join(home, at, MACHINE_DIR)) && fs.existsSync(path.join(home, at, OLD_MACHINE_NAMES.dir)) ? OLD_MACHINE_NAMES.dir : MACHINE_DIR);

/**
 * Only a topic in notify.env counts: the watchdog's notify.sh reads no other. Never quoted: the file holds secrets.
 * @param {string | null} text
 * @returns {Verdict}
 */
export function pushChannelVerdict(text) {
  const where = `~/.config/${MACHINE_DIR}/notify.env, the one file the watchdog's notify.sh reads (rational-trains.env and the environment serve a checkout's run alone)`;
  if (text == null) return bad(`no ${where}`);
  let lines;
  try {
    lines = parseEnvLines(text, 'notify.env', { quote: false });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return bad(error.message.split('\n')[0].slice(0, 200));
  }
  const topic = lines.filter((l) => l.name === 'NTFY_TOPIC').at(-1)?.value ?? '';
  if (!topic) return bad(`not set in ${where}`);
  return /^[A-Za-z0-9_-]{1,256}$/.test(topic) ? ok() : bad('the topic in notify.env is not a topic name (letters, digits, - and _), and notify.sh refuses it (its value is not shown)');
}

export const PUSH_ON = 'node rational-trains/train/setup/wizard.mjs --only machine-install';

/** @param {string} file */
const readOrNull = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
    throw error;
  }
};

/**
 * #2104: why a train's pushes reach no phone, or null where the command and notify.env's topic are both there. The command
 * as the settings resolve it, the environment included: the signal runs in the dispatcher's. Never the topic; never throws.
 * @param {{ settings?: { get: (key: string) => string | null } | null, home?: string, read?: (file: string) => string | null }} [o]
 * @returns {string | null}
 */
export function pushesOffWhy({ settings, home = process.env.HOME || os.homedir(), read = readOrNull } = {}) {
  const why = [];
  let command = null;
  try {
    const s = settings === undefined ? loadSettings() : settings;
    command = s?.get('notifyCommand')?.trim() || null;
    if (!s) why.push('the settings cannot be read');
    else if (!command) why.push('WATCHDOG_NOTIFY_CMD unset');
  } catch {
    why.push('the settings cannot be read');
  }
  // #2378: notify.sh alone reads notify.env's topic; another command is its own channel.
  if (command && !namesNotifySh(command)) return why.length ? why.join('; ') : null;
  const file = `~/.config/${MACHINE_DIR}/notify.env`;
  try {
    const text = read(machinePath(home, 'notify.env'));
    const v = pushChannelVerdict(text);
    if (!v.ok) why.push(text == null || /^(?:no |not set )/.test(String(v.note)) ? `no NTFY_TOPIC in ${file}` : String(v.note));
  } catch {
    why.push(`${file} cannot be read`);
  }
  return why.length ? why.join('; ') : null;
}

/** @param {string} command */
export const namesNotifySh = (command) => path.basename(command.trim().split(/\s+/)[0]) === 'notify.sh';

const SENDERS = Object.freeze(['dispatcher', 'watchdog', 'arrival', 'conductor']);

/**
 * #2378: each sender's channel and which is silent, never a value: the command, the conductor's push it is handed to, or the owner's off.
 * @param {{ command: string | null, off: boolean, conductor: { supported: boolean | null, via?: string, why?: string } }} o
 * @returns {{ ok: boolean, found: string }}
 */
export function sendersVerdict({ command, off, conductor }) {
  const others = SENDERS.slice(0, 3).join(', ');
  if (off) return { ok: true, found: `every sender silent by the owner's choice (an empty WATCHDOG_NOTIFY_CMD, setup's saved No): ${SENDERS.join(', ')}` };
  if (command) return { ok: true, found: `one channel: ${others} through the deployment's push command (not shown); the conductor through the same command (conductor-push.mjs --send)` };
  const own = conductor.supported === true ? `its own push (${conductor.via})` : `nothing: its push is ${conductor.supported === false ? 'unsupported' : 'unknown'} (it ${conductor.why}), so it is silent`;
  return { ok: false, found: `the channels differ: ${others} have no push command, so each push is handed to the running conductor, and with none running it is not pushed (silent); the conductor pushes ${own}` };
}

/** The one line the finale, the signal and the go message say, or null. @param {Parameters<typeof pushesOffWhy>[0]} [o] */
export function pushesOff(o) {
  const why = pushesOffWhy(o);
  return why && `pushes are off (${why}): a train's start, stop and arrival reach no phone; switch them on with ${PUSH_ON}`;
}

/**
 * A first word that is a plain path must be an executable file; a bare word, a quote or an assignment is `sh -c`'s. Never quoted: a secret.
 * @param {string | null} command
 * @param {{ home: string, deployment: string | null }} o
 * @returns {Verdict}
 */
export function dispatcherPushVerdict(command, { home, deployment }) {
  const own = deployment == null ? '' : '<deployment>';
  const file = `~/.config/${folderOf(home, '.config')}/${own ? `dispatch-${own}.env` : 'dispatch.env'}`;
  const script = `~/.local/lib/${folderOf(home, path.join('.local', 'lib'))}/${own ? `${own}/` : ''}notify.sh`;
  if (!command?.trim()) return bad(`unset, so the dispatcher pushes nothing: add WATCHDOG_NOTIFY_CMD=${script} to ${file}`);
  const first = command.trim().split(/\s+/)[0].replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/)/, () => home);
  if (!first.includes('/') || !/^[\w./+@%:,-]+$/.test(first)) return { ok: true, note: 'a shell command, not a plain file path; it is not run here' };
  if (!path.isAbsolute(first)) return bad(`its command names a file by a relative path, which the dispatcher's folder decides: name it from / or ~/ in ${file}`);
  try {
    if (!fs.statSync(first).isFile()) return bad(`the file its command names is not a file (the command is not shown): ${file}`);
  } catch {
    return bad(`the file its command names is not there (the command is not shown): install the watchdog's copies, or name ${script} in ${file}`);
  }
  try {
    fs.accessSync(first, fs.constants.X_OK);
  } catch {
    return bad('the file its command names is not executable (the command is not shown): chmod +x it');
  }
  return ok();
}
