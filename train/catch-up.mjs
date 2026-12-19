#!/usr/bin/env node
// @ts-check
// node train/catch-up.mjs [--dry-run] [--repo DIR] [--to X.Y.Z]   brings this machine to origin/main's release (#2211), in order,
//   each step saying what it did or why not: the primary checkout, fast-forward only; this project's Factory Center, restarted
//   through the hub; the hub itself, by who launched it (#2217); the plugin in every scope it is installed in, by the refresh plan
//   the upgrade screen shows (#2417); the open sessions whose status MCP is behind, listed by name with what each needs, never
//   stopped or restarted. A refused move stops it before the restart. --dry-run fetches, moves, restarts and removes nothing. --to: the release it is asked for, which main may not hold yet.
//   --in-page: the page's own server runs it, and the hub restarts that server once it ends.
//   Exit 0 done, 1 a step not done, 2 a usage error, 3 done but origin/main holds no --to yet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { activationLock, holdActivation } from '../lib/files.mjs';
import { main as refreshMain, refreshPlan } from '../lib/plugin-refresh.mjs';
import { guiDomain } from '../lib/launchd.mjs';
import { platformOf } from '../lib/platform.mjs';
import { isRelease } from '../lib/release.mjs';
import { busyRunner, gitRunner, isDeploymentRepo, moveCheckout, moveSettings, primaryOf, servedCopy, startAfterMove, startRefresh } from '../lib/session-hook.mjs';
import { ConfigError, isMainModule, isNewer, stateFolder, stateRoot } from '../lib/settings.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../lib/system-root.mjs';
import { runner, withUserBus } from './command-result.mjs';
import { HUB_UNIT, hubService, hubSource, hubStep } from './machine.mjs';
import { codeLabel, codeOf } from './ops/code.mjs';
import { FIRST, handOver, hubAddress, runningHub, servedHub } from './ops/hub-address.mjs';
import { cwdOf, sessionsBehind, sessionsFolder, startOf } from './status/mcp-sessions.mjs';

const USAGE = 'usage: node train/catch-up.mjs [--dry-run] [--repo DIR] [--to X.Y.Z]';
/** Exit 3: done, while origin/main holds an older release than the one asked for. */
export const NOT_ON_MAIN = 3;
export const RECONNECT = 'reconnect its status MCP (/mcp, then plugin:rational-trains:trains, Reconnect): it loads the copy, and the conversation stays';
const UNSAID = 'open a new session: its status MCP does not say its version';
const POST_MS = 10_000;
/** #2217: a supervised hub's restart, its own on new code within SELF_CHECK_MS once no page loads, or its service's. */
const HUB_WAIT_MS = 60_000;

/** @typedef {import('../lib/session-hook.mjs').Run} Run */
/** @typedef {(o?: { home?: string }) => Promise<{ url: string } | null>} HubAt */
/** @typedef {{ ok: boolean, line: string }} Step */

/** @param {unknown} error */
const firstLine = (error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 200);

/**
 * This project's Factory Center, ended by the hub so its next page load starts the moved copy (the hub's POST /d/<id>/restart).
 * @param {{ home: string, id: string, dryRun: boolean, inPage: boolean, hub: HubAt, post: typeof fetch }} o @returns {Promise<Step>}
 */
async function restartServer({ home, id, dryRun, inPage, hub, post }) {
  if (inPage) return { ok: true, line: "this page's server runs this step: the hub restarts it on its moved copy within a minute of the step's end" };
  const at = await hub({ home });
  if (!at) return { ok: true, line: 'no Factory Center hub runs on this machine, so none is restarted; a server started on its own is restarted where it runs' };
  const url = new URL(`d/${id}/restart`, at.url).href;
  if (dryRun) return { ok: true, line: `would ask the hub on ${at.url} to restart it (POST ${url})` };
  try {
    const r = await post(url, { method: 'POST', signal: AbortSignal.timeout(POST_MS) });
    const text = await r.text();
    if (r.status !== 202) return { ok: false, line: `the hub on ${at.url} did not restart it (HTTP ${r.status}: ${text.trim().split('\n')[0].slice(0, 200)})` };
    return { ok: true, line: JSON.parse(text)?.restarted === true ? `the hub on ${at.url} restarted it: its next page load starts the moved copy` : `the hub on ${at.url} had none running: its next page load starts the moved copy` };
  } catch (error) {
    return { ok: false, line: `the hub on ${at.url} did not answer (${firstLine(error)})` };
  }
}

