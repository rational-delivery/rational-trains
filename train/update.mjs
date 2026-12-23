#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/update.mjs [--check] [--to v<version>] [--source <owner/repo>] [--yes] [--machine]
// From the product's checkout: the copy to a release through its own PR, then this machine's dispatcher, watchdog and state.
// From the system's own checkout (#949): no PR and no queue, its release tag activated in this machine's dispatcher worktree.
// A --to of the release before the installed one rolls it back the same way, the settings its migrations rewrote put back (#953).
// 0 done or nothing to do, 1 a step failed (the old version in place), 2 usage or refused, 3 something runs.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';

import { SYNC_LIMIT_MS } from '../cloud-reviewer/job-sync.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { COPY_FILE, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { compareVersions, Refused, SOURCE, TAG } from '../ci/copy-refresh.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { clearPendingNames, deploymentOf, stateDir } from '../lib/files.mjs';
import { loadConfig } from '../lib/config.mjs';
import { obsoleteOf, skipLine } from '../lib/deployment-obsolete.mjs';
import { isRelease } from '../lib/release.mjs';
import { isNewer, parseRemote, primaryCheckout } from '../lib/settings.mjs';
import { FACTORY_REPO, productRoot } from '../lib/system-root.mjs';
import { keepUpdate, ledgerFile, moveSources, readLedger, readsThreeParts, sourceMoves } from '../lib/update-migrations.mjs';
import { ghText } from '../quality/gh.mjs';
import { activate as activateRelease } from './activate.mjs';
import { quote } from './command-result.mjs';
import { COPY_VERSION } from './copy-offer.mjs';
import { CALL_LIMIT_MS } from './release-queue.mjs';
import { breakingOf, changesMarkdown, contextOf, MARKDOWN_CAP, shortOf, standLines, whereItStands } from './update-changes.mjs';
import { CLAUDE_SETTINGS } from './setup/plugin-settings.mjs';
import { discardCommands, LOCAL_SETTINGS, runCommand, STEPS, trial, trialOf, trialPlace } from './update-trial.mjs';
import { beyond, end, firstOf, gitSteps, holdRefused, hookFollows, JOB_SYNC, keepNewerNames, lastJson, logDiscard, machine, machineStep, NO_REPO, notDeployedHere, outsideScopes, ownCheck, ownGh, pinUnwritten, pinWritten, QUEUE, reasonOf, recordNames, refuseIfRuns, RELEASE_STEP, releaseStep, releaseThroughQueue, settle, startRefused, stateOf, teammatesDown, unfinished, unmoved } from './update-run.mjs';

export { BRIDGE, NO_REPO } from './update-run.mjs';

const USAGE = 'node rational-trains/train/update.mjs [--check] [--to v<version>] [--source <owner/repo>] [--yes] [--machine]';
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
 * @typedef {import('./update-release.mjs').Release} Release
 * @typedef {(o: { worktree: string, pr: string, repo: string, local?: string | null }) => { status: number | null } | Promise<{ status: number | null }>} Child its output shown, never through `run`'s 300 s
 * @typedef {(o: { worktree: string, env: NodeJS.ProcessEnv }) => { ok: boolean, line: string, lines: string[] } | null} Sync null: the installed copy has no such tool
 * @typedef {(o: { worktree: string, env: NodeJS.ProcessEnv, repo: string | null, version: string }) => { ok: boolean, line: string } | null} Receiver null: not the factory's receiver to deploy
 */

/** gh takes GH_REPO ahead of the checkout's origin: rt#500 @param {string} worktree @param {string} repo @param {string | null} [local] */
const childEnv = (worktree, repo, local) => ({ ...process.env, RT_PRODUCT_ROOT: worktree, GH_REPO: repo, ...(local ? { [LOCAL_SETTINGS]: local } : {}) });

