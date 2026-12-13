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
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { COPY_FILE, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { compareVersions, Refused, SOURCE, TAG } from '../ci/copy-refresh.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { clearPendingNames, deploymentOf, readJson, stateDir, whatRuns, writePendingNames } from '../lib/files.mjs';
import { loadConfig } from '../lib/config.mjs';
import { ENV_FILE, isNewer, ownVersion, parseRemote, primaryCheckout } from '../lib/settings.mjs';
import { followsMain } from '../lib/session-hook.mjs';
import { FACTORY_REPO, productRoot } from '../lib/system-root.mjs';
import { inRange, outsideLine, reinstallLine, supportedRange } from '../lib/version.mjs';
import { keepMigrated, keepUpdate, ledgerFile, moveSources, readLedger, sourceMoves } from '../lib/update-migrations.mjs';
import { ghText } from '../quality/gh.mjs';
import { activate as activateRelease, checkHealth, readActivation } from './activate.mjs';
import { quote, runner } from './command-result.mjs';
import { COPY_VERSION, copyOf } from './copy-offer.mjs';
import { dispatcherStep, namesLine } from './dispatch-cron.mjs';
import { isHealthHold, PAUSED } from './dispatch-pause.mjs';
import { config } from './dispatch.mjs';
import { VERDICTS } from './update-health.mjs';
import { copyVerifyCommand } from './copy-update.mjs';
import { CALL_LIMIT_MS } from './release-queue.mjs';
import { display, NO_LINE, parse } from './versions.mjs';
import { changesMarkdown, MARKDOWN_CAP, standLines, whereItStands } from './update-changes.mjs';
import { catalog, CLAUDE_SETTINGS, enables, readClaudeSettings } from './setup/plugin-settings.mjs';
import { allowOutFirst } from './update-allow.mjs';
import { installMachine, REFRESH_UNKILLED } from './update-migrate.mjs';
import { discard, discardCommands, LOCAL_SETTINGS, MIGRATE, releaseRuntime, runCommand, STEPS, trial, trialOf, trialPlace } from './update-trial.mjs';

const USAGE = 'node rational-trains/train/update.mjs [--check] [--to v<version>] [--source <owner/repo>] [--yes] [--machine]';
export const MACHINE_AGAIN = `node ${SYSTEM_DIR}/train/update.mjs --machine`;
export const PRODUCTS_OWN = "A version bump or changelog line the product's own process asks for is the product's to add.";
const RELEASE_STEP = 'train/update-release.mjs';
const QUEUE = 'train/release-queue.mjs';
export const NO_REPO = "the checkout's origin names no GitHub repository, so the update's PR would have no repository of its own";
const JOB_SYNC = 'cloud-reviewer/job-sync.mjs';
const TELEMETRY = 'quality/telemetry.mjs';
const RECEIVER_DEPLOY = 'quality/telemetry/deploy.sh';
const RECEIVER = 'quality/telemetry/receiver.mjs';
const RECEIVER_SERVICE = 'rt-telemetry';
const DEPLOY_LIMIT_MS = 30 * 60_000;
const RELATIVE_IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]|^\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/gm;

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
/** The first release whose loader takes a pending name (#560). */
export const BRIDGE = '0.7.17';
/** #950 G6: the first copy that admits a plugin ahead on its own minor line. */
const PLUGIN_WINDOW = '0.7.26';
/** #953: the first release whose controller keeps a tag's rollback hold through its own ticks. */
const HOLD = '0.7.26';
/** @param {string} v */
const lineOf = (v) => v.split('.').slice(0, 2).join('.');
const TRIAL_LINES = 80;
const REASON_CAP = 300;

/**
 * @typedef {import('./update-trial.mjs').Run} Run
 * @typedef {{ from: string, to: string, down?: boolean, breaking: string[], did: string[], left: string[], teammates: string[] }} Summary teammates: their own machines' steps, never this one's (#2073)
 * @typedef {{ worktree: string, branch: string }} Trial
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

/** Undefined where the last line is no JSON. @param {string[]} lines @returns {any} */
const lastJson = (lines) => {
  try {
    return JSON.parse(lines.at(-1) ?? '');
  } catch {
    return undefined;
  }
};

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

/** @param {string} dir */
const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** @param {string} dir @returns {string | undefined} */
const versionOf = (dir) => {
  const c = copyOf(dir);
  return c?.state === 'copy' ? c.version : undefined;
};

const COPY_ONLY = 'a copy update, not a release of the app (RT_COPY_UPDATE_RELEASE=none): no version and no notes';

/** @param {Release} r */
const releasedLine = (r) => (r.version ? `Released as v${r.version} through the product's own queue (\`${SYSTEM_DIR}/${QUEUE}\`): its version, both notes, its cloud run and its checks.` : `Merged through the product's own queue (\`${SYSTEM_DIR}/${QUEUE}\`) as ${COPY_ONLY}: its cloud run, its checks, and the copy verified at the merge.`);

/** @param {unknown} error */
const firstOf = (error) => String(/** @type {Error} */ (error)?.message ?? error).trim().split('\n')[0];

/** gh's own stderr: the message's first line is the command, a PR body's first line in it. @param {unknown} error */
const reasonOf = (error) => {
  const said = scrub(String(/** @type {{ stderr?: unknown }} */ (error)?.stderr ?? '')).split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  return said ? said.slice(0, REASON_CAP) : scrub(firstOf(error));
};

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

