#!/usr/bin/env node
// @ts-check
// node rational-trains/train/machine.mjs --watchdog [--dry-run | --held]  this deployment's watchdog, from this checkout's system folder
// node rational-trains/train/machine.mjs --state                         the state to ~/.rational-trains, once every writer here is new enough
// node rational-trains/train/machine.mjs --tw [--dry-run | --held]        tw, every deployment's train-watch in one dashboard, as ~/.local/bin/tw
// node rational-trains/train/machine.mjs --hub [--dry-run | --held]       the Factory Center hub as this machine's service, from the installed release its deployments run, else the dispatcher's worktree (#2011, #2676)
// Exit 0 done, 1 a step failed (a refused move, or an activation running, too), 2 usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { firstLine, runner, withUserBus } from '../lib/command-result.mjs';
import { obsoleteOf } from '../lib/deployment-obsolete.mjs';
import { activationHolder, activationLock, deploymentOf, heldBy, holdActivation, LEGACY_HOME, moveState, named, OWN_STATE, readJson, STATE_HOME, stateRoot } from '../lib/files.mjs';
import { agentFile, agentState, guiDomain, labelOf, loadAgent, readAgent, renderAgent, unloadAgent } from '../lib/launchd.mjs';
import { jobEnv, linkedNodeDir, nodeCommand, platformOf } from '../lib/platform.mjs';
import { compareReleases } from '../lib/release.mjs';
import { isDeployment, isMainModule, isNewer, MACHINE_NAMES, OLD_MACHINE_NAMES, primaryCheckout, readIfThere, stateFolder } from '../lib/settings.mjs';
import { productRoot, releasesDir, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../lib/system-root.mjs';
import { rtVersion } from '../lib/version.mjs';
import { placesOf } from './dispatch-cron.mjs';
import { isLaid } from './fetched-release.mjs';
import { ownService } from './ops/hub.mjs';
import { addressFile, FIRST, ownerOf, SUPERVISED } from './ops/hub-address.mjs';
import { liveCopies } from './release-fetch.mjs';
import { machineRoot } from './watch/trains-line.mjs';

export const WATCHDOG_FILES = Object.freeze([
  Object.freeze({ name: 'watchdog.sh', mode: 0o755 }),
  Object.freeze({ name: 'watchdog.mjs', mode: 0o644 }),
  Object.freeze({ name: 'notify.sh', mode: 0o755 }),
]);

/** #2127: the schedule's one reader, which watchdog.mjs imports from beside it as it does in the system folder. */
export const WATCHDOG_READER = Object.freeze({ name: 'watch/schedule-line.mjs', mode: 0o644 });

/** #2671: bin/rt-node, which watchdog.sh starts from beside it; no deployment, whose folders are here too, has a name with a dot. */
export const WATCHDOG_NODE = Object.freeze({ name: 'rt-node.sh', from: 'bin/rt-node', mode: 0o755 });

/**
 * Each copy and its source; what the watchdog's files start or import is laid before them. A release before #2127 has no reader,
 * whose watchdog reads the line itself, and one before #2671 no rt-node. @param {string} from
 */
const watchdogCopies = (from) => {
  const beside = [{ ...WATCHDOG_READER, src: path.join(from, 'train', WATCHDOG_READER.name) }, { ...WATCHDOG_NODE, src: path.join(from, WATCHDOG_NODE.from) }];
  return [...beside.filter((f) => fs.existsSync(f.src)), ...WATCHDOG_FILES.map((f) => ({ ...f, src: path.join(from, 'train', f.name) }))];
};

/** @param {string | null} deployment @param {{ watchdog: string }} [names] */
export const watchdogTimer = (deployment, names = MACHINE_NAMES) => (deployment == null ? `${names.watchdog}.timer` : `${names.watchdog}@${deployment}.timer`);

/** `names` OLD_MACHINE_NAMES: where a copy from before #494 put them. @param {{ home: string, deployment: string | null, names?: typeof MACHINE_NAMES }} o */
export function watchdogPlaces({ home, deployment, names = MACHINE_NAMES }) {
  if (deployment != null && !isDeployment(deployment)) throw new Error(`a deployment is a short name (rational-delivery), not ${JSON.stringify(String(deployment).slice(0, 80))}`);
  // watchdogTimer('') is the template's own name, `…@.timer`.
  const unit = watchdogTimer(deployment == null ? null : '', names).replace(/\.timer$/, '');
  return {
    dir: path.join(home, '.local', 'lib', names.dir, ...(deployment == null ? [] : [deployment])),
    unitDir: path.join(home, '.config', 'systemd', 'user'),
    units: [`${unit}.service`, `${unit}.timer`],
    timer: watchdogTimer(deployment, names),
  };
}

/** #933: every file this deployment's watchdog install lays, for the activation's snapshot before it installs. @param {{ home: string, deployment: string | null, platform?: NodeJS.Platform }} o */
export function watchdogFiles({ home, deployment, platform = platformOf() }) {
  const p = watchdogPlaces({ home, deployment });
  const service = platform === 'darwin' ? [agentFile(home, labelOf('watchdog', deployment))] : p.units.map((u) => path.join(p.unitDir, u));
  return [...[WATCHDOG_READER, WATCHDOG_NODE, ...WATCHDOG_FILES].map((f) => path.join(p.dir, f.name)), ...service];
}

/** Renamed into place, so a timer that fires mid-install never runs half a file. @param {string} src @param {string} dst @param {number} mode @param {boolean} dry @returns {string[]} */
function place(src, dst, mode, dry) {
  const bytes = fs.readFileSync(src);
  const now = fs.statSync(dst, { throwIfNoEntry: false });
  if (now?.isFile() && (now.mode & 0o777) === mode && bytes.equals(fs.readFileSync(dst))) return [`${dst}: unchanged`];
  const did = now ? 'updated' : 'installed';
  if (dry) return [`${dst}: would be ${did} (mode ${mode.toString(8)})`, ...(now ? lineDiff(dst, src) : [])];
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.${process.pid}`;
  fs.writeFileSync(tmp, bytes);
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, dst);
  return [`${dst}: ${did}`];
}

const DIFF_LINES = 12;

/**
 * #947: what an install would change in a file laid before, as `git diff -U0` shows it, never through a test's `run`. #1052: the
 * installed side may hold a person's own lines (a unit's `Environment=` token), and the trial's lines go into a PR's body, so of it
 * only the hunk's line numbers are shown; the added lines are the copy's own. @param {string} installed @param {string} laid
 */
function lineDiff(installed, laid) {
  if (fs.readFileSync(installed).equals(fs.readFileSync(laid))) return ['    the same bytes, its mode differs'];
  const r = runner('git', ['diff', '--no-index', '--no-color', '-U0', '--', installed, laid]);
  const out = r.stdout.split('\n');
  const body = out
    .slice(Math.max(0, out.findIndex((l) => l.startsWith('@@'))))
    .filter((l) => /^[+@]/.test(l))
    .map((l) => (l.startsWith('@@') ? `${/^@@ [^@]* @@/.exec(l)?.[0] ?? '@@'} (the installed lines not shown)` : l));
  if (r.status !== 1 || !body.length) return [`    its diff is not read (${firstLine(r)})`];
  return [...body.slice(0, DIFF_LINES), ...(body.length > DIFF_LINES ? [`… and ${body.length - DIFF_LINES} more`] : [])].map((l) => `    ${l}`);
}

/** @typedef {(cmd: string, args: string[], options?: { env?: Record<string, string> }) => { status: number | null, stdout: string, stderr: string, error?: string | null }} Run */

const SECONDS = /** @type {Record<string, number>} */ ({ '': 1, s: 1, sec: 1, m: 60, min: 60, h: 3600, hr: 3600 });

/** The units stay the one source of the agent's arguments, environment and interval: read, never copied. @param {{ from: string, home: string, deployment: string | null, units: string[], names?: typeof MACHINE_NAMES, job?: Record<string, string> }} o  job: every job's PATH and LANG */
export function unitAgent({ from, home, deployment, units, names = MACHINE_NAMES, job = jobEnv({ home, platform: 'darwin' }) }) {
  const [service, timer] = units.map((u) => fs.readFileSync(path.join(from, 'train', 'systemd', u), 'utf8'));
  const expand = (/** @type {string} */ s) =>
    s.replace(/%(.)/g, (all, c) => {
      const to = { h: home, i: deployment ?? '', '%': '%' }[c];
      if (to === undefined) throw new Error(`the watchdog's unit says ${all}, which no agent can stand for`);
      return to;
    });
  const env = Object.fromEntries([...service.matchAll(/^Environment=([A-Z_][A-Z0-9_]*)=(.*)$/gm)].map(([, k, v]) => [k, expand(v)]));
  const [, ...args] = (/^ExecStart=(.+)$/m.exec(service)?.[1] ?? '').trim().split(/\s+/).map(expand);
  const every = /^OnUnitActiveSec=(\d+)\s*([a-z]*)$/m.exec(timer);
  if (!every || !(every[2] in SECONDS)) throw new Error("the watchdog's timer has no OnUnitActiveSec in seconds, minutes or hours");
  const dir = watchdogPlaces({ home, deployment, names }).dir;
  return renderAgent({
    label: labelOf('watchdog', deployment),
    program: [path.join(dir, 'watchdog.sh'), ...args],
    env: { ...env, ...job },
    interval: Number(every[1]) * SECONDS[every[2]],
    log: path.join(home, '.claude', 'logs', `${named('watchdog', deployment)}.log`),
  });
}