/**
 * #2217: what the hub step does to the machine, each a seam; `restart` answers null when the service took it, else why not;
 * `source`, the dispatcher worktree's system folder the hub's install lays the hub from.
 * @typedef {{ running: typeof runningHub, served: typeof servedHub, handOver: typeof handOver, install: (unit: string) => { ok: boolean, lines: string[], left?: boolean }, restart: (service: string) => string | null, source: () => string | null }} HubOps
 * @typedef {NonNullable<Awaited<ReturnType<typeof runningHub>>>} Running
 */

/** @param {{ home: string, env: NodeJS.ProcessEnv, primary: string, deployment: string | null }} o @returns {HubOps} */
export const hubOps = ({ home, env, primary, deployment }) => ({
  source: () => hubSource({ home, env: { ...env, RT_PRODUCT_ROOT: primary }, deployment }).from,
  running: runningHub,
  served: servedHub,
  handOver,
  install: (unit) => {
    const hold = holdActivation({ home });
    if (!hold) return { ok: false, lines: [`an activation runs (it holds ${activationLock(home)}): run this again once it ends`] };
    try {
      return hubStep({ home, env: { ...env, RT_PRODUCT_ROOT: primary }, deployment, unit });
    } finally {
      hold.release();
    }
  },
  restart: (service) => {
    const [cmd, args] = platformOf() === 'darwin' ? ['launchctl', ['kickstart', '-k', `${guiDomain()}/${service}`]] : ['systemctl', ['--user', 'restart', service]];
    const r = withUserBus(runner, env)(cmd, args, { timeout: 30_000, env });
    return r.status === 0 ? null : `${cmd} ${args.join(' ')} failed (${firstLine(r.error || r.stderr || `exit ${r.status}`)})`;
  },
});

/**
 * #2217: a hub its service manager starts again, restarted through it (or by its own restart on new code where no service is
 * named), then verified to serve its checkout's code; a checkout still behind this copy is said.
 * @param {Running} was @param {{ at: string, own: import('./ops/code.mjs').Code, dryRun: boolean, inPage: boolean, ops: HubOps }} o @returns {Promise<Step>}
 */
async function supervisedHub(was, { at, own, dryRun, inPage, ops }) {
  const root = was.script ? path.resolve(was.script, '..', '..', '..') : null;
  const disk = root ? codeOf(root) : null;
  if (!root || !disk?.version || !disk.code) return { ok: false, line: `${at}: its checkout is not read (${root ?? 'no hub.mjs among its arguments'}), so it is left as it is` };
  const note = own.version && isNewer(own.version, disk.version) ? `; its checkout ${root} holds ${disk.version}, so it still needs updating to ${own.version}: the update of the deployment whose dispatcher worktree it is moves it` : '';
  if (disk.version === was.version && disk.code === was.code) return { ok: true, line: `${at}, its checkout's code: nothing to restart${note}` };
  const by = was.service ? `its service ${was.service}` : 'its own restart on new code';
  if (dryRun) return { ok: true, line: `${at}, its checkout ${codeLabel(disk)}: would restart it through ${by}${note}` };
  if (inPage) return { ok: true, line: `${at}, its checkout ${codeLabel(disk)}: it restarts on that code by itself once this page's step ends${note}` };
  const refused = was.service ? ops.restart(was.service) : null;
  if (refused) return { ok: false, line: `${at}: not restarted, ${refused}` };
  const v = await ops.served({ port: was.port, products: was.products, code: disk, waitMs: HUB_WAIT_MS });
  if (!v.ok) return { ok: false, line: `${at}: its restart through ${by} is not verified: ${v.why}` };
  return { ok: true, line: `${at}: restarted through ${by}, the hub (pid ${v.pid}) serves its checkout's ${codeLabel(disk)}${note}` };
}

/**
 * #2217: the hub itself on new code by who launched it: a supervised one through its service, one a hand-made unit runs by the
 * hub's install, a detached one handed over to this copy; one whose launch is not read is left. A newer hub is never replaced.
 * Nothing is said where no hub runs: the Factory Center's line says so. `pending`: the release a dry run's checkout would move to,
 * which this copy does not hold yet, so the step is decided after that move.
 * @param {{ home: string, dryRun: boolean, inPage: boolean, pending?: string | null, ops: HubOps }} o @returns {Promise<Step | null>}
 */
