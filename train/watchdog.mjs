#!/usr/bin/env node
// node rational-trains/train/watchdog.mjs [--stale-min 30] [--dry-run]   run by a systemd user timer, never the conductor
// It imports nothing from the repo: the timer runs an installed copy no checkout's state can break; a change is live
// only after the `install` lines run again (docs/designs/train-lanes.md §7).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// lib/settings.mjs's DEPLOYMENT_NAME, copied: a test holds the two equal.
export const DEPLOYMENT_NAME = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

const stateRoot = () => {
  const legacy = path.join(os.homedir(), '.gstack');
  const unlinked = (/** @type {string} */ mark) => fs.lstatSync(path.join(legacy, mark), { throwIfNoEntry: false })?.isSymbolicLink() === false;
  return ['release.lock', 'dispatch-tick.lock', 'deployments'].some(unlinked) ? legacy : path.join(os.homedir(), '.rational-trains');
};

/** lib/files.mjs's stateDir, copied. @param {string | null} [deployment] */
export const stateDir = (deployment = null) => (deployment == null ? stateRoot() : path.join(stateRoot(), 'deployments', deployment));

// lib/deployment-obsolete.mjs's OBSOLETE_FILE and obsoleteOf, copied (#2420): deployment-obsolete-2420.test.mjs holds the two equal.
export const OBSOLETE_FILE = 'obsolete.json';

/** @param {string} dir @returns {{ to: string | null, at: string | null, by: string | null } | null} */
export function movedOf(dir) {
  const file = path.join(dir, OBSOLETE_FILE);
  if (!fs.existsSync(file)) return null;
  const v = readHeartbeat(file);
  const text = (/** @type {unknown} */ x) => (typeof x === 'string' && x.trim() ? x.replace(/\s+/g, ' ').trim().slice(0, 200) : null);
  return { to: text(v?.to), at: text(v?.at), by: text(v?.by) };
}

/** @param {string} dir @param {{ to: string | null, at: string | null }} m */
const movedLine = (dir, m) => `watchdog: skipped, this deployment is obsolete: it moved to ${m.to ?? 'another machine'}${m.at ? ` on ${m.at.slice(0, 10)}` : ''}, and ${dir} is its backup here; nothing read (${path.join(dir, OBSOLETE_FILE)} marks it)`;