/**
 * #2703: whether `text` is the agent this machine's installed Node lays, or another Node here does, whose folder jobEnv() puts
 * after `linked`: that folder is the one difference let through. @param {string} text @param {Parameters<typeof unitAgent>[0]} agent @param {string | null} linked
 */
export function laidByANode(text, agent, linked) {
  const after = readAgent(text)?.env?.PATH?.split(':')[linked ? 2 : 1];
  // A Node in ~/.local/bin adds no folder of its own.
  return [linked, after, path.join(agent.home, '.local', 'bin')].some((dir) => {
    const node = path.join(dir ?? '', 'node');
    return path.isAbsolute(node) && fs.existsSync(node) && text === unitAgent({ ...agent, job: jobEnv({ home: agent.home, platform: 'darwin', node, linked }) });
  });
}

/** #2671: the watchdog's LaunchAgent is byte for byte the one this release lays, the linked Node's folder on its PATH, which an older release leaves out. @param {{ home: string, deployment: string | null }} o */
export function agentByLink({ home, deployment }) {
  const text = readIfThere(agentFile(home, labelOf('watchdog', deployment)));
  const linked = linkedNodeDir(home);
  return text != null && linked != null && laidByANode(text, { from: systemRoot(), home, deployment, units: watchdogPlaces({ home, deployment }).units }, linked);
}

/**
 * `names` other than this copy's own: an older copy's places, which the deployment check compares (a test lays them too).
 * @param {{ from: string, home?: string, deployment?: string | null, run?: Run, platform?: NodeJS.Platform, dry?: boolean, names?: typeof MACHINE_NAMES }} o
 * @returns {{ ok: boolean, lines: string[] }}
 */
export function installWatchdog({ from, home = os.homedir(), deployment = null, run = runner, platform = platformOf(), dry = false, names = MACHINE_NAMES }) {
  run = withUserBus(run);
  const p = watchdogPlaces({ home, deployment, names });
  const units = p.units.map((u) => ({ src: path.join(from, 'train', 'systemd', u), dst: path.join(p.unitDir, u), mode: 0o644 }));
  const copies = [...watchdogCopies(from).map((f) => ({ src: f.src, dst: path.join(p.dir, f.name), mode: f.mode })), ...(platform === 'darwin' ? [] : units)];
  const missing = [...copies, ...units].filter((c) => !fs.existsSync(c.src)).map((c) => c.src);
  if (missing.length) return { ok: false, lines: [`not a system folder, nothing installed: ${[...new Set(missing)].join(', ')} missing`] };
  const lines = [];
  try {
    for (const c of copies) lines.push(...place(c.src, c.dst, c.mode, dry));
  } catch (error) {
    return { ok: false, lines: [...lines, `the copy failed (${error instanceof Error ? error.message : error}); the timer is not touched`] };
  }
  if (platform === 'darwin') {
    try {
      const label = labelOf('watchdog', deployment);
      // launchd opens the log before the job starts and makes no folder for it.
      if (!dry) fs.mkdirSync(path.join(home, '.claude', 'logs'), { recursive: true });
      const loaded = loadAgent({ home, label, text: unitAgent({ from, home, deployment, units: p.units, names }), run: /** @type {any} */ (run), dry });
      return { ok: true, lines: [...lines, ...loaded.map((l) => (dry ? `would: ${l}` : l))] };
    } catch (error) {
      return { ok: false, lines: [...lines, `the LaunchAgent is not loaded: ${error instanceof Error ? error.message : error}`] };
    }
  }
  const steps = [['daemon-reload'], ['enable', '--now', p.timer]];
  const shown = (/** @type {string[]} */ args) => `systemctl --user ${args.join(' ')}`;
  const left = (/** @type {number} */ at) => steps.slice(at).map(shown).join(' && ');
  if (dry) return { ok: true, lines: [...lines, ...steps.map((s) => `would run: ${shown(s)}`), ...(names === MACHINE_NAMES ? retireOld({ home, deployment, run, dry }).lines : [])] };
  const notHere = (/** @type {string} */ state, /** @type {string} */ why) => ({ ok: true, lines: [...lines, `the timer ${p.timer}${state} (${why}); the copies are installed, and what is left is: ${left(0)}`] });
  if (platform !== 'linux') return notHere(' is not installed here', `systemctl --user does not run on ${platform}`);
  // Never `show-environment`: its words could carry a secret into this line.
  const probe = run('systemctl', ['--user', 'show', '--property=Version']);
  if (probe.error || probe.status !== 0) return notHere("'s state could not be read here", `systemctl --user cannot run: ${firstLine(probe)}`);
  for (const [i, args] of steps.entries()) {
    const r = run('systemctl', ['--user', ...args]);
    if (r.error || r.status !== 0) return { ok: false, lines: [...lines, `${shown(args)} failed (${firstLine(r)}); left: ${left(i)}`] };
    lines.push(`ran: ${shown(args)}`);
  }
  const old = names === MACHINE_NAMES ? retireOld({ home, deployment, run, dry }) : { ok: true, lines: [] };
  return { ok: old.ok, lines: [...lines, ...old.lines] };
}