export async function bringHub({ home, dryRun, inPage, pending = null, ops }) {
  const was = await ops.running({ home });
  if (!was) return null;
  const own = codeOf(systemRoot());
  const at = `the hub (pid ${was.pid}, port ${was.port}) runs ${codeLabel(was)}`;
  if (pending) return { ok: true, line: `${at}: decided once the checkout holds ${pending}, which this dry run does not move it to` };
  if (was.version && own.version && isNewer(was.version, own.version)) return { ok: true, line: `${at}, newer than this copy's ${own.version}: kept, never replaced with an older copy` };
  return was.supervised ? supervisedHub(was, { at, own, dryRun, inPage, ops }) : launchedHub(was, { home, at, own, dryRun, inPage, ops });
}

/**
 * #2217: a hub no service manager starts again: one a hand-made unit runs moves by the hub's install, a detached one is handed over.
 * @param {Running} was @param {{ home: string, at: string, own: import('./ops/code.mjs').Code, dryRun: boolean, inPage: boolean, ops: HubOps }} o @returns {Promise<Step>}
 */
async function launchedHub(was, { home, at, own, dryRun, inPage, ops }) {
  if (was.version === own.version && was.code === own.code) return { ok: true, line: `${at}, this copy's code: nothing to do` };
  const owner = hubService(home, was.service);
  if (owner === undefined) return { ok: false, line: `${at}, and what started it is not read here: left running; restart it where it was started` };
  const how = owner ? `the hub's install, which moves it from ${owner} to ${HUB_UNIT}` : 'a handover to this copy';
  if (dryRun) return { ok: true, line: `${at}: would bring it to ${codeLabel(own)} by ${how}` };
  if (inPage) return { ok: false, line: `${at}: ${how} ends this page's server, so it runs from a terminal: node ${path.join(systemRoot(), 'train', 'catch-up.mjs')}` };
  return owner ? installedHub(was, owner, { home, at, own, ops }) : handedHub({ home, at, own, ops });
}

/**
 * #2217: a hub a hand-made unit runs, moved by the hub's install from the dispatcher's worktree, never one older than it runs,
 * and said where that worktree is still behind this copy.
 * @param {Running} was @param {string} owner @param {{ home: string, at: string, own: import('./ops/code.mjs').Code, ops: HubOps }} o @returns {Promise<Step>}
 */
async function installedHub(was, owner, { home, at, own, ops }) {
  const from = ops.source();
  const there = from ? codeOf(from).version : null;
  if (there && was.version && isNewer(was.version, there)) return { ok: true, line: `${at}: kept, the dispatcher's worktree ${from} holds ${there}, older: never replaced with an older copy` };
  const r = ops.install(owner);
  if (!r.ok || r.left) return { ok: false, line: `${at}: ${r.lines.join('; ')}` };
  const now = await ops.running({ home });
  const behind = now?.version && own.version && isNewer(own.version, now.version) ? `; the hub now runs ${now.version}, from ${from}, which still needs updating to ${own.version}: its deployment's update moves it` : '';
  return { ok: true, line: `${at}: ${r.lines.join('; ')}${behind}` };
}

/** #2217: a detached hub handed over to this copy, then checked to report its code. @param {{ home: string, at: string, own: import('./ops/code.mjs').Code, ops: HubOps }} o @returns {Promise<Step>} */
async function handedHub({ home, at, own, ops }) {
  const r = await ops.handOver({ home });
  if (!r.started) return { ok: false, line: `${at}: not handed over: ${r.why}` };
  const now = await ops.running({ home });
  if (now?.version === own.version && now.code === own.code) return { ok: true, line: `${at}: handed over to this copy, the hub (pid ${now.pid}) serves ${r.url} with ${codeLabel(now)}` };
  return { ok: false, line: `${at}: handed over, but the hub on ${r.url} reports ${now ? codeLabel(now) : 'nothing'}, not ${codeLabel(own)}` };
}

/** The system's version on origin/main, its product folder's, or the root's in the system's own repository: the copy a reconnected status MCP loads. @param {string} primary @param {Run} run */
function copyOnMain(primary, run) {
  for (const file of [`${SYSTEM_FOLDER}/VERSION`, 'VERSION']) {
    if (file === 'VERSION' && !fs.existsSync(path.join(primary, 'train', 'dispatch.sh'))) continue;
    const r = run('git', ['-C', primary, 'show', `origin/main:${file}`], { timeout: 10_000 });
    if (r.status === 0) return isRelease(r.stdout.trim()) ? r.stdout.trim() : null;
  }
  return null;
}