/** A wrong name throws: it must not read the first deployment's beats in its place. @param {NodeJS.ProcessEnv} [env] @param {string} [asker] @returns {string | null} */
export function deploymentOf(env = process.env, asker = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'files.mjs')) {
  const named = env.RT_DEPLOYMENT;
  if (named) {
    if (!DEPLOYMENT_NAME.test(named)) throw new RangeError(`RT_DEPLOYMENT is not a deployment's short name: ${JSON.stringify(named.slice(0, 80))}`);
    return named;
  }
  if (!fs.existsSync(asker)) return null;
  const r = spawnSync(process.execPath, [asker, '--deployment'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  const said = String(r.stdout ?? '').replace(/\n$/, '');
  if (r.status === 0 && (said === '' || DEPLOYMENT_NAME.test(said))) return said || null;
  throw new RangeError(`this checkout's deployment could not be read (${String(r.stderr ?? '').split('\n')[0].slice(0, 300) || `exit ${r.status ?? r.signal}`})`);
}

// host-clock.mjs's rule, copied: a gap is a sleep only above 2 minutes plus 12% of the run, more than a kernel slews.
const MIN_SLEEP_MS = 2 * 60_000;
const MAX_SLEW = 0.12;

export function readClock() {
  let bootId = null;
  try {
    bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null;
  } catch {
    try {
      bootId = execFileSync('sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 }).trim() || null;
    } catch {
      // Neither Linux nor macOS: nothing to compare a heartbeat's reading with.
    }
  }
  return { wallMs: Date.now(), monoMs: Number(process.hrtime.bigint() / 1_000_000n), bootId };
}

export function hostGap(a, b, { slew = 0 } = {}) {
  if (![a?.wallMs, a?.monoMs, b?.wallMs, b?.monoMs].every(Number.isFinite)) return null;
  const [bootA, bootB] = [a.bootId ?? null, b.bootId ?? null];
  if (bootA && bootB && bootA !== bootB) return { restarted: true, wallMs: b.wallMs - a.wallMs, monoMs: null, gapMs: null, sleptMs: 0 };
  if (Boolean(bootA) !== Boolean(bootB)) return null;
  const wallMs = b.wallMs - a.wallMs;
  const monoMs = b.monoMs - a.monoMs;
  if (wallMs < 0 || monoMs < 0) return null;
  const gapMs = wallMs - monoMs;
  const rate = Number.isFinite(slew) && Math.abs(slew) <= MAX_SLEW ? slew : 0;
  const sleptMs = gapMs > MIN_SLEEP_MS + monoMs * MAX_SLEW ? Math.round(gapMs - monoMs * rate) : 0;
  return { restarted: false, wallMs, monoMs, gapMs, sleptMs };
}

function hostPart(hb, clock) {
  try {
    return hostGap(hb?.clock, clock, { slew: hb?.clock?.slew ?? 0 });
  } catch {
    return null;
  }
}

export function silence(hb, { now = new Date(), staleMin = 30, clock = null } = {}) {
  if (!hb?.at || !(hb.inProgress ?? []).length) return null;
  const minutes = Math.floor((now - Date.parse(hb.at)) / 60000);
  if (minutes < staleMin) return null;
  if (hb.notifiedAt && Date.parse(hb.notifiedAt) >= Date.parse(hb.at)) return null;
  const cars = `${hb.inProgress.map((p) => `#${p.car}`).join(', ')} ${hb.inProgress.length > 1 ? 'are' : 'is'} in progress (last: "${hb.line}")`;
  const end = 'Nothing was restarted. Check the session (Remote Control), or resume it from the train issue.';
  const host = hostPart(hb, clock);
  // The sleep is never more than the silence it is part of: the two are read off different clocks.
  const sleptMinutes = host?.sleptMs > 0 ? Math.min(minutes, Math.max(1, Math.round(host.sleptMs / 60000))) : 0;
  if (sleptMinutes) {
    const ran = minutes - sleptMinutes;
    const conductor = ran < staleMin ? `The machine ran for ${ran} of those minutes, under the ${staleMin}-minute limit, so the conductor may be alive and beat again by itself.` : `The conductor was also silent for the ${ran} min the machine ran.`;
    return { minutes, sleptMinutes, message: `Watchdog: the host slept for about ${sleptMinutes} min of the ${minutes} min with no heartbeat from train #${hb.train}'s conductor: the laptop slept and the WSL2 VM froze with it (the wall clock moved on, the monotonic clock did not). ${conductor} ${cars}. ${end}` };
  }
  const restarted = host?.restarted ? ' The machine has booted again since that heartbeat (its boot id changed), so the monotonic clock says nothing about the time between.' : '';
  return { minutes, sleptMinutes: 0, message: `Watchdog: no heartbeat from train #${hb.train}'s conductor for ${minutes} min, while ${cars}.${restarted} ${end}` };
}

function readHeartbeat(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// #2127: the schedule's one reader, laid beside each copy as it lies beside this file; without it the schedule is unread.
const reader = await import('./watch/schedule-line.mjs').catch(() => null);
export const SCHEDULE_TAG = '# #706 train dispatcher';
// lib/launchd.mjs's LABEL_PREFIX, copied: a test holds them equal.
export const LABEL_PREFIX = 'software.omicron.rational-trains';
/** #2094: what the schedule needs and last did not find, so its loss is pushed once. */
const SCHEDULE_FILE = 'dispatcher-schedule.json';
const XML = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });

/** @typedef {NonNullable<typeof reader>} Reader */
/** @typedef {NonNullable<ReturnType<Reader['readProgram']>>} Read */

/**
 * #2094: this deployment's schedule as read: its LaunchAgent where there is one (macOS), else `crontab -l`; null with no line
 * that reads. Throws where the schedule cannot be read. @param {string | null} deployment @returns {Read | null}
 */
export function scheduledLine(deployment, { home = os.homedir(), env = process.env } = {}) {
  const agent = path.join(home, 'Library', 'LaunchAgents', `${LABEL_PREFIX}.dispatcher${deployment == null ? '' : `.${deployment}`}.plist`);
  if (!reader) throw new Error(`the schedule's reader is not beside ${fileURLToPath(import.meta.url)}: install the watchdog again`);
  return fs.existsSync(agent) ? reader.readProgram(programOf(fs.readFileSync(agent, 'utf8')), deployment) : cronRead(reader, deployment, env);
}

/** A LaunchAgent's ProgramArguments, macOS's schedule; [] with none. @param {string} text */
function programOf(text) {
  const words = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1] ?? '';
  return [...words.matchAll(/<string>([^<]*)<\/string>/g)].map(([, word]) => word.replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => XML[n]));
}

