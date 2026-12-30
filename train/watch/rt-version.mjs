#!/usr/bin/env node
// @ts-check
// node rt-version.mjs [--fetch] [--json] [--journal <file>] [--root <product checkout>]   read only
//   RT 0.1.0 · main 0.5.34.1 @87a98b9e · dispatcher 0.5.34.1 ✓ · 🚆 #<train> 0.5.34
// Every field is read, never guessed: one that cannot be read is left out or says so.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ownLine, placesOf } from '../dispatch-cron.mjs';
import { readSchedule } from '../../lib/schedule.mjs';
import { readScheduleLine } from './schedule-line.mjs';
import { deploymentOf, tailOf } from '../../lib/files.mjs';
import { releaseAt, systemAt } from '../../lib/system-at.mjs';
import { installedRelease, productGiven, productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { isMain } from '../../lib/main.mjs';
import { minutesOf } from '../../lib/launchd.mjs';
import { KIND_MARKS } from '../../quality/train-options.mjs';
import { releaseFiles } from '../release-files.mjs';
import { components, hubReading, SERVER_LABEL } from '../ops/core/components.mjs';
import { FIRST, hubAddress } from '../ops/hub-address.mjs';
import { primaryCheckout } from '../../lib/settings.mjs';

const RED = '\x1b[31m';
const RST = '\x1b[0m';

/** Null when git says no. @param {string} dir @param {string[]} args */
const git = (dir, args) => {
  try {
    // A timeout, or a hanging fetch leaves a node and a git behind every minute; a credential prompt fails, never waits.
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
  } catch {
    return null;
  }
};

/** @param {string | undefined} file */
const crontab = (file) => {
  try {
    if (file) return fs.readFileSync(file, 'utf8');
    return readSchedule({ home: os.homedir(), crontab: 'crontab' });
  } catch {
    return '';
  }
};

const prefixOrNull = () => {
  try {
    return systemPrefix();
  } catch {
    return null;
  }
};

/** Null when no line of this deployment's names one. @param {string} text @param {string | null} deployment @param {string | null} [prefix] */
export function dispatcherCheckout(text, deployment, prefix = prefixOrNull()) {
  if (prefix == null) return null;
  const folder = prefix.replace(/\/$/, '');
  for (const line of String(text).split('\n')) {
    if (!ownLine(line, deployment)) continue;
    const r = readScheduleLine(line);
    if (!r || !('system' in r)) continue;
    const dir = r.system;
    if (!folder) return dir;
    if (dir.endsWith(`/${folder}`)) return dir.slice(0, -folder.length - 1);
  }
  return null;
}

/** The tick's minutes of the hour from this deployment's line; null for none or a shape launchd would not read. @param {string} text @param {string | null} deployment */
function tickMinutes(text, deployment) {
  const read = String(text).split('\n').flatMap((l) => {
    const r = ownLine(l, deployment) ? readScheduleLine(l) : null;
    return r && 'schedule' in r ? [r.schedule] : [];
  });
  try {
    return read.length ? minutesOf(read[0]) : null;
  } catch {
    return null;
  }
}

/** The first scheduled tick strictly after `at`, in ms; null without a schedule. @param {number[] | null | undefined} minutes @param {number} at */
export function tickAfter(minutes, at) {
  if (!minutes?.length || !Number.isFinite(at)) return null;
  const start = Math.floor(at / 60_000) * 60_000;
  for (let i = 1; i <= 60; i += 1) if (minutes.includes(new Date(start + i * 60_000).getMinutes())) return start + i * 60_000;
  return null;
}

/** The newest finished train's arrival: its lock goes at the first tick after it, after that tick's activation was skipped. @param {any} reading */
const endedAt = (reading) =>
  (Array.isArray(reading?.trains) ? reading.trains : [])
    .filter((/** @type {any} */ t) => t?.state === 'arrived' || t?.state === 'closed')
    .map((/** @type {any} */ t) => String(t.arrivedAt ?? t.stateAt ?? ''))
    .filter((/** @type {string} */ at) => Number.isFinite(Date.parse(at)))
    .sort()
    .at(-1) ?? null;

/** @param {any} reading */
export function runningTrain(reading) {
  if (!reading?.ok || !Array.isArray(reading.trains)) return null;
  const running = reading.trains.filter((/** @type {any} */ t) => t?.state === 'running');
  running.sort((/** @type {any} */ a, /** @type {any} */ b) => String(b.stateAt ?? '').localeCompare(String(a.stateAt ?? '')));
  return running[0] ?? null;
}

/** Null outside a git checkout; an installed release's is the product it is given. @param {string} [dir] @returns {{ root: string, prefix: string } | null} */
export function systemCheckout(dir) {
  if (dir === undefined && installedRelease()) return productGiven() ? { root: productRoot(), prefix: systemPrefix() } : null;
  return checkoutAt(dir ?? systemRoot());
}

/** @param {string} dir */
function checkoutAt(dir) {
  const root = git(dir, ['rev-parse', '--show-toplevel']);
  const prefix = root ? git(dir, ['rev-parse', '--show-prefix']) : null;
  return root && prefix != null ? { root, prefix } : null;
}

/** Null for none, or a product file the loader refuses. @param {() => { version: string | null }} [load] */
export function productVersionFile(load = releaseFiles) {
  try {
    return load().version;
  } catch {
    return null;
  }
}

/**
 * @param {{ root: string, system?: { root: string, prefix: string } | null, versionFile?: string | null, crontabText: string, deployment: string | null, reading: any }} o
 */
export function readVersions({ root, system = systemCheckout(), versionFile = productVersionFile(), crontabText, deployment, reading }) {
  const rt = system ? releaseAt(showIn(system.root), 'origin/main') : null;
  const mainSha = git(root, ['rev-parse', 'origin/main']);
  /** @param {string} dir @param {string} ref */
  const versionAt = (dir, ref) => (versionFile ? git(dir, ['show', `${ref}:${versionFile}`]) : null);
  // Both from the one sha just read, so the version and the sha are one commit's even if a fetch lands between.
  const main = mainSha ? { version: versionAt(root, mainSha), sha: mainSha.slice(0, 8) } : null;
  const wt = dispatcherCheckout(crontabText, deployment);
  /** @type {{ installed: boolean, version: string | null, behind: number | null, sha?: string | null, movedAt?: string | null, endedAt?: string | null, minutes?: number[] | null }} */
  let dispatcher = { installed: false, version: null, behind: null };
  if (wt) {
    const head = git(wt, ['rev-parse', 'HEAD']);
    // A checkout that has not fetched that commit cannot count it: null (`✗ ? behind`), never 0.
    const count = (/** @type {string} */ ref) => {
      const n = git(wt, ['rev-list', '--count', `HEAD..${ref}`]);
      return n != null && /^\d+$/.test(n) ? Number(n) : null;
    };
    const behind = !head || !mainSha ? null : head === mainSha ? 0 : count(mainSha);
    const movedAt = mainSha ? git(root, ['log', '-1', '--format=%cI', mainSha]) : null;
    dispatcher = { installed: true, version: versionAt(wt, 'HEAD'), behind, sha: head ? head.slice(0, 8) : null, movedAt: movedAt || null, endedAt: endedAt(reading), minutes: tickMinutes(crontabText, deployment) };
  }
  const t = runningTrain(reading);
  const train = t ? { number: t.train, version: t.version ?? null, mark: KIND_MARKS[/** @type {keyof KIND_MARKS} */ (t.kind)] ?? KIND_MARKS.standard } : null;
  return { rt, main, dispatcher, train };
}

/** @typedef {import('../ops/core/components.mjs').Reading} Reading */

/** @param {string} file */
const versionIn = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
};