/** @param {string} dir */
const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

/**
 * What loads the copy on main for one session: a reconnect loads the copy of the checkout its server runs in (#2103), so a session in
 * a checkout that holds another release is told so, never to reconnect. The primary checkout holds main's by this run, a dry one too.
 * @param {{ version: string | null, dir: string | null }} s @param {string} copy @param {{ primary: string, run: Run }} o
 */
function needsOf(s, copy, { primary, run }) {
  if (!s.version) return UNSAID;
  const served = s.dir ? servedCopy(s.dir, run) : null;
  if (!served?.version || served.version === copy || real(served.root) === real(primary)) return RECONNECT;
  return `its checkout ${served.root} holds ${served.version}, so a reconnect loads ${served.version}: that checkout reaches ${copy} by its own merge of main`;
}

/**
 * The sessions' lines: each open session whose status MCP is behind the copy on main, by its name where it has one, with what it needs.
 * @param {{ home: string, env: NodeJS.ProcessEnv, deployment: string | null, copy: string | null, alive: (pid: number) => string | null, where: (pid: number) => string | null, primary: string, run: Run }} o
 */
function sessionLines({ home, env, deployment, copy, alive, where, primary, run }) {
  if (!copy) return ["the sessions: the copy's version on origin/main is not read, so none is listed"];
  const behind = sessionsBehind(sessionsFolder(home, env), stateFolder(home, deployment), copy, { start: alive, where });
  if (!behind.length) return [`the sessions: no open session's status MCP is behind ${copy}`];
  return [`the sessions whose status MCP is behind ${copy}: ${behind.length}`, ...behind.map((s) => `  ${s.name ? `${JSON.stringify(s.name)} (pid ${s.pid})` : `pid ${s.pid}`}${s.version ? `, on ${s.version}` : ''}: ${needsOf(s, copy, { primary, run })}`)];
}

/** @typedef {(argv: string[]) => Step} Refresh the plugin's refresh by the plan's words, after its file */

/** #2417: lib/plugin-refresh.mjs in this process, its one line. @param {NodeJS.ProcessEnv} env @param {Parameters<typeof refreshMain>[1]} [io] @returns {Refresh} */
export const pluginRefresh = (env, io = {}) => (argv) => {
  /** @type {string[]} */
  const said = [];
  const code = refreshMain(argv, { env, say: (line) => said.push(line), ...io });
  return { ok: code === 0, line: said.join('; ') || `ended with ${code}` };
};

/**
 * #2417: the plugin in every scope and account it is installed in, by the plan the upgrade screen shows: the moved checkout's pin,
 * else main's release; a dry run only checks. `pending`: the release a dry run's checkout would move to, whose pin decides it.
 * @param {{ primary: string, copy: string | null, dryRun: boolean, pending: string | null, refresh: Refresh }} o @returns {Step}
 */
function pluginStep({ primary, copy, dryRun, pending, refresh }) {
  if (pending) return { ok: true, line: `the plugin: decided once the checkout holds ${pending}, which this dry run does not move it to` };
  let plan;
  try {
    plan = refreshPlan({ root: primary, to: copy });
  } catch (error) {
    const none = /** @type {NodeJS.ErrnoException} */ (error)?.code === 'ENOENT';
    return { ok: none, line: none ? `the plugin: none to refresh, this copy names no plugin (${firstLine(error)})` : `the plugin: its refresh is not planned (${firstLine(error)})` };
  }
  if (!plan.argv) return { ok: true, line: `the plugin: not refreshed: origin/main's release is not read, and ${plan.why}` };
  const r = refresh(plan.argv.slice(1).map((w) => (dryRun && w === '--refresh' ? '--check' : w)));
  return { ok: r.ok, line: `the plugin: ${r.line}` };
}

/** Main's release against the one asked for: a line and exit 3 while main holds an older one. @param {string | null} copy @param {string | null} to */
const shortOf = (copy, to) => (to && (!copy || isNewer(to, copy)) ? [`origin/main holds ${copy ?? 'no release read'}, not ${to}: its update is not merged yet, so this machine is on main's; run this again once main holds ${to}`] : []);