/** This deployment's crontab line, a commented line never one. @param {Reader} lines @param {string | null} deployment @param {NodeJS.ProcessEnv} env @returns {Read | null} */
function cronRead(lines, deployment, env) {
  let text;
  try {
    text = execFileSync(env.DISPATCH_CRONTAB || 'crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  } catch (error) {
    const said = String(/** @type {any} */ (error).stderr || /** @type {Error} */ (error).message).split('\n')[0];
    if (/no crontab/i.test(said)) return null;
    throw new Error(`crontab -l failed (${said})`);
  }
  const read = text.split('\n').map(lines.readScheduleLine).find((r) => r != null && r.deployment === (deployment ?? null));
  return read && 'script' in read ? read : null;
}

/** @param {string | null} deployment @param {Read} read @param {string} missing @param {string} install the launcher's install command */
function goneSaid(deployment, read, missing, install) {
  const folder = path.basename(read.system) === 'rational-trains' ? 'rational-trains/' : '';
  const cure = missing === read.launcher ? `Install the launcher again, in manual mode: ${install}` : `Run dispatch.sh --install from its primary checkout (${folder}train/dispatch.sh --install), in manual mode.`;
  return `Watchdog: the dispatcher's schedule${deployment ? ` of ${deployment}` : ''} runs ${missing === read.checkout ? 'in ' : ''}${missing}, which is not there: every tick fails, so no train starts. ${cure}`;
}

/** What this deployment's schedule runs, and what it needs and does not find, with the words for it; null where it is not read. @param {string | null} deployment */
function scheduleNow(deployment) {
  try {
    const read = scheduledLine(deployment);
    const missing = read && reader ? reader.missingOf(read, fs.existsSync) : null;
    return { runs: read && (read.launcher ?? read.script), missing, message: read && reader && missing ? goneSaid(deployment, read, missing, reader.INSTALL_LAUNCHER) : '' };
  } catch {
    return null;
  }
}

/**
 * #2094: one push at severity action when what this deployment's schedule runs, or the worktree it runs in, is not there, again
 * only once it came back or the line names another; no train issue is commented, there is no train. An unread schedule says nothing.
 * @param {{ dir: string, deployment: string | null, dryRun?: boolean, push?: (message: string) => boolean }} o
 */
function scheduleAlarm({ dir, deployment, dryRun = false, push = pushAction }) {
  const now = scheduleNow(deployment);
  if (!now) return null;
  const { runs, missing, message } = now;
  const file = path.join(dir, SCHEDULE_FILE);
  const had = readHeartbeat(file);
  const keep = (/** @type {object} */ state) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state));
  };
  if (missing === null) {
    if (had?.gone && !dryRun) keep({ path: runs, gone: false, at: new Date().toISOString() });
    return null;
  }
  if (had?.gone && had.path === missing) return null;
  if (dryRun) return { train: null, message, delivered: false };
  const delivered = push(message) === true;
  if (delivered) keep({ path: missing, gone: true, at: new Date().toISOString() });
  return { train: null, message, delivered };
}

/** This checkout's deployment; undefined where its name cannot be read, which reads no schedule. */
export const ownDeployment = () => {
  try {
    return deploymentOf();
  } catch {
    return undefined;
  }
};

/**
 * The schedule's alarm (#2094), then each silent conductor's notice.
 * @param {{ dir?: string, deployment?: string | null, now?: Date, staleMin?: number, dryRun?: boolean, notify?: typeof defaultNotify, clock?: any, alarm?: typeof scheduleAlarm }} [o]
 */
export function watch(o = {}) {
  const { dir, deployment, staleMin = 30, dryRun = false, alarm = scheduleAlarm } = o;
  // `minutes < NaN` is never true: a --stale-min that is not a number would report every heartbeat.
  if (!(typeof staleMin === 'number' && Number.isFinite(staleMin) && staleMin > 0)) throw new RangeError(`--stale-min takes a number of minutes above 0, not ${typeof staleMin === 'string' ? JSON.stringify(staleMin) : String(staleMin)}`);
  const named = deployment === undefined ? ownDeployment() : deployment;
  const at = dir ?? stateDir(named === undefined ? deploymentOf() : named);
  if (movedOf(at)) return [];
  const lost = named === undefined ? null : alarm({ dir: at, deployment: named, dryRun });
  return [...(lost ? [lost] : []), ...beats({ ...o, dir: at, staleMin })];
}