/** @param {Parameters<Child>[0]} o @param {typeof spawnSync} [spawn] */
export const cloudTests = ({ worktree, repo, local }, spawn = spawnSync) => spawn(path.join(worktree, SYSTEM_DIR, 'ci/cloud-test.sh'), ['update'], { cwd: worktree, stdio: 'inherit', timeout: CALL_LIMIT_MS.inherit, killSignal: 'SIGKILL', env: childEnv(worktree, repo, local) });

/** @param {Parameters<Child>[0]} o @param {typeof spawnSync} [spawn] */
export const releaseQueue = ({ worktree, pr, repo, local }, spawn = spawnSync) => spawn(process.execPath, [path.join(worktree, SYSTEM_DIR, QUEUE), '--pr', pr], { cwd: worktree, stdio: 'inherit', env: childEnv(worktree, repo, local) });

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

/** @param {(dir: string, args: string[]) => { status: number | null, stdout: string }} git @param {string} root @returns {string | null} owner/name */
function productRepo(git, root) {
  for (const args of [['remote', 'get-url', 'origin'], ['config', '--get', 'remote.origin.url']]) {
    const r = git(root, args);
    const remote = r.status === 0 ? parseRemote(r.stdout) : null;
    if (remote) return `${remote.owner}/${remote.name}`;
  }
  return null;
}

/** @param {string} question @returns {Promise<boolean>} */
async function askTerminal(question) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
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
 * @param {{ root: string, check?: boolean, to?: string, source?: string, yes?: boolean, machine?: boolean, gh?: (args: string[]) => string,
 *   run?: Run, env?: NodeJS.ProcessEnv, home?: string, deployment?: string | null, from?: string, ask?: (q: string) => Promise<boolean>,
 *   log?: (line: string) => void, tests?: Child, queue?: Child, activate?: typeof activateRelease, sync?: Sync, receiver?: Receiver }} o `from` fetches the release from a local repository, as copy-refresh.mjs --from does
 * @returns {Promise<number>}
 */
export async function update(o) {
  const env = o.env ?? process.env;
  const backup = stateDir(homesOf(o.home, env).home, o.deployment === undefined ? deploymentOf(env) : o.deployment);
  const mark = obsoleteOf(backup);
  if (!mark) return updateHere(o);
  (o.log ?? console.log)(skipLine('update', backup, mark));
  return 0;
}

/** @param {Parameters<typeof update>[0]} o @returns {Promise<number>} */
async function updateHere(o) {
  const u = hereOf(o);
  const unread = standOf(u);
  if (unread != null) return unread;
  begin(u);
  return routeOf(u);
}

/** The run's context, its defaults filled in. @param {Parameters<typeof update>[0]} o @returns {Here} */
function hereOf(o) {
  const { root, gh = (args) => ghText(args), run = runCommand, env = process.env, log = console.log, ask = askTerminal, tests = cloudTests, queue = releaseQueue, activate = activateRelease, sync = jobSync, receiver = receiverDeploy } = o;
  const { home, ticks, claudeHome } = homesOf(o.home, env);
  const deployment = o.deployment === undefined ? deploymentOf(env) : o.deployment;
  // The pre-push hook's guard refuses a root that does not hold the pushing worktree: #2546
  const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => run('git', ['-C', dir, ...args], { env: { RT_PRODUCT_ROOT: dir } });
  const base = primaryCheckout(root) ?? root;
  const repo = productRepo(git, root);
  // Asked again at each use: the machine step's state move leaves a link at the old name, which a rename would replace.
  const ledger = () => ledgerFile(home, deployment);
  const open = readLedger(ledger()).update ?? null;
  // The update the machine step migrates: #561
  const pending = o.machine ? open : null;
  return { o, root, gh, run, env, log, ask, tests, queue, activate, sync, receiver, home, ticks, claudeHome, deployment, git, base, repo, ledger, open, pending, runtime: null, stand: null, atRoot: false, again: '', from: '', s: null, refresh: '', stepped: null, t: null, local: null, since: '', recorded: false, pinned: '', hasStep: false, settingsBack: false };
}

