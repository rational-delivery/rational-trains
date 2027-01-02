#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/update.mjs [--check] [--to v<version> | --move pin|copy] [--source <owner/repo>] [--yes | --unattended] [--machine] [--json] [--root DIR]
// From the product's checkout: the copy to a release through its own PR, then this machine's dispatcher, watchdog and state.
// From an installed release (#2668): the same, for the product --root or RT_PRODUCT_ROOT names.
// From the system's own checkout (#949): no PR and no queue, its release tag activated in this machine's dispatcher worktree.
// A --to of the release before the installed one rolls it back the same way, the settings its migrations rewrote put back (#953).
// Run again, it takes up its own open or merged pull request (#2673). --unattended asks nobody: the deployment's recorded
// RT_AUTOPILOT=full merges, anything else leaves the pull request open. --json: one last line, { state, stage, pr, why, command }.
// --move takes the product to a pin, or back to a committed copy, at the release origin/main holds: `rt upgrade --pin` and `--unpin` alone give it (#2828).
// 0 done or nothing to do, 1 a step failed (the old version in place), 2 usage or refused, 3 something runs.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { SYNC_LIMIT_MS } from '../cloud-reviewer/job-sync.mjs';
import { askTerminal } from '../lib/ask.mjs';
import { isMain } from '../lib/main.mjs';
import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { compareVersions, Refused, SOURCE, TAG } from '../ci/copy-refresh.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { clearPendingNames, deploymentOf, stateDir } from '../lib/files.mjs';
import { loadConfig } from '../lib/config.mjs';
import { obsoleteOf, skipLine } from '../lib/deployment-obsolete.mjs';
import { isRelease } from '../lib/release.mjs';
import { PIN_FILE, PIN_SINCE } from '../lib/pin.mjs';
import { isNewer, loadSettings, ownVersion, primaryCheckout } from '../lib/settings.mjs';
import { releaseAt } from '../lib/system-at.mjs';
import { FACTORY_REPO } from '../lib/system-root.mjs';
import { keepUpdate, ledgerFile, moveSources, readLedger, readsThreeParts, sourceMoves } from '../lib/update-migrations.mjs';
import { activate as activateRelease } from './activate.mjs';
import { factoryAccount, valueOf } from '../lib/code-host/hosts.mjs';
import { repoAt } from '../lib/code-host/source.mjs';
import { quote } from '../lib/command-result.mjs';
import { config } from './dispatch-kick.mjs';
import { CALL_LIMIT_MS } from './release-queue.mjs';
import { breakingOf, changesMarkdown, contextOf, MARKDOWN_CAP, rootAsked, shortOf, standLines, whereItStands } from './update-changes.mjs';
import { CLAUDE_SETTINGS } from '../lib/plugin-settings.mjs';
import { commitOwn, dropKept, keptTrial, remoteGone, repaired, retained, sinceOf, titleOf } from './update-kept.mjs';
import { isMove } from './move-words.mjs';
import { idOf, moveCommand, movedAlready, movedMarkdown, movedNotes, moveStand, moveStands, othersOf, stepSaysMove, trialMove, wordOf } from './update-move.mjs';
import { dropCommands, dropRemote, keptRun, LOCAL_SETTINGS, onOrigin, runCommand, STEPS, trial, trialOf, trialPlace } from './update-trial.mjs';
import { outsideScopes, servesTeammates } from './update-plugin.mjs';
import { firstOf, NO_REPO, ownHost, ownWords, prOf, reasonOf, stateOf } from './update-pr.mjs';
import { begins, behindMain, beyond, earlierRun, end, gitSteps, holdRefused, hookFollows, JOB_SYNC, keepHead, keepNewerNames, keptAfter, lastJson, logDiscard, machine, machineStep, mayMerge, newOutcome, notDeployedHere, outcome, outcomeLine, ownCheck, pinUnwritten, pinWritten, pushOwn, QUEUE, queueCommand, recordNames, refuseIfRuns, RELEASE_STEP, releaseStep, releaseThroughQueue, runtimeRefused, settle, standing, startRefused, teammatesDown, toCheck, trialSaid, unfinished, unmoved, untaken, versionOf } from './update-run.mjs';

export { NO_REPO } from './update-pr.mjs';
export { BRIDGE } from './update-run.mjs';

const USAGE = 'node rational-trains/train/update.mjs [--check] [--to v<version> | --move pin|copy] [--source <owner/repo>] [--yes | --unattended] [--machine] [--json] [--root DIR]';
export const MACHINE_AGAIN = `node ${SYSTEM_DIR}/train/update.mjs --machine`;
export const PRODUCTS_OWN = "A version bump or changelog line the product's own process asks for is the product's to add.";
const TELEMETRY = 'quality/telemetry.mjs';
const RECEIVER_DEPLOY = 'quality/telemetry/deploy.sh';
const RECEIVER = 'quality/telemetry/receiver.mjs';
const RECEIVER_SERVICE = 'rt-telemetry';
const DEPLOY_LIMIT_MS = 30 * 60_000;
const RELATIVE_IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]|^\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/gm;
const TRIAL_LINES = 80;

/**
 * #956: what the receiver's behaviour turns on, its folder, the settings' defaults and every file its static imports reach, as
 * paths from `system`; a release that changes none of them leaves the running one as it is. @param {string} system @returns {string[]}
 */
export function receiverInputs(system) {
  const seen = new Set([path.join(system, RECEIVER)]);
  for (const file of seen) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(RELATIVE_IMPORT)) {
      const next = path.resolve(path.dirname(file), m[1] ?? m[2]);
      if (fs.existsSync(next)) seen.add(next);
    }
  }
  const files = [...seen].map((f) => path.relative(system, f)).filter((f) => !f.startsWith(`${path.dirname(RECEIVER)}/`));
  return [path.dirname(RECEIVER), 'settings.defaults.conf', ...files.sort()];
}

/**
 * @typedef {import('./update-trial.mjs').Run} Run
 * @typedef {import('./update-run.mjs').Here} Here
 * @typedef {import('./update-run.mjs').Outcome} Outcome
 * @typedef {import('./update-release.mjs').Release} Release
 * @typedef {(o: { worktree: string, pr: string, repo: string, local?: string | null, heldTo?: string }) => { status: number | null } | Promise<{ status: number | null }>} Child its output shown, never through `run`'s 300 s; heldTo: the queue's alone, with nobody at the terminal, the file for why it withheld the merge (#2710)
 * @typedef {(o: { worktree: string, env: NodeJS.ProcessEnv }) => { ok: boolean, line: string, lines: string[] } | null} Sync null: the installed copy has no such tool
 * @typedef {(o: { worktree: string, env: NodeJS.ProcessEnv, repo: string | null, version: string }) => { ok: boolean, line: string } | null} Receiver null: not the factory's receiver to deploy
 */