/** @param {{ dir: string, now?: Date, staleMin: number, dryRun?: boolean, notify?: typeof defaultNotify, clock?: any }} o */
function beats({ dir, now = new Date(), staleMin, dryRun = false, notify = defaultNotify, clock = readClock() }) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^heartbeat-\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const sent = [];
  for (const f of files) {
    const file = path.join(dir, f);
    const hb = readHeartbeat(file);
    if (!hb) continue;
    const s = silence(hb, { now, staleMin, clock });
    if (!s) continue;
    if (dryRun) {
      sent.push({ train: hb.train, ...s, delivered: false });
      continue;
    }
    const delivered = notify(hb.train, s.message, hb.repo, { systemName: hb.systemName, episode: `heartbeat ${hb.at}`, host: hb.host }) === true;
    // A beat written during the notice is newer than what was read: keep it, not marked as reported.
    const fresh = readHeartbeat(file);
    if (delivered && fresh?.at === hb.at) fs.writeFileSync(file, JSON.stringify({ ...fresh, notifiedAt: now.toISOString() }));
    sent.push({ train: hb.train, ...s, delivered });
  }
  return sent;
}

export function repoOf(fromBeat, env = process.env) {
  const SHAPE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
  if (SHAPE.test(String(fromBeat ?? ''))) return String(fromBeat);
  const fromEnv = `${env.RT_REPO_OWNER ?? ''}/${env.RT_REPO_NAME ?? ''}`;
  return SHAPE.test(fromEnv) ? fromEnv : null;
}