/** @param {Here} u */
const targetOf = (u) => u.pending?.to ?? (u.o.to ? TAG.exec(u.o.to)?.[1] : undefined);

/** Where the copy stands, read into u; the exit where it cannot be read. @param {Here} u @returns {number | null} */
function standOf(u) {
  try {
    u.stand = whereItStands({ root: u.root, gh: u.gh, to: targetOf(u), back: !u.pending || compareVersions(u.pending.to, u.pending.from) < 0, source: u.o.source, home: u.home, deployment: u.deployment, env: u.env });
    return null;
  } catch (error) {
    u.log(`update: ${firstOf(error)}`);
    return error instanceof Refused ? 2 : 1;
  }
}

/** #1045 C19: the root keeps no ledger range, so its rollback's retry names the target; a forward one pinned would roll back once a tick passed it. @param {Here} u */
const againOf = (u) => `cd ${quote(u.base)} && ${u.atRoot ? `node train/update.mjs --machine${u.stand.down ? ` --to v${u.stand.to}` : ''}` : MACHINE_AGAIN}${u.o.source ? ` --source ${u.o.source}` : ''}`;

/** @param {any} stand */
const standWords = (stand) => (stand.current ? `already on ${stand.to}` : stand.down ? `a rollback to ${stand.to}, the release before ${stand.from}` : `${stand.changes.releases.length} release(s) behind`);

/** The stand said, and the summary begun. @param {Here} u */
function begin(u) {
  const { stand } = u;
  const ctx = contextOf(u.root, u.o.source, u.env);
  for (const line of standLines(stand, { ctx })) u.log(line);
  u.atRoot = stand.copy.state === 'own';
  u.again = againOf(u);
  u.from = stand.copy.state === 'before-releases' ? "a copy from before the system's releases" : stand.from;
  const { actions, changed } = breakingOf(stand, ctx);
  u.s = { from: u.from, to: stand.to, down: stand.down, actions, changed: changed.map((c) => `${c.version} ${shortOf(c.line)}`), did: [], left: [], teammates: [] };
  u.s.did.push(`where it stands: ${standWords(stand)}`);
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
  const place = trialPlace({ repo: u.root, version: u.stand.to, deployment: u.deployment });
  const worktree = trialOf(place, u.run);
  if (!worktree) return machineStep(u, null);
  const branch = u.git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const state = stateOf(u, branch);
  if (state !== 'MERGED') return unmerged(u, { place, worktree, branch, state });
  return machineStep(u, { worktree, branch });
}

/** @param {Here} u @param {{ place: { primary: string }, worktree: string, branch: string, state: string }} o */
function unmerged(u, { place, worktree, branch, state }) {
  u.s.did.push(`the machine: refused, the PR of ${branch} is ${state}, not merged`);
  u.s.left.push(`merge it, then: ${u.again}`, ...discardCommands(place.primary, worktree, branch).map((c) => `or drop the update: ${c}`));
  return 2;
}

/** @param {Here} u @returns {Promise<number>} */
async function updateRoute(u) {
  if (u.stand.current) return end(u, currentHere(u));
  if (u.atRoot) return u.o.check ? ownCheck(u) : (keepNewerNames(u), end(u, machine(u, null)));
  if (!u.repo) return end(u, noRepo(u));
  return trialRoute(u);
}

/** @param {Here} u */
function currentHere(u) {
  u.s.did.push('nothing to update');
  u.s.left.push(...unfinished(u));
  if (!u.o.check) settle(u);
  return 0;
}

/** @param {Here} u */
function noRepo(u) {
  u.s.did.push(`refused: ${NO_REPO}; nothing was changed`);
  u.s.left.push(`point origin at the product's GitHub repository (git -C ${quote(u.root)} remote set-url origin <its URL>), then: node ${SYSTEM_DIR}/train/update.mjs`);
  return 2;
}