/** @param {import('../lib/session-hook.mjs').Moved} moved */
const movedSaid = (moved) => (moved.state === 'current' ? 'holds origin/main already' : moved.state === 'refused' ? `not moved to origin/main: ${moved.why}` : moved.text);

/**
 * The catch-up's steps in order: the lines said and the exit. Every effect comes in through `o`, so a test runs it whole.
 * @param {{ env: NodeJS.ProcessEnv, cwd: string, dryRun?: boolean, inPage?: boolean, to?: string | null, run?: Run, busy?: ReturnType<typeof busyRunner>, start?: typeof startAfterMove, refresh?: typeof startRefresh, hub?: HubAt, post?: typeof fetch, alive?: (pid: number) => string | null, where?: (pid: number) => string | null, ops?: Partial<HubOps>, plugin?: Refresh }} o
 * @returns {Promise<{ code: number, lines: string[] }>}
 */
export async function catchUp({ env, cwd, dryRun = false, inPage = false, to = null, ...seams }) {
  const { run, start, refresh, hub, post, alive, where } = { run: gitRunner(env), start: startAfterMove, refresh: startRefresh, hub: hubAddress, post: fetch, alive: startOf, where: cwdOf, ...seams };
  const home = env.HOME || os.homedir();
  const primary = primaryOf(cwd, run);
  if (!primary || !isDeploymentRepo(primary)) return { code: 1, lines: [`${cwd} is in no deployment's repository: nothing to bring up`] };
  /** #2399: what runs in the primary checkout is that checkout's product; the after-move helper is this copy's own, so it keeps `env`. */
  const there = { ...env, RT_PRODUCT_ROOT: primary };
  const busy = seams.busy ?? busyRunner(there);
  const ownStart = (/** @type {Parameters<typeof startAfterMove>[0]} */ o) => start({ ...o, env });
  /** @type {ReturnType<typeof moveSettings>} */
  let settings;
  try {
    settings = moveSettings(primary, env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { code: 1, lines: [`the primary checkout ${primary}: not moved, its settings cannot be read (${firstLine(error)}); nothing else ran`] };
  }
  const moved = moveCheckout({ primary, env: there, state: stateRoot(home), settings, run, busy, start: ownStart, refresh, dryRun });
  const said = `the primary checkout ${primary}: ${movedSaid(moved)}`;
  if (moved.state === 'refused') return { code: 1, lines: [said, "nothing else ran: this project's Factory Center, the plugin and the sessions are left as they are"] };
  const deployment = settings.deployment || null;
  const id = deployment ?? FIRST;
  const server = await restartServer({ home, id, dryRun, inPage, hub, post });
  const copy = copyOnMain(primary, run);
  const pending = moved.state === 'would' ? (copy ?? "origin/main's release") : null;
  const itself = await bringHub({ home, dryRun, inPage, pending, ops: { ...hubOps({ home, env, primary, deployment }), ...seams.ops } });
  const plugin = pluginStep({ primary, copy, dryRun, pending, refresh: seams.plugin ?? pluginRefresh(there) });
  const short = shortOf(copy, to);
  const lines = [said, `this project's Factory Center (${id}): ${server.line}`, ...(itself ? [`the Factory Center hub: ${itself.line}`] : []), plugin.line, ...sessionLines({ home, env, deployment, copy, alive, where, primary, run }), ...short];
  const failed = [server, itself, plugin].some((s) => s?.ok === false);
  return { code: failed ? 1 : short.length ? NOT_ON_MAIN : 0, lines };
}

/** @param {string[]} argv @returns {{ dryRun: boolean, inPage: boolean, repo: string | null, to: string | null } | null} */
export function argsOf(argv) {
  const o = { dryRun: false, inPage: false, repo: /** @type {string | null} */ (null), to: /** @type {string | null} */ (null) };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') o.dryRun = true;
    else if (argv[i] === '--in-page') o.inPage = true;
    else if (argv[i] === '--repo' && argv[i + 1]) o.repo = argv[(i += 1)];
    else if (argv[i] === '--to' && isRelease(argv[i + 1])) o.to = argv[(i += 1)];
    else return null;
  }
  return o;
}

if (isMainModule(import.meta.url)) {
  const o = argsOf(process.argv.slice(2));
  if (!o) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    const { code, lines } = await catchUp({ env: process.env, cwd: o.repo ?? process.cwd(), dryRun: o.dryRun, inPage: o.inPage, to: o.to });
    for (const line of lines) console.log(line);
    process.exitCode = code;
  }
}