/**
 * This deployment's timer under its name before #494, disabled once its new one runs; a named deployment's shared template goes
 * with the last instance enabled, so another deployment's watchdog keeps running.
 * @param {{ home: string, deployment: string | null, run: Run, dry: boolean }} o @returns {{ ok: boolean, lines: string[] }}
 */
function retireOld({ home, deployment, run, dry }) {
  const p = watchdogPlaces({ home, deployment, names: OLD_MACHINE_NAMES });
  const wants = path.join(p.unitDir, 'timers.target.wants');
  const enabled = Boolean(fs.lstatSync(path.join(wants, p.timer), { throwIfNoEntry: false }));
  const others = () => (fs.existsSync(wants) ? fs.readdirSync(wants) : []).some((t) => t !== p.timer && t.startsWith(`${OLD_MACHINE_NAMES.watchdog}@`));
  const files = () => (deployment != null && others() ? [] : p.units.map((u) => path.join(p.unitDir, u)).filter((f) => fs.existsSync(f)));
  if (!enabled && !files().length) return { ok: true, lines: [] };
  const disable = ['disable', '--now', p.timer];
  if (dry) return { ok: true, lines: [...(enabled ? [`would run: systemctl --user ${disable.join(' ')}`] : []), ...files().map((f) => `would remove ${f}`)] };
  const lines = [];
  if (enabled) {
    const r = run('systemctl', ['--user', ...disable]);
    if (r.error || r.status !== 0) return { ok: false, lines: [`the old timer ${p.timer} is still enabled beside the new one (systemctl --user ${disable.join(' ')} failed: ${firstLine(r)})`] };
    lines.push(`ran: systemctl --user ${disable.join(' ')}`);
  }
  const gone = files();
  for (const f of gone) fs.rmSync(f, { force: true });
  lines.push(...gone.map((f) => `${f}: removed`));
  if (gone.length) {
    const r = run('systemctl', ['--user', 'daemon-reload']);
    lines.push(r.error || r.status !== 0 ? `systemctl --user daemon-reload failed (${firstLine(r)}): systemd forgets the removed units at its next reload` : 'ran: systemctl --user daemon-reload');
  }
  return { ok: true, lines };
}

/** #732: a copy of the machine's own, never a deployment's folder, so removing the deployment that supplied it breaks nothing. @param {string} home */
export const twPlaces = (home) => ({ copy: path.join(home, '.local', 'lib', MACHINE_NAMES.dir, 'tw.sh'), reader: path.join(home, '.local', 'lib', MACHINE_NAMES.dir, 'schedule-line.mjs'), link: path.join(home, '.local', 'bin', 'tw'), own: path.join(home, 'bin', 'tw') });

/** #2127: tw's own copy and the schedule's reader it runs from beside it, which a release before it has none of. @param {string} from @param {string} home */
const twCopies = (from, home) => [
  { src: path.join(from, 'train', 'watch', 'tw'), dst: twPlaces(home).copy, mode: 0o755 },
  { src: path.join(from, 'train', 'watch', 'schedule-line.mjs'), dst: twPlaces(home).reader, mode: 0o644 },
].filter((c, i) => !i || fs.existsSync(c.src));

/** @param {string} home */
export function twLinked(home) {
  const p = twPlaces(home);
  return Boolean(fs.lstatSync(p.link, { throwIfNoEntry: false })?.isSymbolicLink()) && fs.readlinkSync(p.link) === p.copy;
}

/** `none`: this system has no tw; `foreign`: ~/.local/bin/tw is the person's own. @param {{ from: string, home: string }} o @returns {'none' | 'current' | 'stale' | 'foreign'} */
export function twState({ from, home }) {
  const src = path.join(from, 'train', 'watch', 'tw');
  const p = twPlaces(home);
  if (!fs.existsSync(src)) return 'none';
  if (fs.lstatSync(p.link, { throwIfNoEntry: false }) && !twLinked(home)) return 'foreign';
  const same = (/** @type {{ src: string, dst: string, mode: number }} */ c) => {
    const now = fs.statSync(c.dst, { throwIfNoEntry: false });
    return now?.isFile() && (now.mode & 0o777) === c.mode && fs.readFileSync(c.src).equals(fs.readFileSync(c.dst));
  };
  return twLinked(home) && twCopies(from, home).every(same) ? 'current' : 'stale';
}

/** @param {{ from: string, home?: string, dry?: boolean, pathDirs?: string[] }} o @returns {{ ok: boolean, lines: string[] }} */
export function installTw({ from, home = os.homedir(), dry = false, pathDirs = [] }) {
  const src = path.join(from, 'train', 'watch', 'tw');
  if (!fs.existsSync(src)) return { ok: false, lines: [`not a system folder, nothing installed: ${src} missing`] };
  const p = twPlaces(home);
  const lines = [];
  try {
    for (const c of twCopies(from, home).reverse()) lines.push(...place(c.src, c.dst, c.mode, dry));
    if (twLinked(home)) lines.push(`${p.link}: unchanged`);
    else if (fs.lstatSync(p.link, { throwIfNoEntry: false })) lines.push(`${p.link} is not this system's, so it is left as it is: run the dashboard as ${p.copy}`);
    else if (dry) lines.push(`${p.link}: would be linked to ${p.copy}`);
    else {
      fs.mkdirSync(path.dirname(p.link), { recursive: true });
      fs.symlinkSync(p.copy, p.link);
      lines.push(`${p.link}: linked to ${p.copy}`);
    }
  } catch (error) {
    return { ok: false, lines: [...lines, `tw is not installed: ${error instanceof Error ? error.message : error}`] };
  }
  if (!pathDirs.includes(path.dirname(p.link))) lines.push(`${path.dirname(p.link)} is not on this PATH: add it to your shell's profile, or run ${p.link}`);
  return { ok: true, lines };
}

/** #1217: an update's refresh of the tw this system linked, never a person's own tw, and none laid where none was. @param {{ from: string, home: string, dry?: boolean }} o */
export function refreshTw({ from, home, dry = false }) {
  const state = twState({ from, home });
  if (state !== 'stale') return `tw: ${state}, nothing to refresh`;
  if (!twLinked(home)) return 'tw: not installed here, nothing to refresh';
  return twCopies(from, home).reverse().map((c) => place(c.src, c.dst, c.mode, dry)[0]).join('; ');
}

