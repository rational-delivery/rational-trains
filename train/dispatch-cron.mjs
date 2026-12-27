import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { firstLine, quote, runner } from './command-result.mjs';
import { socketOf } from './arrival.mjs';
import { clearPendingNames, deploymentOf, dispatcherWorktree, holdLock, named, stateDir, systemNameOf, tickLock, viewName } from '../lib/files.mjs';
import { ENV_FILE, MACHINE_NAMES, ownVersion, PENDING_NAMES, primaryCheckout, REGISTRY } from '../lib/settings.mjs';
import { agentFile, agentsOf, agentState, labelOf, loadAgent, looseAgent, minutesOf, readAgent, renderAgent, unloadAgent } from '../lib/launchd.mjs';
import { layWorktree, moveLaid } from '../lib/lay-worktree.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { jobEnv, platformOf } from '../lib/platform.mjs';
import { doorbellTrain, processesUnder } from '../lib/processes.mjs';
import { productRoot, SYSTEM_FOLDER, systemPrefix } from '../lib/system-root.mjs';
import { VERSION_FILE } from '../lib/version.mjs';
import { pathOf, scheduleCommand } from './schedule-command.mjs';
import { assignment, bareDir, keptEnv, lineDeployment, masked, readProgram, readScheduleLine, runsIn, scheduleLine, TAG, unreadLine } from './watch/schedule-line.mjs';

/** @param {string} worktree */
const dispatchSh = (worktree) => path.join(worktree, `${systemPrefix()}train/dispatch.sh`);

/** Two deployments' conductors of equal train numbers are two names on the phone (#658: with the display name). @param {number} n @param {string | null} [deployment] @param {string | null} [name] */
export const remoteName = (n, deployment = null, name = null) => {
  const shown = viewName({ name, deployment });
  return shown == null ? `🚅 #${n}` : `🚅 #${n} ${shown}`;
};

/**
 * Lazy: the deployment is read when first asked for; a name the loader refuses throws, never falls back to the first's.
 * @param {{ env: NodeJS.ProcessEnv, home: string, checkout: () => string, deployment?: string | null }} o
 */
export function placesOf({ env, home, checkout, deployment = undefined }) {
  let name = deployment;
  const d = () => (name === undefined ? (name = deploymentOf(env)) : name);
  const asked = () => bareDir(env.DISPATCH_WORKTREE ?? '');
  const log = () => env.DISPATCH_LOG || path.join(home, '.claude', 'logs', `${named('dispatcher', d())}.log`);
  return {
    get deployment() {
      return d();
    },
    get stateDir() {
      return env.DISPATCH_STATE_DIR || stateDir(home, d());
    },
    /** Never DISPATCH_STATE_DIR, which heartbeat.mjs does not read. */
    get beatDir() {
      return stateDir(home, d());
    },
    get socket() {
      return socketOf(d());
    },
    get systemName() {
      return systemNameOf(env);
    },
    get log() {
      return log();
    },
    get cronLog() {
      return path.join(path.dirname(log()), `${named('dispatcher', d())}.cron.log`);
    },
    /** The one the schedule runs: its old name's while only that one is there (#494). */
    get worktree() {
      return asked() || dispatcherWorktree(checkout(), d());
    },
    /** The one --install makes. */
    get newWorktree() {
      return asked() || path.join(path.dirname(checkout()), named(MACHINE_NAMES.dispatcher, d()));
    },
  };
}

/** How --install finds its own line, and the only line it ever changes. */
export { masked, TAG };
export const SCHEDULE = '4-59/20 * * * *';

/** #2260: a named deployment's tick minute, from its name, never the first's 4; every 20 minutes still. @param {string | null} [deployment] */
export const scheduleOf = (deployment = null) => {
  if (deployment == null) return SCHEDULE;
  const from = (4 + 1 + (createHash('sha256').update(deployment).digest().readUInt32BE(0) % 19)) % 20;
  return `${from}-59/20 * * * *`;
};

export const tagOf = (deployment = null) => (deployment == null ? TAG : `${TAG}, deployment ${deployment}`);

/** A named deployment's line is TAG plus `, deployment <name>`; each reader takes only its own deployment's lines. @param {string} line @param {string | null} [deployment] */
export const ownLine = (line, deployment = null) => line.includes(TAG) && lineDeployment(line) === (deployment ?? null);

/** @param {any} c @param {string[]} program @param {string} [env] the kept NAME=value text, as the line had it */
const lineOf = (c, program, env = '') => scheduleLine({ schedule: scheduleOf(c.deployment), env, program, log: c.cronLog, deployment: c.deployment ?? null });

/** What this deployment's schedule is installed to run, and what is said where a pinned one keeps its script. @param {any} c @param {{ PATH?: string, run?: Run }} [job] PATH: the schedule's own */
function commandOf(c, job = {}) {
  const { words, why } = scheduleCommand({ home: c.home, worktree: c.worktree, script: dispatchSh(c.worktree), ...job });
  return { words, said: why ? [`== ${why}`] : [] };
}