/** @param {Summary} s */
const summaryLines = (s) => [
  `== Rational Trains update: ${s.from} → ${s.to}${s.down ? ' (rollback)' : ''}`,
  'What needs your action (breaking, oldest first):',
  ...(s.breaking.length ? s.breaking : ['none']).map((l) => `  ${l}`),
  'What it did:',
  ...s.did.map((l) => `  ${l}`),
  ...(s.teammates.length ? ['What your teammates do:', ...s.teammates.map((l) => `  ${l}`)] : []),
  'What is left for you:',
  ...(s.left.length ? s.left : ['nothing']).map((l) => `  ${l}`),
];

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
  const { root, gh = (args) => ghText(args), run = runCommand, env = process.env, log = console.log, ask = askTerminal, tests = cloudTests, queue = releaseQueue, activate = activateRelease, sync = jobSync, receiver = receiverDeploy } = o;
  const { home, ticks, claudeHome } = homesOf(o.home, env);
  const deployment = o.deployment === undefined ? deploymentOf(env) : o.deployment;
  const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => run('git', ['-C', dir, ...args]);
  const base = primaryCheckout(root) ?? root;
  const common = (/** @type {string} */ dir) => git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.trim();
  const repo = productRepo(git, root);
  const own = (/** @type {string[]} */ args) => {
    if (!repo) throw new Error(NO_REPO);
    return gh([...args, '-R', repo]);
  };
  /** @type {import('../lib/runtime.mjs').Verdict | null} */
  let runtime = null;
  // Asked again at each use: the machine step's state move leaves a link at the old name, which a rename would replace.
  const ledger = () => ledgerFile(home, deployment);
  const open = readLedger(ledger()).update ?? null;
  /** @type {import('../lib/update-migrations.mjs').Range | null} the update the machine step migrates: #561 */
  let pending = o.machine ? open : null;
  let stand;
  try {
    stand = whereItStands({ root, gh, to: pending?.to ?? (o.to ? TAG.exec(o.to)?.[1] : undefined), back: !pending || compareVersions(pending.to, pending.from) < 0, source: o.source, home, deployment, env });
  } catch (error) {
    log(`update: ${firstOf(error)}`);
    return error instanceof Refused ? 2 : 1;
  }
  for (const line of standLines(stand)) log(line);
  const atRoot = stand.copy.state === 'own';
  // #1045 C19: the root keeps no ledger range, so its rollback's retry names the target; a forward one pinned would roll back once a tick passed it.
  const again = `cd ${quote(base)} && ${atRoot ? `node train/update.mjs --machine${stand.down ? ` --to v${stand.to}` : ''}` : MACHINE_AGAIN}${o.source ? ` --source ${o.source}` : ''}`;
  const from = stand.copy.state === 'before-releases' ? "a copy from before the system's releases" : stand.from;
  const unmoved = () => (bridged() ? [] : [`until the dispatcher's worktree is on ${stand.to} (${again} moves it, or its next tick does), add none of ${stand.to}'s new keys to ${ENV_FILE} by hand: its older loader refuses a name it does not know, and then every tick of a named deployment refuses (#533)`]);
  /** @type {Summary} */
  const s = { from, to: stand.to, down: stand.down, breaking: stand.changes.breaking.map((c) => `${c.version} ${c.line}`), did: [], left: [], teammates: [] };
  let refresh = '';
  /** @type {string | null} the dispatcher's worktree once the machine step ran: #1041 */
  let stepped = null;
  const end = (/** @type {number} */ code) => {
    if (refresh) s.teammates.push(refresh);
    if (stepped) releaseNames(stepped);
    for (const line of summaryLines(s)) log(line);
    return code;
  };
  s.did.push(`where it stands: ${stand.current ? `already on ${stand.to}` : stand.down ? `a rollback to ${stand.to}, the release before ${stand.from}` : `${stand.changes.releases.length} release(s) behind`}`);
  const unfinished = () => (open ? [`the machine step of an earlier update, ${open.from} → ${open.to}, is left: ${again}`] : []);
  const unheld = atRoot && stand.down ? holdRefused() : beyond();
  if (unheld != null) return end(unheld);
  const stateOf = (/** @type {string} */ pr) => {
    try {
      return own(['pr', 'view', pr, '--json', 'state', '--jq', '.state']).trim();
    } catch (error) {
      return `not read (${reasonOf(error)})`;
    }
  };

  if (o.machine && atRoot) return (keepNewerNames(), end(machine(null)));
  if (o.machine) {
    const place = trialPlace({ repo: root, version: stand.to, deployment });
    const worktree = trialOf(place, run);
    if (!worktree) return end(machineStep(null));
    const branch = git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
    const state = stateOf(branch);
    if (state !== 'MERGED') {
      s.did.push(`the machine: refused, the PR of ${branch} is ${state}, not merged`);
      s.left.push(`merge it, then: ${again}`, ...discardCommands(place.primary, worktree, branch).map((c) => `or drop the update: ${c}`));
      return end(2);
    }
    return end(machineStep({ worktree, branch }));
  }
  if (stand.current) {
    s.did.push('nothing to update');
    s.left.push(...unfinished());
    if (!o.check) settle();
    return end(0);
  }
  if (atRoot) return o.check ? ownCheck() : (keepNewerNames(), end(machine(null)));
  if (!repo) {
    s.did.push(`refused: ${NO_REPO}; nothing was changed`);
    s.left.push(`point origin at the product's GitHub repository (git -C ${quote(root)} remote set-url origin <its URL>), then: node ${SYSTEM_DIR}/train/update.mjs`);
    return end(2);
  }
  const ownRepo = repo;
  const pinned = `GH_REPO=${quote(ownRepo)}`;
  if (!refuseIfRuns('nothing was changed')) return end(3);
  s.did.push('nothing runs here');
  const unrun = await startRefused(`node ${SYSTEM_DIR}/train/update.mjs`);
  if (unrun != null) return end(unrun);

  const since = open && compareVersions(open.from, stand.from) < 0 ? open.from : stand.from;
  let recorded = keepNewerNames();
  const t = trial({ repo: root, tag: `v${stand.to}`, source: stand.source, from: o.from, since, deployment, run, env: ticks });
  for (const line of t.lines) log(line);
  const local = t.migrated.localDir;
  const drop = () => {
    for (const line of discard({ repo: base, worktree: t.worktree, branch: t.branch, run }).lines) log(line);
    if (recorded) clearPendingNames(home, deployment);
    if (pending) keepUpdate(ledger(), open);
  };
  if (!t.ok) {
    if (t.step !== 'worktree') drop();
    else if (recorded) clearPendingNames(home, deployment);
    s.did.push(`the trial: FAILED at ${STEPS[/** @type {import('./update-trial.mjs').Step} */ (t.step)]}; the old version is in place`);
    s.left.push(`do what the lines above name, then: node ${SYSTEM_DIR}/train/update.mjs`);
    if (t.step === 'worktree') s.left.push(`if an earlier update's PR is open: merge it, then ${again}`);
    return end(t.refused ? 2 : 1);
  }
  const onMain = git(t.worktree, ['show', `HEAD:${COPY_VERSION}`]).stdout.trim();
  if (/^\d+\.\d+\.\d+$/.test(onMain) && (stand.down ? onMain === stand.to : compareVersions(stand.to, onMain) <= 0)) {
    const line = `already on ${onMain} on origin/main: pull main`;
    log(line);
    drop();
    s.did.push(`the trial: ${line}; discarded, nothing was changed`, 'nothing to update');
    const pull = `pull main here: this checkout's copy reads ${from}`;
    s.left.push(...(stand.down ? [`this machine's rollback first, from this checkout as it is, whose ${from} updater carries the rollback's steps: ${again}`, `then ${pull}`] : [pull, ...unfinished()]));
    return end(0);
  }
  const settingsBack = sourceBack(t.worktree, stand, t.migrated.files, log);
  const hasStep = fs.existsSync(path.join(t.worktree, SYSTEM_DIR, RELEASE_STEP));
  const releaseArgs = ['--from', stand.from, '--to', stand.to, '--source', stand.source];
  /** @param {string[]} args @returns {{ out: any, why: string | null }} */
  const step = (args) => {
    const r = run(process.execPath, [path.join(t.worktree, SYSTEM_DIR, RELEASE_STEP), ...args], { cwd: t.worktree, env: { HOME: home, RT_PRODUCT_ROOT: t.worktree, GH_REPO: ownRepo, ...(local ? { [LOCAL_SETTINGS]: local } : {}) } });
    if (r.status !== 0) return { out: null, why: firstOf(r.stderr || r.stdout || `exit ${r.status}`) };
    try {
      return { out: JSON.parse(r.stdout.trim().split('\n').at(-1) ?? ''), why: null };
    } catch {
      return { out: null, why: `no JSON line: ${firstOf(r.stdout)}` };
    }
  };
  if (o.check) {
    const would = hasStep ? step([...releaseArgs, '--dry-run']) : null;
    drop();
    s.did.push('the trial: passed, then discarded (--check): nothing was changed');
    s.did.push(!would ? `the release: none, the new copy has no ${RELEASE_STEP}; its PR would be left open for your own process` : would.why ? `the release: it would stop (${would.why})` : would.out.version ? `the release: v${would.out.version} (${would.out.files.join(', ')}), through your queue` : would.out.copyUpdate === 'none' ? `the release: none, ${COPY_ONLY}; through your queue` : "the release: none, the product has no version file; its PR would be merged as it is");
    s.left.push(`to ${stand.down ? 'roll back' : 'update'}: node ${SYSTEM_DIR}/train/update.mjs --to v${stand.to}${o.source ? ` --source ${o.source}` : ''}`);
    return end(would?.why ? 1 : 0);
  }
  s.did.push(`the trial: passed in ${t.worktree}`);
  if (!notDeployedHere()) {
    if (!stand.down) recorded = recordNames(t.worktree, stand.to);
    pending = { from: since, to: stand.to };
    keepUpdate(ledger(), pending);
    s.did.push(`the update's range, ${since} → ${stand.to}: kept in ${ledger()} until the machine step passes`);
  }

  const title = `Rational Trains ${from} → ${stand.to}${stand.down ? ' (rollback)' : ''}`;
  const failed = (/** @type {string} */ why, pushed = false) => {
    log(why);
    if (pushed) log(git(base, ['push', '-q', 'origin', '--delete', t.branch]).status === 0 ? `deleted the remote branch ${t.branch}` : `the remote branch ${t.branch} stays: git -C ${quote(base)} push origin --delete ${quote(t.branch)}`);
    drop();
    s.did.push(`the change: FAILED (${why}); the old version is in place`);
    return end(1);
  };
  /** @type {Release | null} */
  let released = null;
  /** @type {string[]} */
  let staged = [];
  if (hasStep) {
    const r = step(releaseArgs);
    if (!r.out) return failed(`the release step failed: ${r.why}`);
    released = r.out.version || r.out.copyUpdate === 'none' ? r.out : null;
    staged = r.out.files ?? [];
    s.did.push(r.out.version ? `the release: v${r.out.version}, ${r.out.files.join(', ')} written` : released ? `the release: none, ${COPY_ONLY}` : 'the release: none, the product has no version file');
    s.did.push(...(r.out.templates ?? []).map((/** @type {string} */ l) => `the issue templates: ${l}`));
  }
  for (const args of [['add', SYSTEM_DIR, COPY_FILE, ...staged, ...t.migrated.files, ...t.skills], ['commit', '-q', '-m', title], ['push', '-q', '-u', 'origin', t.branch]]) {
    const r = git(t.worktree, args);
    if (r.status !== 0) return failed(`git ${args[0]} failed: ${firstOf(r.stderr || r.stdout)}`);
  }
  const shown = t.lines.slice(0, TRIAL_LINES).map((l) => l.slice(0, 300));
  const tail = ['', '### The trial', '', '```text', ...shown, ...(t.lines.length > TRIAL_LINES ? [`… and ${t.lines.length - TRIAL_LINES} more`] : []), '```', '', released ? releasedLine(released) : PRODUCTS_OWN, ''].join('\n');
  let url;
  try {
    url = own(['pr', 'create', '--base', 'main', '--head', t.branch, '--title', title, '--body', `${changesMarkdown(stand, MARKDOWN_CAP - tail.length)}${tail}`]).trim().split('\n').at(-1) ?? '';
  } catch (error) {
    return failed(`gh pr create failed: ${reasonOf(error)}`, true);
  }
  const n = /\/pull\/(\d+)/.exec(url)?.[1];
  if (!n) return failed(`gh pr create printed no PR link: ${url.slice(0, 160)}`, true);
  s.did.push(`the change: ${t.branch} pushed, PR #${n} opened: ${url}`);
  if (pinMoved(t)) {
    s.did.push(`the plugin's pin: v${stand.to} in ${CLAUDE_SETTINGS}, in PR #${n} with the copy`);
    const byHand = `node ${SYSTEM_DIR}/lib/plugin-refresh.mjs --refresh, then a restart of their session`;
    if (stand.down) teammatesDown(t.worktree, settingsBack);
    // #1045 C16: RT_PRIMARY_FOLLOWS_MAIN is this machine's alone, so the teammates' way stays; with the hook here it is no step of this person's (#1032).
    else if (hookFollows()) s.did.push(`the plugin: each person's session hook follows the pin v${stand.to} by itself, at the session start that moves their checkout to origin/main; a teammate whose hook does not move it, or who pulls main by hand: ${byHand}`);
    else refresh = `each teammate, once they pull main: ${byHand} (RT_PRIMARY_FOLLOWS_MAIN is not yes here, so no session hook follows the pin v${stand.to})`;
  }

  const keep = (/** @type {string} */ why, code = 0) => {
    s.did.push(`PR #${n}: ${why}`);
    s.left.push(`merge PR #${n}: ${url}`, `after it merges: ${again}`, ...unmoved());
    log(`after it merges: ${again}`);
    return end(code);
  };
  if (!hasStep) return keep(`left open: the new copy has no ${RELEASE_STEP}, so your own process merges it`);
  if (released) return releaseThroughQueue(n, url, released);
  if (!(o.yes || (await ask(`Merge PR #${n} now? [y/N] `)))) return keep('left open, not merged');
  let refused = null;
  try {
    own(['pr', 'merge', n, '--merge']);
  } catch (error) {
    refused = reasonOf(error);
  }
  const state = stateOf(n);
  if (state !== 'MERGED') return keep(`not merged (${refused ?? state})`, 1);
  s.did.push(`PR #${n}: merged`);
  return end(machineStep({ worktree: t.worktree, branch: t.branch }));

  /** The queue merges, never this: its exit and the PR's state decide. @param {string} n @param {string} url @param {Release} r @returns {Promise<number>} */
  async function releaseThroughQueue(n, url, r) {
    const held = (/** @type {string} */ why, code = 1, first = /** @type {string[]} */ ([])) => {
      s.did.push(`PR #${n}: ${why}; the trial is kept`);
      s.left.push(...first, `cd ${quote(t.worktree)} && ${pinned}${local ? ` ${LOCAL_SETTINGS}=${quote(local)}` : ''} node ${SYSTEM_DIR}/${QUEUE} --pr ${n}`, `after it merges: ${again}`, ...unmoved());
      return end(code);
    };
    if (r.baselines) {
      const tested = await tests({ worktree: t.worktree, pr: n, repo: ownRepo, local });
      if (tested.status !== 0) return held(`the cloud tests at its head failed (exit ${tested.status})`, 1, [`fix what the run names on ${t.branch}, in ${t.worktree}`]);
      const head = git(t.worktree, ['rev-parse', 'HEAD']).stdout.trim();
      const low = step(['--lower', '--commit', head]);
      if (!low.out) return held(`the static baselines were not lowered (${low.why})`);
      for (const line of low.out.lines) log(line);
      if (low.out.files.length) {
        for (const args of [['add', '--', ...low.out.files], ['commit', '-q', '-m', `Lower the static baselines to the cloud run of ${head.slice(0, 8)}`], ['push', '-q', 'origin', t.branch]]) {
          const g = git(t.worktree, args);
          if (g.status !== 0) return held(`git ${args[0]} of the lowered baselines failed: ${firstOf(g.stderr || g.stdout)}`);
        }
      }
      s.did.push(`the static baselines: ${low.out.files.length ? `${low.out.files.length} file(s) lowered and pushed` : 'nothing to lower'}`);
    }
    if (!(o.yes || (await ask(`Release PR #${n} through the queue now? [y/N] `)))) return held('left open, not released', 0);
    const q = await queue({ worktree: t.worktree, pr: n, repo: ownRepo, local });
    const state = stateOf(n);
    if (state === 'MERGED') {
      s.did.push(`PR #${n}: released through the queue${q.status === 0 ? '' : `, then the queue exited ${q.status}`}`);
      if (q.status !== 0) s.left.push(r.version ? `${pinned} node ${SYSTEM_DIR}/quality/prod-verify.mjs --version ${releasedAs(n, r)} --pr ${n}` : `${pinned} ${copyVerifyCommand({ version: stand.to, sha: mergedAt(n), pr: n, prefix: `${SYSTEM_DIR}/` })}`, 'do not run the queue again: the PR is merged');
      const code = machineStep({ worktree: t.worktree, branch: t.branch });
      return end(q.status === 0 ? code : code || 1);
    }
    if (state === 'OPEN') return held(`the queue stopped (exit ${q.status}), not merged`, 1, [`fix what the queue's "release stopped at" line names on ${t.branch}, in ${t.worktree}: run as it stands, the queue stops the same way`]);
    s.did.push(`PR #${n}: the queue exited ${q.status}, and the PR reads ${state}; the trial is kept`);
    s.left.push(`look at PR #${n} before anything else (${url}): do not run the queue again until it reads open and unmerged`, `once it is merged: ${again}`);
    return end(1);
  }

  /** #2156: the runtime, then, before a rollback's trial, the factory's allow rules out under none. @param {string} rerun @returns {Promise<number | null>} */
  async function startRefused(rerun) {
    const refused = runtimeRefused(rerun);
    if (refused != null || !stand.down || !repo) return refused;
    const r = await allowOutFirst({ root, base, deployment, from: stand.from, to: stand.to, check: Boolean(o.check), yes: Boolean(o.yes), repo, pinned: `GH_REPO=${quote(repo)}`, git, own, state: stateOf, ask, queue, run, log });
    s.did.push(...r.did);
    s.left.push(...r.left);
    return r.code;
  }

  /**
   * #1982: a copy's jump past the target's range, or the machine's, still migrating from an earlier update's start, refused with
   * exit 2; the factory's own goes release by release, a rollback by #953's rule, and the machine step moves to what is merged.
   * @returns {number | null}
   */
  function beyond() {
    const range = stand.down || stand.current || atRoot || o.machine ? null : supportedRange(stand.to, stand.releases);
    const lags = range && open && compareVersions(open.from, stand.from) < 0 && !inRange(open.from, range);
    const refused = !range ? null : !inRange(stand.from, range) ? { why: outsideLine(from, stand.to, range), left: [reinstallLine({ to: stand.to, root: base, source: stand.source })] } : lags ? { why: `the machine still migrates from ${open.from}, and ${outsideLine(open.from, stand.to, range)}`, left: [...unfinished(), `then this update again: node ${SYSTEM_DIR}/train/update.mjs`] } : null;
    if (!refused) return null;
    s.did.push(`refused: ${refused.why}; nothing was changed`);
    s.left.push(...refused.left);
    return 2;
  }

  /** #949: the trial of the release tag, its lines shown, then discarded; the queue that tagged it has merged it, so no PR follows. */
  function ownCheck() {
    if (!refuseIfRuns('nothing was changed')) return end(3);
    s.did.push('nothing runs here');
    const unrun = runtimeRefused('node train/update.mjs --check');
    if (unrun != null) return end(unrun);
    const named = keepNewerNames();
    const t = trial({ repo: root, tag: `v${stand.to}`, since: stand.from, deployment, run, env: ticks });
    for (const line of t.lines) log(line);
    if (named) clearPendingNames(home, deployment);
    if (t.step !== 'worktree') for (const line of discard({ repo: base, worktree: t.worktree, branch: t.branch, run }).lines) log(line);
    s.did.push(t.ok ? 'the trial: passed, then discarded (--check): nothing was changed' : `the trial: FAILED at ${STEPS[/** @type {import('./update-trial.mjs').Step} */ (t.step)]}; nothing was changed`);
    s.left.push(t.ok ? `to ${stand.down ? 'roll back' : 'update'}: node train/update.mjs --to v${stand.to}` : 'do what the lines above name, then: node train/update.mjs --check');
    return end(t.ok ? 0 : t.refused ? 2 : 1);
  }

  /** @param {string} n */
  function mergedAt(n) {
    try {
      const sha = own(['pr', 'view', n, '--json', 'mergeCommit', '--jq', '.mergeCommit.oid']).trim();
      if (/^[0-9a-f]{40}$/.test(sha)) return sha;
    } catch {
      // Unreadable: the command reads it when it runs.
    }
    return `"$(gh pr view ${n} -R ${ownRepo} --json mergeCommit --jq .mergeCommit.oid)"`;
  }

  /** The queue renumbers when main moved and retitles the PR with it; the merged main's version file carries it too. @param {string} n @param {Release} r */
  function releasedAs(n, r) {
    let v;
    try {
      v = /^v(\d+(?:\.\d+){2,3}) /.exec(own(['pr', 'view', n, '--json', 'title', '--jq', '.title']).trim())?.[1];
    } catch {
      v = undefined;
    }
    if (!v && r.versionFile && git(t.worktree, ['fetch', '-q', 'origin', 'main']).status === 0) v = git(t.worktree, ['show', `origin/main:${r.versionFile}`]).stdout.trim();
    return v && parse(v) ? display(v, r.line === 'none' ? NO_LINE : r.line) : `<the version in PR #${n}'s title>`;
  }

  /** The target's own registry answers, so this deployment's loader takes its names before it runs it. @param {string} trialTree @param {string} version */
  function recordNames(trialTree, version) {
    const r = run(process.execPath, [path.join(trialTree, systemFolderOf(trialTree), 'lib/settings.mjs'), '--names'], { cwd: trialTree, env: { RT_PRODUCT_ROOT: trialTree } });
    try {
      if (r.status !== 0) throw new Error(r.stderr || r.stdout || `exit ${r.status}`);
      const out = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '');
      if (!Array.isArray(out?.names) || !Array.isArray(out?.was)) throw new Error(`no names in ${r.stdout}`);
      const file = writePendingNames(home, deployment, { version, names: out.names, was: out.was });
      s.did.push(`the names ${version} reads: recorded in ${file}, so ${stand.down ? `${stand.to}'s loader takes a key ${version} added, as long as it runs` : 'the loader here takes a key it adds before it runs it'}`);
      return true;
    } catch (error) {
      s.did.push(`the names ${version} reads: not recorded (${firstOf(error)}), so ${stand.down ? `take out by hand any key only ${version} reads` : "add none of its new keys by hand before the dispatcher's worktree is on it"}`);
      return false;
    }
  }

  /** #953, #560: the installed release's names, which the older loader takes in the trial's check, the candidate's and every tick until a release that reads them is installed. */
  function keepNewerNames() {
    return stand.down && !notDeployedHere() && recordNames(root, stand.from);
  }

  /** #1041: the activated release's names, kept through this run's own reads after the activation, go once its worktree runs them. @param {string} wt */
  function releaseNames(wt) {
    const reached = ownVersion(path.join(wt, systemFolderOf(wt), 'VERSION'));
    if (reached && clearPendingNames(home, deployment, reached)) log(namesLine(reached));
  }

  /** Whether the dispatcher's copy takes a pending name: from the bridge on, a new key no longer stops its ticks. */
  function bridged() {
    try {
      const wt = config(env).worktree;
      const v = ownVersion(path.join(wt, systemFolderOf(wt), 'VERSION'));
      return v != null && !isNewer(BRIDGE, v);
    } catch {
      return false;
    }
  }

  /** @param {string} after @returns {boolean} true: nothing runs */
  function refuseIfRuns(after) {
    let reasons;
    try {
      reasons = whatRuns({ home, env, deployment });
    } catch (error) {
      reasons = [`what runs is not known: ${firstOf(error)}`];
    }
    if (!reasons.length) return true;
    for (const r of [...reasons, after]) log(r);
    s.did.push(`refused: ${reasons.length} thing(s) run here; ${after}`);
    return false;
  }

  /** #1045 C18: a tag whose own ticks keep no hold would move this machine forward again; only its owner's pause holds it. @returns {number | null} */
  function holdRefused() {
    if (compareVersions(stand.to, HOLD) >= 0 || notDeployedHere()) return null;
    const file = path.join(env.DISPATCH_STATE_DIR || stateDir(home, deployment), PAUSED);
    const resume = `cd ${quote(base)} && train/dispatch.sh --resume, once origin/main carries a release later than v${stand.from}`;
    if (fs.existsSync(file) && !isHealthHold(readJson(file))) return (s.left.push(`the dispatcher stays paused, the hold v${stand.to}'s controller lacks; its owner resumes it: ${resume}`), null);
    s.did.push(`refused: v${stand.to}'s controller keeps no rollback hold (from v${HOLD} on), so its next tick would move this machine forward again to origin/main; nothing was changed`);
    s.left.push(`to roll back and stay there, the owner pauses the dispatcher first: cd ${quote(base)} && train/dispatch.sh --pause "rolled back to v${stand.to}"`, `then: ${again}`, `then it stays paused until its owner resumes it: ${resume}`);
    return 2;
  }

  /** @param {string} rerun @returns {number | null} the exit code where this machine does not run the release */
  function runtimeRefused(rerun) {
    if (!runtime) {
      try {
        runtime = releaseRuntime({ tag: `v${stand.to}`, source: stand.source, from: o.from });
      } catch (error) {
        s.did.push(`the runtime: not checked (${firstOf(error)})`);
        s.left.push(`fix what it names, then: ${rerun}`);
        return 1;
      }
      s.did.push(runtime.line);
    }
    if (runtime.ok) return null;
    s.left.push(`${runtime.fix}, then: ${rerun}`);
    return 2;
  }

  /** What this checkout lacks to be a deployment on this machine; a sibling worktree of another repository is not its own: rt#394 @returns {string | null} */
  function notDeployedHere() {
    if (![root, primaryCheckout(root)].some((d) => d && fs.existsSync(path.join(d, ENV_FILE)))) return `no ${ENV_FILE}`;
    let wt;
    try {
      wt = config(env).worktree;
    } catch {
      // A deployment whose settings fail: the step's own config(env) below fails it, exit 1.
      return null;
    }
    if (!fs.existsSync(wt)) return `no dispatcher worktree at ${wt}`;
    const ours = common(root);
    return ours && common(wt) === ours ? null : `${wt} is not a worktree of this repository`;
  }

  /** Step 7: never before the PR merged, so its trial goes whatever the step returns. @param {Trial | null} at @returns {number} */
  function machineStep(at) {
    const code = machine(at);
    dropTrial(at, code);
    return code;
  }

  /**
   * #953: the machine step moves this machine's plugin down; no session hook moves one down, so a teammate's stays, which a
   * copy from the window on admits on its own minor line (#950 G6); one across a source move by hand, since the older refresh
   * leaves a marketplace another repository holds (#1969). @param {string} trialTree @param {boolean} moved
   */
  function teammatesDown(trialTree, moved) {
    const [was, to] = [stand.from, stand.to];
    if (compareVersions(to, PLUGIN_WINDOW) >= 0 && lineOf(was) === lineOf(to)) return void s.did.push(`the plugin: the machine step moves this machine's accounts down to v${to}; a teammate's v${was} stays, which v${to} admits inside its ${lineOf(to)} line`);
    const cat = catalog();
    const repo = readClaudeSettings(trialTree)?.extraKnownMarketplaces?.[cat.marketplace]?.source?.repo;
    const how = !moved && fs.existsSync(path.join(trialTree, SYSTEM_DIR, 'lib/plugin-refresh.mjs')) ? `node ${SYSTEM_DIR}/lib/plugin-refresh.mjs --refresh --rollback` : `claude plugin marketplace remove ${cat.marketplace}, claude plugin marketplace add ${repo}@v${to}, then claude plugin install ${cat.key} in each project that had it`;
    refresh = `each teammate, once they pull main: ${how}, then a restart of their session (no session hook moves a plugin down, and v${to} waits on v${was}'s)`;
  }

  /** #2156: the trial's settings moved, and they register the plugin, whose pin moved with them. @param {{ worktree: string, migrated: { files: string[] } }} at */
  function pinMoved(at) {
    try {
      return at.migrated.files.includes(CLAUDE_SETTINGS) && enables(readClaudeSettings(at.worktree), catalog());
    } catch {
      return false;
    }
  }

  /** #1032: the session hook moves the primary checkout to origin/main and its plugin to the pin by itself (#935, #950). */
  function hookFollows() {
    try {
      return followsMain(base, env);
    } catch {
      return false;
    }
  }

  /** @param {Trial | null} at @returns {number} */
  function machine(at) {
    const away = notDeployedHere();
    if (away) {
      const line = `the machine: skipped, this checkout is not a deployment here (${away})`;
      log(line);
      s.did.push(line);
      return 0;
    }
    if (!refuseIfRuns("the machine step waits: the merge stands, and the dispatcher's next tick moves its worktree itself")) {
      s.left.push(`once nothing runs: ${again}`, ...unmoved());
      return 3;
    }
    const unrun = runtimeRefused(again);
    if (unrun != null) return unrun;
    const broke = (/** @type {string} */ why) => {
      log(why);
      s.did.push(`the machine: FAILED (${why})`);
      s.left.push(`fix it, then: ${again}`);
      return 1;
    };
    let c, moved, ran;
    try {
      c = config(env);
      ran = versionOf(c.worktree);
      moved = dispatcherStep(c, runner, { version: COPY_VERSION, home, deployment, env, keepNames: true, activate: (a) => activate({ ...a, run, keepNames: true, ...(atRoot ? { tag: `v${stand.to}` } : {}) }) });
    } catch (error) {
      return broke(`the dispatcher's worktree: ${firstOf(error)}`);
    }
    // #1045 C23: an activation that reached no release leaves the names its retry and the older loader still read.
    if (!moved.activation || ['activated', 'current'].includes(moved.activation.state)) stepped = c.worktree;
    for (const line of moved.lines) log(line);
    const notes = moved.lines.slice(moved.activation ? moved.activation.lines.length : 1);
    s.left.push(...notes.filter((l) => l.includes('--install')));
    if (moved.activation) return activated(moved.activation, c.worktree, broke);
    s.did.push(moved.lines[0]);
    return fromCopy(c.worktree, at, ran, broke);
  }

  /**
   * A dispatcher's worktree from before the controller: moved, then migrated from a copy of the release.
   * @param {string} worktree @param {Trial | null} at @param {string | undefined} ran @param {(why: string) => number} broke @returns {number}
   */
  function fromCopy(worktree, at, ran, broke) {
    const fresh = versionOf(worktree) === stand.to;
    const copy = fresh ? worktree : (at?.worktree ?? (stand.current ? root : null));
    if (!copy) return broke(`the watchdog: no copy of ${stand.to} to install it from (the dispatcher's worktree is not on ${stand.to}, and this checkout's copy is on ${from}): pull main here, then ${again}`);
    // #581: from the last migrated version when no range is open, to the copy installed, never short of it.
    return migrateFrom(copy, { from: pending?.from ?? readLedger(ledger()).migrated ?? ran ?? stand.from, to: versionOf(copy) ?? stand.to }, broke, worktree);
  }

  /**
   * The copy's own machine step, then the ledger closed at its version and the dispatcher's worktree's health check (#948).
   * @param {string} copy @param {import('../lib/update-migrations.mjs').Range} range @param {(why: string) => number} broke @param {string} worktree
   */
  function migrateFrom(copy, range, broke, worktree) {
    const m = installFrom(path.join(copy, systemFolderOf(copy)), range);
    for (const line of m.lines) log(line);
    s.did.push(...m.did);
    s.left.push(...m.left);
    if (!m.ok) return broke(m.why ?? 'the machine step failed');
    keepMigrated(ledger(), range.to);
    deferred(worktree, healthOf(worktree));
    return 0;
  }

  /** @param {string} worktree */
  function healthOf(worktree) {
    const h = checkHealth({ wt: worktree, run, env: machineEnv(worktree) });
    if (h) {
      for (const line of h.lines) log(line);
      healthSaid(h);
    }
    return h;
  }

  /** @param {string} worktree */
  function machineEnv(worktree) {
    return { ...env, HOME: home, RT_DEPLOYMENT: deployment ?? '', DISPATCH_WORKTREE: worktree };
  }

  /** #951 G8: an installed copy already current, perhaps by a tick, gets its health check and what the tick leaves; never under --check. */
  function settle() {
    if (notDeployedHere()) return;
    let wt;
    try {
      wt = config(env).worktree;
      if (whatRuns({ home, env, deployment }).length) {
        s.left.push(`the shared Gemini job: not synced while something runs here; once nothing runs: ${atRoot ? 'node train/update.mjs' : `node ${SYSTEM_DIR}/train/update.mjs`}`);
        return;
      }
    } catch (error) {
      s.did.push(`the shared Gemini job: not synced (${firstOf(error)})`);
      return;
    }
    deferred(wt, healthOf(wt));
  }

  /** #951 D3: the resources a tick leaves for this person's command, from the installed copy, only after a passing health check. @param {string} worktree @param {import('./activate.mjs').Health | null} h */
  function deferred(worktree, h, down = stand.down) {
    if (down) return void s.did.push('the shared Gemini job: left as it is, a rollback keeps the newer job (expand, then contract)');
    if (h?.verdict !== VERDICTS.passed) {
      s.did.push(`the shared Gemini job: left as it is, ${h ? 'the health check did not pass' : 'the installed copy has no health check'}`);
      return;
    }
    const r = sync({ worktree, env: machineEnv(worktree) });
    for (const line of r?.lines ?? []) log(line);
    if (r?.ok) s.did.push(`the shared Gemini job: ${r.line}`);
    else if (r) s.left.push(`the shared Gemini job: ${r.line}; once fixed: node ${path.join(worktree, systemFolderOf(worktree), JOB_SYNC)}, or the next plain update.mjs`);
    // #956 D4: the factory's own update only, never a product's, a tick's or activate.mjs's.
    const d = atRoot ? receiver({ worktree, env: machineEnv(worktree), repo, version: stand.to }) : null;
    if (d?.ok) s.did.push(`the telemetry receiver: ${d.line}`);
    else if (d) s.left.push(`the telemetry receiver: ${d.line}; once fixed, the next plain node train/update.mjs deploys it`);
  }

  /** @param {import('./activate.mjs').Health} h */
  function healthSaid(h) {
    s.did.push(`the health check: ${h.line.replace(/^health: /, '')}`);
    if (h.verdict === 'health_failed' && h.paused === 'held') s.left.push(`the dispatcher is paused by its health check: fix what it names; a newer release whose check passes clears it, or ${SYSTEM_DIR}/train/dispatch.sh --resume`);
  }

  /**
   * The controller migrated, installed and recorded the release, or rolled it all back (#934): no ledger is written after it. A
   * release it finds current whose machine step never passed (moved there by a tick from before 0.7.24) is migrated here, from its own copy.
   * @param {import('./activate.mjs').Activation} r @param {string} worktree @param {(why: string) => number} broke @returns {number}
   */
  function activated(r, worktree, broke) {
    const line = r.lines.filter((l) => l.startsWith('activation: ')).at(-1) ?? `activation: ${r.state}`;
    s.did.push(`the machine: ${line.slice('activation: '.length)}`, ...r.did);
    s.left.push(...r.left);
    if (r.health) healthSaid(r.health);
    if (r.code === 3) {
      s.left.push(`once nothing runs: ${again}`, ...unmoved());
      return 3;
    }
    if (r.code !== 0) {
      s.left.push(`fix what the activation names, then: ${again}`);
      return 1;
    }
    const version = String(r.version);
    const down = rolledBack(r, version);
    if (down ? stand.down && version !== stand.to : compareVersions(version, stand.to) < 0) return broke(`the dispatcher's worktree is on origin/main's ${version}, not ${stand.to}: ${stand.to} is not on main yet`);
    const migrated = readLedger(ledger()).migrated;
    if (r.state !== 'current' || (migrated && compareVersions(migrated, version) >= 0)) {
      deferred(worktree, r.health ?? (r.state === 'current' ? healthOf(worktree) : null), down);
      return 0;
    }
    return migrateFrom(worktree, { from: pending?.from ?? migrated ?? version, to: version }, broke, worktree);
  }

  /**
   * #1045 L14: a revert merged by hand, run with no range and no --to: a release below the one the machine ran, or below this
   * checkout's, is the rollback the summary then reads. @param {import('./activate.mjs').Activation} r @param {string} version
   */
  function rolledBack(r, version) {
    if (stand.down) return true;
    const down = !pending && !o.to && [r.from?.version, stand.from].some((v) => v != null && compareVersions(v, version) > 0);
    if (down) Object.assign(s, { down, to: version });
    return down;
  }

  /** The copy's own migration and install as its child, or this updater's install where it has none (a downgrade). @param {string} source @param {import('../lib/update-migrations.mjs').Range} range @returns {import('./update-migrate.mjs').Installed} */
  function installFrom(source, range) {
    const tool = path.join(source, MIGRATE);
    if (!fs.existsSync(tool)) return installMachine({ source, home, deployment, env, run });
    // #950: it holds the plugin's refresh, which no outer kill may stop between its removal and its restore; each of its steps bounds itself.
    const p = run(process.execPath, [tool, '--machine', '--from', range.from, '--to', range.to], { env: { ...env, ...claudeHome, RT_DEPLOYMENT: deployment ?? '' }, ...REFRESH_UNKILLED });
    const lines = p.stdout.trim().split('\n');
    const out = lastJson(lines);
    if (out === undefined) return { ok: false, lines, did: [], left: [], why: `${tool} printed no JSON line (exit ${p.status}): ${firstOf(p.stderr || p.stdout)}` };
    return { ok: p.status === 0 && out?.ok === true, lines: lines.slice(0, -1), did: out?.did ?? [], left: out?.left ?? [], why: out?.why ?? `exit ${p.status}` };
  }

  /** Its lines go first in what is left: the rest runs from the primary checkout on main: #666 @param {Trial | null} at @param {number} code */
  function dropTrial(at, code) {
    /** @type {string[]} */
    const first = [];
    if (at) {
      const inside = real(root) === real(at.worktree);
      const gone = discard({ repo: base, worktree: at.worktree, branch: at.branch, run });
      const remote = git(base, ['push', '-q', 'origin', '--delete', at.branch]);
      const remoteOk = remote.status === 0 || /remote ref does not exist/.test(remote.stderr);
      for (const line of gone.lines) log(line);
      log(remoteOk ? `the remote branch ${at.branch} is gone` : `the remote branch ${at.branch} stays (${firstOf(remote.stderr)})`);
      s.did.push(`the trial: ${gone.ok && remoteOk ? 'removed, with its branch here and on origin' : 'not all removed'}`);
      if (!gone.ok) first.push(...gone.lines.filter((l) => l.startsWith('not removed')));
      if (!remoteOk) first.push(`git -C ${quote(base)} push origin --delete ${quote(at.branch)}`);
      if (inside) first.push(`this run's folder was the trial, now removed: cd ${quote(base)}`);
    }
    if ((at || pending) && versionOf(base) !== stand.to) behindMain(first, code);
    s.left.unshift(...first);
  }

  /** #1032: the hook moves only a checkout on main, and only to the commit this machine's activation record names (#935). @param {string[]} first @param {number} code */
  function behindMain(first, code) {
    const recorded = readActivation(home, deployment)?.sha;
    const pull = `git -C ${quote(base)} checkout main && git -C ${quote(base)} pull --ff-only origin main`;
    // #1045 L13: the older copy's updater lacks the rollback's steps.
    if (stand.down && code !== 0) first.push(`do not pull main yet: retry this machine's rollback from this checkout as it is, whose ${from} updater carries the rollback's steps; once it has passed: ${pull}`);
    else if (code === 0 && typeof recorded === 'string' && recorded === git(base, ['rev-parse', '-q', '--verify', 'origin/main^{commit}']).stdout.trim() &&git(base, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim() === 'main' && hookFollows()) s.did.push(`your checkout: the session hook moves it to origin/main at the next session start (RT_PRIMARY_FOLLOWS_MAIN=yes); until then its check reads ${versionOf(base) ?? 'the old copy'}`);
    else first.push(`pull main into your checkout, whose copy is not ${stand.to} yet (its check reads the old copy until then): ${pull}`);
  }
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