/** Meant after installWatchdog: moveState refuses an older watchdog copy, rt#163. @param {{ home?: string, crontab?: string, dry?: boolean }} [o] */
export function stateStep({ home = os.homedir(), crontab = undefined, dry = false } = {}) {
  const legacy = path.join(home, LEGACY_HOME);
  if (stateRoot(home) !== legacy) return { ok: true, moved: false, lines: [`nothing to move: the state is in ${stateRoot(home)}`] };
  if (dry) {
    const own = fs.readdirSync(legacy).filter((n) => OWN_STATE.test(n) && !fs.lstatSync(path.join(legacy, n)).isSymbolicLink());
    return { ok: true, moved: false, lines: [`would move to ${path.join(home, STATE_HOME)}, a link left at each old name: ${own.sort().join(', ') || 'nothing of its own'}`] };
  }
  try {
    const moved = moveState(home, { crontab });
    return { ok: true, moved: true, lines: [`moved to ${path.join(home, STATE_HOME)}, a link left at each old name: ${moved.join(', ')}`] };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, moved: false, lines: [`the state stays in ${legacy}: ${why}; once every deployment on this machine runs this release: node ${systemPrefix()}lib/files.mjs --move-state`] };
  }
}

export const HUB_UNIT = 'rt-factory-center.service';
/** The unit made by hand before #2011, which the managed one replaces. */
export const LEGACY_HUB_UNIT = 'factory-center.service';
const HUB_PORT = 8787;
const HUB_STOP_MS = 15_000;

/** @param {string} home */
export function hubPlaces(home) {
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  return { unitDir, unit: path.join(unitDir, HUB_UNIT), legacy: path.join(unitDir, LEGACY_HUB_UNIT), agent: agentFile(home, labelOf('hub')), record: path.join(machineRoot(home), 'factory-hub-service.json'), log: path.join(home, '.claude', 'logs', 'factory-hub.log') };
}

const RUNS_HUB = /^ExecStart=.*\bhub\.mjs\b/m;

/** #2217: `unit` where it is a hand-made user unit whose file here runs a hub. @param {string} home @param {unknown} unit @returns {string | null} */
const handMade = (home, unit) => (typeof unit === 'string' && /^[\w@.:-]+\.service$/.test(unit) && unit !== HUB_UNIT && RUNS_HUB.test(readIfThere(path.join(hubPlaces(home).unitDir, unit)) ?? '') ? unit : null);

/**
 * #2217: the service that launched the hub: the managed one, or a unit or LaunchAgent here that runs hub.mjs. Any other service
 * only holds a hub started inside it (from an editor's terminal, say), which is a detached one: null. Unread stays undefined.
 * @param {string} home @param {string | null | undefined} service @param {NodeJS.Platform} [platform] @returns {string | null | undefined}
 */
export function hubService(home, service, platform = platformOf()) {
  if (typeof service !== 'string' || service === HUB_UNIT || service === labelOf('hub')) return service;
  if (platform !== 'darwin') return handMade(home, service);
  return /^[\w.-]+$/.test(service) && /\bhub\.mjs\b/.test(readIfThere(agentFile(home, service)) ?? '') ? service : null;
}

/** #2217: the hand-made unit that runs the hub the address file names; null where none does or none is read. @param {string} home @param {NodeJS.Platform} [platform] */
function hubOwner(home, platform = platformOf()) {
  const pid = readJson(addressFile(home))?.pid;
  return Number.isInteger(pid) && pid > 0 ? handMade(home, ownerOf(pid, platform)) : null;
}

/** @param {string} home @param {string | null} unit */
const ownerFile = (home, unit) => (unit && unit !== LEGACY_HUB_UNIT ? [[unit, path.join(hubPlaces(home).unitDir, unit)]] : []);

/** #2011: every file the hub's install writes, for an activation's snapshot; #2217: the hand-made unit's that runs it too. @param {{ home: string, platform?: NodeJS.Platform, unit?: string | null }} o */
export function hubFiles({ home, platform = platformOf(), unit = hubOwner(home, platform) }) {
  const p = hubPlaces(home);
  const own = ownerFile(home, unit).flatMap(([, f]) => [f, `${f}.bak`]);
  return platform === 'darwin' ? [p.agent, p.record] : [p.unit, p.legacy, `${p.legacy}.bak`, ...own, p.record];
}

/**
 * @typedef {{ script: string, port: number, products: string[] }} Detached  a hub started by hand, as --relaunch starts it again
 * @typedef {{ release?: string, deployment?: string | null, hub: string, port: number, products: string[], legacy: string | null, detached?: Detached | null, at: string }} HubRecord
 *   release: the installed one that supplies the machine's one hub (#2676); deployment, in its place: whose dispatcher worktree does; legacy: a hand-made unit's file, kept until an activation's record;
 *   detached: the hub this install stopped, for a rollback to start again
 * @typedef {Record<string, { file: boolean, enabled: boolean, active: boolean }>} HubUnits
 * @typedef {{ from: string, port: number, products: string[], node?: string }} HubLaunch
 */

/** @param {string} home @returns {HubRecord | null} */
export const hubRecord = (home) => readJson(hubPlaces(home).record);

/**
 * #2676: whether the managed hub was laid here and its service is still switched on: one a person switched off is never started.
 * launchd keeps a switched-off agent's plist, so its own list is asked; throws where the service manager does not answer.
 * @param {{ home: string, run?: Run, platform?: NodeJS.Platform }} o
 */
export function hubLaid({ home, run = runner, platform = platformOf() }) {
  const p = hubPlaces(home);
  if (!hubRecord(home) || !fs.existsSync(platform === 'darwin' ? p.agent : p.unit)) return false;
  if (platform !== 'darwin') {
    const r = withUserBus(run)('systemctl', ['--user', 'is-enabled', HUB_UNIT]);
    if (!r.stdout.trim()) throw new Error(`whether ${HUB_UNIT} is switched on is not read: ${firstLine(r)}`);
    return r.stdout.trim() === 'enabled';
  }
  return !agentState({ label: labelOf('hub'), run: /** @type {any} */ (run) }).disabled;
}

/** The system folder of a dispatcher worktree or an installed release that holds a hub. @param {string} wt */
const hubSystem = (wt) => [path.join(wt, SYSTEM_FOLDER), wt].find((d) => fs.existsSync(path.join(d, 'train', 'ops', 'hub.mjs'))) ?? null;