/** @param {any} c @param {string} [env] */
export const cronLine = (c, env = '') => lineOf(c, commandOf(c).words, env);

/** #2075: the project-level settings the system's own deployment keeps in its schedule, as its product file leaves them out. */
export const PROCESS_ONLY = Object.freeze(REGISTRY.filter((e) => e.processOnly).map((e) => e.variable));

/** #2127: the system's own deployment, at the repository's root, writes them; a product's file carries them. */
const processOnlyOf = () => (systemPrefix() === '' ? PROCESS_ONLY : []);

export const onMac = () => platformOf() === 'darwin';
const agentOf = (c) => labelOf('dispatcher', c.deployment ?? null);

/** #2127: an installed agent as written or as a person's editor left it; null for no file, throws what it cannot read. @param {string} file */
function installedAgent(file) {
  if (!fs.existsSync(file)) return null;
  const agent = looseAgent(fs.readFileSync(file, 'utf8'));
  if (agent.env !== undefined && (typeof agent.env !== 'object' || Array.isArray(agent.env) || !Object.values(agent.env).every((v) => typeof v === 'string'))) throw new Error('its EnvironmentVariables are not names to strings');
  return agent;
}

// Each agent as the line cron would run, so every reader of the crontab reads one shape (rt#191); an unread one as unread (#2127).
function agentLines(home) {
  return agentsOf(home, 'dispatcher').flatMap(({ deployment, file, agent: strict }) => {
    const scheduled = minutesOf(scheduleOf(deployment)).join(',');
    let agent = strict;
    try {
      agent ??= installedAgent(file);
    } catch (error) {
      return [unreadLine(`the LaunchAgent ${file} is not read (${error instanceof Error ? error.message : error})`, deployment)];
    }
    if (typeof agent?.log !== 'string' || !readProgram(agent.program)) return [unreadLine(`the LaunchAgent ${file} runs no dispatch.sh --tick or rt tick --checkout with a log`, deployment)];
    if (agent.minutes?.some((m) => !Number.isInteger(m))) return [unreadLine(`the LaunchAgent ${file} runs on a calendar of more than minutes`, deployment)];
    const minutes = Array.isArray(agent.minutes) ? agent.minutes.join(',') : '-';
    return [scheduleLine({ schedule: minutes === scheduled ? scheduleOf(deployment) : `${minutes} * * * *`, program: agent.program, log: agent.log, deployment })];
  });
}

/** A command's runner, `runner` or an update's own: a schedule or a worktree's lock is read and written through either. @typedef {(cmd: string, args: string[], o?: { input?: string, timeout?: number, env?: Record<string, string> }) => { status: number | null, stdout: string, stderr: string }} Run */

/** @param {any} c its home and crontab @param {Run} [run] @returns {string} */
export const readSchedule = (c, run = runner) => (onMac() ? agentLines(c.home).map((l) => `${l}\n`).join('') : readCrontab(c, run));

export const scheduleLines = (c, run = runner) => linesOf(readSchedule(c, run)).filter((l) => l.includes(TAG)).join('\n');

/** launchd.mjs reads a run's error as an Error; runner's is its message. @param {Run} run @returns {import('../lib/launchd.mjs').Run} */
export const asLaunchd = (run) => (cmd, args) => {
  const r = /** @type {any} */ (run(cmd, args));
  return { ...r, error: r.error ? new Error(r.error) : undefined };
};

/** What --status says of this deployment's agent: launchd runs it, so no crontab line (#593). */
export function agentStatus(c, run = runner) {
  const label = agentOf(c);
  const agent = agentsOf(c.home, 'dispatcher').find((a) => a.label === label)?.agent;
  let state;
  try {
    const s = agentState({ label, run: asLaunchd(run) });
    state = `${s.loaded ? 'loaded' : 'NOT loaded'}${s.disabled ? ', disabled in Login Items' : ''}`;
  } catch (error) {
    state = `whether loaded is not known: ${error.message}`;
  }
  return `LaunchAgent ${label} (${state}), minutes ${agent?.minutes?.join(',') ?? '-'}, log ${agent?.log ?? '-'}`;
}

export const noSchedule = (c) => (onMac() ? `no LaunchAgent (${agentFile(c.home, agentOf(c))})` : 'no crontab line');