/** gh takes GH_REPO ahead of the checkout's origin: rt#500 @param {string} worktree @param {string} repo @param {string | null} [local] */
const childEnv = (worktree, repo, local) => ({ ...process.env, RT_PRODUCT_ROOT: worktree, GH_REPO: repo, ...(local ? { [LOCAL_SETTINGS]: local } : {}) });

/** @param {Parameters<Child>[0]} o @param {typeof spawnSync} [spawn] */
export const cloudTests = ({ worktree, repo, local }, spawn = spawnSync) => spawn(path.join(worktree, SYSTEM_DIR, 'ci/cloud-test.sh'), ['update'], { cwd: worktree, stdio: 'inherit', timeout: CALL_LIMIT_MS.inherit, killSignal: 'SIGKILL', env: childEnv(worktree, repo, local) });

/** @param {Parameters<Child>[0]} o @param {typeof spawnSync} [spawn] */
export function releaseQueue({ worktree, pr, repo, local, heldTo }, spawn = spawnSync) {
  const queue = path.join(worktree, SYSTEM_DIR, QUEUE);
  if (heldTo && !fs.readFileSync(queue, 'utf8').includes('--unattended <file>')) {
    fs.writeFileSync(heldTo, "RT_AUTOPILOT not read again before the merge: this older release's queue cannot, so the merge is a person's");
    return { status: 3 };
  }
  return spawn(process.execPath, [queue, '--pr', pr, ...(heldTo ? ['--unattended', heldTo] : [])], { cwd: worktree, stdio: 'inherit', env: childEnv(worktree, repo, local) });
}

/** #951: the installed copy's own job-sync, its deploy's output shown as it runs. @type {Sync} */
const jobSync = ({ worktree, env }) => {
  const tool = path.join(worktree, systemFolderOf(worktree), JOB_SYNC);
  if (!fs.existsSync(tool)) return null;
  const r = spawnSync(process.execPath, [tool], { cwd: worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: SYNC_LIMIT_MS, env: { ...env, RT_PRODUCT_ROOT: worktree } });
  const lines = String(r.stdout ?? '').trim().split('\n').filter(Boolean);
  const out = lastJson(lines);
  if (typeof out?.line !== 'string') return { ok: false, line: `${JOB_SYNC} printed no JSON line (exit ${r.status}${r.error ? `, ${r.error.message}` : ''})`, lines };
  return { ok: r.status === 0, line: out.line, lines: lines.slice(0, -2) };
};

/**
 * #956 D4: the factory's own receiver, from the installed copy, once its health answers an older version whose inputs changed
 * since; any other repository's update returns null. The deploy's output is shown as it runs.
 * @param {Parameters<Receiver>[0]} o @param {typeof spawnSync} [spawn] @returns {ReturnType<Receiver>}
 */
export function receiverDeploy({ worktree, env, repo, version }, spawn = spawnSync) {
  const folder = systemFolderOf(worktree);
  const system = path.join(worktree, folder);
  if (repo !== FACTORY_REPO || !fs.existsSync(path.join(system, RECEIVER_DEPLOY))) return null;
  const healthNow = () => {
    const said = spawn(process.execPath, [path.join(system, TELEMETRY), '--health'], { cwd: worktree, encoding: 'utf8', timeout: 60_000, env: { ...env, RT_PRODUCT_ROOT: worktree } });
    const json = lastJson(String(said.stdout ?? '').trim().split('\n'));
    return said.status === 0 && typeof json?.version === 'string' ? { version: /** @type {string} */ (json.version) } : { why: firstOf(said.stderr || `exit ${said.status}`) };
  };
  const health = healthNow();
  if (!health.version) return { ok: false, line: `its health did not answer (${health.why})` };
  const was = `v${health.version}`;
  if (!isNewer(version, health.version)) return { ok: true, line: `on ${was}: left as it is` };
  const diff = spawn('git', ['-C', worktree, 'diff', '--quiet', was, 'HEAD', '--', ...receiverInputs(system).map((p) => path.posix.join(folder, p))], { encoding: 'utf8' });
  if (diff.status === 0) return { ok: true, line: `on ${was}, its inputs unchanged since: left as it is` };
  if (diff.status !== 1) return { ok: false, line: `${was} not compared with v${version} (${firstOf(diff.stderr || `exit ${diff.status}`)})` };
  let project;
  try {
    const c = loadConfig({ env, root: worktree });
    project = c.cloud ? c.project : null;
  } catch (error) {
    return { ok: false, line: `on ${was}, and the project was not read (${firstOf(error)})` };
  }
  if (!project) return { ok: false, line: `on ${was}, and this machine names no Google Cloud project (RT_GCP_PROJECT=none) to deploy v${version} to` };
  const at = runningAt(project, env, spawn);
  if (typeof at === 'string') return { ok: false, line: `on ${was}, and ${at}` };
  const r = spawn('bash', [path.join(system, RECEIVER_DEPLOY), '--project', project, '--region', at.region, '--front', at.front], { cwd: worktree, stdio: ['ignore', 'inherit', 'inherit'], timeout: DEPLOY_LIMIT_MS, killSignal: 'SIGKILL', env });
  if (r.status !== 0) return { ok: false, line: `${RECEIVER_DEPLOY} exited ${r.status ?? r.signal}; ${was} still serves` };
  const after = healthNow();
  const where = `${RECEIVER_SERVICE} in ${at.region} of ${project}, behind the ${at.front} front`;
  if (!after.version || isNewer(version, after.version)) return { ok: false, line: `v${version} deployed to ${where}, but its address answers ${after.version ? `v${after.version}` : `no health (${after.why})`}` };
  return { ok: true, line: `v${version} deployed over ${was} (${where})` };
}

/**
 * #1051: the region and the front of the one rt-telemetry the project runs, read from the service, never the deployment's
 * settings or deploy.sh's default; a string says why there is none to deploy over.
 * @param {string} project @param {NodeJS.ProcessEnv} env @param {typeof spawnSync} spawn @returns {{ region: string, front: string } | string}
 */
function runningAt(project, env, spawn) {
  const r = spawn('gcloud', ['run', 'services', 'list', '--project', project, `--filter=metadata.name=${RECEIVER_SERVICE}`, '--format=json'], { encoding: 'utf8', timeout: 60_000, env });
  const listed = jsonOf(r.stdout);
  if (r.status !== 0 || !Array.isArray(listed)) return `${RECEIVER_SERVICE} was not read in ${project} (${firstOf(r.stderr || `exit ${r.status}`)})`;
  if (listed.length !== 1) return `${RECEIVER_SERVICE} runs in ${listed.length ? `${listed.length} regions` : 'no region'} of ${project}, not one: deploy it by hand where its address points (${RECEIVER_DEPLOY} --project --region --front)`;
  return placeOf(listed[0], project);
}

