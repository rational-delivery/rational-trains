// @ts-check
// The scheduled runs (#2237): main's coverage build, the mutation run on its LCOV and the newest train branch's full run,
// each ci/cloud-test.sh's in a detached worktree, so the selected executor and its coordinator run it and this launcher
// records it with its own journal and inbox; a worker elsewhere gets the run's bundle alone (#2226, #2227). Where the
// executor is Cloud Build, Cloud Scheduler's own builds run them (coverage-daily.sh); anywhere else, this machine's crontab.
//   node rational-trains/lib/test-executor/schedule.mjs --where                     cloud | machine
//   node rational-trains/lib/test-executor/schedule.mjs --run night|coverage|train  exit 0 green, 75 not run, 1 red
//   node rational-trains/lib/test-executor/schedule.mjs --install [--run coverage|train] | --release [--run coverage|train] | --migrate [--dry-run]   (--migrate: 75, left for a later run)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { lcovFiles } from '../../ci/lcov.mjs';
import { firstLine, quote, runner } from '../command-result.mjs';
import { placesOf } from '../../train/dispatch-cron.mjs';
import { linesOf, readCrontab } from '../schedule.mjs';
import { takeOwnGit } from '../code-host/own-git.mjs';
import { loadConfig } from '../config.mjs';
import { readSwitch } from '../env-names.mjs';
import { obsoleteOf, skipLine } from '../deployment-obsolete.mjs';
import { readJson, stateDir } from '../files.mjs';
import { layWorktree } from '../lay-worktree.mjs';
import { lastingPath, nodeCommand } from '../platform.mjs';
import { noNightly } from '../product.mjs';
import { googleCloudOff, isMainModule, loadSettings, primaryCheckout } from '../settings.mjs';
import { productRoot, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../system-root.mjs';
import { NOT_RUN } from './port.mjs';
import { chosenExecutor } from './select.mjs';

/** @typedef {ReturnType<typeof loadSettings>} Settings */
/** @typedef {typeof runner} Run */
/** @typedef {(cmd: string, args: string[], o?: { cwd?: string, env?: NodeJS.ProcessEnv, input?: string, quiet?: boolean }) => { status: number, stdout: string }} Exec */
/** @typedef {{ settings: Settings, env: NodeJS.ProcessEnv, root: string, exec: Exec, say: (line: string) => void }} Night */

export const TAG = '# #2237 nightly runs';
const SCRIPT = 'lib/test-executor/schedule.mjs';
const JOBS = /** @type {const} */ (['coverageJob', 'trainJob']);
/** @typedef {'night' | 'coverage' | 'train'} Kind  night: both jobs' */
/** Each job's own night. */
const NIGHT = /** @type {const} */ ({ coverageJob: 'coverage', trainJob: 'train' });
const USAGE = `usage: node ${SCRIPT} --where | --run night|coverage|train | --install [--run coverage|train] | --release [--run coverage|train] | --migrate [--dry-run]`;

/** Cloud Build's own schedule where it is the executor and the project is there; this machine's for any other. @param {Settings} settings */
export const whereOf = (settings) => (!googleCloudOff(settings) && chosenExecutor(settings).choice === 'cloud-build' ? 'cloud' : 'machine');

const tagOf = (/** @type {string | null} */ deployment) => (deployment ? `${TAG}, deployment ${deployment}` : TAG);
/** @param {string} line @param {string | null} deployment */
const isOwn = (line, deployment) => line.trimEnd().endsWith(tagOf(deployment));
const isOff = (/** @type {string} */ line) => /^\s*#/.test(line);
/** Which nights a line of ours runs. @param {string} line @returns {Kind} */
const kindOf = (line) => (line.includes(' --run coverage ') ? 'coverage' : line.includes(' --run train ') ? 'train' : 'night');
const logOf = (/** @type {string} */ home, /** @type {string | null} */ deployment) => path.join(home, '.claude', 'logs', `nightly-runs${deployment ? `-${deployment}` : ''}.log`);

/** A line commented out is a night turned off, and stays so. @param {{ cron: string, node: string, script: string, log: string, PATH: string, deployment: string | null, off: boolean, kind: string }} o */
function cronLine({ cron, node, script, log, PATH, deployment, off, kind }) {
  const named = deployment ? ` RT_DEPLOYMENT=${quote(deployment)}` : '';
  // cron reads a bare % as a newline.
  const line = `${cron} PATH=${quote(PATH)}${named} ${quote(node)} ${quote(script)} --run ${kind} >> ${quote(log)} 2>&1  ${tagOf(deployment)}`.replace(/%/g, '\\%');
  return off ? `# ${line}` : line;
}

/** The crontab's lines; a machine with no crontab program holds none, so a Cloud Build deployment's schedule never needs one. @param {string} crontab @param {Run} run */
function cronLines(crontab, run) {
  if (/ENOENT/.test(run(crontab, ['-l'], { timeout: 30_000 }).error ?? '')) return [];
  return linesOf(readCrontab({ crontab }, run));
}

/** #2525: the launcher each running nightly line of this deployment calls, the copy whose reading of the mark counts; none where it cannot be read. @param {{ crontab: string, run: Run, deployment: string | null }} o @returns {string[]} */
export function nightlyScripts({ crontab, run, deployment }) {
  try {
    return cronLines(crontab, run).filter((l) => isOwn(l, deployment) && !isOff(l)).flatMap((l) => /\s('(?:[^']|'\\'')*'|\S+) --run \w+ >> /.exec(l)?.slice(1, 2) ?? []).map((q) => (q.startsWith("'") ? q.slice(1, -1).replace(/'\\''/g, "'") : q));
  } catch {
    return [];
  }
}

/** @param {Run} run @param {string} crontab @param {string[]} lines */
function writeCrontab(run, crontab, lines) {
  const r = run(crontab, ['-'], { input: lines.length ? `${lines.join('\n')}\n` : '', timeout: 30_000 });
  if (r.status !== 0) throw new Error(`crontab - failed (${firstLine(r)})`);
}

/** The jobs of this deployment's nights its project holds, with their state; another deployment's are not ours. @param {{ cfg: ReturnType<typeof loadConfig>, run: Run, env: NodeJS.ProcessEnv }} o */
function heldJobs({ cfg, run, env }) {
  return JOBS.flatMap((key) => {
    const r = run('gcloud', ['scheduler', 'jobs', 'describe', cfg[key], '--location', cfg.region, '--project', cfg.project, '--format', 'json(description,state)'], { timeout: 60_000, env: /** @type {Record<string, string>} */ (env) });
    if (r.status !== 0 && /NOT_FOUND|not found/i.test(r.stderr)) return [];
    if (r.status !== 0) throw new Error(`the job ${cfg[key]} could not be read (${firstLine(r)}): nothing was changed`);
    const held = JSON.parse(r.stdout || '{}');
    try {
      return [{ key, job: cfg.takeJob(key, String(held.description ?? '')), paused: held.state === 'PAUSED' }];
    } catch {
      return [];
    }
  });
}

/** Why this machine schedules no night, or null. @param {Settings} settings */
function refusal(settings) {
  const none = noNightly({ settings });
  if (chosenExecutor(settings).choice === 'cloud-build') return googleCloudOff(settings) ? 'RT_TEST_EXECUTOR=cloud-build, and RT_GCP_PROJECT is none: no night could run anywhere' : 'the test executor is Cloud Build: coverage-daily.sh schedule writes its Cloud Scheduler jobs';
  return none && googleCloudOff(settings) ? `${none}, and the journal is this machine's: nothing to schedule` : null;
}

/** #2801: a line of one night laid over the other night's would stop that one in silence; the coverage night alone may take the place of both (#2473). @param {Kind} kind @param {string | undefined} was this machine's line */
function holdsOther(kind, was) {
  const had = was && kindOf(was);
  if (!had || kind === 'night' || had === kind || (kind === 'coverage' && had === 'night')) return;
  throw new Error(`this machine's crontab line runs ${had === 'night' ? 'both nights' : `the ${had} night`}, and one of the ${kind} night alone would end that: nothing was changed; coverage-daily.sh schedule lays one line for both`);
}

/** @param {{ held: { job: string }[], cfg: ReturnType<typeof loadConfig>, run: Run, env: NodeJS.ProcessEnv }} o */
function deleteJobs({ held, cfg, run, env }) {
  return held.map(({ job }) => {
    const r = run('gcloud', ['scheduler', 'jobs', 'delete', job, '--location', cfg.region, '--project', cfg.project, '--quiet'], { timeout: 60_000, env: /** @type {Record<string, string>} */ (env) });
    if (r.status !== 0) throw new Error(`${job} could not be deleted (${firstLine(r)}): it and the crontab line would both run the night`);
    return `${job}: deleted from Cloud Scheduler, the crontab line runs its night`;
  });
}

/**
 * This deployment's line laid at RT_NIGHTLY_CRON, off where it or a Cloud Scheduler job it replaces was paused; the jobs
 * deleted after it, so no night runs twice (G4). A second run changes nothing.
 * @param {{ settings: Settings, env: NodeJS.ProcessEnv, home: string, run: Run, crontab: string, script: string, kind?: Kind, dry?: boolean }} o @returns {string[]}
 */
function install({ settings, env, home, run, crontab, script, kind = 'night', dry = false }) {
  const refused = refusal(settings);
  if (refused) throw new Error(refused);
  const deployment = settings.get('deployment') ?? null;
  const cfg = loadConfig({ env, settings });
  // #2473: a line of one night takes over that night's job alone; the other job keeps running its own.
  const held = (googleCloudOff(settings) ? [] : heldJobs({ cfg, run, env })).filter((j) => kind === 'night' || NIGHT[j.key] === kind);
  const text = readCrontab({ crontab }, run);
  const was = linesOf(text).find((l) => isOwn(l, deployment));
  holdsOther(kind, was);
  const [cron, log] = [String(settings.get('nightlyCron')), logOf(home, deployment)];
  const off = (was != null && isOff(was)) || held.some((j) => j.paused);
  const line = cronLine({ cron, node: nodeCommand(), script, log, PATH: lastingPath(env.PATH ?? ''), deployment, off, kind });
  if (dry) return [was === line ? 'the nightly runs: the crontab line is already there' : `would write the crontab line: ${line}`, ...held.map((j) => `would delete ${j.job} from Cloud Scheduler`)];
  if (was === line) return [`the nightly runs: the crontab line is already there (${cron})`, ...deleteJobs({ held, cfg, run, env })];
  fs.mkdirSync(path.dirname(log), { recursive: true });
  writeCrontab(run, crontab, [...linesOf(text).filter((l) => !isOwn(l, deployment)), line]);
  return [`the nightly runs: ${was ? 'updated' : 'added'} in the crontab at ${cron}, this machine's time${off ? ', off as the schedule it replaces was' : ''}`, ...deleteJobs({ held, cfg, run, env })];
}

/** This deployment's line taken out for Cloud Scheduler's jobs of `kind`: `off` where it was commented out, `off-coverage` or `off-train` where that was one night's alone, `on` where it ran, `none`, a line of the other night left. The train's night taken from a line of both leaves it the coverage night's (#2801). @param {{ settings: Settings, run: Run, crontab: string, kind: Kind }} o */
function release({ settings, run, crontab, kind }) {
  const deployment = settings.get('deployment') ?? null;
  const lines = cronLines(crontab, run);
  const was = lines.find((l) => isOwn(l, deployment));
  if (was == null) return 'none';
  const had = kindOf(was);
  if (kind !== 'night' && had !== 'night' && had !== kind) return 'none';
  const rest = kind === 'train' && had === 'night' ? [was.replace(' --run night ', ' --run coverage ')] : [];
  writeCrontab(run, crontab, [...lines.filter((l) => !isOwn(l, deployment)), ...rest]);
  if (!isOff(was)) return 'on';
  return had === 'night' ? 'off' : `off-${had}`;
}

/** #2473 L18, #2801: the verb that writes the held jobs and the line's nights, and no other: one night alone stays one. @param {string | undefined} line @param {{ key: typeof JOBS[number] }[]} held */
function verbOf(line, held) {
  const nights = new Set([...held.map((j) => NIGHT[j.key]), ...(line ? [kindOf(line)] : [])]);
  return nights.size === 1 && !nights.has('night') ? `schedule-${[...nights][0]}` : 'schedule';
}

/** What writes the held jobs again in place, whatever this machine's own executor, and what that does to its own line. @param {string} script @param {string} verb @param {string | undefined} line */
function againBy(script, verb, line) {
  const jobs = { night: 'jobs', coverage: 'coverage job', train: "train's job" };
  const off = line && isOff(line) ? ` and, as that line is off, pauses the ${jobs[kindOf(line)]}` : '';
  return `RT_TEST_EXECUTOR=cloud-build ${script} ${verb}${line ? `, which takes this machine's crontab line out${off}` : ''}`;
}

/**
 * #2473 L17: RT_TEST_EXECUTOR is this machine's, the jobs the deployment's: another machine may run its nights by them.
 * @param {{ job: string }[]} held @param {string | undefined} line this machine's own @param {string} verb
 */
function staysOn(held, line, verb) {
  const script = `bash ${systemPrefix()}ci/coverage-daily.sh`;
  return `the nightly schedule stays on Cloud Scheduler (${held.map((j) => j.job).join(', ')}): this machine's test executor is not Cloud Build, and other machines may rely on the jobs; their saved builds stay as they were, and one from before 0.8.11 cannot run a product with a pin: to write them again in place, run ${againBy(script, verb, line)}; to move the nights to this machine's crontab, run ${script} ${line ? verbOf(line, []) : verb} by hand`;
}

/** Whether a job's saved body, read back as coverage-daily.sh reads it, runs the step that lays a pinned release; null where it is not read. @param {string} body */
function laysIn(body) {
  try {
    return JSON.parse(Buffer.from(body.trim(), 'base64').toString('utf8')).steps.some((/** @type {{ id?: string }} */ s) => s.id === 'lay');
  } catch {
    return null;
  }
}

/**
 * #2826: each job this deployment's project holds, by its saved build, and the command that writes them again, with what else it does; a job that is not
 * described throws. @param {{ settings: Settings, env: NodeJS.ProcessEnv, run: Run, crontab: string, checkout: string }} o checkout: whose coverage-daily.sh writes them
 * @returns {{ jobs: { job: string, lays: boolean | null }[], again: string }}
 */
export function savedNights({ settings, env, run, crontab, checkout }) {
  if (googleCloudOff(settings)) return { jobs: [], again: '' };
  const cfg = loadConfig({ env, settings });
  const held = heldJobs({ cfg, run, env });
  const jobs = held.map(({ job }) => {
    const r = run('gcloud', ['scheduler', 'jobs', 'describe', job, '--location', cfg.region, '--project', cfg.project, '--format', 'value(httpTarget.body)'], { timeout: 60_000, env: /** @type {Record<string, string>} */ (env) });
    return { job, lays: r.status === 0 ? laysIn(r.stdout) : null };
  });
  const line = held.length ? cronLines(crontab, run).find((l) => isOwn(l, settings.get('deployment') ?? null)) : undefined;
  return { jobs, again: againBy(`bash ${quote(path.join(checkout, SYSTEM_FOLDER, 'ci/coverage-daily.sh'))}`, verbOf(line, held), line) };
}

/**
 * The update's step (G4): a schedule installed here, the crontab line or this deployment's Cloud Scheduler jobs, rewritten
 * by coverage-daily.sh schedule for the executor; nothing installed, nothing is. Repeatable.
 * @param {{ settings: Settings, env: NodeJS.ProcessEnv, run: Run, crontab: string, dry?: boolean }} o
 */
export function migrate({ settings, env, run, crontab, dry = false }) {
  const deployment = settings.get('deployment') ?? null;
  const line = cronLines(crontab, run).find((l) => isOwn(l, deployment));
  /** @type {ReturnType<typeof heldJobs>} */
  let held = [];
  try {
    held = googleCloudOff(settings) ? [] : heldJobs({ cfg: loadConfig({ env, settings }), run, env });
  } catch (error) {
    throw Object.assign(new Error(`${/** @type {Error} */ (error).message}; the next update tries again, or coverage-daily.sh schedule by hand`), { left: true });
  }
  if (!line && !held.length) return 'no nightly schedule is installed here: nothing to reconcile';
  const verb = verbOf(line, held);
  const machine = whereOf(settings) === 'machine';
  if (held.length && machine) return staysOn(held, line, verb);
  const to = machine ? "this machine's crontab" : "Cloud Scheduler's builds";
  if (dry) return `would move the nightly schedule to ${to} (coverage-daily.sh ${verb})`;
  const r = run('bash', [path.join(systemRoot(), 'ci', 'coverage-daily.sh'), verb], { env: /** @type {Record<string, string>} */ (env), timeout: 600_000 });
  if (r.status !== 0) throw new Error(`coverage-daily.sh ${verb} failed (${firstLine({ ...r, stdout: '' })})`);
  return `the nightly schedule on ${to}: ${r.stdout.trim().split('\n').join('; ')}`;
}

/**
 * The newest coverage build of `commit` in `reports` whose LCOV is whole: every part merged, none expired; else why none is.
 * @param {{ reports: string, commit: string }} o @returns {{ dir: string } | { why: string }}
 */
export function coverageOf({ reports, commit }) {
  let why = null;
  for (const run of (fs.existsSync(reports) ? fs.readdirSync(reports) : []).sort().reverse()) {
    const dir = path.join(reports, run);
    const s = readJson(path.join(dir, 'summary.json'));
    if (!s?.coverageBuild) continue;
    const parts = s.parts ?? {};
    if (!/^[0-9a-f]{4,40}$/.test(String(s.commit)) || !commit.startsWith(s.commit)) why ??= `the newest coverage build (${run}) is of ${s.commit}, not ${commit.slice(0, 8)}`;
    else if (parts.problems?.length || parts.expired?.length) why ??= `the coverage build ${run} of ${commit.slice(0, 8)} is not whole: ${[...(parts.problems ?? []), ...(parts.expired ?? []).map((/** @type {number} */ p) => `part ${p} never ran`)].join('; ')}`;
    else if (!lcovFiles(dir).length) why ??= `the coverage build ${run} of ${commit.slice(0, 8)} left no LCOV`;
    else return { dir };
  }
  return { why: why ?? `no coverage build of ${commit.slice(0, 8)} is in ${reports}` };
}

/** The newest train branch origin has ahead of main, null for none. @param {(...args: string[]) => { status: number, stdout: string }} git */
function trainBranch(git) {
  const refs = git('for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/train/').stdout.split('\n').filter(Boolean);
  const nums = (/** @type {string} */ b) => b.split(/\D+/).filter(Boolean).map(Number);
  const newer = (/** @type {string} */ a, /** @type {string} */ b) => nums(a).map((n, i) => n - (nums(b)[i] ?? -1)).find((d) => d !== 0) ?? nums(a).length - nums(b).length;
  const ahead = refs.filter((r) => git('merge-base', '--is-ancestor', r, 'origin/main').status !== 0).map((r) => r.replace(/^origin\//, ''));
  return ahead.sort(newer).at(-1) ?? null;
}

/** Red over not run over green. @param {number[]} statuses */
const verdictOf = (statuses) => (statuses.some((s) => s !== 0 && s !== NOT_RUN.exit) ? 1 : statuses.includes(NOT_RUN.exit) ? NOT_RUN.exit : 0);

/** `fn` in a detached worktree of `ref` with its release and the product's install, removed after. @param {Night} o @param {string} ref @param {(wt: string, commit: string) => number[]} fn @returns {number[]} */
function inWorktree({ root, exec, say }, ref, fn) {
  const git = (/** @type {string[]} */ ...args) => exec('git', ['-C', root, ...args], { quiet: true });
  const commit = git('rev-parse', '-q', '--verify', `${ref}^{commit}`).stdout.trim();
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-night-'));
  try {
    if (!commit || git('worktree', 'add', '-q', '--detach', wt, commit).status !== 0) return (say(`!! no worktree of ${ref} could be made: nothing ran`), [1]);
    say(`== ${ref} at ${commit.slice(0, 12)}, in a detached worktree ${wt}`);
    try {
      layWorktree(wt, { log: say });
    } catch (error) {
      return (say(`!! ${/** @type {Error} */ (error).message}: nothing ran`), [1]);
    }
    const fact = exec(process.execPath, [path.join(wt, systemPrefix(), 'lib/product.mjs'), '--fact', 'installCommand'], { cwd: wt, quiet: true });
    if (fact.status !== 0) return (say(`!! the install command of ${ref} was not read (lib/product.mjs, exit ${fact.status}): nothing ran`), [1]);
    const install = fact.stdout.trim() || (fs.existsSync(path.join(wt, 'pnpm-lock.yaml')) ? 'pnpm install --frozen-lockfile' : fs.existsSync(path.join(wt, 'package-lock.json')) ? 'npm ci' : 'none');
    if (install !== 'none' && exec('sh', ['-c', install], { cwd: wt }).status !== 0) return (say(`!! ${install} failed in ${wt}: nothing ran`), [1]);
    return fn(wt, commit);
  } finally {
    git('worktree', 'remove', '--force', wt);
    fs.rmSync(wt, { recursive: true, force: true });
  }
}

/**
 * The night (or one of its runs, coverage-daily.sh run and run-train), each a ci/cloud-test.sh run through the executor:
 * the train branch's, then main's coverage build and the mutation run on the LCOV of its very commit, the build run again
 * once where there is none, or by the product's own tool on no LCOV (#2604). A product with no tests collects the journal alone (#1071). A red run pushes. @param {'night' | 'coverage' | 'train'} kind @param {Night} o
 */
export function runNight(kind, o) {
  const { settings, env, root, exec, say } = o;
  const rt = systemPrefix();
  const git = (/** @type {string[]} */ ...args) => exec('git', ['-C', root, ...args], { quiet: true });
  const red = (/** @type {string} */ what, /** @type {number} */ status) => {
    if (status !== 0 && status !== NOT_RUN.exit) exec('bash', [path.join(root, rt, 'train/notify.sh')], { input: `${what} red (exit ${status}) on ${os.hostname()}: the nightly runs' log has its report\n`, quiet: true });
    return status;
  };
  try {
    takeOwnGit({ env, settings, cwd: root });
  } catch (error) {
    return (say(`!! ${/** @type {Error} */ (error).message}: nothing ran`), red("git as the factory's account", 1));
  }
  if (git('remote', 'get-url', 'origin').status === 0 && git('fetch', '-q', '--prune', 'origin').status !== 0) say('!! git fetch origin failed: the night runs what was fetched before');
  /** @type {number[]} */
  const statuses = [];
  if (kind !== 'train' && googleCloudOff(settings)) say("== main_commits: the journal is this machine's (RT_GCP_PROJECT=none), which collects none");
  else if (kind !== 'train') statuses.push(red('the journal collection', exec(process.execPath, [path.join(root, rt, 'quality/backfill-railgun.mjs'), '--main'], { cwd: root }).status));
  const none = noNightly({ settings });
  if (none) return (say(`== ${none}: the night collects the journal alone`), verdictOf(statuses));
  const cloudTest = (/** @type {string} */ wt, /** @type {string[]} */ args, /** @type {Record<string, string>} */ names) => exec('bash', [path.join(wt, rt, 'ci/cloud-test.sh'), ...args], { cwd: wt, env: { ...env, ...names } }).status;
  // The train's run before the mutation run's night-long budget.
  if (kind !== 'coverage') {
    const branch = trainBranch(git);
    if (!branch) say('== no train branch is ahead of main: no train is running, nothing to test');
    else statuses.push(...inWorktree(o, `origin/${branch}`, (wt) => [red(`nightly-train of ${branch}`, cloudTest(wt, ['--full', 'nightly-train'], { RT_RUN_BRANCH: branch, RT_FLAG_BASE: 'origin/main' }))]));
  }
  if (kind !== 'train') {
    statuses.push(
      ...inWorktree(o, 'origin/main', (wt, commit) => {
        const base = exec('git', ['-C', wt, 'rev-list', '-1', '--first-parent', '--before=24 hours ago', 'HEAD'], { quiet: true }).stdout.trim();
        const coverage = () => red(`coverage-daily of main ${commit.slice(0, 8)}`, cloudTest(wt, ['--coverage', 'coverage-daily'], { RT_RUN_BRANCH: 'main', ...(base ? { RT_FLAG_BASE: base } : {}) }));
        let ran = [coverage()];
        const reports = loadConfig({ env, settings }).reportsDir;
        const nightly = path.join(wt, rt, 'ci/mutation-nightly.mjs');
        const mutated = (/** @type {string[]} */ args) => red(`the mutation run of main ${commit.slice(0, 8)}`, exec(process.execPath, [nightly, ...args], { cwd: wt }).status);
        let lcov = coverageOf({ reports, commit });
        const into = () => ('dir' in lcov ? ['--out', path.join(lcov.dir, 'mutation.json')] : []);
        // #2604: a product's own mutation tool reads no LCOV, so none holds it.
        const own = exec(process.execPath, [path.join(wt, rt, 'ci/static/run.mjs'), '--night-mutation'], { cwd: wt, quiet: true }).stdout.trim();
        if (own) return [...ran, mutated(into())];
        if ('why' in lcov) {
          say(`== the mutation run: ${lcov.why}: the coverage build runs again`);
          const again = coverage();
          ran = ran[0] === NOT_RUN.exit ? [again] : [...ran, again];
          lcov = coverageOf({ reports, commit });
        }
        // #2233: its ledger keeps the share and each file's progress, a night without coverage included.
        if ('why' in lcov) return (say(`!! the mutation run: ${NOT_RUN.words}, ${lcov.why}`), exec(process.execPath, [nightly, '--no-coverage', lcov.why], { cwd: wt }), [...ran, NOT_RUN.exit]);
        return [...ran, mutated(['--report', lcov.dir, ...into()])];
      }),
    );
  }
  return verdictOf(statuses);
}

/** #2525: a deployment marked obsolete runs no night, its one line said. @param {'night' | 'coverage' | 'train'} kind @param {Night} o */
export function nightOf(kind, o) {
  const dir = stateDir(o.env.HOME?.trim() || os.homedir(), o.settings.get('deployment') ?? null);
  const mark = obsoleteOf(dir);
  return mark ? (o.say(skipLine('nightly test runs', dir, mark)), 0) : runNight(kind, o);
}

/** @type {Exec} */
const exec = (cmd, args, { quiet = false, input, ...o } = {}) => {
  const r = spawnSync(cmd, args, { ...o, input, encoding: 'utf8', stdio: [input == null ? 'ignore' : 'pipe', quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'], maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 1, stdout: r.stdout ?? '' };
};

/** The dispatcher's worktree's copy, which follows origin/main, else the primary checkout's: a session's worktree goes. @param {NodeJS.ProcessEnv} env @param {string} home @param {string | null} deployment */
function launcherScript(env, home, deployment) {
  const checkout = primaryCheckout(productRoot(env)) ?? productRoot(env);
  for (const at of [() => placesOf({ env, home, checkout: () => checkout, deployment }).worktree, () => checkout]) {
    try {
      const script = path.join(at(), systemPrefix(env), SCRIPT);
      if (fs.existsSync(script)) return script;
    } catch {
      // No dispatcher's worktree: the next place.
    }
  }
  return path.join(systemRoot(), SCRIPT);
}

/** The schedule's own verbs, a test's real crontab never touched. @param {{ install?: boolean, release?: boolean, migrate?: boolean, 'dry-run'?: boolean }} a @param {Settings} settings @param {{ env: NodeJS.ProcessEnv, run: Run, log: (line: string) => void }} io @param {Kind} [kind] */
function scheduleCli(a, settings, { env, run, log }, kind = 'night') {
  const [home, crontab, dry] = [env.HOME?.trim() || os.homedir(), env.DISPATCH_CRONTAB?.trim() || 'crontab', Boolean(a['dry-run'])];
  // An update's trial under a test stands its crontab in, never its gcloud: the step there reads no schedule.
  if (readSwitch('TEST_REAL_HOME', env) && (crontab === 'crontab' || a.migrate) && run === runner) return [a.release ? 'none' : 'the nightly runs: under a test, so no schedule is touched (DISPATCH_CRONTAB stands in for crontab)'];
  if (a.release) return [release({ settings, run, crontab, kind })];
  if (a.migrate) return [migrate({ settings, env, run, crontab, dry })];
  return install({ settings, env, home, run, crontab, script: launcherScript(env, home, settings.get('deployment') ?? null), kind, dry });
}

/** @param {string[]} argv @param {{ env?: NodeJS.ProcessEnv, run?: Run, log?: (line: string) => void }} [io] @returns {number} */
function main(argv, { env = process.env, run = runner, log = console.log } = {}) {
  const { values: a } = parseArgs({ args: argv, options: { where: { type: 'boolean' }, run: { type: 'string' }, install: { type: 'boolean' }, release: { type: 'boolean' }, migrate: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } });
  const kind = /** @type {Kind | undefined} */ (['night', 'coverage', 'train'].find((k) => k === a.run));
  if (!a.where && !kind && !a.install && !a.release && !a.migrate) return (log(USAGE), 64);
  try {
    const settings = loadSettings({ env });
    if (a.where) return (log(whereOf(settings)), 0);
    const root = () => exec('git', ['-C', systemRoot(), 'rev-parse', '--show-toplevel'], { quiet: true }).stdout.trim();
    // #2473: with --install or --release, --run names the night the line is of; it runs nothing now.
    if (kind && !a.install && !a.release) return nightOf(kind, { settings, env, root: root(), exec, say: log });
    scheduleCli(a, settings, { env, run, log }, kind).forEach((line) => log(line));
    return 0;
  } catch (error) {
    process.stderr.write(`!! ${String(error instanceof Error ? error.message : error).split('\n')[0]}\n`);
    return /** @type {{ left?: boolean }} */ (error).left ? NOT_RUN.exit : 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