/** @param {string} word */
const unitWord = (word) => {
  if (/[\s"'\\]/.test(word)) throw new Error(`the hub's unit runs no path with a space, a quote or a backslash: ${JSON.stringify(word)}`);
  return word.replace(/%/g, '%%');
};

/** @param {HubLaunch} o */
const hubArgv = ({ from, port, products, node = nodeCommand() }) => [node, path.join(from, 'train', 'ops', 'hub.mjs'), '--port', String(port), ...products.flatMap((p) => ['--product', p])];

/** The unit as `from` ships it, its ExecStart this hub's, and its PATH every job's where the installer's Node is linked (#2671). @param {HubLaunch & { home?: string }} o */
export function hubUnit({ home, ...o }) {
  const text = fs.readFileSync(path.join(o.from, 'train', 'systemd', HUB_UNIT), 'utf8').replace(/^ExecStart=.*$/m, () => `ExecStart=${hubArgv(o).map(unitWord).join(' ')}`);
  return linkedNodeDir(home) ? text.replace(/^Environment=PATH=.*$/m, () => `Environment=PATH=${unitWord(jobEnv({ home, platform: 'linux' }).PATH)}`) : text;
}

/** @param {HubLaunch & { home: string }} o */
export const hubAgent = (o) => renderAgent({ label: labelOf('hub'), program: hubArgv(o), env: { ...jobEnv({ home: o.home, platform: 'darwin' }), [SUPERVISED]: '1' }, log: hubPlaces(o.home).log, runAtLoad: true, keepAlive: true });

/**
 * #2011: the hub's units (its LaunchAgent on macOS) as they are, for a restore; #2217: the hand-made unit's that runs it too.
 * @param {{ home: string, run?: Run, platform?: NodeJS.Platform, unit?: string | null }} o @returns {HubUnits}
 */
export function hubUnits({ home, run = runner, platform = platformOf(), unit = hubOwner(home, platform) }) {
  run = withUserBus(run);
  const p = hubPlaces(home);
  if (platform === 'darwin') return { [labelOf('hub')]: { file: fs.existsSync(p.agent), enabled: fs.existsSync(p.agent), active: run('launchctl', ['print', `${guiDomain()}/${labelOf('hub')}`]).status === 0 } };
  if (platform !== 'linux') return {};
  const said = (/** @type {string[]} */ args) => run('systemctl', ['--user', ...args]).stdout.trim();
  return Object.fromEntries([[HUB_UNIT, p.unit], [LEGACY_HUB_UNIT, p.legacy], ...ownerFile(home, unit)].map(([unit, file]) => [unit, { file: fs.existsSync(file), enabled: said(['is-enabled', unit]) === 'enabled', active: said(['is-active', unit]) === 'active' }]));
}

/** @typedef {(cmd: string, args: string[]) => void} RunLogged */
/** @param {Run} run @param {string[]} lines @returns {RunLogged} */
const ranInto = (run, lines) => (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
  const r = run(cmd, args);
  lines.push(r.status === 0 ? `ran: ${cmd} ${args.join(' ')}` : `${cmd} ${args.join(' ')} failed (${firstLine(r)})`);
};

/** @param {string} home @param {HubUnits} units @param {RunLogged} ran */
function restoreAgent(home, units, ran) {
  const was = units[labelOf('hub')];
  if (!was) return;
  ran('launchctl', ['bootout', `${guiDomain()}/${labelOf('hub')}`]);
  const agent = hubPlaces(home).agent;
  if (was.active && fs.existsSync(agent)) ran('launchctl', ['bootstrap', guiDomain(), agent]);
}

/** @param {string} home @param {[string, HubUnits[string]]} unit @param {RunLogged} ran */
function restoreUnit(home, [unit, was], ran) {
  if (!was.active) ran('systemctl', ['--user', 'stop', unit]);
  if (was.file) ran('systemctl', ['--user', was.enabled ? 'enable' : 'disable', unit]);
  else fs.rmSync(path.join(hubPlaces(home).unitDir, 'default.target.wants', unit), { force: true });
}

/**
 * #2011: the hub's units back as `units` read them, their files put back before: the managed one stopped first, so its port is free.
 * @param {{ home: string, units: HubUnits, run?: Run, platform?: NodeJS.Platform }} o @returns {string[]}
 */
export function restoreHubUnits({ home, units, run = runner, platform = platformOf() }) {
  run = withUserBus(run);
  const lines = /** @type {string[]} */ ([]);
  const ran = ranInto(run, lines);
  if (platform === 'darwin') {
    restoreAgent(home, units, ran);
    return lines;
  }
  const order = Object.entries(units).filter(([unit, u]) => u.file || unit === HUB_UNIT).sort(([a]) => (a === HUB_UNIT ? -1 : 1));
  if (order.length) ran('systemctl', ['--user', 'daemon-reload']);
  for (const unit of order) restoreUnit(home, unit, ran);
  for (const [unit, was] of order) if (was.active) ran('systemctl', ['--user', 'restart', unit]);
  return lines;
}

/** EPERM: alive under another user; a zombie, ended but not reaped, is not. @param {number} pid */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat[stat.lastIndexOf(')') + 2] !== 'Z';
  } catch {
    return true;
  }
};

/** @param {number} ms */
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @param {Run} run @param {string} what @param {string[]} args @param {string[]} lines */
function must(run, what, args, lines) {
  const r = run(what, args);
  if (r.error || r.status !== 0) throw new Error(`${what} ${args.join(' ')} failed (${firstLine(r)})`);
  lines.push(`ran: ${what} ${args.join(' ')}`);
}

/**
 * The last line a hub-address.mjs child printed, read as JSON; undefined where it is none. Its HOME is the machine's the step
 * chose (#2011: RT_TICKS_HOME's, not the profile's), where the address file and a relaunched hub's are. A hub it launches is
 * `from`'s, so it never takes the product this process was given for its own (#2668).
 * @param {Run} run @param {string} from @param {string} home @param {string[]} args
 */
function hubAddressSays(run, from, home, args) {
  const r = run(process.execPath, [path.join(from, 'train', 'ops', 'hub-address.mjs'), ...args], { env: { HOME: home, RT_PRODUCT_ROOT: undefined } });
  try {
    return { r, out: JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '') };
  } catch {
    return { r, out: undefined };
  }
}

/** @param {string} file @param {string | Buffer} bytes */
function write(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, bytes, { mode: 0o644 });
  fs.chmodSync(tmp, 0o644);
  fs.renameSync(tmp, file);
}

/**
 * @typedef {{ port: number, pid: number, products: string[], supervised: boolean, service?: string | null, script?: string | null, version?: string | null }} Running  the hub hub-address.mjs --running read
 * @typedef {{ from: string, home: string, deployment: string | null, release: string | null, copy: string, run: Run, platform: NodeJS.Platform, dry: boolean, keep: { port: number, products: string[] } | null, standIn?: boolean, unit?: string | null }} HubAsk
 *   release: the installed one `from` is, null for a dispatcher worktree's; copy: the system folder whose machine.mjs a person runs; unit: the service that runs the hub, as the caller resolved it (#2217); else the running hub's
 * @typedef {{ kept: [string, Buffer | null][], units: HubUnits, stopped: Running | null }} HubBefore  what a failed install puts back
 */

/** The release of the system folder that holds a hub.mjs. @param {string} hub */
const versionOver = (hub) => rtVersion(path.resolve(hub, '..', '..', '..', 'VERSION'));

/** #2676: the hub another worktree or release supplies stays, unless `from`, a dispatcher worktree, is known to be newer. @param {HubAsk} o @param {HubRecord | null} record @returns {string | null} */
function suppliedElsewhere({ from, deployment, release, keep }, record) {
  if (keep || release || !record || !fs.existsSync(record.hub) || (!record.release && record.deployment === deployment)) return null;
  const [own, theirs] = [rtVersion(path.join(from, 'VERSION')), versionOver(record.hub)];
  if (own && theirs && isNewer(own, theirs)) return null;
  return `the hub: kept, ${record.release ? `the installed release ${record.release}` : `${record.deployment ?? 'the first deployment'}'s dispatcher worktree`} supplies it (${record.hub})`;
}

