#!/usr/bin/env node
// @ts-check
// node train/catch-up.mjs [--dry-run] [--repo DIR] [--to X.Y.Z]   brings this machine to origin/main's release (#2211), in order,
//   each step saying what it did or why not: the primary checkout, fast-forward only, with the release its pin names laid; this project's Factory Center, restarted
//   through the hub; the hub itself, to the newest release a deployment here runs, by who launched it (#2217, #2676); the plugin in every scope it is installed in, by the refresh plan
//   the upgrade screen shows (#2417); the open sessions whose status MCP is behind, listed by name with what each needs, never
//   stopped or restarted. A refused move, or a release not laid yet, stops it before the restart. --dry-run fetches, moves, restarts and removes nothing. --to: the release it is asked for, which main may not hold yet.
//   --in-page: the page's own server runs it, and the hub restarts that server once it ends.
//   An installed release (#2668) brings up the checkout --repo or RT_PRODUCT_ROOT names, never the folder it is started in.
//   Exit 0 done, 1 a step not done, 2 a usage error, 3 done but origin/main holds no --to yet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { activationLock, holdActivation } from '../lib/files.mjs';
import { main as refreshMain, refreshPlan } from '../lib/plugin-refresh.mjs';
import { laidCheck } from '../lib/laid.mjs';
import { guiDomain } from '../lib/launchd.mjs';
import { platformOf } from '../lib/platform.mjs';
import { isRelease } from '../lib/release.mjs';
import { primaryOf } from '../lib/primary.mjs';
import { AFTER_LOG, busyRunner, gitRunner, isDeploymentRepo, layPinned, moveCheckout, moveSettings, runners, servedCopy, startAfterMove, startRefresh } from '../lib/session-hook.mjs';
import { ConfigError, isMainModule, isNewer, stateFolder, stateRoot } from '../lib/settings.mjs';
import { releaseAt } from '../lib/system-at.mjs';
import { commandRoot, installedRelease, noProduct, productGiven, productRoot, systemRoot } from '../lib/system-root.mjs';
import { runner, withUserBus } from '../lib/command-result.mjs';
import { HUB_UNIT, hubLaid, hubService, hubSource, hubStep } from './machine.mjs';
import { codeLabel, codeOf } from './ops/code.mjs';
import { FIRST, handOver, hubAddress, runningHub, servedHub } from './ops/hub-address.mjs';
import { cwdOf, sessionsBehind, sessionsFolder, startOf } from './status/mcp-sessions.mjs';
import { readUpgrade } from './upgrade-record.mjs';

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
 * `source`, the folder the hub's install lays the hub from (#2676); `laid`, whether one was laid here and is still switched on.
 * @typedef {Pick<import('./machine.mjs').HubSource, 'from' | 'release' | 'unread'>} Source
 * @typedef {{ ok: boolean, lines: string[], left?: boolean }} Installed
 * @typedef {{ running: typeof runningHub, served: typeof servedHub, handOver: typeof handOver, install: (unit?: string) => Installed | Promise<Installed>, restart: (service: string) => string | null, source: () => Source, laid: () => boolean }} HubOps
 * @typedef {NonNullable<Awaited<ReturnType<typeof runningHub>>>} Running
 */

/**
 * A hub handed over reads the tree that holds it (#2668). `primary` and `deployment`: the checkout whose dispatcher is asked, none
 * for the whole machine; waitMs: how long an activation that runs is waited for.
 * @param {{ home: string, env: NodeJS.ProcessEnv, primary?: string, deployment?: string | null, waitMs?: number }} o @returns {HubOps}
 */