/** What the hub of this machine reports of itself and its servers; null when none answers. @param {string} home @returns {Promise<any>} */
async function hubReport(home) {
  const a = await hubAddress({ home });
  if (!a) return null;
  const r = await fetch(`${a.url}hub.json`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
  return r?.ok ? r.json().catch(() => ({})) : {};
}

/** @param {any} hub @param {string} id @returns {Reading[]} */
function hubReadings(hub, id) {
  const ran = hub?.servers?.[id];
  /** @type {Reading} */
  const server = !hub
    ? { name: 'server', label: SERVER_LABEL, version: null, applies: false, why: 'no hub answers' }
    : hub.servers
      ? { name: 'server', label: SERVER_LABEL, version: ran?.version ?? null, applies: Boolean(ran), why: ran ? null : 'not running' }
      : { name: 'server', label: SERVER_LABEL, version: null, applies: true, why: 'a hub older than its report of its servers' };
  return [server, hubReading(hub)];
}

/** @param {string} root @returns {import('../../lib/system-at.mjs').Show} */
const showIn = (root) => (rev, file) => git(root, ['show', `${rev}:${file}`]);

/** The watchdog's files as main's release has them; a `why` where they are not read. @param {string | undefined} root @param {string[]} names @returns {{ files: (string | null)[], why: string }} */
function watchdogOnMain(root, names) {
  try {
    const main = root ? systemAt(showIn(root), 'origin/main') : null;
    return { files: names.map((name) => main?.text(`train/${name}`)?.trim() ?? null), why: 'the copy on main not read' };
  } catch (error) {
    return { files: [null], why: `the release on main not read: ${/** @type {Error} */ (error).message}` };
  }
}

/** The installed watchdog is a copy of the system's files: main's bytes, or another copy. @param {{ home: string, deployment: string | null, system: { root: string, prefix: string } | null, rt: string | null }} o @returns {Promise<Reading>} */
async function watchdogReading({ home, deployment, system, rt }) {
  const { WATCHDOG_FILES, watchdogPlaces } = await import('../machine.mjs');
  const label = 'the watchdog';
  const dir = watchdogPlaces({ home, deployment }).dir;
  if (!WATCHDOG_FILES.some((f) => fs.existsSync(path.join(dir, f.name)))) return { name: 'watchdog', label, version: null, applies: false, why: 'not installed' };
  const main = watchdogOnMain(system?.root, WATCHDOG_FILES.map((f) => f.name));
  if (main.files.includes(null)) return { name: 'watchdog', label, version: null, applies: true, why: main.why };
  return WATCHDOG_FILES.every((f, i) => versionIn(path.join(dir, f.name)) === main.files[i]) ? { name: 'watchdog', label, version: rt, applies: true } : { name: 'watchdog', label, version: null, applies: true, differs: true, why: 'its files differ from the copy on main' };
}

/** One reading per version the open sessions' status servers of this state folder run (train/status/mcp-sessions.mjs). @param {string | null} dir @param {string} home @returns {Promise<Reading[]>} */
async function sessionReadings(dir, home) {
  const { openSessions, sessionsFolder } = await import('../status/mcp-sessions.mjs');
  const open = dir ? openSessions(sessionsFolder(home), dir) : [];
  if (!open.length) return [{ name: 'mcp', label: "the sessions' status MCP", version: null, applies: false, why: 'no session has one open' }];
  /** @type {Map<string | null, number>} */
  const by = new Map();
  for (const s of open) by.set(s.version, (by.get(s.version) ?? 0) + 1);
  return [...by].map(([version, n]) => ({ name: 'mcp', label: `the status MCP of ${n} open session${n === 1 ? '' : 's'}`, version, applies: true }));
}

/**
 * The host's own components, each saying whether it applies: Claude Code's plugin where it loads one (lib/plugin-version.mjs);
 * a machine without Claude Code has none to read.
 * @param {{ root: string, env?: NodeJS.ProcessEnv, list?: import('../../lib/plugin-version.mjs').List }} o @returns {Promise<Reading[]>}
 */
export async function pluginReadings({ root, env = process.env, list }) {
  const pv = await import('../../lib/plugin-version.mjs');
  /** @type {import('../../lib/plugin-version.mjs').Ran | null} */
  let ran = null;
  const v = pv.readVersions({ root, env, list: (r, e) => (ran ??= (list ?? pv.listPlugins)(r, e)) });
  const label = 'the plugin';
  if (v.state === 'not-applicable') return [{ name: 'plugin', label, version: null, applies: false, why: v.line.replace(/^not applicable: /, '') }];
  // #2867: a newer or an older one is no lag, whatever its hooks' release.
  if (v.state === 'pointers') return [{ name: 'plugin', label, version: null, applies: false, why: `${v.plugin} holds pointers, which serve every release` }];
  if (v.state === 'undiscovered' && /ENOENT/.test(String(/** @type {any} */ (ran)?.error ?? ''))) return [{ name: 'plugin', label, version: null, applies: false, why: 'no Claude Code on this machine' }];
  return [{ name: 'plugin', label, version: v.plugin, applies: true, why: v.plugin ? null : v.line }];
}

/**
 * #1865: each component's Rational Trains VERSION from its own system folder, never a product's release version; one this
 * installation lacks does not apply. `host` adds the host's own components.
 * @param {{ rt: string | null, system: { root: string, prefix: string } | null, wt: string | null, dir: string | null, home: string, deployment: string | null, hub?: (home: string) => Promise<any>, host?: () => Promise<Reading[]> }} o
 * @returns {Promise<Reading[]>}
 */
export async function readComponents({ rt, system, wt, dir, home, deployment, hub = hubReport, host = async () => [] }) {
  const at = (/** @type {string | null} */ root) => (root && system ? versionIn(path.join(root, system.prefix, 'VERSION')) : null);
  return [
    { name: 'copy', label: 'the copy on main', version: rt, applies: true },
    { name: 'checkout', label: 'the primary checkout', version: at(system ? primaryCheckout(system.root) : null), applies: true },
    { name: 'dispatcher', label: "the dispatcher's worktree", version: at(wt), applies: Boolean(wt), why: wt ? null : 'no dispatcher installed' },
    ...hubReadings(await hub(home).catch(() => null), deployment ?? FIRST),
    await watchdogReading({ home, deployment, system, rt }),
    ...(await sessionReadings(dir, home)),
    ...(await host().catch(() => [])),
  ];
}

const hhmm = (/** @type {number} */ ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * #1106: the words of a lag no tick could have closed yet, or null once one could and did not: red then. The tick after main
 * moved activates it, the second after a train ended; a running train holds it. Without the last tick's time, null as before.
 * @param {ReturnType<typeof readVersions>} v @param {string | null} tickAt @param {number} now
 */
export function catchUp(v, tickAt, now) {
  const d = v.dispatcher;
  if (v.train) return `catches up once #${v.train.number} ends`;
  const ticked = Date.parse(tickAt ?? '');
  const moved = Date.parse(d.movedAt ?? '');
  if (!Number.isFinite(ticked) || !Number.isFinite(moved)) return null;
  const ended = Date.parse(d.endedAt ?? '');
  const afterEnd = Number.isFinite(ended) ? tickAfter(d.minutes, tickAfter(d.minutes, ended) ?? ended) ?? ended : -Infinity;
  const due = Math.max(tickAfter(d.minutes, moved) ?? moved, afterEnd);
  if (ticked >= due) return null;
  // #1142: the due tick had its interval, up to the next scheduled one; none recorded since is a stuck dispatcher, red.
  const missed = tickAfter(d.minutes, due);
  if (missed != null && now >= missed) return null;
  return d.minutes?.length ? `catches up at ${hhmm(Math.max(due, tickAfter(d.minutes, now - 60_000) ?? due))}` : 'catches up at its next tick';
}

/** A tick that lost the machine's activation lock, as activate.mjs words it; lib/files.mjs's heldBy follows the lock's name. */
export const BUSY = /activation: nothing activated, an activation runs: it holds \S*activation\.lock/;
const HOLDER = /activation\.lock[^;]*; (held by .+?) since [^;]+$/;
const NOTE = /(?:^|; | \| )activation: (.+?)(?: \(exit \d+\))?$/;
const TAIL_BYTES = 16 * 1024;

/**
 * #1163: why a tick's log line says it activated nothing, or that its activation failed, in tw's few words; null for a line
 * with no such note. @param {string} line @returns {string | null}
 */
export function waitsOf(line) {
  const note = NOTE.exec(String(line ?? ''))?.[1];
  if (!note) return null;
  if (BUSY.test(`activation: ${note}`)) return `activation.lock, ${HOLDER.exec(note)?.[1] ?? 'its holder unnamed'}`.replaceAll('·', '-');
  if (note.startsWith('FAILED')) {
    const step = /^FAILED at (.+?) \(/.exec(note)?.[1];
    return step ? `its activation FAILED at ${step}` : 'its activation FAILED';
  }
  if (!note.startsWith('nothing activated, ')) return null;
  const why = note.slice('nothing activated, '.length).replace(/ \(\/[^)]*\)/g, '').split(': ')[0].replaceAll('·', '-');
  return why.length > 100 ? `${why.slice(0, 99)}…` : why;
}

/** The newest stamped line of this deployment's dispatcher log; null where none is read. @param {NodeJS.ProcessEnv} [env] */
function lastTickLine(env = process.env) {
  try {
    const log = tailOf(placesOf({ env, home: env.HOME || os.homedir(), checkout: () => '' }).log, TAIL_BYTES);
    return log.split('\n').filter((l) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ \| /.test(l)).at(-1) ?? null;
  } catch {
    return null;
  }
}

/** Main's release is another than the dispatcher's, which is behind it. @param {ReturnType<typeof readVersions>} v */
const otherRelease = (v) => Boolean(v.dispatcher.installed && v.dispatcher.behind !== 0 && v.main?.version && v.dispatcher.version && v.main.version !== v.dispatcher.version);

/** @param {ReturnType<typeof readVersions>} v */
const waitsNow = (v) => (otherRelease(v) ? waitsOf(lastTickLine() ?? '') : null);

/** @param {ReturnType<typeof readVersions>} v @param {string | null} waits */
const markOf = (v, waits) => (waits && otherRelease(v) ? `, ⏳ ${v.main?.version} waits: ${waits}` : '');

/** @param {ReturnType<typeof readVersions>} v @param {boolean} colour @param {{ tickAt: string | null, now: number, waits: string | null }} o */
function dispatcherPart(v, colour, { tickAt, now, waits }) {
  const d = v.dispatcher;
  if (!d.installed) return 'dispatcher: not installed';
  if (d.behind === 0) return `dispatcher ${d.version ?? '?'} ✓`;
  const wait = catchUp(v, tickAt, now);
  const text = wait ? `dispatcher ${d.version ?? '?'}: ${d.behind ?? '?'} behind, ${wait}` : `dispatcher ${d.version ?? '?'} ✗ ${d.behind ?? '?'} behind${markOf(v, waits)}`;
  return colour && !wait ? `${RED}${text}${RST}` : text;
}

/**
 * `waits`, when not given, is read from this deployment's last tick, and only for a newer release behind (#1163).
 * @param {ReturnType<typeof readVersions> & { components?: Reading[] | null }} v @param {boolean} colour @param {{ tickAt?: string | null, now?: number, waits?: string | null }} [o]
 */
export function formatLine(v, colour = true, { tickAt = null, now = Date.now(), waits = waitsNow(v) } = {}) {
  const parts = [];
  if (v.rt) parts.push(`RT ${v.rt}`);
  if (v.components?.length) parts.push(components(v.components).mark);
  parts.push(v.main ? `main ${v.main.version ?? '?'} @${v.main.sha}` : 'main: unreadable', dispatcherPart(v, colour, { tickAt, now, waits }));
  parts.push(v.train ? `${v.train.mark} #${v.train.number}${v.train.version ? ` ${v.train.version}` : ''}` : 'no train running');
  return parts.join(' · ');
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} env */
function main(argv, env = process.env) {
  const { values } = parseArgs({ args: argv, options: { fetch: { type: 'boolean' }, json: { type: 'boolean' }, journal: { type: 'string' }, root: { type: 'string' }, crontab: { type: 'string' }, plain: { type: 'boolean' } } });
  const root = values.root ? path.resolve(values.root) : productRoot(env);
  const system = systemCheckout();
  if (values.fetch) for (const dir of new Set([root, system?.root ?? root])) git(dir, ['fetch', '-q', 'origin']);
  let reading = null;
  try {
    if (values.journal) reading = JSON.parse(fs.readFileSync(values.journal, 'utf8'));
  } catch {
    reading = null;
  }
  let deployment = null;
  try {
    deployment = deploymentOf(env) || null;
  } catch {
    deployment = null; // a name the loader refuses: train-watch has stopped already
  }
  const v = readVersions({ root, system, crontabText: crontab(values.crontab), deployment, reading });
  process.stdout.write(values.json ? `${JSON.stringify(v)}\n` : `${formatLine(v, !values.plain)}\n`);
}

// Through a symlink too, never a silent exit 0.
if (isMain(import.meta.url)) main(process.argv.slice(2));