/** A product's update: what runs, the runtime, then the trial. @param {Here} u @returns {Promise<number>} */
async function trialRoute(u) {
  u.pinned = `GH_REPO=${quote(String(u.repo))}`;
  if (!refuseIfRuns(u, 'nothing was changed')) return end(u, 3);
  u.s.did.push('nothing runs here');
  const unrun = await startRefused(u, `node ${SYSTEM_DIR}/train/update.mjs`);
  if (unrun != null) return end(u, unrun);
  const t = trialRun(u);
  if (!t.ok) return end(u, trialFailed(u));
  return trialPassed(u);
}

/** The trial of the target, its lines shown. @param {Here} u */
function trialRun(u) {
  const { open, stand } = u;
  u.since = open && compareVersions(open.from, stand.from) < 0 ? open.from : stand.from;
  u.recorded = keepNewerNames(u);
  u.t = trial({ repo: u.root, tag: `v${stand.to}`, source: stand.source, from: u.o.from, since: u.since, deployment: u.deployment, run: u.run, env: u.ticks });
  for (const line of u.t.lines) u.log(line);
  u.local = u.t.migrated.localDir;
  return u.t;
}

/** The trial discarded, the names and the range it recorded let go. @param {Here} u */
function drop(u) {
  logDiscard(u, u.t);
  if (u.recorded) clearPendingNames(u.home, u.deployment);
  if (u.pending) keepUpdate(u.ledger(), u.open);
}

/** @param {Here} u */
function trialFailed(u) {
  const { t, s } = u;
  if (t.step !== 'worktree') drop(u);
  else if (u.recorded) clearPendingNames(u.home, u.deployment);
  s.did.push(`the trial: FAILED at ${STEPS[/** @type {import('./update-trial.mjs').Step} */ (t.step)]}; the old version is in place`);
  s.left.push(`do what the lines above name, then: node ${SYSTEM_DIR}/train/update.mjs`);
  if (t.step === 'worktree') s.left.push(`if an earlier update's PR is open: merge it, then ${u.again}`);
  return t.refused ? 2 : 1;
}

/** @param {Here} u @returns {Promise<number>} */
async function trialPassed(u) {
  if (onMainAlready(u)) return end(u, 0);
  u.settingsBack = sourceBack(u.t.worktree, u.stand, u.t.migrated.files, u.log);
  u.hasStep = fs.existsSync(path.join(u.t.worktree, SYSTEM_DIR, RELEASE_STEP));
  if (u.o.check) return end(u, checked(u));
  keptRange(u);
  return changeRoute(u);
}

/** @param {string} onMain @param {any} stand */
const onMainNewer = (onMain, stand) => isRelease(onMain) && (stand.down ? onMain === stand.to : compareVersions(stand.to, onMain) <= 0);

/** origin/main already carries the target: the trial discarded, and main to pull. @param {Here} u */
function onMainAlready(u) {
  const { stand, s } = u;
  const onMain = u.git(u.t.worktree, ['show', `HEAD:${COPY_VERSION}`]).stdout.trim();
  if (!onMainNewer(onMain, stand)) return false;
  const line = `already on ${onMain} on origin/main: pull main`;
  u.log(line);
  drop(u);
  s.did.push(`the trial: ${line}; discarded, nothing was changed`, 'nothing to update');
  const pull = `pull main here: this checkout's copy reads ${u.from}`;
  s.left.push(...(stand.down ? [`this machine's rollback first, from this checkout as it is, whose ${u.from} updater carries the rollback's steps: ${u.again}`, `then ${pull}`] : [pull, ...unfinished(u)]));
  return true;
}

/** @param {Here} u */
const releaseArgs = (u) => ['--from', u.stand.from, '--to', u.stand.to, '--source', u.stand.source];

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
  u.s.left.push(toLine(u));
  return would?.why ? 1 : 0;
}