/** @param {HubAsk} o */
const againBy = ({ copy }) => `node ${path.join(copy, 'train', 'machine.mjs')} --hub`;

/** Why no hub is laid here, null where one is; `left` where a later run may lay it (#2217). @param {HubAsk} o @param {HubRecord | null} record @returns {{ ok: boolean, lines: string[], left?: boolean } | null} */
function hubRefused(o, record) {
  const { from, run, platform, dry } = o;
  const template = path.join(from, 'train', 'systemd', HUB_UNIT);
  if (!fs.existsSync(template)) return { ok: false, lines: [`not a system folder with the hub's unit, nothing installed: ${template} missing`] };
  if (platform !== 'linux' && platform !== 'darwin') return { ok: true, lines: [`the hub's service is not installed here: neither systemd nor launchd runs on ${platform}`] };
  const theirs = suppliedElsewhere(o, record);
  if (theirs) return { ok: true, lines: [theirs] };
  if (platform !== 'linux' || dry) return null;
  const probe = run('systemctl', ['--user', 'show', '--property=Version']);
  return probe.error || probe.status !== 0 ? { ok: true, left: true, lines: [`the hub's unit's state could not be read here (systemctl --user cannot run: ${firstLine(probe)}); what is left is: ${againBy(o)}`] } : null;
}

/** #2217: a LaunchAgent made by hand that runs the hub, which the install cannot stop and put back: refused before any change. @param {HubAsk} o @param {Running | null} running */
function ownerRefused(o, running) {
  const { home, platform, unit } = o;
  const owner = hubService(home, unit === undefined ? running?.service : unit, platform);
  if (platform !== 'darwin' || !owner || owner === labelOf('hub')) return null;
  return { ok: false, left: true, lines: [`the hub runs under the LaunchAgent ${owner}, made by hand, which this install cannot stop and put back: nothing changed; unload it, then ${againBy(o)}`] };
}

/**
 * #2374: a running hub newer than `from`'s copy is never replaced with it, whoever asks: left for a run from a newer copy.
 * #2399: its version is its /hub.json's, else its checkout's VERSION; one still unknown is kept as well.
 * #2676: so is the one a hub that is down was laid from, and either where `from` says no release. `kept`: nothing is owed for it.
 * @param {HubAsk} o @param {Running | null} running @param {HubRecord | null} record
 */
function olderRefused({ from, keep }, running, record) {
  const kept = (/** @type {string} */ line) => ({ ok: true, left: true, kept: true, lines: [line] });
  const script = running ? running.script : record?.hub;
  const was = running?.version || (script ? versionOver(script) : null);
  if (keep || (!running && !was)) return null;
  if (!was) return kept(`the hub (pid ${running?.pid}) says no version, nor does its checkout: kept, never replaced with a copy that may be older`);
  const own = rtVersion(path.join(from, 'VERSION'));
  if (own && !isNewer(was, own)) return null;
  const hub = running ? `the hub runs ${was}` : `the hub, which is down, was laid from ${was}`;
  return kept(own ? `${hub}, newer than ${own} in ${from}: kept, never replaced with an older copy` : `${hub}, and ${from} says no release: kept, never replaced with a copy that may be older`);
}

/** #2676: its service's restart ends every process of the service, this one too where the hub or a page of it started it. @param {HubAsk} o */
function insideRefused(o) {
  const service = ownService(process.env, o.platform);
  if (service !== HUB_UNIT && service !== labelOf('hub')) return null;
  return { ok: true, left: true, lines: [`the hub runs this process, which its move to ${o.from} would end: from a terminal, ${againBy(o)}`] };
}

/**
 * The address and checkouts the new hub keeps: `keep`'s, else the running hub's, else the record's.
 * #2399: the running hub is read by this controller's own helper, never `from`'s, which may be too old to report its version.
 * @param {HubAsk} o @param {HubRecord | null} record
 */
function hubAddressOf({ home, run, keep }, record) {
  if (keep) return { running: null, port: keep.port, products: keep.products };
  const read = hubAddressSays(run, systemRoot(), home, ['--running']);
  if (read.r.status !== 0 || read.out === undefined) return { why: `the running hub is not read (${firstLine(read.r)}), so its address is not known: nothing changed` };
  /** @type {Running | null} */
  const running = read.out;
  return { running, port: running?.port ?? record?.port ?? HUB_PORT, products: running?.products ?? record?.products ?? [] };
}

/** @param {HubAsk} o @param {HubRecord | null} record @param {{ running: Running | null, port: number, products: string[] }} at */
function hubPlan({ from, home, deployment, release, platform, unit }, record, { running, port, products }) {
  const p = hubPlaces(home);
  const darwin = platform === 'darwin';
  const owner = handMade(home, unit === undefined ? running?.service : unit);
  const legacy = darwin ? null : owner ? path.join(p.unitDir, owner) : RUNS_HUB.test(readIfThere(p.legacy) ?? '') ? p.legacy : null;
  return {
    p,
    running,
    legacy,
    next: { ...(release ? { release } : { deployment }), hub: path.join(from, 'train', 'ops', 'hub.mjs'), port, products, legacy: legacy ?? record?.legacy ?? null },
    file: darwin ? p.agent : p.unit,
    text: darwin ? hubAgent({ from, port, products, home }) : hubUnit({ from, port, products, home }),
    where: `http://127.0.0.1:${port}/${products.length ? ` with ${products.join(', ')}` : ''}`,
    detached: running && !running.supervised ? running : null,
  };
}

/** The hub as it is already, or what a dry run would do; null where the install goes on. @param {HubAsk} o @param {HubRecord | null} record @param {ReturnType<typeof hubPlan>} plan */
function hubKept({ from, dry }, record, { file, text, running, legacy, next, where, detached }) {
  if (readIfThere(file) === text && running?.supervised && !legacy && record?.hub === next.hub) return { ok: true, lines: [`${file}: unchanged, the supervised hub serves ${where}`] };
  if (!dry) return null;
  const would = [...(legacy ? [`would stop and disable ${path.basename(legacy)}, which runs a hub, its file kept`] : []), ...(detached ? [`would stop the hub running detached (pid ${detached.pid}) unless ${path.basename(legacy ?? LEGACY_HUB_UNIT)} ran it`] : [])];
  return { ok: true, lines: [...would, `${file}: would be ${fs.existsSync(file) ? 'updated' : 'installed'}, the hub from ${from} on ${where}`] };
}

/** @param {Run} run @param {Running} hub @param {string[]} lines @param {HubBefore} before */
function stopDetached(run, hub, lines, before) {
  must(run, 'kill', ['-TERM', String(hub.pid)], lines);
  before.stopped = hub;
  for (const end = Date.now() + HUB_STOP_MS; alive(hub.pid); sleep(100)) if (Date.now() > end) throw new Error(`the hub running detached (pid ${hub.pid}) did not stop in ${HUB_STOP_MS / 1000} s`);
}