/** @param {any} service a Cloud Run service as gcloud lists it @param {string} project @returns {{ region: string, front: string } | string} */
function placeOf(service, project) {
  const region = String(service?.metadata?.labels?.['cloud.googleapis.com/location'] ?? '');
  const args = (service?.spec?.template?.spec?.containers?.[0]?.args ?? []).map(String).join(' ');
  const front = args.match(/--front[= ](\S+)/)?.[1] ?? 'mapping';
  if (!/^[a-z]+-[a-z]+[0-9]+$/.test(region) || !['mapping', 'worker'].includes(front)) return `${RECEIVER_SERVICE}'s region or front was not read in ${project} (${JSON.stringify(region)}, ${JSON.stringify(front.slice(0, 40))})`;
  return { region, front };
}

/** Undefined where the text is no JSON. @param {unknown} text @returns {any} */
const jsonOf = (text) => {
  try {
    return JSON.parse(String(text ?? ''));
  } catch {
    return undefined;
  }
};

const COPY_ONLY = 'a copy update, not a release of the app (RT_COPY_UPDATE_RELEASE=none): no version and no notes';

/** @param {Release} r */
const releasedLine = (r) => (r.version ? `Released as v${r.version} through the product's own queue (\`${SYSTEM_DIR}/${QUEUE}\`): its version, both notes, its cloud run and its checks.` : `Merged through the product's own queue (\`${SYSTEM_DIR}/${QUEUE}\`) as ${COPY_ONLY}: its cloud run, its checks, and the copy verified at the merge.`);

/** The origin's repository, owner/name, and its host. @param {(dir: string, args: string[]) => { status: number | null, stdout: string }} git @param {string} root @param {Parameters<typeof repoAt>[1]} hosts */
function productRepo(git, root, hosts) {
  for (const args of [['remote', 'get-url', 'origin'], ['config', '--get', 'remote.origin.url']]) {
    const r = git(root, args);
    const at = r.status === 0 ? repoAt(r.stdout, hosts) : null;
    if (at) return at;
  }
  return { repo: null, host: null };
}

/**
 * #1484: RT_TICKS_HOME, the ticks' HOME, holds the ledger, the records, the state and the trial's loader; Claude's accounts stay on
 * the env's own HOME. @param {string | undefined} given @param {NodeJS.ProcessEnv} env
 */
function homesOf(given, env) {
  const home = given ?? (env.RT_TICKS_HOME || env.HOME || os.homedir());
  const apart = Boolean(env.RT_TICKS_HOME);
  return { home, ticks: apart ? { ...env, HOME: home } : env, claudeHome: apart && env.HOME ? { HOME: env.HOME, RT_TICKS_HOME: home } : { HOME: home } };
}

/**
 * #1969: a rollback across a source move takes its copy's record and its plugin's marketplace back, which the older copy
 * cannot; what it wrote joins `files`. @param {string} worktree @param {{ down: boolean, from: string, to: string }} stand
 * @param {string[]} files @param {(line: string) => void} log @returns {boolean} whether the marketplace moved
 */
function sourceBack(worktree, stand, files, log) {
  if (!stand.down) return false;
  const back = moveSources(worktree, sourceMoves(stand.from, stand.to));
  for (const line of back.steps) log(`the rollback's source: ${line}`);
  files.push(...back.files.filter((f) => !files.includes(f)));
  return back.files.includes(CLAUDE_SETTINGS);
}

/**
 * @param {{ root: string, check?: boolean, to?: string, move?: import('./upgrade-record.mjs').Move, source?: string, yes?: boolean, unattended?: boolean, machine?: boolean, json?: boolean, gh?: import('./copy-offer.mjs').Gh, hosts?: Parameters<typeof repoAt>[1],
 *   run?: Run, env?: NodeJS.ProcessEnv, home?: string, deployment?: string | null, from?: string, ask?: (q: string) => Promise<boolean>,
 *   log?: (line: string) => void, tests?: Child, queue?: Child, activate?: typeof activateRelease, sync?: Sync, receiver?: Receiver }} o `from` fetches the release from a local repository, as copy-refresh.mjs --from does; `hosts`: those the product may be on, every one this release knows unless given
 * @returns {Promise<number>}
 */
export async function update(o) {
  const out = newOutcome();
  try {
    return await updateLive(o, out);
  } catch (error) {
    Object.assign(out, { state: 'failed', why: firstOf(error) });
    throw error;
  } finally {
    if (o.json) (o.log ?? console.log)(outcomeLine(out));
  }
}

/** @param {Parameters<typeof update>[0]} o @param {Outcome} out @returns {Promise<number>} */
async function updateLive(o, out) {
  const env = o.env ?? process.env;
  const backup = stateDir(homesOf(o.home, env).home, o.deployment === undefined ? deploymentOf(env, o.root) : o.deployment);
  const mark = obsoleteOf(backup);
  if (!mark) return updateHere(o, out);
  const line = skipLine('update', backup, mark);
  (o.log ?? console.log)(line);
  Object.assign(out, { state: 'waiting', why: line });
  return 0;
}

/** @param {Parameters<typeof update>[0]} o @param {Outcome} out @returns {Promise<number>} */
async function updateHere(o, out) {
  const u = hereOf(o, out);
  const unread = standOf(u);
  if (unread != null) return unread;
  begin(u);
  return routeOf(u);
}

const GIT_PAIRS = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/;

/**
 * The runner, with every git of the update, and of what it starts, as the factory's own account where the deployment has one (#2967).
 * @param {Run} run @param {{ repo: string | null, host: Here['host'], root: string, env: NodeJS.ProcessEnv }} of @returns {Run}
 */
function asFactory(run, { repo, host, root, env }) {
  const own = repo && host ? factoryAccount(host, { env, settings: loadSettings({ env, root, repoRoot: root }) })?.gitEnv?.({ repo, cwd: root }) : null;
  if (!own) return run;
  const pairs = Object.fromEntries(Object.entries(own).filter(([name]) => GIT_PAIRS.test(name)));
  return (cmd, args, o) => run(cmd, args, { ...o, env: { ...o?.env, ...pairs } });
}