/** The update's range kept in the ledger until the machine step passes. @param {Here} u */
function keptRange(u) {
  u.s.did.push(`the trial: passed in ${u.t.worktree}`);
  if (notDeployedHere(u)) return;
  if (!u.stand.down) u.recorded = recordNames(u, u.t.worktree, u.stand.to);
  u.pending = { from: u.since, to: u.stand.to };
  keepUpdate(u.ledger(), u.pending);
  u.s.did.push(`the update's range, ${u.since} → ${u.stand.to}: kept in ${u.ledger()} until the machine step passes`);
}

/** The change undone: the trial discarded, its remote branch with it once pushed. @param {Here} u @param {string} why */
function failed(u, why, pushed = false) {
  u.log(why);
  if (pushed) u.log(u.git(u.base, ['push', '-q', 'origin', '--delete', u.t.branch]).status === 0 ? `deleted the remote branch ${u.t.branch}` : `the remote branch ${u.t.branch} stays: git -C ${quote(u.base)} push origin --delete ${quote(u.t.branch)}`);
  drop(u);
  u.s.did.push(`the change: FAILED (${why}); the old version is in place`);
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
  const released = releasedOf(r.out);
  u.s.did.push(releaseLine(r.out, released));
  u.s.did.push(...(r.out.templates ?? []).map((/** @type {string} */ l) => `the issue templates: ${l}`));
  return { released, staged: r.out.files ?? [], why: null };
}

/** The trial committed and pushed; why not, or null. @param {Here} u @param {string[]} staged @param {string} title */
function pushTrial(u, staged, title) {
  const { t } = u;
  const bad = gitSteps(u, t.worktree, [['add', SYSTEM_DIR, COPY_FILE, ...staged, ...t.migrated.files, ...t.skills], ['commit', '-q', '-m', title], ['push', '-q', '-u', 'origin', t.branch]]);
  return bad ? `git ${bad.args[0]} failed: ${firstOf(bad.r.stderr || bad.r.stdout)}` : null;
}

/** The trial's lines and the release's way, at the end of the PR's body. @param {{ lines: string[] }} t @param {Release | null} released */
const trialTail = (t, released) => ['', '### The trial', '', '```text', ...t.lines.slice(0, TRIAL_LINES).map((l) => l.slice(0, 300)), ...(t.lines.length > TRIAL_LINES ? [`… and ${t.lines.length - TRIAL_LINES} more`] : []), '```', '', released ? releasedLine(released) : PRODUCTS_OWN, ''].join('\n');

/** The update's PR on the product's repository: its number, or why there is none. @param {Here} u @param {string} title @param {Release | null} released @returns {{ n?: string, url: string, why: string }} */
function openPr(u, title, released) {
  const tail = trialTail(u.t, released);
  let url;
  try {
    url = ownGh(u, ['pr', 'create', '--base', 'main', '--head', u.t.branch, '--title', title, '--body', `${changesMarkdown(u.stand, MARKDOWN_CAP - tail.length, contextOf(u.root, u.o.source, u.env))}${tail}`]).trim().split('\n').at(-1) ?? '';
  } catch (error) {
    return { url: '', why: `gh pr create failed: ${reasonOf(error)}` };
  }
  return { n: /\/pull\/(\d+)/.exec(url)?.[1], url, why: `gh pr create printed no PR link: ${url.slice(0, 160)}` };
}

/** @param {Here} u @param {string} n */
function pinSaid(u, n) {
  const { stand } = u;
  u.s.did.push(`the plugin's pin: v${stand.to} in ${CLAUDE_SETTINGS}, in PR #${n} with the copy`);
  const byHand = `node ${SYSTEM_DIR}/lib/plugin-refresh.mjs --refresh, then a restart of their session`;
  if (stand.down) teammatesDown(u, u.t.worktree, u.settingsBack);
  // #1045 C16: RT_PRIMARY_FOLLOWS_MAIN is this machine's alone, so the teammates' way stays; with the hook here it is no step of this person's (#1032).
  else if (hookFollows(u)) u.s.did.push(`the plugin: each person's session hook follows the pin v${stand.to} by itself, at the session start that moves their checkout to origin/main; a teammate whose hook does not move it, or who pulls main by hand: ${byHand}`);
  else u.refresh = `each teammate, once they pull main: ${byHand} (RT_PRIMARY_FOLLOWS_MAIN is not yes here, so no session hook follows the pin v${stand.to})`;
}