export const hubOps = ({ home, env, primary, deployment, waitMs = 0 }) => ({
  source: () => hubSource({ home, env: { ...env, RT_PRODUCT_ROOT: primary }, deployment }),
  laid: () => hubLaid({ home }),
  running: runningHub,
  served: servedHub,
  handOver: (o) => handOver({ ...o, env: { ...env, RT_PRODUCT_ROOT: undefined } }),
  install: async (unit) => {
    let hold = holdActivation({ home });
    for (const end = Date.now() + waitMs; !hold && Date.now() < end; hold = holdActivation({ home })) await new Promise((r) => setTimeout(r, 500));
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

/** @typedef {{ home: string, at: string, copy: string, own: import('./ops/code.mjs').Code, source: Source, dryRun: boolean, inPage: boolean, primary?: string, ops: HubOps }} Bring */

/** @param {Source} source */
const placeOf = ({ from, release }) => (release ? `the installed release ${release} (${from})` : `the dispatcher's worktree ${from}`);

/** #2676: the copy the hub is measured against, and a detached one goes to: the installed release, else the newer of the caller's own and the dispatcher's worktree. @param {Source} source @param {string | undefined} primary */
function copyFor({ from, release }, primary) {
  if (release || !primary) return from ?? systemRoot();
  const own = commandRoot(primary);
  const [there, here] = [from && codeOf(from).version, codeOf(own).version];
  return from && there && here && isNewer(there, here) ? from : own;
}

/** @param {Pick<Bring, 'copy' | 'source'>} o */
const copyName = ({ copy, source }) => (copy === source.from ? placeOf(source) : 'this copy');

/** What ends this page's server is not run under it. @param {string | undefined} primary */
const fromTerminal = (primary) => `ends this page's server, so it runs from a terminal: node ${path.join(commandRoot(primary), 'train', 'catch-up.mjs')}`;

/** #2676: a copy newer than what serves is one no deployment here has activated. @param {import('./ops/code.mjs').Code} own @param {string | null | undefined} version */
const aheadOf = (own, version) => (own.version && version && isNewer(own.version, version) ? `; no deployment here runs this copy's ${own.version} yet: the hub moves to it once one does` : '');

/** #2676: whether a supervised hub leaves its folder: for the installed release, or a dispatcher's worktree that holds a newer one. @param {string | null} root @param {string | null | undefined} version @param {Source} source */
function movesFrom(root, version, { from, release }) {
  if (!from || (root && real(root) === real(from))) return false;
  const there = codeOf(from).version;
  return Boolean(release) || Boolean(there && version && isNewer(there, version));
}

/**
 * #2217: a hub its service manager starts again: moved by the hub's install where another folder supplies it now (#2676), else
 * restarted through its service (or by its own restart on new code where none is named), then verified to serve its checkout's code.
 * @param {Running} was @param {Bring} o @returns {Promise<Step>}
 */
async function supervisedHub(was, o) {
  const { at, source, dryRun, inPage, primary } = o;
  const root = was.script ? path.resolve(was.script, '..', '..', '..') : null;
  const disk = root ? codeOf(root) : null;
  if (!movesFrom(root, disk?.version, source)) return restartedHub(was, root, disk, o);
  if (dryRun) return { ok: true, line: `${at}: would move it to ${placeOf(source)}` };
  if (inPage) return { ok: false, line: `${at}: its move to ${placeOf(source)} ${fromTerminal(primary)}` };
  return installedHub(was, undefined, o);
}

/** @param {Running} was @param {string | null} root @param {import('./ops/code.mjs').Code | null} disk its checkout and that one's code @param {Bring} o @returns {Promise<Step>} */
async function restartedHub(was, root, disk, { at, own, dryRun, inPage, ops }) {
  if (!root || !disk?.version || !disk.code) return { ok: false, line: `${at}: its checkout is not read (${root ?? 'no hub.mjs among its arguments'}), so it is left as it is` };
  const note = aheadOf(own, disk.version);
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
 * #2676: the machine's one hub, brought to the newest release a live deployment here runs, by who launched it (#2217): a supervised
 * one through its service, one a hand-made unit runs by the hub's install, a detached one handed over; one whose launch is not read
 * is left. A newer hub is never replaced, and nothing is said where no hub runs and none was laid. `primary`: the checkout whose
 * copy a detached hub goes to where no release is installed; `pending`: the release a dry run's checkout would move to, which this
 * copy does not hold yet, so the step is decided after that move.
 * @param {{ home: string, dryRun: boolean, inPage: boolean, pending?: string | null, primary?: string, ops: HubOps }} o @returns {Promise<Step | null>}
 */
export async function bringHub({ home, dryRun, inPage, pending = null, primary, ops }) {
  const was = await ops.running({ home });
  if (!was && !ops.laid()) return null;
  const at = was ? `the hub (pid ${was.pid}, port ${was.port}) runs ${codeLabel(was)}` : 'the hub does not answer';
  if (pending) return { ok: true, line: `${at}: decided once the checkout holds ${pending}, which this dry run does not move it to` };
  const source = ops.source();
  const copy = copyFor(source, primary);
  const step = await broughtHub(was, { home, at, copy, own: codeOf(copy), source, dryRun, inPage, primary, ops });
  return { ...step, line: [step.line, ...source.unread.filter((l) => !step.line.includes(l))].join('; ') };
}

/** @param {Running | null} was @param {Bring} o @returns {Promise<Step>} */
async function broughtHub(was, o) {
  const { at, copy, own, source, dryRun, ops } = o;
  if (!was) return dryRun ? { ok: true, line: `${at}: would lay its service again` } : installedHub(null, undefined, o);
  if (!own.code) return { ok: false, line: `${at}: left running, ${copy} holds no Factory Center to move it to` };
  if (was.version && own.version && isNewer(was.version, own.version)) return { ok: true, line: `${at}, newer than ${copyName(o)}'s ${own.version}: kept, never replaced with an older copy` };
  return was.supervised ? supervisedHub(was, o) : launchedHub(was, o);
}

/**
 * #2217: a hub no service manager starts again: one a hand-made unit runs moves by the hub's install, a detached one is handed over.
 * @param {Running} was @param {Bring} o @returns {Promise<Step>}
 */
async function launchedHub(was, o) {
  const { home, at, copy, own, source, dryRun, inPage, primary } = o;
  if (was.version === own.version && was.code === own.code) return { ok: true, line: `${at}, this copy's code: nothing to do` };
  const owner = hubService(home, was.service);
  if (owner === undefined) return { ok: false, line: `${at}, and what started it is not read here: left running; restart it where it was started` };
  const how = owner ? `the hub's install, which moves it from ${owner} to ${HUB_UNIT}` : `a handover to ${copyName(o)}`;
  if (dryRun) return { ok: true, line: `${at}: would bring it to ${codeLabel(own)} by ${how}` };
  if (inPage) return { ok: false, line: `${at}: ${how} ${fromTerminal(primary)}` };
  return owner ? installedHub(was, owner, o) : handedHub(o, copy);
}

/**
 * #2217: the hub moved by its install, never to an older one than it runs. @param {Running | null} was @param {string | undefined} owner
 * the hand-made unit that runs it @param {Bring} o @returns {Promise<Step>}
 */
async function installedHub(was, owner, { home, at, own, source, ops }) {
  const there = source.from ? codeOf(source.from).version : null;
  if (there && was?.version && isNewer(was.version, there)) return { ok: true, line: `${at}: kept, ${placeOf(source)} holds ${there}, older: never replaced with an older copy` };
  const r = await ops.install(owner);
  if (!r.ok || r.left) return { ok: false, line: `${at}: ${r.lines.join('; ')}` };
  const now = await ops.running({ home });
  return { ok: true, line: `${at}: ${r.lines.join('; ')}${aheadOf(own, now?.version)}` };
}

/** #2217: a detached hub handed over to `copy`, then checked to report its code. @param {Bring} o @param {string} copy @returns {Promise<Step>} */
async function handedHub({ home, at, own, source, ops }, copy) {
  const to = copyName({ copy, source });
  const r = await ops.handOver({ home, script: path.join(copy, 'train', 'ops', 'hub.mjs') });
  if (!r.started) return { ok: false, line: `${at}: not handed over: ${r.why}` };
  const now = await ops.running({ home });
  if (now?.version === own.version && now.code === own.code) return { ok: true, line: `${at}: handed over to ${to}, the hub (pid ${now.pid}) serves ${r.url} with ${codeLabel(now)}` };
  return { ok: false, line: `${at}: handed over, but the hub on ${r.url} reports ${now ? codeLabel(now) : 'nothing'}, not ${codeLabel(own)}` };
}

/** The release on origin/main, by a product's pin or copy, or the system's own tree: what a reconnected status MCP loads. @param {string} primary @param {Run} run */
function copyOnMain(primary, run) {
  return releaseAt((rev, file) => {
    const r = run('git', ['-C', primary, 'show', `${rev}:${file}`], { timeout: 10_000 });
    return r.status === 0 ? r.stdout : null;
  }, 'origin/main');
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
 * Each open session of a state folder whose status MCP is behind `copy`, by its name where it has one, with what it needs.
 * @param {{ home: string, env: NodeJS.ProcessEnv, state: string, copy: string, alive?: (pid: number) => string | null, where?: (pid: number) => string | null, primary: string, run?: Run }} o
 */
export const sessionsLeft = ({ home, env, state, copy, alive = startOf, where = cwdOf, primary, run = gitRunner(env) }) =>
  sessionsBehind(sessionsFolder(home, env), state, copy, { start: alive, where }).map((s) => ({
    said: `${s.name ? `${JSON.stringify(s.name)} (pid ${s.pid})` : `pid ${s.pid}`}${s.version ? `, on ${s.version}` : ''}`,
    needs: needsOf(s, copy, { primary, run }),
  }));

/**
 * The sessions' lines: each one behind the copy on main, with what it needs.
 * @param {{ home: string, env: NodeJS.ProcessEnv, deployment: string | null, copy: string | null, alive: (pid: number) => string | null, where: (pid: number) => string | null, primary: string, run: Run }} o
 */
function sessionLines({ home, env, deployment, copy, alive, where, primary, run }) {
  if (!copy) return ["the sessions: the copy's version on origin/main is not read, so none is listed"];
  const behind = sessionsLeft({ home, env, state: stateFolder(home, deployment), copy, alive, where, primary, run });
  if (!behind.length) return [`the sessions: no open session's status MCP is behind ${copy}`];
  return [`the sessions whose status MCP is behind ${copy}: ${behind.length}`, ...behind.map((s) => `  ${s.said}: ${s.needs}`)];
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

/** The move, with the release its pin names laid where nothing moved too; `stop`: why the steps after it wait. @param {Parameters<typeof moveCheckout>[0] & { by: Run | string, run: Run }} o @param {string} log @returns {{ state: import('../lib/session-hook.mjs').Moved['state'], said: string, stop: string | null }} */
function broughtUp(o, log) {
  const moved = moveCheckout({ ...o, run: o.by });
  if (moved.state === 'refused') return { state: moved.state, said: `not moved to origin/main: ${moved.why}`, stop: "nothing else ran: this project's Factory Center, the plugin and the sessions are left as they are" };
  const { laid, text } = moved.state === 'current' ? layPinned({ dir: o.primary, env: o.env, log, run: o.run, follow: o.follow, dryRun: o.dryRun, isLaid: o.isLaid }) : moved;
  const said = [...(moved.state === 'current' ? ['holds origin/main already'] : []), ...(text ? [text] : []), ...(o.dryRun && !laid ? ['the run itself would stop here until that release is laid'] : [])].join('; ');
  return { state: moved.state, said, stop: laid || o.dryRun ? null : 'nothing else ran: run this again once that release is laid' };
}

/** #2676: a live rt upgrade, whose own step this may be, moves the hub once, after its last deployment. @param {Parameters<typeof bringHub>[0]} o */
const hubTurn = async (o) => (readUpgrade(o.home)?.live ? { ok: true, line: 'left to the rt upgrade that runs, which moves it at its end' } : bringHub(o).catch((error) => ({ ok: false, line: `not moved (${firstLine(error)})` })));

/**
 * The catch-up's steps in order: the lines said and the exit. Every effect comes in through `o`, so a test runs it whole.
 * @param {{ env: NodeJS.ProcessEnv, cwd: string, dryRun?: boolean, inPage?: boolean, to?: string | null, run?: Run, busy?: ReturnType<typeof busyRunner>, start?: typeof startAfterMove, refresh?: typeof startRefresh, follow?: Parameters<typeof moveCheckout>[0]['follow'], hub?: HubAt, post?: typeof fetch, alive?: (pid: number) => string | null, where?: (pid: number) => string | null, ops?: Partial<HubOps>, plugin?: Refresh }} o
 * @returns {Promise<{ code: number, lines: string[] }>}
 */
export async function catchUp({ env, cwd, dryRun = false, inPage = false, to = null, ...seams }) {
  const { run, mover } = runners(env, seams.run);
  const { start, refresh, hub, post, alive, where } = { start: startAfterMove, refresh: startRefresh, hub: hubAddress, post: fetch, alive: startOf, where: cwdOf, ...seams };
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
  const deployment = settings.deployment || null;
  /** @type {import('../lib/session-hook.mjs').IsLaid} */
  const isLaid = (dir, pin) => laidCheck(dir, /** @type {import('../lib/pin.mjs').Pin} */ (pin)).state === 'ok';
  const moved = broughtUp({ primary, env: there, state: stateRoot(home), settings, run, by: mover(primary), busy, start: ownStart, refresh, follow: seams.follow, dryRun, isLaid }, path.join(stateFolder(home, deployment), AFTER_LOG));
  const said = `the primary checkout ${primary}: ${moved.said}`;
  if (moved.stop) return { code: 1, lines: [said, moved.stop] };
  const id = deployment ?? FIRST;
  const server = await restartServer({ home, id, dryRun, inPage, hub, post });
  const copy = copyOnMain(primary, run);
  const pending = moved.state === 'would' ? (copy ?? "origin/main's release") : null;
  const itself = await hubTurn({ home, dryRun, inPage, pending, primary, ops: { ...hubOps({ home, env, primary, deployment }), ...seams.ops } });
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
  } else if (!o.repo && !productGiven()) {
    console.error(`catch-up: ${noProduct('--repo')}`);
    process.exitCode = 2;
  } else {
    const product = installedRelease() ? path.resolve(o.repo ?? productRoot()) : null;
    const { code, lines } = await catchUp({ env: product ? { ...process.env, RT_PRODUCT_ROOT: product } : process.env, cwd: product ?? o.repo ?? process.cwd(), dryRun: o.dryRun, inPage: o.inPage, to: o.to });
    for (const line of lines) console.log(line);
    process.exitCode = code;
  }
}