/** The run's context, its defaults filled in. @param {Parameters<typeof update>[0]} o @param {Outcome} out @returns {Here} */
function hereOf(o, out) {
  const { root, gh, run: bare = runCommand, env = process.env, log = console.log, ask = askTerminal, tests = cloudTests, queue = releaseQueue, activate = activateRelease, sync = jobSync, receiver = receiverDeploy } = o;
  const { home, ticks, claudeHome } = homesOf(o.home, env);
  const deployment = o.deployment === undefined ? deploymentOf(env, root) : o.deployment;
  // The pre-push hook's guard refuses a root that does not hold the pushing worktree: #2546
  const gitBy = (/** @type {Run} */ by) => (/** @type {string} */ dir, /** @type {string[]} */ args) => by('git', ['-C', dir, ...args], { env: { RT_PRODUCT_ROOT: dir } });
  const base = primaryCheckout(root) ?? root;
  const { repo, host } = productRepo(gitBy(bare), root, o.hosts);
  const run = asFactory(bare, { repo, host, root, env });
  const git = gitBy(run);
  // Asked again at each use: the machine step's state move leaves a link at the old name, which a rename would replace.
  const ledger = () => ledgerFile(home, deployment);
  const open = readLedger(ledger()).update ?? null;
  // The update the machine step migrates: #561
  const pending = o.machine ? open : null;
  return { o, root, gh, host, run, env, log, ask, tests, queue, activate, sync, receiver, home, ticks, claudeHome, deployment, git, base, repo, ledger, open, pending, runtime: null, stand: null, atRoot: false, again: o.move ? moveCommand(o.move, idOf(deployment)) : '', back: o.move === 'pin' ? moveCommand('copy', idOf(deployment)) : null, from: '', s: null, refresh: '', stepped: null, t: null, local: null, since: '', recorded: false, pinned: repo ? `GH_REPO=${quote(repo)}` : '', hasStep: false, settingsBack: false, out, begun: '', kept: null, withheld: '', unhealthy: '', held: false, move: o.move ?? null, mainKind: null };
}

/** @param {Here} u */
const targetOf = (u) => u.pending?.to ?? (u.o.to ? TAG.exec(u.o.to)?.[1] : undefined);

/** Where the copy stands, read into u; the exit where it cannot be read. @param {Here} u @returns {number | null} */
function standOf(u) {
  try {
    u.stand = u.move ? moveStand(u) : whereItStands({ root: u.root, gh: u.gh, to: targetOf(u), back: !u.pending || compareVersions(u.pending.to, u.pending.from) < 0, source: u.o.source, home: u.home, deployment: u.deployment, env: u.env });
    return null;
  } catch (error) {
    u.log(`update: ${firstOf(error)}`);
    const refused = error instanceof Refused;
    outcome(u, 'failed', firstOf(error), refused ? null : undefined);
    return refused ? 2 : 1;
  }
}

/** #1045 C19: the root keeps no ledger range, so its rollback's retry names the target; a forward one pinned would roll back once a tick passed it. @param {Here} u */
const againOf = (u) => (u.move ? u.again : `cd ${quote(u.base)} && ${u.atRoot ? `node train/update.mjs --machine${u.stand.down ? ` --to v${u.stand.to}` : ''}` : MACHINE_AGAIN}${u.o.source ? ` --source ${u.o.source}` : ''}`);

/** This run again, before its trial. @param {Here} u */
const startAgain = (u) => (u.move ? u.again : `node ${SYSTEM_DIR}/train/update.mjs`);

/** @param {any} stand */
const standWords = (stand) => (stand.current ? `already on ${stand.to}` : stand.down ? `a rollback to ${stand.to}, the release before ${stand.from}` : `${stand.changes.releases.length} release(s) behind`);

/** The stand said, and the summary begun. @param {Here} u */
function begin(u) {
  const { stand } = u;
  const ctx = contextOf(u.root, u.o.source, u.env);
  for (const line of u.move ? [moveStands(u)] : standLines(stand, { ctx })) u.log(line);
  u.atRoot = stand.copy.state === 'own';
  u.again = againOf(u);
  u.from = stand.copy.state === 'before-releases' ? "a copy from before the system's releases" : stand.from;
  const { actions, changed } = breakingOf(stand, ctx);
  u.s = { ...(u.move ? { title: titleOf(u) } : {}), from: u.from, to: stand.to, down: stand.down, actions, changed: changed.map((c) => `${c.version} ${shortOf(c.line)}`), did: [], left: [], teammates: [] };
  u.s.did.push(`where it stands: ${u.move ? moveStands(u) : standWords(stand)}`);
}

/** @param {Here} u @returns {Promise<number>} */
async function routeOf(u) {
  const unheld = u.atRoot && u.stand.down ? holdRefused(u) : beyond(u);
  if (unheld != null) return end(u, unheld);
  if (u.o.machine) return end(u, machineRoute(u));
  return updateRoute(u);
}

/** --machine: the machine step alone, the factory's at once, a product's once its update's PR is merged. @param {Here} u */
function machineRoute(u) {
  if (u.atRoot) return (keepNewerNames(u), machine(u, null));
  const place = trialPlace({ repo: u.root, version: wordOf(u), deployment: u.deployment });
  const worktree = trialOf(place, u.run);
  if (!worktree || keptRun(worktree, u.run)?.pr === null) return machineStep(u, null);
  const branch = u.git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const state = stateOf(u, branch);
  if (state !== 'MERGED') return unmerged(u, { place, worktree, branch, state });
  return machineStep(u, { worktree, branch });
}

/** @param {Here} u @param {{ place: { primary: string }, worktree: string, branch: string, state: string }} o */
function unmerged(u, { place, worktree, branch, state }) {
  u.s.did.push(`the machine: refused, the PR of ${branch} is ${state}, not merged`);
  u.s.left.push(`merge it, then: ${u.again}`, ...dropCommands(place.primary, worktree, branch, u.run).map((c) => `or drop the update: ${c}`));
  Object.assign(u.out, { stage: 'merge', pr: Number(keptRun(worktree, u.run)?.pr) || null });
  outcome(u, ['OPEN', 'CLOSED'].includes(state) ? 'waiting' : 'failed', `the PR of ${branch} is ${state}, not merged`, u.again);
  return 2;
}

/** Whether an update of this machine to the same target still has its machine step to run. @param {Here} u */
const rangeOpen = (u) => u.open?.to === u.stand.to;

/** @param {Here} u @param {string} dir @returns {import('../lib/system-at.mjs').Show} */
const showIn = (u, dir) => (rev, file) => {
  const r = u.git(dir, ['show', `${rev}:${file}`]);
  return r.status === 0 ? r.stdout : null;
};

/** origin/main's release, null where it is not read. @param {Here} u */
const mainCopy = (u) => (u.git(u.base, ['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']).status === 0 ? releaseAt(showIn(u, u.base), 'origin/main') : null);

/**
 * An earlier run of this same update, taken up where its pull request stands (#2673); null where there is none to take up. A
 * trial of another target, or one with no pull request, is the trial's own to refuse. @param {Here} u @returns {Promise<number | null>}
 */
async function resumeRoute(u) {
  if (u.atRoot || u.o.check || !u.repo) return null;
  const found = earlierRun(u, wordOf(u));
  if (!found) return mergedBefore(u) ?? keptRoute(u);
  const { worktree, branch, kept, pr } = found;
  u.out.pr = pr.number;
  trialTaken(u, { worktree, branch }, kept);
  if (pr.state === 'MERGED') return mergedRoute(u, String(pr.number));
  if (kept?.repair) begins(u, 'checks');
  const stop = pr.state === 'OPEN' ? repaired(u, pr.headRefOid) : null;
  begins(u, toCheck(u, kept?.released ?? null) ? 'checks' : 'merge');
  return leftAlone(u, pr, stop ?? untaken(u, pr)) ?? takeUp(u, pr);
}