export const linesOf = (text) => {
  const lines = String(text ?? '').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

export const taggedLines = (text, deployment = null) => linesOf(text).filter((l) => ownLine(l, deployment));

export function withCronLine(text, line, deployment = null) {
  const lines = linesOf(text);
  const at = lines.findIndex((l) => ownLine(l, deployment));
  const kept = lines.filter((l) => !ownLine(l, deployment));
  kept.splice(at < 0 ? kept.length : at, 0, line);
  return `${kept.join('\n')}\n`;
}

export function withoutCronLine(text, deployment = null) {
  const kept = linesOf(text).filter((l) => !ownLine(l, deployment));
  return kept.length ? `${kept.join('\n')}\n` : '';
}

export function readCrontab(c, run) {
  const r = run(c.crontab, ['-l'], { timeout: 30_000 });
  if (r.status === 0) return r.stdout;
  if (/no crontab/i.test(r.stderr)) return '';
  throw new Error(`crontab -l failed (${firstLine(r)})`);
}

export function writeCrontab(c, run, text) {
  const r = run(c.crontab, ['-'], { input: text, timeout: 30_000 });
  if (r.status !== 0) throw new Error(`crontab - failed (${firstLine(r)})`);
}

/** Why a person's stopped agent is not loaded again; null for one that runs. @param {string} label @param {Run} run @returns {string | null} */
export function stoppedAgent(label, run) {
  const { loaded, disabled } = agentState({ label, run: asLaunchd(run) });
  return loaded && !disabled ? null : loaded ? 'disabled' : 'not loaded';
}

/** An installed agent loaded with other keys; a load that fails puts the old one back. @param {{ home: string, had: string, agent: import('../lib/launchd.mjs').Agent, run: Run }} o had: its file's text */
export function reloadAgent({ home, had, agent, run }) {
  const { label } = agent;
  const load = (/** @type {string} */ text) => loadAgent({ home, label, text, run: asLaunchd(run) });
  try {
    load(renderAgent(agent));
  } catch (error) {
    load(had);
    throw error;
  }
}

/**
 * #2260: launchd's half of moveTickMinute; an agent a person stopped stays stopped, and a reload that fails puts the old one back.
 * @param {string} home @param {string | null} deployment @param {Run} run @param {{ from: string, to: string, dry: boolean }} o
 */
function moveAgentMinute(home, deployment, run, { from, to, dry }) {
  const label = labelOf('dispatcher', deployment);
  const file = agentFile(home, label);
  if (!fs.existsSync(file)) return `no LaunchAgent ${label}: nothing to move`;
  const had = fs.readFileSync(file, 'utf8');
  const agent = readAgent(had);
  if (!agent) return { left: `the LaunchAgent ${file} is not read as written: dispatch.sh --install writes its minutes` };
  if (agent.minutes?.join(',') !== minutesOf(from).join(',')) return `the LaunchAgent ${label} runs at minutes ${agent.minutes?.join(',') ?? '-'}: left as it is`;
  const stopped = stoppedAgent(label, run);
  if (stopped) return { left: `the LaunchAgent ${label} is ${stopped}: its minutes move once dispatch.sh --install loads it` };
  const minutes = minutesOf(to);
  if (dry) return `would move the LaunchAgent ${label} to minutes ${minutes.join(',')}`;
  reloadAgent({ home, had, agent: { ...agent, minutes }, run });
  return `moved the LaunchAgent ${label} to minutes ${minutes.join(',')}`;
}

/**
 * #2260: this deployment's tick moved from the shared 4-59/20 to its own minute (`back`: a rollback's, the other way), the
 * line's words and the agent's keys kept; the installer and the tick's lock are not touched. Any other schedule stays.
 * @param {{ home: string, deployment: string | null, crontab: string, run?: Run, dry?: boolean, back?: boolean }} o @returns {string | { left: string }}
 */
export function moveTickMinute({ home, deployment, crontab, run = runner, dry = false, back = false }) {
  const [from, to] = back ? [scheduleOf(deployment), SCHEDULE] : [SCHEDULE, scheduleOf(deployment)];
  if (from === to) return `the first deployment's tick stays at ${SCHEDULE}`;
  if (onMac()) return moveAgentMinute(home, deployment, run, { from, to, dry });
  let before;
  try {
    before = readCrontab({ crontab }, run);
  } catch (error) {
    return { left: `the crontab is not read (${error instanceof Error ? error.message : error}): the tick's minute is moved by the next update` };
  }
  const lines = linesOf(before);
  const at = lines.findIndex((l) => ownLine(l, deployment) && l.startsWith(`${from} `));
  if (at < 0) return `no ${from} tick line of this deployment in the crontab: nothing to move`;
  lines[at] = `${to}${lines[at].slice(from.length)}`;
  if (!dry) writeCrontab({ crontab }, run, `${lines.join('\n')}\n`);
  return `${dry ? 'would move' : 'moved'} the crontab's tick line to ${to}`;
}

const gitIn = (run, dir) => (args) => run('git', ['-C', dir, ...args], { timeout: 120_000 });

/** A commit from #933 on carries the controller, and so does every release a pin names; a rollback to it runs its own installers, an older one moves as before. */
function controlled(run, dir) {
  const has = (/** @type {string} */ file) => gitIn(run, dir)(['cat-file', '-e', `HEAD:${file}`]).status === 0;
  const at = [`${SYSTEM_FOLDER}/`, ''].find((prefix) => has(`${prefix}lib/system-root.mjs`));
  return has(PIN_FILE) || (at !== undefined && has(`${at}train/activate.mjs`));
}

/** What a tick refuses, --install and an update refuse too: a person looks at local changes, nobody discards them. */
function refuseWorktree(c, run, wt) {
  const [git, inWt] = [gitIn(run, c.repo), gitIn(run, wt)];
  const ours = inWt(['rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.trim();
  const mine = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.trim();
  if (!ours || ours !== mine) throw new Error(`${wt} exists and is not a worktree of this repository: move it, or set DISPATCH_WORKTREE`);
  if (inWt(['symbolic-ref', '-q', 'HEAD']).status === 0) throw new Error(`${wt} is on a branch; the dispatcher's worktree must be detached`);
  const changes = inWt(['status', '--porcelain']);
  if (changes.status !== 0 || changes.stdout.trim()) throw new Error(`${wt} has local changes, or its status could not be read (git -C ${quote(wt)} status): a tick refuses it too; nothing was changed`);
}

/** The worktree that is there, moved to the fetched origin/main with the release it pins; throws what a tick refuses. @returns {{ was: string | null, now: string | null, fetchFailed?: string }} */
export function moveWorktree(c, run = runner) {
  const [git, inWt] = [gitIn(run, c.repo), gitIn(run, c.worktree)];
  refuseWorktree(c, run, c.worktree);
  const fetched = git(['fetch', '-q', 'origin', 'main']);
  if (fetched.status !== 0) return { was: null, now: null, fetchFailed: firstLine(fetched) };
  const head = () => inWt(['rev-parse', '--short', 'HEAD']).stdout.trim();
  const was = head();
  moveLaid(c.worktree, 'origin/main', inWt, { home: c.home, env: c.env });
  return { was, now: head() };
}

const whereNow = (wt, { was, now, fetchFailed }) =>
  `the dispatcher's worktree is there: ${wt}, ${fetchFailed ? `not moved (git fetch failed: ${fetchFailed})` : was === now ? `at origin/main (${now})` : `moved from ${was || '?'} to origin/main (${now})`}`;

// AbandonProcessGroup keeps the tick's tmux server when the job exits; Interactive spares the conductors launchd's throttle: rt#191
function installAgent(c, run, names) {
  const label = agentOf(c);
  const file = agentFile(c.home, label);
  let had;
  try {
    had = installedAgent(file)?.env ?? {};
  } catch (error) {
    throw new Error(`the LaunchAgent ${file} is not read (${error instanceof Error ? error.message : error}), so the environment a person gave it would be lost: nothing changed; move it aside, then run --install again`);
  }
  const { values, notes } = processValues(c, names, had);
  const env = { ...had, ...values, ...jobEnv({ home: c.home, platform: 'darwin' }), HOME: c.home };
  const { words: program, said } = commandOf(c, { PATH: env.PATH, run });
  const text = renderAgent({ label, program, env, minutes: minutesOf(scheduleOf(c.deployment)), log: c.cronLog, abandonProcessGroup: true, processType: 'Interactive' });
  const lines = loadAgent({ home: c.home, label, text, run });
  return [...said, lines[0].startsWith('already there') ? `== the LaunchAgent is ${lines[0]}` : `== loaded the LaunchAgent ${label}:\n${lines.join('\n')}`, ...notes].join('\n');
}

/**
 * #2127: each process-only setting from the installing shell, else as the schedule had it; one missing from both is said.
 * @param {any} c @param {readonly string[]} names @param {Record<string, string | null>} had
 */
function processValues(c, names, had) {
  const env = c.env ?? process.env;
  /** @type {Record<string, string>} */
  const values = {};
  const notes = [];
  for (const name of names) {
    if (env[name]) values[name] = env[name];
    else if (had[name] == null) notes.push(`== ${name} is not set: the dispatcher runs without it; export it, then run --install again`);
  }
  return { values, notes };
}

/**
 * #2127: the NAME=value text of the line --install writes: the line's own kept byte for byte, a shell's value written where it
 * differs, a missing one added at the end. @param {any} c @param {readonly string[]} names @param {string} before @param {Run} run
 */
function lineEnv(c, names, before, run) {
  const own = taggedLines(before, c.deployment ?? null).filter((l) => readScheduleLine(l));
  const line = own.find((l) => !('unread' in /** @type {object} */ (readScheduleLine(l)))) ?? own[0];
  const kept = line == null ? { env: '', assignments: [] } : keptEnv(line);
  if (!kept) throw new Error(`the crontab line is not read and its NAME=value words cannot be told apart, so --install would lose them: nothing changed. Write it again as the five time fields, each NAME=value, then the script: ${masked(String(line).trim())}`);
  const { values, notes } = processValues(c, names, Object.fromEntries(kept.assignments.map((a) => [a.name, a.value ?? a.raw])));
  const words = kept.assignments.map((a) => (a.name in values && a.value !== values[a.name] ? assignment(a.name, values[a.name]) : a.raw));
  for (const [name, value] of Object.entries(values)) if (!kept.assignments.some((a) => a.name === name)) words.push(assignment(name, value));
  const same = words.length === kept.assignments.length && words.every((w, i) => w === kept.assignments[i].raw);
  const lines = linesOf(before);
  const at = lines.findIndex((l) => ownLine(l, c.deployment ?? null));
  return { env: same ? kept.env : words.join(' '), PATH: pathOf(lines, at < 0 ? lines.length : at, kept.assignments, { home: c.home, run }), notes };
}

const watchPath = (wt) => path.join(wt, systemPrefix(), 'train/watch/train-watch');

/**
 * What still runs in the worktree --install leaves (#679): named, an arrived train's doorbell with its stop command; nothing stopped.
 * @param {string} was @param {string} wt
 * @param {{ processes?: (dir: string) => { pid: number, args: string }[] | null, stateOf?: (n: number) => string | null }} [o]
 */
export function leftBehind(was, wt, { processes = processesUnder, stateOf = () => null } = {}) {
  const out = [`== the watch command's path changed: ${quote(watchPath(wt))} <train>, no longer ${quote(watchPath(was))}, which the watch lines in earlier comments name`];
  const live = processes(was);
  if (live == null) return [...out, `== whether a process still runs in ${was} is not known (the process list could not be read): look before removing it`];
  if (!live.length) return [...out, `== no process runs in ${was}`];
  out.push(`== still running in ${was}, left as they are:`);
  for (const p of live) {
    const n = doorbellTrain(p.args);
    const state = n == null ? undefined : stateOf(n);
    const stop = state === 'arrived' || state === 'closed' ? `: #${n} is ${state}, its doorbell rings for nothing; stop it: kill ${p.pid}` : n == null ? '' : `: #${n}'s doorbell, its train ${state ? `is ${state}` : 'not read'}; stop it once #${n} arrives: kill ${p.pid}`;
    out.push(`   ${p.pid} ${p.args}${stop}`);
  }
  return out;
}

/**
 * Null when a settings file the tick reads is there, the primary checkout's or the dispatcher's worktree's own; else why --install
 * refuses (#756): the schedule would run an unnamed first deployment the wizard never set up. #827 L1: a linked worktree's file is never read.
 * @param {string} checkout @param {string | null} [worktree] the dispatcher's
 */
export function installRefusal(checkout, worktree = null) {
  const primary = primaryCheckout(checkout) ?? checkout;
  if ([primary, worktree].some((d) => d != null && fs.existsSync(path.join(d, ENV_FILE)))) return null;
  const nothing = `nothing installed, since the schedule would run an unnamed first deployment`;
  if (primary !== checkout && fs.existsSync(path.join(checkout, ENV_FILE))) return `${ENV_FILE} is in ${checkout}, a linked worktree, whose file the schedule's tick never reads: ${nothing}. Move it into the primary checkout, ${primary}, then run --install again`;
  return `no ${ENV_FILE} in ${checkout}${primary !== checkout ? ` nor in its primary checkout, ${primary}` : ''}: ${nothing}. Run the wizard first, from this checkout: node ${systemPrefix()}train/setup/wizard.mjs`;
}

/** The release a dispatcher's worktree just cut pins; where it cannot be laid the worktree goes again. @param {any} c @param {Run} run @param {string} wt @param {string[]} out */
function layCut(c, run, wt, out) {
  try {
    layWorktree(wt, { home: c.home, env: c.env, log: (line) => out.push(`== ${line}`) });
  } catch (error) {
    gitIn(run, c.repo)(['worktree', 'remove', '--force', wt]);
    throw new Error([...out, `== ${/** @type {Error} */ (error).message}`, nothingInstalled(wt)].join('\n'), { cause: error });
  }
}

/** @param {string | null} removed the worktree this run had made */
const nothingInstalled = (removed) => `== nothing installed${removed ? `, and ${removed} removed again` : ''}: the schedule is as it was`;

/**
 * --install's worktree through the controller (#934), under this deployment's tick lock: the one there, or one made at the commit
 * `from` runs, then activated. Anything short of activated or current installs nothing, and a worktree it made goes again.
 */
function activateWorktree(c, run, /** @type {{ wt: string, from: string, activate: (o: object) => import('./activate.mjs').Activation }} */ { wt, from, activate }) {
  const made = from !== wt;
  if (!made) refuseWorktree(c, run, wt);
  fs.mkdirSync(c.stateDir, { recursive: true });
  const lock = tickLock(c.stateDir);
  const fd = holdLock(lock);
  if (fd == null) throw new Error(`a dispatcher's tick runs: it holds ${lock}; run --install again once it ends: nothing was changed`);
  const out = [];
  let r = null;
  try {
    if (made) {
      const at = gitIn(run, from)(['rev-parse', 'HEAD']).stdout.trim();
      out.push(...unlockRemoved(run, c.repo, wt));
      const added = gitIn(run, c.repo)(['worktree', 'add', '--detach', wt, at]);
      if (added.status !== 0) throw new Error(`the worktree ${wt} was not made (${firstLine(added)})`);
      out.push(`== made the dispatcher's worktree ${wt} at ${at.slice(0, 7)}, the release that runs now`);
    } else out.push(`== the dispatcher's worktree is there: ${wt}`);
    if (made) layCut(c, run, wt, out);
    try {
      r = activate({ caller: 'install', inTick: true, env: { ...(c.env ?? process.env), DISPATCH_WORKTREE: wt }, home: c.home, deployment: c.deployment ?? null });
      out.push(...r.lines.map((l) => `   ${l}`));
    } finally {
      if (made && r?.state !== 'activated' && r?.state !== 'current') gitIn(run, c.repo)(['worktree', 'remove', '--force', wt]);
    }
  } finally {
    fs.closeSync(fd);
  }
  if (r.state !== 'activated' && r.state !== 'current') throw new Error([...out, nothingInstalled(made ? wt : null)].join('\n'));
  return out;
}

/** @param {string | null} deployment */
export const lockReason = (deployment) => `the dispatcher's worktree of ${deployment ?? 'the first deployment'}: its schedule runs from here; dispatch.sh --uninstall says how to remove it`;

/** `git worktree list`'s word on `wt`: its lock's reason ('' for none given), null when it is not locked, undefined when unread. @param {Run} run @param {string} repo @param {string} wt */
export function lockOf(run, repo, wt) {
  const r = gitIn(run, repo)(['worktree', 'list', '--porcelain']);
  if (r.status !== 0) return undefined;
  const block = r.stdout.split(/\n\n/).find((b) => b.split('\n')[0] === `worktree ${wt}`);
  const line = block?.split('\n').find((l) => /^locked(?: |$)/.test(l));
  return line === undefined ? (block ? null : undefined) : line.slice('locked '.length);
}

/**
 * #2094: the dispatcher's worktree locked, so `git worktree remove` and the tools that go through it refuse it; a lock there
 * already, a person's own reason included, is left as it is. Returns the line it says.
 * @param {Run} run @param {string} repo @param {string} wt @param {string | null} deployment
 */
export function lockDispatcher(run, repo, wt, deployment) {
  const had = lockOf(run, repo, wt);
  if (typeof had === 'string') return `== the dispatcher's worktree is locked already${had ? ` (${had})` : ''}: left as it is`;
  const r = gitIn(run, repo)(['worktree', 'lock', '--reason', lockReason(deployment), wt]);
  if (r.status === 0) return `== locked the dispatcher's worktree against removal: git worktree remove refuses it (${lockReason(deployment)})`;
  return /already locked/.test(r.stderr) ? "== the dispatcher's worktree is locked already: left as it is" : `== the dispatcher's worktree is NOT locked (${firstLine(r)}): git -C ${quote(repo)} worktree lock ${quote(wt)}`;
}

/**
 * #2137: `git worktree add` refuses a removed worktree git still holds locked; its lock and record go first, and
 * lockDispatcher locks the new one. @param {Run} run @param {string} repo @param {string} wt @returns {string[]}
 */
function unlockRemoved(run, repo, wt) {
  if (fs.existsSync(wt) || typeof lockOf(run, repo, wt) !== 'string') return [];
  for (const args of [['worktree', 'unlock', wt], ['worktree', 'prune']]) {
    const r = gitIn(run, repo)(args);
    if (r.status !== 0) throw new Error(`the removed worktree ${wt} is still held locked (${firstLine(r)}): git -C ${quote(repo)} worktree unlock ${quote(wt)}; git -C ${quote(repo)} worktree prune`);
  }
  return [`== the removed dispatcher's worktree ${wt} was still locked: unlocked and pruned, to be made again`];
}

/** The owner's step, never a train's: a crontab line or a LaunchAgent is a machine-wide setting. A second run changes nothing. */
export function install(c, run = runner, o = {}) {
  const was = c.worktree;
  const wt = c.newWorktree ?? was;
  const refused = o.settings ? installRefusal(c.repo, wt) : null;
  if (refused) throw new Error(refused);
  const out = [];
  const git = gitIn(run, c.repo);
  const from = [wt, was].find((d) => fs.existsSync(d)) ?? c.repo;
  if (o.activate && controlled(run, from)) out.push(...activateWorktree(c, run, { wt, from, activate: o.activate }));
  else if (!fs.existsSync(wt)) {
    const fetched = git(['fetch', '-q', 'origin', 'main']);
    if (fetched.status !== 0) throw new Error(`git fetch failed (${firstLine(fetched)})`);
    out.push(...unlockRemoved(run, c.repo, wt));
    const added = git(['worktree', 'add', '--detach', wt, 'origin/main']);
    if (added.status !== 0) throw new Error(`the worktree ${wt} was not made (${firstLine(added)})`);
    out.push(`== made the dispatcher's worktree ${wt}, detached at origin/main`);
    layCut(c, run, wt, out);
  } else out.push(`== ${whereNow(wt, moveWorktree(c, run))}`);
  if (!fs.existsSync(dispatchSh(wt))) throw new Error(`${wt} has no ${systemPrefix()}train/dispatch.sh: origin/main does not carry the dispatcher yet. Run --install again once it does: it moves this worktree to origin/main`);
  fs.mkdirSync(path.dirname(c.cronLog), { recursive: true });
  const names = o.processOnly ?? processOnlyOf();
  if (onMac()) out.push(installAgent(c, run, names));
  else {
    const before = readCrontab(c, run);
    const { env, PATH, notes } = lineEnv(c, names, before, run);
    const { words, said } = commandOf(c, { PATH, run });
    out.push(...said);
    const line = lineOf(c, words, env);
    const after = withCronLine(before, line, c.deployment ?? null);
    if (after === before) out.push(`== the crontab line is already there:\n${masked(line)}`);
    else {
      writeCrontab(c, run, after);
      out.push(`== added to the crontab:\n${masked(line)}`);
    }
    out.push(...notes);
  }
  out.push(lockDispatcher(run, c.repo, wt, c.deployment ?? null));
  out.push(`== check it: ${quote(dispatchSh(wt))} --status, then --dry-run; each tick adds a line to ${c.log}`);
  if (was !== wt && fs.existsSync(was)) {
    out.push(...leftBehind(was, wt, o));
    out.push(`== left as it was: the worktree under its old name, ${was}, which the schedule no longer runs; once nothing runs in it: ${removeCommand(c.repo, was)}`);
  }
  return out.join('\n');
}

/** #2094: a locked worktree's removal, the unlock first; an unlocked one's unlock is a no-op. @param {string} repo @param {string} wt */
const removeCommand = (repo, wt) => `git -C ${quote(repo)} worktree unlock ${quote(wt)}; git -C ${quote(repo)} worktree remove ${quote(wt)}`;

function uninstallAgent(c, run) {
  const label = agentOf(c);
  const had = fs.existsSync(agentFile(c.home, label));
  const lines = unloadAgent({ home: c.home, label, run });
  return had ? `== removed the dispatcher's LaunchAgent; every other agent is as it was:\n${lines.join('\n')}` : `== ${noSchedule(c)}`;
}

export function uninstall(c, run = runner) {
  const out = [];
  if (onMac()) out.push(uninstallAgent(c, run));
  else {
    const before = readCrontab(c, run);
    const after = withoutCronLine(before, c.deployment ?? null);
    if (after === before) out.push('== no dispatcher line in the crontab');
    else {
      writeCrontab(c, run, after);
      out.push('== removed the dispatcher line from the crontab; every other line is as it was');
    }
  }
  let wt = null;
  try {
    wt = c.worktree;
  } catch {
    // No primary checkout to find it from: nothing more to say.
  }
  if (wt) out.push(`== left in place: the worktree ${wt} (${removeCommand(c.repo, wt)}), the state in ${c.stateDir}/dispatch-*.json, the log ${c.log}`);
  return out.join('\n');
}

/** #2260: a line still at the shared 4-59/20 runs until the update moves it; on macOS a schedule reads as its minutes. @param {string} s */
const ticksOf = (s) => {
  try {
    return minutesOf(s).join(',');
  } catch {
    return s;
  }
};
const sameTicks = (/** @type {string} */ had, /** @type {string} */ want) => [ticksOf(want), ticksOf(SCHEDULE)].includes(ticksOf(had));

/** A read line ticks `worktree`: the launcher's by its checkout, any other by the dispatch.sh --install writes. @param {import('./watch/schedule-line.mjs').Read} r @param {string} worktree */
export const ticksIn = (r, worktree) => (r.launcher == null ? r.script === dispatchSh(worktree) : runsIn(r, worktree));

/** Null when the line is current, or when there is no line or no worktree to tell. @param {any} c @param {string[]} tagged @returns {string | null} */
export function staleLine(c, tagged) {
  if (!tagged.length) return null;
  let want;
  try {
    want = /** @type {import('./watch/schedule-line.mjs').Read} */ (readScheduleLine(lineOf(c, [dispatchSh(c.worktree), '--tick'])));
  } catch {
    return null;
  }
  const read = tagged.map((l) => ({ line: l, r: readScheduleLine(l) }));
  // #2127: its NAME=value words and the shell's quoting are its own; what it runs, when, and where its output goes are not.
  const runs = (/** @type {any} */ r) => r && !r.unread && sameTicks(r.schedule, want.schedule) && ticksIn(r, c.worktree) && r.redirections.join('\n') === want.redirections.join('\n');
  if (read.some(({ r }) => runs(r))) return null;
  const script = quote(dispatchSh(c.worktree));
  const [what, it] = onMac() ? ['the LaunchAgent', 'agent'] : ['the crontab line', 'line'];
  const cure = `a person re-installs it, in manual mode (${script} --install replaces the ${it} in place; docs/designs/train-dispatcher.md, "Installing")`;
  const unread = read.find(({ r }) => r && 'unread' in r);
  if (unread && !read.some(({ r }) => r && !('unread' in r))) return `${what} is not read (${/** @type {any} */ (unread.r).unread}): ${masked(unread.line.trim())}; ${cure}`;
  return `${what} does not run ${script}: ${cure}`;
}

/**
 * #2127: the PATH and the process-only settings this deployment's schedule was installed with, for a kicked tick: its line's
 * NAME=value and the PATH cron gives it, its LaunchAgent's environment; never the asking session's.
 * @param {any} c @param {string[]} tagged @param {string[]} lines the whole schedule's @param {Run} [run] @returns {Record<string, string>}
 */
export function installedSettings(c, tagged, lines, run = runner) {
  /** @type {Record<string, string | null | undefined>} */
  let had = {};
  if (onMac()) {
    try {
      had = installedAgent(agentFile(c.home, agentOf(c)))?.env ?? {};
    } catch {
      // An agent not read gives the tick nothing; --status says why.
    }
  } else {
    const line = tagged.find((l) => 'assignments' in (readScheduleLine(l) ?? {}));
    const assignments = (line && keptEnv(line)?.assignments) || [];
    const expands = assignments.filter((a) => a.value == null && PROCESS_ONLY.includes(a.name)).map((a) => a.name);
    if (expands.length) throw new Error(`the crontab line's ${expands.join(', ')} is a shell expansion a kicked tick cannot reproduce, so it would run without it: write its value into the line (export it, then dispatch.sh --install), or wait for cron's tick`);
    had = { ...Object.fromEntries(assignments.map((a) => [a.name, a.value])), PATH: pathOf(lines, line ? lines.indexOf(line) : 0, assignments, { home: c.home, run }) };
  }
  return Object.fromEntries(['PATH', ...PROCESS_ONLY].flatMap((name) => (had[name] ? [[name, had[name]]] : [])));
}

/** @param {string} reached */
export const namesLine = (reached) => `the worktree's copy is on ${reached}: the names its update recorded are its own now (${PENDING_NAMES} removed)`;
/** @param {boolean | undefined} kept the caller clears them itself (#1041) @param {string} home @param {string | null} deployment @param {string} reached */
const clearUnlessKept = (kept, home, deployment, reached) => !kept && clearPendingNames(home, deployment, reached);

/**
 * An update's step (#177): the worktree to origin/main through the activation controller, which owns the tick's lock (#934); a
 * worktree from before the controller moves as before, under that lock. The schedule is only read.
 * @param {{ version?: string, home?: string, deployment?: string | null, env?: NodeJS.ProcessEnv, activate?: (o: object) => import('./activate.mjs').Activation, keepNames?: boolean }} [o]
 *   the copy's version file in the worktree; whose pending names; keepNames: the caller, whose activate keeps them, clears them once its own reads are done (#1041)
 * @returns {{ moved: boolean, lines: string[], activation: import('./activate.mjs').Activation | null }} `lines` the activation's first
 */
export function dispatcherStep(c, run = runner, o = {}) {
  const { version = path.relative(productRoot(), VERSION_FILE), home = c.home, deployment = c.deployment ?? null, env = c.env ?? process.env } = o;
  const wt = c.worktree;
  if (!fs.existsSync(wt)) return { moved: false, lines: [`no dispatcher worktree here (${systemPrefix()}train/dispatch.sh --install makes it): nothing moved`], activation: null };
  const pending = () => path.join(stateDir(home, deployment), PENDING_NAMES);
  if (!o.activate || !controlled(run, wt)) {
    const { moved, line } = moveUnderLock(c, run, wt);
    const reached = ownVersion(path.join(wt, version));
    const cleared = reached && clearUnlessKept(o.keepNames, home, deployment, reached) ? [namesLine(reached)] : [];
    return { moved, lines: [line, ...scheduleNotes(c, run, wt), ...cleared], activation: null };
  }
  refuseWorktree(c, run, wt);
  const had = fs.existsSync(pending());
  const activation = o.activate({ caller: 'update', env: { ...env, DISPATCH_WORKTREE: wt }, home, deployment });
  const reached = ['activated', 'current'].includes(activation.state) ? activation.version : null;
  const cleared = reached && (clearUnlessKept(o.keepNames, home, deployment, reached) || (had && !fs.existsSync(pending()))) ? [namesLine(reached)] : [];
  return { moved: activation.state === 'activated', lines: [...activation.lines, ...scheduleNotes(c, run, wt), ...cleared], activation };
}

/** Before the controller: the worktree moved under the tick's lock. @returns {{ moved: boolean, line: string }} */
function moveUnderLock(c, run, wt) {
  fs.mkdirSync(c.stateDir, { recursive: true });
  const fd = holdLock(tickLock(c.stateDir));
  if (fd == null) return { moved: false, line: 'a tick runs: it moves its worktree to origin/main itself' };
  try {
    const r = moveWorktree(c, run);
    return { moved: !r.fetchFailed && r.was !== r.now, line: whereNow(wt, r) };
  } finally {
    fs.closeSync(fd);
  }
}

/** What the update leaves to a person about the schedule: the old name that still ticks, a line that runs another worktree. */
function scheduleNotes(c, run, wt) {
  const lines = [];
  if (c.newWorktree && wt !== c.newWorktree) lines.push(`the dispatcher's worktree keeps its old name, ${path.basename(wt)}, and still ticks: a person runs ${quote(dispatchSh(wt))} --install, in manual mode, which makes ${path.basename(c.newWorktree)} and moves the schedule to it (#494)`);
  try {
    const stale = staleLine(c, taggedLines(readSchedule(c, run), c.deployment ?? null));
    if (stale) lines.push(stale);
  } catch (error) {
    lines.push(`whether ${onMac() ? 'the LaunchAgent' : 'the crontab line'} runs this worktree is not known: ${error.message}`);
  }
  return lines;
}