// lib/settings.mjs's RT_SYSTEM_NAME rule, copied: a test holds the two equal.
export const SYSTEM_NAME = /^[^\r\n`]{1,100}$/;

// train/watch/ui-settings.mjs's FILE and LETS_THROUGH, copied: notify-level-1651.test.mjs holds them equal.
export const UI_FILE = 'ui-settings.json';
export const LETS_THROUGH = Object.freeze({ important: Object.freeze(['action']), all: Object.freeze(['action', 'warn', 'info']), off: Object.freeze([]) });

/** #1651: the machine's notifications level holds this severity; a file that does not read is important. @param {string} severity @param {string} [root] */
function pushHeld(severity, root = stateRoot()) {
  let level = null;
  try {
    level = JSON.parse(fs.readFileSync(path.join(root, UI_FILE), 'utf8'))?.notifications;
  } catch {
    // no file, or one that does not read: the default
  }
  return !LETS_THROUGH[Object.hasOwn(LETS_THROUGH, level) ? level : 'important'].includes(severity);
}

/** For a beat of a release before #2914, which names no host: every such one is on GitHub. @param {string} repo @param {number | string} train */
const beforeHosts = (repo, train) => ['gh', 'issue', 'comment', String(train), '--repo', repo, '--body'];

/** The command that comments on the train, in its beat's own words. @param {HostWords | null | undefined} host @param {string | null} repo @param {number | string} train @returns {string[]} */
function commandOf(host, repo, train) {
  if (!host) return repo ? beforeHosts(repo, train) : [];
  const { comment } = host;
  return Array.isArray(comment) && comment.every((a) => typeof a === 'string') ? comment : [];
}

/** True when the comment went; null where none was tried. @param {string[]} argv @param {string} message */
function commentOn([tool, ...args], message) {
  if (!tool) return null;
  try {
    execFileSync(tool, [...args, `⚠️ ${message}`], { stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch {
    // The other channel may still reach him.
    return false;
  }
}

/** @typedef {{ issue?: string, comment?: string[] }} HostWords the beat's `host` (#2914): an issue's address and the command that comments on the train */

/** True when at least one channel took the message; a held push (#1651) is said only where no comment was tried (#1766). @param {number | string} train @param {string} message @param {string | null} [fromBeat] @param {{ systemName?: string | null, episode?: string, host?: HostWords | null }} [o] */
function defaultNotify(train, message, fromBeat = null, { systemName = null, episode = message, host = null } = {}) {
  const repo = repoOf(fromBeat);
  const commented = commentOn(commandOf(host, repo, train), message);
  const pushed = pushOf(message, { repo, issueUrl: host?.issue, systemName, train: Number(train) || null, episode });
  return commented === true || pushed.delivered || (pushed.held && commented === null);
}

/** #2094: the push alone, for an alarm with no train; a push the level holds counts as said. @param {string} message */
const pushAction = (message) => {
  const pushed = pushOf(message, { repo: repoOf(null), systemName: null });
  return pushed.delivered || pushed.held;
};

/**
 * The push channel at severity action: whether it took the message, and whether the level (#1651) held it. With no command, or
 * notify.sh's no topic, the push is handed to the running conductor (#2378); an empty command, the owner's No, sends nothing.
 * @param {string} message @param {{ repo: string | null, issueUrl?: string | null, systemName: string | null, train?: number | null, episode?: string }} o
 */
function pushOf(message, { repo, issueUrl = null, systemName, train = null, episode = message }) {
  const deployment = ownDeployment();
  // #1651: a conductor gone silent waits for the owner.
  const held = pushHeld('action');
  if (held || pushOff(deployment, process.env)) return { delivered: false, held };
  const r = pushRun(message, { repo, issueUrl, deployment, systemName });
  if (r?.status === 0) return { delivered: true, held };
  return { delivered: pushHanded(r, message, { train, deployment, episode }), held };
}

/** The deployment's own No, or an empty command, the owner's No: nothing is sent. @param {string | undefined} deployment @param {NodeJS.ProcessEnv} env */
export const pushOff = (deployment, env) => (deployment !== undefined && pushDeclined(deployment)) || (Object.hasOwn(env, 'WATCHDOG_NOTIFY_CMD') && !env.WATCHDOG_NOTIFY_CMD?.trim());

/** null where no command is set. @param {string} message @param {{ repo: string | null, issueUrl: string | null, deployment: string | undefined, systemName: string | null }} o */
function pushRun(message, { repo, issueUrl, deployment, systemName }) {
  const cmd = notifyCommand();
  return cmd ? spawnSync('sh', ['-c', cmd], { input: message, env: pushEnv(repo, deployment, systemName, { ...process.env, ...(issueUrl ? { RT_ISSUE_URL: issueUrl } : {}) }), stdio: ['pipe', 'ignore', 'ignore'], timeout: 60_000 }) : null;
}

/**
 * #2378: no command, or notify.sh's no topic, hands the push to the running conductor.
 * @param {{ status: number | null } | null} r @param {string} message @param {{ train: number | null, deployment: string | undefined, episode: string }} o
 */
export const pushHanded = (r, message, { train, deployment, episode }) => (!r || r.status === NO_TOPIC ? handOff(message, train, stateDir(deployment ?? null), episode) : false);

/** notify.sh's exit for no topic, or a push its level holds. */
const NO_TOPIC = 2;
const SPOOL = 'push-requests';

/** conductor-push.mjs's requestKey, copied: a test holds the two equal. @param {{ source: string, kind: string, train?: number | null, text: string }} n */
export const requestKey = (n) => createHash('sha256').update(`${n.source}\n${n.kind}\n${n.train ?? '-'}\n${n.text}`).digest('hex').slice(0, 16);

/**
 * #2378: the push written into the station's spool, which hands it to the running conductor; true once its receipt says
 * delivered. Keyed by its episode (a heartbeat's time, a lost schedule's script), whatever minutes its words say; a receipt
 * read is marked told, so the next notice of the episode hands it again as the next attempt.
 * @param {string} message @param {number | null} train @param {string} dir @param {string} [episode]
 */
export function handOff(message, train, dir, episode = message) {
  const key = requestKey({ source: 'watchdog', kind: 'stall', train, text: episode });
  const file = path.join(dir, SPOOL, `${key}.json`);
  const had = readHeartbeat(file);
  const write = (/** @type {object} */ entry) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.${process.pid}.tmp`, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    fs.renameSync(`${file}.${process.pid}.tmp`, file);
  };
  try {
    if (had?.outcome && !had.told) {
      write({ ...had, told: true });
      return had.outcome === 'delivered';
    }
    if (had && !had.outcome) return false;
    write({ key, attempt: (Number(had?.attempt) || 0) + 1, notice: { source: 'watchdog', kind: 'stall', severity: 'action', train, text: message }, at: new Date().toISOString() });
  } catch {
    // the folder cannot be written: not handed, tried again next run
  }
  return false;
}