/**
 * A trial a failure kept with no pull request (#2678): on from a session's completed repair, left where one is not finished, and
 * otherwise out of the way of a fresh trial, which null asks for. @param {Here} u @returns {Promise<number | null>}
 */
async function keptRoute(u) {
  const at = keptTrial(u);
  if (!at) return null;
  const { kept } = at;
  const repair = kept.repair ?? (kept.mended ? { start: kept.head, head: kept.head, done: true } : null);
  const theirs = !repair || (repair.done && onMainNewer(mainCopy(u), u.stand)) ? dropKept(u, at) : undefined;
  if (theirs === null) return null;
  trialTaken(u, at, repair ? { ...kept, repair } : kept);
  begins(u, 'trial');
  if (theirs) return keptLeft(u, theirs);
  if (!at.mine) return keptLeft(u, `the trial of another release's update, ${at.branch}, holds a session's repair: drop it, or finish that update first`);
  if (!refuseIfRuns(u, `its trial stays in ${at.worktree}`)) return end(u, 3);
  const unrun = runtimeRefused(u, startAgain(u));
  if (unrun != null) return end(u, unrun);
  const stop = repaired(u, onOrigin(at.worktree, at.branch, u.run));
  if (stop) return keptLeft(u, stop.why);
  u.hasStep = stepIn(u);
  keptRange(u);
  return changeRoute(u);
}

/** @param {Here} u @param {string} why */
function keptLeft(u, why) {
  u.s.did.push(`the trial an earlier run kept: ${why}`);
  outcome(u, 'failed', why);
  u.s.left.push(`then this update again: ${u.out.command}`, ...dropCommands(u.base, u.t.worktree, u.t.branch, u.run).map((c) => `or drop the update: ${c}`));
  return end(u, 1);
}

/** The earlier run's trial as this run's own. @param {Here} u @param {{ worktree: string, branch: string }} at @param {Here['kept']} kept */
function trialTaken(u, at, kept) {
  u.kept = kept;
  u.local = kept?.local ?? null;
  u.settingsBack = Boolean(kept?.back);
  u.since = sinceOf(u);
  u.t = { worktree: at.worktree, branch: at.branch, migrated: { files: [], localDir: u.local }, lines: [], before: kept?.before ?? null };
  if (rangeOpen(u)) u.pending = u.open;
}

/** An earlier update merged, its trial gone with it, and only its machine step left. @param {Here} u @returns {number | null} */
function mergedBefore(u) {
  if (u.move) return movedAlready(u);
  if (!rangeOpen(u) || !onMainNewer(mainCopy(u), u.stand)) return null;
  u.pending = u.open;
  return merged(u, 'the PR of an earlier run', null);
}

/** An earlier run's pull request, merged: its machine step, or none where this machine has done it and someone's work keeps the trial here (#2703). @param {Here} u @param {string} n */
function mergedRoute(u, n) {
  if (keptAfter(u, u.t)) return movedAlready(u) ?? end(u, currentHere(u));
  othersSaid(u, n);
  return merged(u, `PR #${n} of an earlier run`, u.t);
}

/** @param {Here} u @param {string} what @param {{ worktree: string, branch: string } | null} at */
function merged(u, what, at) {
  u.s.did.push(`${what}: merged, so the machine step is what is left of it`);
  return end(u, machineStep(u, at));
}

/** An earlier run's pull request said and left, as `stop` judges it; null where it is this run's to go on with. @param {Here} u @param {{ number: number | null, url: string }} pr @param {import('./update-allow.mjs').Stop | null} stop @returns {number | null} */
function leftAlone(u, { number, url }, stop) {
  if (!stop) return null;
  const name = `PR #${number ?? `of ${u.t.branch}`}`;
  u.s.did.push(`${name} of an earlier run: ${stop.why}; the trial is kept`);
  if (stop.closed) {
    const drop = dropCommands(u.base, u.t.worktree, u.t.branch, u.run);
    u.s.left.push(`to go on with it, reopen it (${url}), then this update again`, ...drop.map((c) => `or drop the update: ${c}`));
    outcome(u, 'waiting', `${name}: ${stop.why}`, drop.join(' && '));
  } else if (stop.code === 1) {
    outcome(u, 'failed', `${name}: ${stop.why}`);
    u.s.left.push(`then this update again: ${u.out.command}`);
  } else {
    const command = u.kept ? mergeCommand(u, String(number)) : null;
    u.s.left.push(`look at ${name} (${url}), then merge it yourself${command ? `: ${command}` : ''}`, `after it merges: ${u.again}`);
    outcome(u, 'waiting', `${name}: ${stop.why}`, command);
  }
  return end(u, stop.code);
}

/** The update's own open pull request, on from where it stands. @param {Here} u @param {NonNullable<ReturnType<typeof earlierRun>>['pr']} pr @returns {Promise<number>} */
async function takeUp(u, pr) {
  const n = String(pr.number);
  if (!refuseIfRuns(u, `PR #${n} stays open`)) return end(u, 3);
  const unrun = runtimeRefused(u, startAgain(u));
  if (unrun != null) return end(u, unrun);
  const unpushed = leftAlone(u, pr, pushOwn(u, pr.headRefOid));
  if (unpushed != null) return unpushed;
  const { head, released } = /** @type {import('./update-trial.mjs').Kept} */ (u.kept);
  u.hasStep = stepIn(u);
  u.s.did.push(`PR #${n} of an earlier run: taken up, open at ${head.slice(0, 8)}, the last commit it made`);
  othersSaid(u, n);
  return landRoute(u, { n, url: pr.url }, released);
}

/** @param {Here} u @returns {Promise<number>} */
async function updateRoute(u) {
  const resumed = await resumeRoute(u);
  if (resumed != null) return resumed;
  if (u.move) return movedAlready(u) ?? (u.repo ? trialRoute(u) : end(u, noRepo(u)));
  if (u.stand.current) return end(u, tickReadsNoPin(u) && onMainNewer(pinnedMain(u), u.stand) ? activatedByHand(u) : currentHere(u));
  if (u.atRoot) return u.o.check ? ownCheck(u) : (keepNewerNames(u), end(u, machine(u, null)));
  if (!u.repo) return end(u, noRepo(u));
  return trialRoute(u);
}

/** @param {Here} u */
function currentHere(u) {
  u.s.did.push('nothing to update');
  u.s.left.push(...unfinished(u));
  if (!u.o.check) settle(u);
  standing(u);
  return 0;
}

/** @param {Here} u */
function noRepo(u) {
  outcome(u, 'failed', NO_REPO, null);
  u.s.did.push(`refused: ${NO_REPO}; nothing was changed`);
  u.s.left.push(`point origin at the product's GitHub repository (git -C ${quote(u.root)} remote set-url origin <its URL>), then: ${startAgain(u)}`);
  return 2;
}