/** @param {Here} u @param {{ n: string, url: string }} pr @param {boolean} pinWrote */
function prOpened(u, { n, url }, pinWrote) {
  u.s.did.push(`the change: ${u.t.branch} pushed, PR #${n} opened: ${url}`);
  u.s.did.push(...pinUnwritten(u, u.t.worktree));
  u.s.left.push(...outsideScopes(u, u.t.worktree));
  if (pinWrote) pinSaid(u, n);
}

/** The change: the release step, the commit and its PR, then its landing. @param {Here} u @returns {Promise<number>} */
async function changeRoute(u) {
  const title = `Rational Trains ${u.from} → ${u.stand.to}${u.stand.down ? ' (rollback)' : ''}`;
  const made = releaseMade(u);
  if (made.why) return failed(u, made.why);
  const pinWrote = pinWritten(u, u.t);
  const unpushed = pushTrial(u, made.staged, title);
  if (unpushed) return failed(u, unpushed);
  const pr = openPr(u, title, made.released);
  if (!pr.n) return failed(u, pr.why, true);
  prOpened(u, { n: pr.n, url: pr.url }, pinWrote);
  return landRoute(u, { n: pr.n, url: pr.url }, made.released);
}

/** The PR left open, and what is left to merge it. @param {Here} u @param {{ n: string, url: string }} pr @param {string} why */
function keep(u, { n, url }, why, code = 0) {
  u.s.did.push(`PR #${n}: ${why}`);
  u.s.left.push(`merge PR #${n}: ${url}`, `after it merges: ${u.again}`, ...unmoved(u));
  u.log(`after it merges: ${u.again}`);
  return end(u, code);
}

/** @param {Here} u @param {{ n: string, url: string }} pr */
function mergeNow(u, pr) {
  let refused = null;
  try {
    ownGh(u, ['pr', 'merge', pr.n, '--merge']);
  } catch (error) {
    refused = reasonOf(error);
  }
  const state = stateOf(u, pr.n);
  if (state !== 'MERGED') return keep(u, pr, `not merged (${refused ?? state})`, 1);
  u.s.did.push(`PR #${pr.n}: merged`);
  return end(u, machineStep(u, { worktree: u.t.worktree, branch: u.t.branch }));
}

/** The PR left to the product's own process, released through its queue, or merged on the person's yes. @param {Here} u @param {{ n: string, url: string }} pr @param {Release | null} released @returns {Promise<number>} */
async function landRoute(u, pr, released) {
  if (!u.hasStep) return keep(u, pr, `left open: the new copy has no ${RELEASE_STEP}, so your own process merges it`);
  if (released) return releaseThroughQueue(u, pr.n, pr.url, released);
  if (!(u.o.yes || (await u.ask(`Merge PR #${pr.n} now? [y/N] `)))) return keep(u, pr, 'left open, not merged');
  return mergeNow(u, pr);
}

if (isMain(import.meta.url)) {
  /** @type {{ check?: boolean, to?: string, source?: string, yes?: boolean, machine?: boolean } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { check: { type: 'boolean' }, to: { type: 'string' }, source: { type: 'string' }, yes: { type: 'boolean' }, machine: { type: 'boolean' } } }));
  } catch {
    a = null;
  }
  if (!a || (a.to !== undefined && !TAG.test(a.to)) || (a.source !== undefined && !SOURCE.test(a.source)) || (a.check && a.machine)) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    process.exitCode = await update({ root: productRoot(), ...a });
  } catch (error) {
    console.error(`update: ${firstOf(error)}`);
    process.exitCode = 1;
  }
}