/** The push command's environment. @param {string | null} repo @param {string | null | undefined} deployment @param {string | null} systemName @param {NodeJS.ProcessEnv} [base] */
export function pushEnv(repo, deployment, systemName, base = process.env) {
  const [owner, name] = repo ? repo.split('/') : [];
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...base, ...(repo ? { RT_REPO_OWNER: owner, RT_REPO_NAME: name } : {}), RT_NOTICE_SEVERITY: 'action' };
  if (deployment) env.RT_DEPLOYMENT = deployment;
  if (typeof systemName === 'string' && SYSTEM_NAME.test(systemName)) env.RT_SYSTEM_NAME = systemName;
  return env;
}

/**
 * The deployment's no to the push (#726): an empty last WATCHDOG_NOTIFY_CMD in its dispatcher's file, which the unit's own command
 * does not override; no line there is no answer. Read as lib/settings.mjs's machinePath reads it: rt-train, else the folder this
 * copy is installed under while only that one has the file, as an update moves the two folders together.
 * @param {string | null} deployment @param {string} [home] @param {string} [here] this copy's folder @returns {boolean}
 */
export function pushDeclined(deployment, home = os.homedir(), here = path.dirname(fileURLToPath(import.meta.url))) {
  const name = deployment == null ? 'dispatch.env' : `dispatch-${deployment}.env`;
  const lib = deployment != null && path.basename(here) === deployment ? path.dirname(here) : here;
  const now = path.join(home, '.config', 'rt-train', name);
  const was = path.dirname(lib) === path.join(home, '.local', 'lib') ? path.join(home, '.config', path.basename(lib), name) : now;
  let text;
  try {
    text = fs.readFileSync(!fs.existsSync(now) && fs.existsSync(was) ? was : now, 'utf8');
  } catch {
    return false;
  }
  const last = text
    .split(/\r?\n/)
    .map((l) => /^\s*(?:export\s+)?WATCHDOG_NOTIFY_CMD\s*=(.*)$/.exec(l.trim())?.[1])
    .filter((v) => v !== undefined)
    .at(-1);
  return last !== undefined && /^\s*(?:(["'])\1(?:\s+#.*)?|\s#.*)?$/.test(last);
}

/**
 * A loader that refuses the configuration is one stderr line, never the command (a secret).
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [loader]
 * @returns {string | null}
 */
export function notifyCommand(env = process.env, loader = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'settings.mjs')) {
  if (env.WATCHDOG_NOTIFY_CMD) return env.WATCHDOG_NOTIFY_CMD;
  if (!fs.existsSync(loader)) return null;
  const r = spawnSync(process.execPath, [loader, 'WATCHDOG_NOTIFY_CMD'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  if (r.status === 0) return String(r.stdout).replace(/\n$/, '') || null;
  const why = String(r.stderr ?? '').split('\n')[0];
  if (!/ is not set: /.test(why)) process.stderr.write(`watchdog: no push channel (${why.slice(0, 300) || `exit ${r.status ?? r.signal}`})\n`);
  return null;
}

const isMain = () => {
  try {
    return fs.realpathSync(process.argv[1] ?? '') === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
};

if (isMain()) {
  const { values: a } = parseArgs({ options: { 'stale-min': { type: 'string', default: '30' }, 'dry-run': { type: 'boolean', default: false } } });
  const staleMin = /^\d+(\.\d+)?$/.test(a['stale-min'].trim()) ? Number(a['stale-min']) : NaN;
  if (!(Number.isFinite(staleMin) && staleMin > 0)) {
    process.stderr.write(`watchdog: --stale-min takes a number of minutes above 0, not ${JSON.stringify(a['stale-min'])}\nusage: watchdog.mjs [--stale-min 30] [--dry-run]\n`);
    process.exit(64);
  }
  let deployment;
  try {
    deployment = deploymentOf();
  } catch (error) {
    process.stderr.write(`watchdog: ${error.message}; nothing read\n`);
    process.exit(1);
  }
  const moved = movedOf(stateDir(deployment));
  if (moved) console.log(movedLine(stateDir(deployment), moved));
  for (const s of moved ? [] : watch({ dir: stateDir(deployment), deployment, staleMin, dryRun: a['dry-run'] })) console.log(`== ${s.train == null ? "the dispatcher's schedule" : `#${s.train}`}${a['dry-run'] ? ' (dry run)' : s.delivered ? '' : ' (NOT delivered, tried again next run)'}: ${s.message}`);
}