/** A product's update: what runs, the runtime, then the trial. @param {Here} u @returns {Promise<number>} */
async function trialRoute(u) {
  begins(u, 'trial');
  const answered = pinnedFirst(u);
  if (answered != null) return end(u, answered);
  if (!refuseIfRuns(u, 'nothing was changed')) return end(u, 3);
  u.s.did.push('nothing runs here');
  const unrun = await startRefused(u, startAgain(u));
  if (unrun != null) return end(u, unrun);
  const t = trialRun(u);
  if (!t.ok) return end(u, trialFailed(u));
  return trialPassed(u);
}

/** The trial of the target, its lines shown. @param {Here} u */
function trialRun(u) {
  const { stand } = u;
  u.since = sinceOf(u);
  u.recorded = keepNewerNames(u);
  u.t = trial({ repo: u.root, tag: `v${stand.to}`, source: stand.source, from: u.o.from, since: u.since, deployment: u.deployment, move: trialMove(u), run: u.run, env: u.ticks });
  for (const line of u.t.lines) u.log(line);
  u.local = u.t.migrated.localDir;
  return u.t;
}

/** The names and the range the trial recorded let go. @param {Here} u */
function unrecord(u) {
  if (u.recorded) clearPendingNames(u.home, u.deployment);
  if (u.pending) keepUpdate(u.ledger(), u.open);
}

/** The trial discarded, and what it recorded let go. @param {Here} u */
function drop(u) {
  logDiscard(u, u.t);
  unrecord(u);
}

/** A move's outcome names why its lay stopped, the one step that judges the commit it starts from. @param {Here} u @param {any} t */
function layStopped(u, t) {
  if (u.move && t.step === 'refresh') outcome(u, 'failed', `${u.out.why}: ${firstOf(t.lines.at(-1))}`);
}

/** @param {Here} u */
function trialFailed(u) {
  const { t, s } = u;
  if (t.step === 'worktree' || (t.refreshed && !t.refused && retained(u))) unrecord(u);
  else drop(u);
  s.did.push(`the trial: FAILED at ${STEPS[/** @type {import('./update-trial.mjs').Step} */ (t.step)]}; the old version is in place`);
  s.left.push(`do what the lines above name, then: ${startAgain(u)}`);
  if (t.step === 'worktree') s.left.push(`if an earlier update's PR is open: merge it, then ${u.again}`);
  trialSaid(u, t);
  layStopped(u, t);
  if (t.step === 'worktree') takenSaid(u, t.lines);
  return t.refused ? 2 : 1;
}

/** The folder an earlier trial holds, with the commands that remove it, its branch on origin too where a person closed its pull request: an open one may be a colleague's. @param {Here} u @param {string[]} lines */
function takenSaid(u, lines) {
  const [why, ...commands] = lines[0].split('\n').map((l) => l.trim());
  const { primary, branch } = trialPlace({ repo: u.root, version: wordOf(u), deployment: u.deployment });
  if (commands.length && prOf(u, branch)?.state === 'CLOSED' && onOrigin(primary, branch, u.run)) {
    commands.push(dropRemote(primary, branch));
    u.s.left.push(`its pull request is closed, so its branch goes from origin too: ${commands.at(-1)}`);
  }
  outcome(u, 'failed', why, commands.join(' && ') || undefined);
}

/** @param {Here} u */
const stepIn = (u) => fs.existsSync(path.join(u.t.worktree, SYSTEM_DIR, RELEASE_STEP));

/** @param {Here} u @returns {Promise<number>} */
async function trialPassed(u) {
  if (onMainAlready(u)) return end(u, 0);
  u.s.left.push(...(u.t.refreshed?.left ?? []));
  u.settingsBack = sourceBack(u.t.worktree, u.stand, u.t.migrated.files, u.log);
  u.hasStep = stepIn(u);
  if (u.o.check) return end(u, checked(u));
  keptRange(u);
  return changeRoute(u);
}

/** @param {string | null} onMain @param {any} stand */
const onMainNewer = (onMain, stand) => isRelease(onMain) && (stand.down ? onMain === stand.to : compareVersions(stand.to, onMain) <= 0);

/** origin/main already carries the target: the trial discarded, and main to pull. @param {Here} u */
function onMainAlready(u) {
  if (u.move) return false;
  const onMain = releaseAt(showIn(u, u.t.worktree), 'HEAD');
  if (!onMainNewer(onMain, u.stand)) return false;
  pullMain(u, onMain);
  return true;
}

/** The release origin/main pins; null where it has no pin, or it is not read. @param {Here} u */
const pinnedMain = (u) => {
  const onMain = mainCopy(u);
  return showIn(u, u.base)('origin/main', PIN_FILE) === null ? null : onMain;
};

/** What a pinned origin/main answers before any trial: the run's exit, or null where the trial goes on. @param {Here} u @returns {number | null} */
function pinnedFirst(u) {
  if (u.move) return null;
  const onMain = pinnedMain(u);
  if (onMain === null) return null;
  if (u.stand.down && compareVersions(u.stand.to, PIN_SINCE) < 0) return belowPins(u);
  if (!onMainNewer(onMain, u.stand)) return null;
  if (tickReadsNoPin(u)) return activatedByHand(u);
  pullMain(u, onMain);
  return 0;
}

/** A rollback to a release that knows no pin. @param {Here} u */
function belowPins(u) {
  const why = `v${u.stand.to} is older than v${PIN_SINCE}, the first release that reads ${PIN_FILE}, and this product is pinned`;
  const unpin = moveCommand('copy', idOf(u.deployment));
  outcome(u, 'failed', why, unpin);
  u.s.did.push(`refused: ${why}; nothing was changed`);
  u.s.left.push(`take the product back to a committed copy first: ${unpin}`, `then this rollback again: node ${SYSTEM_DIR}/train/update.mjs --to v${u.stand.to}`);
  return 2;
}

/** Whether this machine's own tick can never take a pinned main: its dispatcher runs a release from before PIN_SINCE. @param {Here} u */
function tickReadsNoPin(u) {
  if (u.o.check || u.atRoot || notDeployedHere(u)) return false;
  try {
    const wt = config(u.env).worktree;
    const runs = ownVersion(path.join(wt, systemFolderOf(wt), 'VERSION'));
    return runs !== null && compareVersions(runs, PIN_SINCE) < 0;
  } catch {
    return false;
  }
}

/** The machine step of a pinned main, by this release's code. @param {Here} u */
function activatedByHand(u) {
  u.s.did.push(`origin/main is pinned already, and the dispatcher here runs a release from before v${PIN_SINCE}, whose tick reads no pin: the machine step is what is left`);
  const code = machineStep(u, null);
  if (versionOf(u.base) !== u.stand.to) behindMain(u, u.s.left, code);
  return code;
}