/** The hand-made unit and a detached hub stopped, the record and the unit laid, the hub started and checked to serve. @param {HubAsk} o @param {ReturnType<typeof hubPlan>} plan @param {string[]} lines @param {HubBefore} before */
function switchHub(o, { p, legacy, detached, next, file, text, where }, lines, before) {
  const { from, home, run, platform } = o;
  if (legacy) {
    must(run, 'systemctl', ['--user', 'disable', '--now', path.basename(legacy)], lines);
    lines.push(`${legacy} runs a hub, made by hand: stopped and disabled, its file kept until the activation's record, then as .bak`);
  }
  if (detached && alive(detached.pid)) stopDetached(run, detached, lines, before);
  lines.push(`${file}: ${fs.existsSync(file) ? 'updated' : 'installed'}, the hub from ${from}`);
  const relaunch = before.stopped?.script ? { script: before.stopped.script, port: before.stopped.port, products: before.stopped.products } : null;
  write(p.record, `${JSON.stringify({ ...next, detached: relaunch, at: new Date().toISOString() })}\n`);
  if (platform === 'darwin') {
    fs.mkdirSync(path.dirname(p.log), { recursive: true });
    lines.push(...loadAgent({ home, label: labelOf('hub'), text, run: /** @type {any} */ (run) }));
  } else {
    write(file, text);
    for (const args of [['daemon-reload'], ['enable', HUB_UNIT], ['restart', HUB_UNIT]]) must(run, 'systemctl', ['--user', ...args], lines);
  }
  servedCheck(o, next, where, lines);
}

/** The new hub answers as the supervised one; stand-in services start no hub, so their wait is skipped (#2062). @param {HubAsk} o @param {{ port: number, products: string[] }} next @param {string} where @param {string[]} lines */
function servedCheck({ from, home, run, standIn }, next, where, lines) {
  if (standIn) {
    lines.push(`skipped the wait for the supervised hub on ${where}: this machine's services are stand-ins (RT_SERVICES_STAND_IN), which start no hub`);
    return;
  }
  const served = hubAddressSays(run, from, home, ['--served', '--port', String(next.port), ...next.products.flatMap((d) => ['--product', d])]);
  if (served.out?.ok !== true) throw new Error(served.out?.why ?? `the hub's check printed no answer (${firstLine(served.r)})`);
  lines.push(`the supervised hub (pid ${served.out.pid}) serves ${where}`);
}

/** Every file of the hub as it was, each unit's state, and a detached hub started again. @param {HubAsk} o @param {HubBefore} before */
function putHubBack({ from, home, run, platform }, { kept, units, stopped }) {
  for (const [f, bytes] of kept) {
    if (bytes == null) fs.rmSync(f, { force: true });
    else write(f, bytes);
  }
  const lines = restoreHubUnits({ home, units, run, platform });
  return stopped?.script ? [...lines, relaunchHub({ home, run, hub: { script: stopped.script, port: stopped.port, products: stopped.products }, from })] : lines;
}

/**
 * #2011: a hub started by hand that an install stopped, started again detached once its replacement is undone; `from` is a copy
 * whose hub-address.mjs has --relaunch (the running controller's, never a rolled-back worktree's).
 * @param {{ home: string, run?: Run, hub: Detached, from?: string }} o @returns {string}
 */
export function relaunchHub({ home, run = runner, hub, from = systemRoot() }) {
  const again = hubAddressSays(run, from, home, ['--relaunch', hub.script, '--port', String(hub.port), ...hub.products.flatMap((d) => ['--product', d])]);
  return again.out?.started ? `the hub running detached before is started again on port ${hub.port}` : `the hub running detached before is NOT started again (${again.out?.why ?? firstLine(again.r)})`;
}

/**
 * #2011: the machine's one Factory Center hub as a service, from `from`: `release`'s installed folder (#2676), or a dispatcher
 * worktree's system folder, which every update moves. It keeps the running hub's port and --product checkouts (`keep` gives them instead), stops a hand-made factory-center
 * unit that runs a hub (its file kept for retireLegacy) and a hub started detached, then starts its own and waits for it to serve
 * that address; any failure puts the hub back as it was, a detached one started again. Another deployment's hub stays where it is no older.
 * #2217: `unit`, the service that runs the hub, stopped, disabled and put back in its place; any other service's hub is refused.
 * `left`: nothing installed, for a later run to do (#2217).
 * @param {{ from: string, home?: string, deployment?: string | null, release?: string | null, copy?: string, run?: Run, platform?: NodeJS.Platform, dry?: boolean, keep?: { port: number, products: string[] } | null, standIn?: boolean, unit?: string | null }} o
 * @returns {{ ok: boolean, lines: string[], left?: boolean, kept?: boolean }}
 */
export function installHub({ from, home = os.homedir(), deployment = null, release = null, copy = from, run = runner, platform = platformOf(), dry = false, keep = null, standIn = false, unit = undefined }) {
  run = withUserBus(run);
  /** @type {HubAsk} */
  const o = { from, home, deployment, release, copy, run, platform, dry, keep, standIn, unit };
  const record = hubRecord(home);
  const refused = hubRefused(o, record);
  if (refused) return refused;
  const at = hubAddressOf(o, record);
  if ('why' in at) return { ok: false, lines: [String(at.why)] };
  const wrong = olderRefused(o, at.running, record) ?? ownerRefused(o, at.running);
  if (wrong) return wrong;
  const plan = hubPlan(o, record, at);
  const kept = hubKept(o, record, plan) ?? insideRefused(o);
  if (kept) return kept;
  const lines = /** @type {string[]} */ ([]);
  const owner = plan.legacy && path.basename(plan.legacy);
  /** @type {HubBefore} */
  const before = { kept: hubFiles({ home, platform, unit: owner }).map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f) : null]), units: hubUnits({ home, run, platform, unit: owner }), stopped: null };
  try {
    switchHub(o, plan, lines, before);
    return { ok: true, lines };
  } catch (error) {
    return { ok: false, lines: [...lines, ...putHubBack(o, before), `the hub is put back as it was: ${error instanceof Error ? error.message.split('\n')[0] : error}`] };
  }
}

/**
 * #2011: the hand-made unit the managed hub replaced, once no rollback can undo the replacement: its file kept as .bak.
 * @param {{ home: string, run?: Run, platform?: NodeJS.Platform }} o @returns {string[]}
 */
export function retireLegacy({ home, run = runner, platform = platformOf() }) {
  run = withUserBus(run);
  const record = hubRecord(home);
  const legacy = record?.legacy;
  if (platform !== 'linux' || !record || !legacy || !fs.existsSync(legacy)) return [];
  if (run('systemctl', ['--user', 'is-enabled', path.basename(legacy)]).stdout.trim() === 'enabled') return [`${legacy}: kept, enabled again since the hub's install`];
  try {
    fs.renameSync(legacy, `${legacy}.bak`);
    write(hubPlaces(home).record, `${JSON.stringify({ ...record, legacy: null })}\n`);
  } catch (error) {
    return [`${legacy}: not kept as .bak (${error instanceof Error ? error.message : error}); it stays disabled beside ${HUB_UNIT}`];
  }
  const r = run('systemctl', ['--user', 'daemon-reload']);
  return [`${legacy}: kept as ${legacy}.bak, ${HUB_UNIT} replaces it${r.status === 0 ? '' : `; systemctl --user daemon-reload failed (${firstLine(r)})`}`];
}