/** @param {Here} u @param {string | null} onMain */
function pullMain(u, onMain) {
  const { stand, s } = u;
  const line = `already on ${onMain} on origin/main: pull main`;
  u.log(line);
  if (u.t) drop(u);
  s.did.push(`the trial: ${line}; ${u.t ? 'discarded' : 'none was made'}, nothing was changed`, 'nothing to update');
  const pull = `pull main here: this checkout's ${stand.copy.pinned ? 'pin' : 'copy'} reads ${u.from}`;
  s.left.push(...(stand.down ? [`this machine's rollback first, from this checkout as it is, whose ${u.from} updater carries the rollback's steps: ${u.again}`, `then ${pull}`] : [pull, ...unfinished(u)]));
  standing(u);
}

/** @param {Here} u */
const releaseArgs = (u) => ['--from', u.stand.from, '--to', u.stand.to, '--source', u.stand.source, ...(stepSaysMove(u) ? ['--move', String(u.move)] : [])];

/** Where the installed copy stands in the trial while its release step runs there: a tool reads the product that holds it. */
const INSTALLED_DIR = '.rational-trains-installed';

/** The release step that writes the version and the notes: the new copy's, or the installed one's where the new copy reads no fourth digit (#2556). @param {Here} u @param {string[]} [more] */
function notesStep(u, more = []) {
  const args = [...releaseArgs(u), ...more];
  if (!u.stand.down || !readsThreeParts(u.stand.to)) return releaseStep(u, args);
  const held = path.join(u.t.worktree, INSTALLED_DIR);
  try {
    fs.cpSync(path.join(u.root, SYSTEM_DIR), held, { recursive: true, filter: (f) => path.basename(f) !== 'node_modules' });
    return releaseStep(u, args, INSTALLED_DIR);
  } catch (error) {
    return { out: null, why: `the installed copy was not read: ${firstOf(error)}` };
  } finally {
    fs.rmSync(held, { recursive: true, force: true });
  }
}

/** @param {{ out: any, why: string | null } | null} would */
const wouldLine = (would) => (!would ? `the release: none, the new copy has no ${RELEASE_STEP}; its PR would be left open for your own process` : would.why ? `the release: it would stop (${would.why})` : would.out.version ? `the release: v${would.out.version} (${would.out.files.join(', ')}), through your queue` : would.out.copyUpdate === 'none' ? `the release: none, ${COPY_ONLY}; through your queue` : "the release: none, the product has no version file; its PR would be merged as it is");

/** @param {Here} u */
const toLine = (u) => `to ${u.stand.down ? 'roll back' : 'update'}: node ${SYSTEM_DIR}/train/update.mjs --to v${u.stand.to}${u.o.source ? ` --source ${u.o.source}` : ''}`;

/** --check: the release step's dry run, then the trial discarded. @param {Here} u */
function checked(u) {
  const would = u.hasStep ? notesStep(u, ['--dry-run']) : null;
  drop(u);
  u.s.did.push('the trial: passed, then discarded (--check): nothing was changed');
  u.s.did.push(wouldLine(would));
  u.s.left.push(u.move ? `to move it: ${u.again}` : toLine(u));
  trialSaid(u, { ok: true });
  return wouldStop(u, would?.why);
}

/** The exit of a dry run whose release step would stop, `why` said; 0 where it would not. @param {Here} u @param {string | null | undefined} why */
function wouldStop(u, why) {
  if (!why) return 0;
  outcome(u, 'failed', `the release step would stop: ${why}`);
  return 1;
}

/** The update's range kept in the ledger until the machine step passes; a move owes no migration. @param {Here} u */
function keptRange(u) {
  u.s.did.push(`the trial: passed in ${u.t.worktree}`);
  if (u.move || notDeployedHere(u)) return;
  if (!u.stand.down) u.recorded = recordNames(u, u.t.worktree, u.stand.to);
  u.pending = { from: u.since, to: u.stand.to };
  keepUpdate(u.ledger(), u.pending);
  u.s.did.push(`the update's range, ${u.since} → ${u.stand.to}: kept in ${u.ledger()} until the machine step passes`);
}

/** The change stopped: its trial kept for a repair with nobody at the terminal, or as it stands where it holds one, else undone, its remote branch with it once pushed. @param {Here} u @param {string} why @param {import('./update-kept.mjs').Made} [made] */
function failed(u, why, made = {}) {
  u.log(why);
  if (retained(u, made)) unrecord(u);
  else if (!u.kept?.mended) {
    if (made.pushed) remoteGone(u, u.t.branch);
    drop(u);
  }
  u.s.did.push(`the change: FAILED (${why}); the old version is in place`);
  outcome(u, 'failed', why);
  return end(u, 1);
}

/** @param {any} out */
const releasedOf = (out) => (out.version || out.copyUpdate === 'none' ? out : null);

/** @param {any} out @param {Release | null} released */
const releaseLine = (out, released) => (out.version ? `the release: v${out.version}, ${out.files.join(', ')} written` : released ? `the release: none, ${COPY_ONLY}` : 'the release: none, the product has no version file');

/** The release step's version and notes, none without the step. @param {Here} u @returns {{ released: Release | null, staged: string[], why: string | null }} */
function releaseMade(u) {
  if (!u.hasStep) return { released: null, staged: [], why: null };
  const r = notesStep(u);
  if (!r.out) return { released: null, staged: [], why: `the release step failed: ${r.why}` };
  movedNotes(u, r.out.files ?? []);
  const released = releasedOf(r.out);
  u.s.did.push(releaseLine(r.out, released));
  u.s.did.push(...(r.out.templates ?? []).map((/** @type {string} */ l) => `the issue templates: ${l}`));
  return { released, staged: r.out.files ?? [], why: null };
}

/** The trial committed and pushed; why not, or null. @param {Here} u @param {string[]} staged */
function pushTrial(u, staged) {
  const uncommitted = commitOwn(u, staged);
  if (uncommitted) return uncommitted;
  const bad = gitSteps(u, u.t.worktree, [['push', '-q', '-u', 'origin', u.t.branch]]);
  return bad ? `git push failed: ${firstOf(bad.r.stderr || bad.r.stdout)}` : null;
}

/** The trial's lines and the release's way, at the end of the PR's body. @param {{ lines: string[] }} t @param {Release | null} released */
const trialTail = (t, released) => ['', '### The trial', '', '```text', ...t.lines.slice(0, TRIAL_LINES).map((l) => l.slice(0, 300)), ...(t.lines.length > TRIAL_LINES ? [`… and ${t.lines.length - TRIAL_LINES} more`] : []), '```', '', released ? releasedLine(released) : PRODUCTS_OWN, ''].join('\n');