/** #2011: the last deployment's uninstall takes the hub's service with it. @param {{ home: string, run?: Run, platform?: NodeJS.Platform, dry?: boolean }} o @returns {string[]} */
export function removeHub({ home, run = runner, platform = platformOf(), dry = false }) {
  run = withUserBus(run);
  const p = hubPlaces(home);
  const what = platform === 'darwin' ? `the Factory Center hub's LaunchAgent ${labelOf('hub')}` : `the Factory Center hub's unit ${HUB_UNIT}`;
  if (dry) return [`would remove ${what}`];
  /** @type {string[]} */
  const lines = [];
  if (platform === 'darwin') lines.push(...unloadAgent({ home, label: labelOf('hub'), run: /** @type {any} */ (run) }));
  else {
    const r = run('systemctl', ['--user', 'disable', '--now', HUB_UNIT]);
    lines.push(r.status === 0 ? `disabled ${HUB_UNIT}` : `${HUB_UNIT}: not disabled (${firstLine(r)})`);
    fs.rmSync(p.unit, { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
    lines.push(`removed ${p.unit}`);
  }
  fs.rmSync(p.record, { force: true });
  return lines;
}

/** @typedef {{ wt: string | null, from: string | null, release: string | null, deployment: string | null, copy: string | null, unread: string[] }} HubSource  wt: the caller's own dispatcher worktree; unread: what is not known here, named */

/**
 * #2676: the folder the machine's hub runs from: the newest release a live deployment here runs, as installed, never merely the
 * newest installed; where that one is not installed, the dispatcher's worktree that runs it. A deployment whose release is not
 * read counts for none. `deployment`: the caller's, its worktree counted before the schedule names it; undefined for the machine's.
 * @param {{ home: string, env: NodeJS.ProcessEnv, deployment?: string | null, run?: Run }} o @returns {HubSource}
 */
export function hubSource({ home, env, deployment, run = runner }) {
  const { copies, unread } = liveCopies({ home, env, run: /** @type {any} */ (run) });
  const wt = deployment === undefined ? null : placesOf({ env, home, deployment, checkout: () => env.DISPATCH_CHECKOUT || primaryCheckout(productRoot(env)) || productRoot(env) }).worktree;
  if (wt && fs.existsSync(wt) && !copies.some((c) => c.deployment === deployment) && !obsoleteOf(stateFolder(home, deployment))) {
    const system = hubSystem(wt);
    copies.push({ deployment: deployment ?? null, system, version: system && rtVersion(path.join(system, 'VERSION')) });
  }
  const said = [...unread, ...copies.filter((c) => !c.version).map((c) => `${c.deployment ?? FIRST}'s release is not read (${c.system ? path.join(c.system, 'VERSION') : 'its folder is not known'}), so it does not move the hub`)];
  const own = (/** @type {typeof copies[number]} */ c) => Number(c.deployment === deployment);
  const [newest] = copies.filter((c) => c.version).sort((a, b) => compareReleases(String(b.version), String(a.version)) || own(b) - own(a));
  const laid = newest?.version && isLaid(home, newest.version) ? hubSystem(path.join(releasesDir(home), newest.version)) : null;
  if (laid) return { wt, from: laid, release: newest.version, deployment: null, copy: newest.system, unread: said };
  const there = [newest, copies.find(own)].find((c) => c?.system && fs.existsSync(path.join(c.system, 'train', 'ops', 'hub.mjs')));
  return { wt, from: there?.system ?? null, release: null, deployment: there?.deployment ?? null, copy: there?.system ?? null, unread: said };
}

/**
 * #2676: the machine's one mover: whoever calls it last leaves the hub on the newest release a deployment here runs. Outside an
 * activation (`held` false) the hand-made unit's file goes to .bak at once.
 * @param {{ home: string, env: NodeJS.ProcessEnv, deployment?: string | null, run?: Run, platform?: NodeJS.Platform, dry?: boolean, held?: boolean, unit?: string | null }} o
 * @returns {{ ok: boolean, lines: string[], left?: boolean, kept?: boolean }}
 */
export function hubStep({ home, env, deployment, run = runner, platform = platformOf(), dry = false, held = false, unit = undefined }) {
  const { wt, from, copy, unread, ...by } = hubSource({ home, env, deployment, run });
  if (!from) return { ok: false, lines: [...unread, `no dispatcher worktree with a hub at ${wt ?? 'any deployment here'}: the schedule installs one (train/dispatch.sh --install)`] };
  const r = installHub({ from, ...by, copy: copy ?? from, home, run, platform, dry, standIn: env.RT_SERVICES_STAND_IN === '1', unit });
  const retired = r.ok && !r.left && !dry && !held ? retireLegacy({ home, run, platform }) : [];
  return { ...r, lines: [...unread, ...r.lines, ...retired] };
}

const USAGE = `usage: node ${systemPrefix()}train/machine.mjs --watchdog [--dry-run | --held] | --state | --tw [--dry-run | --held] | --hub [--dry-run | --held]`;

/**
 * @param {string} what
 * @param {{ from: string, home: string, env: NodeJS.ProcessEnv, deployment: string | null | undefined, run: Run, platform: NodeJS.Platform | undefined, dry: boolean, held: boolean }} o
 */
function stepOf(what, { from, home, env, deployment, run, platform, dry, held }) {
  if (what === '--tw') return installTw({ from, home, dry, pathDirs: (env.PATH ?? '').split(path.delimiter) });
  if (what === '--state') return stateStep({ home });
  const o = { home, deployment: deployment === undefined ? deploymentOf(env) : deployment, run, platform: platform ?? platformOf(), dry };
  return what === '--hub' ? hubStep({ ...o, env, held }) : installWatchdog({ from, ...o });
}

/**
 * `--held`: the caller holds the machine's activation lock (#933), so nothing takes it again.
 * @param {string[]} argv
 * @param {{ home?: string, env?: NodeJS.ProcessEnv, deployment?: string | null, run?: Run, platform?: NodeJS.Platform, from?: string }} [o]
 */
export function main(argv, { home = os.homedir(), env = process.env, deployment = undefined, run = runner, platform = undefined, from = systemRoot() } = {}) {
  const [what, ...rest] = argv;
  const dry = rest.length === 1 && rest[0] === '--dry-run';
  const held = rest.length === 1 && rest[0] === '--held';
  if (!((['--watchdog', '--tw', '--hub'].includes(what) && (dry || held || !rest.length)) || (what === '--state' && !rest.length))) {
    console.error(USAGE);
    return 2;
  }
  let r;
  /** @type {ReturnType<typeof holdActivation>} */
  let hold = null;
  try {
    hold = holdActivation({ home, held: held || dry || what === '--state' });
    if (!hold) {
      console.error(`machine: an activation runs (it holds ${activationLock(home)}; ${heldBy(activationHolder(home))}): run it again once it ends`);
      return 1;
    }
    r = stepOf(what, { from, home, env, deployment, run, platform, dry, held });
  } catch (error) {
    console.error(`machine: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
    return 1;
  } finally {
    hold?.release();
  }
  for (const line of r.lines) console.log(line);
  return r.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