/** The update's PR on the product's repository: its number, or why there is none. @param {Here} u @param {string} title @param {Release | null} released @returns {{ n?: string, url: string, why: string }} */
function openPr(u, title, released) {
  const tail = trialTail(u.t, released);
  try {
    const { number, url } = valueOf(ownHost(u).openPr({ base: 'main', branch: u.t.branch, title, body: `${u.move ? movedMarkdown(u) : changesMarkdown(u.stand, MARKDOWN_CAP - tail.length, contextOf(u.root, u.o.source, u.env))}${tail}` }));
    return { n: String(number), url, why: '' };
  } catch (error) {
    const { newPr, noLink } = ownWords(u);
    const printed = noLink(error);
    return { url: '', why: `${newPr} ${printed === null ? `failed: ${reasonOf(error)}` : `printed no PR link: ${printed}`}` };
  }
}

/** @param {Here} u @param {string} n */
function pinSaid(u, n) {
  const { stand } = u;
  u.s.did.push(`the plugin's pin: v${stand.to} in ${CLAUDE_SETTINGS}, in PR #${n} with the copy`);
  if (servesTeammates(u)) return;
  const byHand = `node ${SYSTEM_DIR}/lib/plugin-refresh.mjs --refresh, then a restart of their session`;
  if (stand.down) teammatesDown(u, u.t.worktree, u.settingsBack);
  // #1045 C16: RT_PRIMARY_FOLLOWS_MAIN is this machine's alone, so the teammates' way stays; with the hook here it is no step of this person's (#1032).
  else if (hookFollows(u)) u.s.did.push(`the plugin: each person's session hook follows the pin v${stand.to} by itself, at the session start that moves their checkout to origin/main; a teammate whose hook does not move it, or who pulls main by hand: ${byHand}`);
  else u.refresh = `each teammate, once they pull main: ${byHand} (RT_PRIMARY_FOLLOWS_MAIN is not yes here, so no session hook follows the pin v${stand.to})`;
}

/** What the pull request asks of people beside the machine step, said by the run that opens it and by one that takes it up. @param {Here} u @param {string} n */
function othersSaid(u, n) {
  u.s.did.push(...pinUnwritten(u, u.t.worktree));
  u.s.left.push(...outsideScopes(u, u.t.worktree));
  u.s.teammates.push(...othersOf(u.move));
  if (u.kept?.pin) pinSaid(u, n);
}

/** The change: the release step, the commit and its PR, then its landing. @param {Here} u @returns {Promise<number>} */
async function changeRoute(u) {
  begins(u, 'pull-request');
  const made = u.kept?.made ? { released: u.kept.released, staged: [], why: null } : releaseMade(u);
  if (made.why) return failed(u, made.why);
  const { released, staged } = made;
  const pin = pinWritten(u, u.t) || Boolean(u.kept?.pin);
  const unpushed = pushTrial(u, staged);
  if (unpushed) return failed(u, unpushed, { made: true, released, staged, pin });
  const pr = openPr(u, titleOf(u), released);
  if (!pr.n) return failed(u, pr.why, { made: true, released, pin, pushed: true });
  u.out.pr = Number(pr.n);
  keepHead(u, { pr: pr.n, url: pr.url, checked: false, released, local: u.local, pin, back: u.settingsBack, before: u.t.before ?? null, made: undefined, mended: undefined });
  u.s.did.push(`the change: ${u.t.branch} pushed, PR #${pr.n} opened: ${pr.url}`);
  othersSaid(u, pr.n);
  return landRoute(u, { n: pr.n, url: pr.url }, released);
}

/** The merge by hand, as this update makes it. @param {Here} u @param {string} n */
const mergeCommand = (u, n) => (u.kept?.released ? queueCommand(u, n) : ownWords(u).mergePr(n, String(u.repo)));

/** The PR left open, and what is left to merge it. @param {Here} u @param {{ n: string, url: string }} pr @param {string} why @param {{ code?: number, because?: string }} [o] code: 1 failed, 0 waits */
function keep(u, { n, url }, why, { code = 0, because = why } = {}) {
  outcome(u, code ? 'failed' : 'waiting', `PR #${n}: ${because}`, mergeCommand(u, n));
  u.s.did.push(`PR #${n}: ${why}`);
  u.s.left.push(`merge PR #${n}: ${url}`, `after it merges: ${u.again}`, ...unmoved(u));
  u.log(`after it merges: ${u.again}`);
  return end(u, code);
}

/** @param {Here} u @param {{ n: string, url: string }} pr */
function mergeNow(u, pr) {
  const merged = ownHost(u).merge(Number(pr.n), String(u.kept?.head));
  const refused = merged.ok ? null : reasonOf(/** @type {import('../lib/code-host/port.mjs').Refusal} */ (merged).cause);
  const state = stateOf(u, pr.n);
  if (state !== 'MERGED') return keep(u, pr, `not merged (${refused ?? state})`, { code: 1 });
  u.s.did.push(`PR #${pr.n}: merged`);
  return end(u, machineStep(u, { worktree: u.t.worktree, branch: u.t.branch }));
}

/** The PR left to the product's own process, released through its queue, or merged on the person's yes. @param {Here} u @param {{ n: string, url: string }} pr @param {Release | null} released @returns {Promise<number>} */
async function landRoute(u, pr, released) {
  if (u.hasStep && released) return releaseThroughQueue(u, pr.n, pr.url, released);
  begins(u, 'merge');
  if (!u.hasStep) return keep(u, pr, `left open: the new copy has no ${RELEASE_STEP}, so your own process merges it`);
  if (!(await mayMerge(u, `Merge PR #${pr.n} now? [y/N] `))) return keep(u, pr, 'left open, not merged', { because: u.withheld });
  return mergeNow(u, pr);
}

/** The checkout asked for; a refused one still ends --json with its line. @param {{ root?: string, json?: boolean }} a */
function rootSaid({ root, json }) {
  try {
    return rootAsked(root);
  } catch (error) {
    if (json) console.log(outcomeLine({ ...newOutcome(), why: firstOf(error) }));
    throw error;
  }
}

if (isMain(import.meta.url)) {
  /** @type {{ check?: boolean, to?: string, move?: string, source?: string, yes?: boolean, unattended?: boolean, machine?: boolean, json?: boolean, root?: string } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { check: { type: 'boolean' }, to: { type: 'string' }, move: { type: 'string' }, source: { type: 'string' }, yes: { type: 'boolean' }, unattended: { type: 'boolean' }, machine: { type: 'boolean' }, json: { type: 'boolean' }, root: { type: 'string' } } }));
  } catch {
    a = null;
  }
  if (!a || (a.to !== undefined && !TAG.test(a.to)) || (a.source !== undefined && !SOURCE.test(a.source)) || (a.check && a.machine) || (a.yes && a.unattended) || (a.move !== undefined && (!isMove(a.move) || a.to !== undefined))) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    process.exitCode = await update({ ...a, move: isMove(a.move) ? a.move : undefined, root: rootSaid(a) });
  } catch (error) {
    console.error(`update: ${firstOf(error)}`);
    process.exitCode = error instanceof Refused ? 2 : 1;
  }
}
