// @ts-check
// The steps of one update's run over its context (#2516): its summary and end, what runs and what is refused, the
// release through the product's queue, the plugin's pin, and the machine step. update.mjs routes them.
import fs from 'node:fs';
import path from 'node:path';

import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { clearPendingNames, readJson, stateDir, whatRuns, writePendingNames } from '../lib/files.mjs';
import { refreshPlan, scopesOutside } from '../lib/plugin-refresh.mjs';
import { ENV_FILE, isNewer, loadSettings, ownVersion, primaryCheckout } from '../lib/settings.mjs';
import { followsMain } from '../lib/session-hook.mjs';
import { inRange, outsideLine, reinstallLine, supportedRange } from '../lib/version.mjs';
import { keepMigrated, pinPlugin, rangeArgs, readLedger } from '../lib/update-migrations.mjs';
import { compareVersions } from '../ci/copy-refresh.mjs';
import { checkHealth, readActivation } from './activate.mjs';
import { autopilotSaid, autopilotState } from './autopilot.mjs';
import { ARM_UNSET, armRead, LOCKED_ARM } from './one-test-run.mjs';
import { quote, runner } from './command-result.mjs';
import { COPY_VERSION, copyOf } from './copy-offer.mjs';
import { dispatcherStep, namesLine } from './dispatch-cron.mjs';
import { isHealthHold, PAUSED } from './dispatch-pause.mjs';
import { config } from './dispatch.mjs';
import { VERDICTS } from './update-health.mjs';
import { copyVerifyCommand } from './copy-update.mjs';
import { display, NO_LINE, parse } from './versions.mjs';
import { catalog, CLAUDE_SETTINGS, enables, pinRef, readClaudeSettings, registered } from './setup/plugin-settings.mjs';
import { copyText } from './ops/core/components.mjs';
import { allowOutFirst } from './update-allow.mjs';
import { installMachine, PULL_SINCE, pullBack, REFRESH_UNKILLED } from './update-migrate.mjs';
import { discard, LOCAL_SETTINGS, MIGRATE, releaseRuntime, STEPS, trial } from './update-trial.mjs';

export const NO_REPO = "the checkout's origin names no GitHub repository, so the update's PR would have no repository of its own";
export const RELEASE_STEP = 'train/update-release.mjs';
export const QUEUE = 'train/release-queue.mjs';
export const JOB_SYNC = 'cloud-reviewer/job-sync.mjs';
/** The first release whose loader takes a pending name (#560). */
export const BRIDGE = '0.7.17';
/** #950 G6: the first copy that admits a plugin ahead on its own minor line. */
const PLUGIN_WINDOW = '0.7.26';
/** #953: the first release whose controller keeps a tag's rollback hold through its own ticks. */
const HOLD = '0.7.26';
const REASON_CAP = 300;
/** #2541: how the line that names the catch-up starts. */
export const FINISH = 'finish the update on this checkout';
/** @param {string} v */
const lineOf = (v) => v.split('.').slice(0, 2).join('.');

/**
 * @typedef {import('./update-trial.mjs').Run} Run
 * @typedef {{ from: string, to: string, down?: boolean, actions: string[], changed: string[], did: string[], left: string[], teammates: string[] }} Summary teammates: their own machines' steps, never this one's (#2073)
 * @typedef {{ worktree: string, branch: string }} Trial
 * @typedef {import('./update-release.mjs').Release} Release
 * @typedef {{ ok: boolean, line: string, lines?: string[] } | null} Said a sync's or a receiver's answer; null: none to run
 * @typedef {{
 *   o: Record<string, any>, root: string, gh: (args: string[]) => string, run: Run, env: NodeJS.ProcessEnv, log: (line: string) => void,
 *   ask: (q: string) => Promise<boolean>, tests: (o: object) => any, queue: (o: object) => any, activate: (o: any) => any,
 *   sync: (o: { worktree: string, env: NodeJS.ProcessEnv }) => Said, receiver: (o: { worktree: string, env: NodeJS.ProcessEnv, repo: string | null, version: string }) => Said,
 *   home: string, ticks: NodeJS.ProcessEnv, claudeHome: Record<string, string>, deployment: string | null, base: string, repo: string | null,
 *   git: (dir: string, args: string[]) => { status: number | null, stdout: string, stderr: string }, ledger: () => string,
 *   open: { from: string, to: string } | null, pending: { from: string, to: string } | null, runtime: any, stand: any, atRoot: boolean,
 *   again: string, from: string, s: Summary, refresh: string, stepped: string | null, t: any, local: string | null, since: string,
 *   recorded: boolean, pinned: string, hasStep: boolean, settingsBack: boolean
 * }} Here one update's run: what updateHere read and decided, and what its steps set as they go
 */

/** @param {unknown} error */
export const firstOf = (error) => String(/** @type {Error} */ (error)?.message ?? error).trim().split('\n')[0];

/** gh's own stderr: the message's first line is the command, a PR body's first line in it. @param {unknown} error */
export const reasonOf = (error) => {
  const said = scrub(String(/** @type {{ stderr?: unknown }} */ (error)?.stderr ?? '')).split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  return said ? said.slice(0, REASON_CAP) : scrub(firstOf(error));
};

/** Undefined where the last line is no JSON. @param {string[]} lines @returns {any} */
export const lastJson = (lines) => {
  try {
    return JSON.parse(lines.at(-1) ?? '');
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

/** @param {Summary} s */
const summaryLines = (s) => [
  `== Rational Trains update: ${s.from} → ${s.to}${s.down ? ' (rollback)' : ''}`,
  'What needs your action:',
  ...(s.actions.length ? s.actions : ['none']).map((l) => `  ${l}`),
  ...(s.changed.length ? ['What changed (breaking, oldest first):', ...s.changed.map((l) => `  ${l}`)] : []),
  'What it did:',
  ...s.did.map((l) => `  ${l}`),
  ...(s.teammates.length ? ['What your teammates do:', ...s.teammates.map((l) => `  ${l}`)] : []),
  'What is left for you:',
  ...(s.left.length ? s.left : ['nothing']).map((l) => `  ${l}`),
];

/** #2599: how far a train runs on its own, as the checkout's product file says it: a recorded choice among what it did, an unrecorded one left for its owner. @param {Here} u */
function sayAutopilot(u) {
  const state = autopilotState(loadSettings({ env: u.env, root: u.base, repoRoot: u.base }));
  u.s[state.valid ? 'did' : 'left'].push(autopilotSaid(state, `cd ${quote(u.base)} && node ${u.atRoot ? '' : `${SYSTEM_DIR}/`}`));
}

/** #2598: an unset RT_TEST_ONE is left for its owner until a command or none is written; the trial's check says a ❌ alone. @param {Here} u */
function sayLockedArm(u) {
  const arm = armRead(() => loadSettings({ env: u.env, root: u.base, repoRoot: u.base }));
  if ('cause' in arm && arm.cause === 'unset') u.s.left.push(`${LOCKED_ARM}${ARM_UNSET}`);
}

/** The summary said, the activated release's names let go; the run's exit. A stopped run's summary stays its stop's alone. @param {Here} u @param {number} code */
export function end(u, code) {
  if (code === 0) sayAutopilot(u);
  if (code === 0) sayLockedArm(u);
  if (u.refresh) u.s.teammates.push(u.refresh);
  if (u.stepped) releaseNames(u, u.stepped);
  for (const line of summaryLines(u.s)) u.log(line);
  return code;
}

/** @param {Here} u */
export const unmoved = (u) => (bridged(u) ? [] : [`until the dispatcher's worktree is on ${u.stand.to} (${u.again} moves it, or its next tick does), add none of ${u.stand.to}'s new keys to ${ENV_FILE} by hand: its older loader refuses a name it does not know, and then every tick of a named deployment refuses (#533)`]);

/** @param {Here} u */
export const unfinished = (u) => (u.open ? [`the machine step of an earlier update, ${u.open.from} → ${u.open.to}, is left: ${u.again}`] : []);

/** gh on the product's own repository. @param {Here} u @param {string[]} args */
export function ownGh(u, args) {
  if (!u.repo) throw new Error(NO_REPO);
  return u.gh([...args, '-R', u.repo]);
}

/** @param {Here} u @param {string} pr */
export function stateOf(u, pr) {
  try {
    return ownGh(u, ['pr', 'view', pr, '--json', 'state', '--jq', '.state']).trim();
  } catch (error) {
    return `not read (${reasonOf(error)})`;
  }
}

/** @param {Here} u @param {string} dir */
const commonDir = (u, dir) => u.git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.trim();

/** The first git step that failed, or null once all ran. @param {Here} u @param {string} dir @param {string[][]} steps */
export function gitSteps(u, dir, steps) {
  for (const args of steps) {
    const r = u.git(dir, args);
    if (r.status !== 0) return { args, r };
  }
  return null;
}

/** @param {Here} u @param {{ worktree: string, branch: string }} at */
export function logDiscard(u, at) {
  for (const line of discard({ repo: u.base, worktree: at.worktree, branch: at.branch, run: u.run }).lines) u.log(line);
}

/** @param {string | null} local */
const localEnv = (local) => (local ? { [LOCAL_SETTINGS]: local } : {});

/** The release step of the system in the trial's `folder`, the new copy unless named, its last line read as JSON. @param {Here} u @param {string[]} args @param {string} [folder] @returns {{ out: any, why: string | null }} */
export function releaseStep(u, args, folder = SYSTEM_DIR) {
  const { t } = u;
  const r = u.run(process.execPath, [path.join(t.worktree, folder, RELEASE_STEP), ...args], { cwd: t.worktree, env: { HOME: u.home, RT_PRODUCT_ROOT: t.worktree, GH_REPO: /** @type {string} */ (u.repo), ...localEnv(u.local) } });
  if (r.status !== 0) return { out: null, why: firstOf(r.stderr || r.stdout || `exit ${r.status}`) };
  const out = lastJson(r.stdout.trim().split('\n'));
  return out === undefined ? { out: null, why: `no JSON line: ${firstOf(r.stdout)}` } : { out, why: null };
}

/** @param {Here} u @param {string} after @returns {boolean} true: nothing runs */
export function refuseIfRuns(u, after) {
  let reasons;
  try {
    reasons = whatRuns({ home: u.home, env: u.env, deployment: u.deployment });
  } catch (error) {
    reasons = [`what runs is not known: ${firstOf(error)}`];
  }
  if (!reasons.length) return true;
  for (const r of [...reasons, after]) u.log(r);
  u.s.did.push(`refused: ${reasons.length} thing(s) run here; ${after}`);
  return false;
}

/** @param {Here} u @param {string} rerun @returns {number | null} the exit code where this machine does not run the release */
function runtimeRefused(u, rerun) {
  if (!u.runtime) {
    try {
      u.runtime = releaseRuntime({ tag: `v${u.stand.to}`, source: u.stand.source, from: u.o.from });
    } catch (error) {
      u.s.did.push(`the runtime: not checked (${firstOf(error)})`);
      u.s.left.push(`fix what it names, then: ${rerun}`);
      return 1;
    }
    u.s.did.push(u.runtime.line);
  }
  if (u.runtime.ok) return null;
  u.s.left.push(`${u.runtime.fix}, then: ${rerun}`);
  return 2;
}

/** #2156: the runtime, then, before a rollback's trial, the factory's allow rules out under none. @param {Here} u @param {string} rerun @returns {Promise<number | null>} */
export async function startRefused(u, rerun) {
  const refused = runtimeRefused(u, rerun);
  if (refused != null || !u.stand.down || !u.repo) return refused;
  const r = await allowOutFirst({ root: u.root, base: u.base, deployment: u.deployment, from: u.stand.from, to: u.stand.to, check: Boolean(u.o.check), yes: Boolean(u.o.yes), repo: u.repo, pinned: `GH_REPO=${quote(u.repo)}`, git: u.git, own: (args) => ownGh(u, args), state: (pr) => stateOf(u, pr), ask: u.ask, queue: u.queue, run: u.run, log: u.log });
  u.s.did.push(...r.did);
  u.s.left.push(...r.left);
  return r.code;
}

/** @param {string} root */
const envFileHere = (root) => [root, primaryCheckout(root)].some((d) => d && fs.existsSync(path.join(d, ENV_FILE)));

/** The dispatcher's worktree, null where the deployment's settings fail. @param {NodeJS.ProcessEnv} env @returns {{ wt: string } | null} */
function worktreeOf(env) {
  try {
    return { wt: config(env).worktree };
  } catch {
    return null;
  }
}

/** What this checkout lacks to be a deployment on this machine; a sibling worktree of another repository is not its own: rt#394 @param {Here} u @returns {string | null} */
export function notDeployedHere(u) {
  if (!envFileHere(u.root)) return `no ${ENV_FILE}`;
  const at = worktreeOf(u.env);
  // A deployment whose settings fail: the step's own config(env) fails it, exit 1.
  if (!at) return null;
  if (!fs.existsSync(at.wt)) return `no dispatcher worktree at ${at.wt}`;
  return sameRepository(u, at.wt) ? null : `${at.wt} is not a worktree of this repository`;
}

/** @param {Here} u @param {string} wt */
function sameRepository(u, wt) {
  const ours = commonDir(u, u.root);
  return ours && commonDir(u, wt) === ours;
}

/** Whether the dispatcher's copy takes a pending name: from the bridge on, a new key no longer stops its ticks. @param {Here} u */
function bridged(u) {
  try {
    const wt = config(u.env).worktree;
    const v = ownVersion(path.join(wt, systemFolderOf(wt), 'VERSION'));
    return v != null && !isNewer(BRIDGE, v);
  } catch {
    return false;
  }
}

/** #1032: the session hook moves the primary checkout to origin/main and its plugin to the pin by itself (#935, #950). @param {Here} u */
export function hookFollows(u) {
  try {
    return followsMain(u.base, u.env);
  } catch {
    return false;
  }
}

/** @param {any} r @param {string} stdout */
const namesChecked = (r, stdout) => {
  if (!Array.isArray(r?.names) || !Array.isArray(r?.was)) throw new Error(`no names in ${stdout}`);
  return r;
};

/** The registry's answer to --names, or why there is none. @param {{ status: number | null, stdout: string, stderr: string }} r */
function namesIn(r) {
  if (r.status !== 0) throw new Error(r.stderr || r.stdout || `exit ${r.status}`);
  return namesChecked(JSON.parse(r.stdout.trim().split('\n').at(-1) ?? ''), r.stdout);
}

/** The target's own registry answers, so this deployment's loader takes its names before it runs it. @param {Here} u @param {string} trialTree @param {string} version */
export function recordNames(u, trialTree, version) {
  const { stand } = u;
  const r = u.run(process.execPath, [path.join(trialTree, systemFolderOf(trialTree), 'lib/settings.mjs'), '--names'], { cwd: trialTree, env: { RT_PRODUCT_ROOT: trialTree } });
  try {
    const out = namesIn(r);
    const file = writePendingNames(u.home, u.deployment, { version, names: out.names, was: out.was });
    u.s.did.push(`the names ${version} reads: recorded in ${file}, so ${stand.down ? `${stand.to}'s loader takes a key ${version} added, as long as it runs` : 'the loader here takes a key it adds before it runs it'}`);
    return true;
  } catch (error) {
    u.s.did.push(`the names ${version} reads: not recorded (${firstOf(error)}), so ${stand.down ? `take out by hand any key only ${version} reads` : "add none of its new keys by hand before the dispatcher's worktree is on it"}`);
    return false;
  }
}

/** #953, #560: the installed release's names, which the older loader takes in the trial's check, the candidate's and every tick until a release that reads them is installed. @param {Here} u */
export const keepNewerNames = (u) => u.stand.down && !notDeployedHere(u) && recordNames(u, u.root, u.stand.from);

/** #1041: the activated release's names, kept through this run's own reads after the activation, go once its worktree runs them. @param {Here} u @param {string} wt */
function releaseNames(u, wt) {
  const reached = ownVersion(path.join(wt, systemFolderOf(wt), 'VERSION'));
  if (reached && clearPendingNames(u.home, u.deployment, reached)) u.log(namesLine(reached));
}

/** The owner's own pause, which a health hold is not. @param {Here} u */
function pausedByOwner(u) {
  const file = path.join(u.env.DISPATCH_STATE_DIR || stateDir(u.home, u.deployment), PAUSED);
  return fs.existsSync(file) && !isHealthHold(readJson(file));
}

/** #1045 C18: a tag whose own ticks keep no hold would move this machine forward again; only its owner's pause holds it. @param {Here} u @returns {number | null} */
export function holdRefused(u) {
  const { stand, s } = u;
  if (compareVersions(stand.to, HOLD) >= 0 || notDeployedHere(u)) return null;
  const resume = `cd ${quote(u.base)} && train/dispatch.sh --resume, once origin/main carries a release later than v${stand.from}`;
  if (pausedByOwner(u)) return (s.left.push(`the dispatcher stays paused, the hold v${stand.to}'s controller lacks; its owner resumes it: ${resume}`), null);
  s.did.push(`refused: v${stand.to}'s controller keeps no rollback hold (from v${HOLD} on), so its next tick would move this machine forward again to origin/main; nothing was changed`);
  s.left.push(`to roll back and stay there, the owner pauses the dispatcher first: cd ${quote(u.base)} && train/dispatch.sh --pause "rolled back to v${stand.to}"`, `then: ${u.again}`, `then it stays paused until its owner resumes it: ${resume}`);
  return 2;
}

/** The supported range a copy's update is held to; none for a rollback, the current release, the factory's own or the machine step. @param {Here} u */
const rangeOf = (u) => (u.stand.down || u.stand.current || u.atRoot || u.o.machine ? null : supportedRange(u.stand.to, u.stand.releases));

/** @param {{ from: string } | null} open @param {string} from @param {any} range */
const lagsBehind = (open, from, range) => open && compareVersions(open.from, from) < 0 && !inRange(open.from, range);

/** @param {Here} u @param {any} range @returns {{ why: string, left: string[] } | null} */
function beyondWhy(u, range) {
  const { stand, open } = u;
  if (!inRange(stand.from, range)) return { why: outsideLine(u.from, stand.to, range), left: [reinstallLine({ to: stand.to, root: u.base, source: stand.source })] };
  if (!lagsBehind(open, stand.from, range)) return null;
  return { why: `the machine still migrates from ${open.from}, and ${outsideLine(open.from, stand.to, range)}`, left: [...unfinished(u), `then this update again: node ${SYSTEM_DIR}/train/update.mjs`] };
}

/**
 * #1982: a copy's jump past the target's range, or the machine's, still migrating from an earlier update's start, refused with
 * exit 2; the factory's own goes release by release, a rollback by #953's rule, and the machine step moves to what is merged.
 * @param {Here} u @returns {number | null}
 */
export function beyond(u) {
  const range = rangeOf(u);
  const refused = range ? beyondWhy(u, range) : null;
  if (!refused) return null;
  u.s.did.push(`refused: ${refused.why}; nothing was changed`);
  u.s.left.push(...refused.left);
  return 2;
}

/** @param {{ ok: boolean, refused?: boolean }} t */
const trialCode = (t) => (t.ok ? 0 : t.refused ? 2 : 1);

/** #949: the trial of the release tag, its lines shown, then discarded; the queue that tagged it has merged it, so no PR follows. @param {Here} u */
export function ownCheck(u) {
  if (!refuseIfRuns(u, 'nothing was changed')) return end(u, 3);
  u.s.did.push('nothing runs here');
  const unrun = runtimeRefused(u, 'node train/update.mjs --check');
  if (unrun != null) return end(u, unrun);
  return end(u, ownTrial(u));
}

/** @param {Here} u */
function ownTrial(u) {
  const named = keepNewerNames(u);
  const t = trial({ repo: u.root, tag: `v${u.stand.to}`, since: u.stand.from, deployment: u.deployment, run: u.run, env: u.ticks });
  for (const line of t.lines) u.log(line);
  if (named) clearPendingNames(u.home, u.deployment);
  if (t.step !== 'worktree') logDiscard(u, t);
  ownTrialSaid(u, t);
  return trialCode(t);
}

/** @param {Here} u @param {{ ok: boolean, step?: string }} t */
function ownTrialSaid(u, t) {
  u.s.did.push(t.ok ? 'the trial: passed, then discarded (--check): nothing was changed' : `the trial: FAILED at ${STEPS[/** @type {import('./update-trial.mjs').Step} */ (t.step)]}; nothing was changed`);
  u.s.left.push(t.ok ? `to ${u.stand.down ? 'roll back' : 'update'}: node train/update.mjs --to v${u.stand.to}` : 'do what the lines above name, then: node train/update.mjs --check');
}

/** @param {Here} u @param {string} n */
function mergedAt(u, n) {
  try {
    const sha = ownGh(u, ['pr', 'view', n, '--json', 'mergeCommit', '--jq', '.mergeCommit.oid']).trim();
    if (/^[0-9a-f]{40}$/.test(sha)) return sha;
  } catch {
    // Unreadable: the command reads it when it runs.
  }
  return `"$(gh pr view ${n} -R ${u.repo} --json mergeCommit --jq .mergeCommit.oid)"`;
}

/** The version the queue gave the PR in its title. @param {Here} u @param {string} n */
function titleVersion(u, n) {
  try {
    return /^v(\d+(?:\.\d+){2,3}) /.exec(ownGh(u, ['pr', 'view', n, '--json', 'title', '--jq', '.title']).trim())?.[1];
  } catch {
    return undefined;
  }
}

/** The merged main's version file. @param {Here} u @param {Release} r */
const mainVersion = (u, r) => (r.versionFile && u.git(u.t.worktree, ['fetch', '-q', 'origin', 'main']).status === 0 ? u.git(u.t.worktree, ['show', `origin/main:${r.versionFile}`]).stdout.trim() : undefined);

/** The queue renumbers when main moved and retitles the PR with it; the merged main's version file carries it too. @param {Here} u @param {string} n @param {Release} r */
function releasedAs(u, n, r) {
  const v = titleVersion(u, n) || mainVersion(u, r);
  return v && parse(v) ? display(v, r.line === 'none' ? NO_LINE : r.line) : `<the version in PR #${n}'s title>`;
}

/**
 * The PR left open with its trial, and how to release it. @param {Here} u @param {string} n
 * @param {{ why: string, code?: number, first?: string[] }} o
 */
function held(u, n, { why, code = 1, first = [] }) {
  u.s.did.push(`PR #${n}: ${why}; the trial is kept`);
  u.s.left.push(...first, `cd ${quote(u.t.worktree)} && ${u.pinned}${u.local ? ` ${LOCAL_SETTINGS}=${quote(u.local)}` : ''} node ${SYSTEM_DIR}/${QUEUE} --pr ${n}`, `after it merges: ${u.again}`, ...unmoved(u));
  return end(u, code);
}

/** The lowered baselines' lines said, then committed and pushed; why not, or null. @param {Here} u @param {{ lines: string[], files: string[] }} out @param {string} head */
function pushLowered(u, out, head) {
  for (const line of out.lines) u.log(line);
  if (!out.files.length) return null;
  const bad = gitSteps(u, u.t.worktree, [['add', '--', ...out.files], ['commit', '-q', '-m', `Lower the static baselines to the cloud run of ${head.slice(0, 8)}`], ['push', '-q', 'origin', u.t.branch]]);
  return bad ? `git ${bad.args[0]} of the lowered baselines failed: ${firstOf(bad.r.stderr || bad.r.stdout)}` : null;
}

/** The cloud tests at the PR's head, then its static baselines lowered; the held exit, or null. @param {Here} u @param {string} n */
async function lowerBaselines(u, n) {
  const { t } = u;
  const tested = await u.tests({ worktree: t.worktree, pr: n, repo: u.repo, local: u.local });
  if (tested.status !== 0) return held(u, n, { why: `the cloud tests at its head failed (exit ${tested.status})`, first: [`fix what the run names on ${t.branch}, in ${t.worktree}`] });
  const head = u.git(t.worktree, ['rev-parse', 'HEAD']).stdout.trim();
  const low = releaseStep(u, ['--lower', '--commit', head]);
  if (!low.out) return held(u, n, { why: `the static baselines were not lowered (${low.why})` });
  const unpushed = pushLowered(u, low.out, head);
  if (unpushed) return held(u, n, { why: unpushed });
  u.s.did.push(`the static baselines: ${low.out.files.length ? `${low.out.files.length} file(s) lowered and pushed` : 'nothing to lower'}`);
  return null;
}

/** What is left after a merged PR whose queue did not end clean. @param {Here} u @param {string} n @param {Release} r */
const queueLeft = (u, n, r) => [r.version ? `${u.pinned} node ${SYSTEM_DIR}/quality/prod-verify.mjs --version ${releasedAs(u, n, r)} --pr ${n}` : `${u.pinned} ${copyVerifyCommand({ version: u.stand.to, sha: mergedAt(u, n), pr: n, prefix: `${SYSTEM_DIR}/` })}`, 'do not run the queue again: the PR is merged'];

/** @param {Here} u @param {string} n @param {Release} r @param {{ status: number | null }} q */
function queueMerged(u, n, r, q) {
  u.s.did.push(`PR #${n}: released through the queue${q.status === 0 ? '' : `, then the queue exited ${q.status}`}`);
  if (q.status !== 0) u.s.left.push(...queueLeft(u, n, r));
  const code = machineStep(u, { worktree: u.t.worktree, branch: u.t.branch });
  return end(u, q.status === 0 ? code : code || 1);
}

/** The queue's exit and the PR's state decide. @param {Here} u @param {{ n: string, url: string }} pr @param {Release} r */
async function queued(u, { n, url }, r) {
  const q = await u.queue({ worktree: u.t.worktree, pr: n, repo: u.repo, local: u.local });
  const state = stateOf(u, n);
  if (state === 'MERGED') return queueMerged(u, n, r, q);
  if (state === 'OPEN') return held(u, n, { why: `the queue stopped (exit ${q.status}), not merged`, first: [`fix what the queue's "release stopped at" line names on ${u.t.branch}, in ${u.t.worktree}: run as it stands, the queue stops the same way`] });
  u.s.did.push(`PR #${n}: the queue exited ${q.status}, and the PR reads ${state}; the trial is kept`);
  u.s.left.push(`look at PR #${n} before anything else (${url}): do not run the queue again until it reads open and unmerged`, `once it is merged: ${u.again}`);
  return end(u, 1);
}

/** The queue merges, never this: its exit and the PR's state decide. @param {Here} u @param {string} n @param {string} url @param {Release} r @returns {Promise<number>} */
export async function releaseThroughQueue(u, n, url, r) {
  const lowered = r.baselines ? await lowerBaselines(u, n) : null;
  if (lowered != null) return lowered;
  if (!(u.o.yes || (await u.ask(`Release PR #${n} through the queue now? [y/N] `)))) return held(u, n, { why: 'left open, not released', code: 0 });
  return queued(u, { n, url }, r);
}

/** A marketplace's source in the Claude settings. @param {any} settings @param {string} marketplace */
const sourceOf = (settings, marketplace) => settings?.extraKnownMarketplaces?.[marketplace]?.source;

/** @param {any} settings @param {string} marketplace */
const pinRefOf = (settings, marketplace) => sourceOf(settings, marketplace)?.ref ?? null;

/** @param {{ migrated: { files: string[] } }} at @param {any} now @param {ReturnType<typeof catalog>} cat @param {string} to */
const pinnedAtTarget = (at, now, cat, to) => at.migrated.files.includes(CLAUDE_SETTINGS) && registered(now, cat) && pinRefOf(now, cat.marketplace) === pinRef(to);

/**
 * #2418: the trial's registration pinned at the target, and the pin differs from the one its branch started from; any other
 * write to the settings (the allow rules) is no pin. Read before the commit. @param {Here} u @param {{ worktree: string, migrated: { files: string[] } }} at
 */
export function pinWritten(u, at) {
  try {
    const cat = catalog();
    const now = readClaudeSettings(at.worktree);
    if (!pinnedAtTarget(at, now, cat, u.stand.to)) return false;
    const was = u.git(at.worktree, ['show', `HEAD:${CLAUDE_SETTINGS}`]);
    return was.status !== 0 || pinRefOf(JSON.parse(was.stdout), cat.marketplace) !== pinRefOf(now, cat.marketplace);
  } catch {
    return false;
  }
}

/** #2418: why a registration the trial carries is not pinned at the target, as the settings step said it. @param {Here} u @param {string} trialTree @returns {string[]} */
export function pinUnwritten(u, trialTree) {
  try {
    const left = pinPlugin(readClaudeSettings(trialTree), catalog(), u.stand.to);
    return left && !left.value ? [`the plugin's pin: not written in ${CLAUDE_SETTINGS}, since ${left.line}`] : [];
  } catch {
    return [];
  }
}

/** @param {Here} u @param {string} trialTree @param {{ scope: string, file: string }[]} at */
const scopesPlan = (u, trialTree, at) => (at.length ? refreshPlan({ root: u.root, to: u.stand.to, pinFrom: trialTree }) : null);

/** @param {any} stand @param {{ scope: string, file: string }[]} at @param {string[]} argv */
function scopesLine(stand, at, argv) {
  const command = copyText(['node', ...argv, ...(stand.down ? ['--rollback'] : [])]);
  return `the plugin, on at ${[...new Set(at.map((a) => a.scope))].join(' and ')} scope only (${at.map((a) => a.file).join(', ')}): ${CLAUDE_SETTINGS} registers it nowhere, so no session hook moves it to v${stand.to}; ${stand.down ? 'now, before main is pulled here (the older copy has no --to)' : 'once main is pulled here'}: ${command}, then a restart of the session`;
}

/** #2418: the plugin on at user or local scope only, which no project pin moves, with #2417's refresh to the target. @param {Here} u @param {string} trialTree @returns {string[]} */
export function outsideScopes(u, trialTree) {
  try {
    if (enables(readClaudeSettings(trialTree), catalog())) return [];
    const at = scopesOutside({ root: u.root, env: u.env });
    const plan = scopesPlan(u, trialTree, at);
    if (!plan?.argv) return [];
    return [scopesLine(u.stand, at, plan.argv)];
  } catch {
    return [];
  }
}

/** @param {string} trialTree @param {ReturnType<typeof catalog>} cat */
const marketplaceRepo = (trialTree, cat) => sourceOf(readClaudeSettings(trialTree), cat.marketplace)?.repo;

/** How a teammate's plugin goes down. @param {string} trialTree @param {boolean} moved @param {string} to */
function downHow(trialTree, moved, to) {
  const cat = catalog();
  const repo = marketplaceRepo(trialTree, cat);
  return !moved && fs.existsSync(path.join(trialTree, SYSTEM_DIR, 'lib/plugin-refresh.mjs')) ? `node ${SYSTEM_DIR}/lib/plugin-refresh.mjs --refresh --rollback` : `claude plugin marketplace remove ${cat.marketplace}, claude plugin marketplace add ${repo}@v${to}, then claude plugin install ${cat.key} in each project that had it`;
}

/**
 * #953: the machine step moves this machine's plugin down; no session hook moves one down, so a teammate's stays, which a
 * copy from the window on admits on its own minor line (#950 G6); one across a source move by hand, since the older refresh
 * leaves a marketplace another repository holds (#1969). @param {Here} u @param {string} trialTree @param {boolean} moved
 */
export function teammatesDown(u, trialTree, moved) {
  const [was, to] = [u.stand.from, u.stand.to];
  if (compareVersions(to, PLUGIN_WINDOW) >= 0 && lineOf(was) === lineOf(to)) return void u.s.did.push(`the plugin: the machine step moves this machine's accounts down to v${to}; a teammate's v${was} stays, which v${to} admits inside its ${lineOf(to)} line`);
  u.refresh = `each teammate, once they pull main: ${downHow(trialTree, moved, to)}, then a restart of their session (no session hook moves a plugin down, and v${to} waits on v${was}'s)`;
}

/** Step 7: never before the PR merged, so its trial goes whatever the step returns. @param {Here} u @param {Trial | null} at @returns {number} */
export function machineStep(u, at) {
  const code = machine(u, at);
  dropTrial(u, at, code);
  return code;
}

/** @param {Here} u @param {string} why */
function broke(u, why) {
  u.log(why);
  u.s.did.push(`the machine: FAILED (${why})`);
  u.s.left.push(`fix it, then: ${u.again}`);
  return 1;
}

/** @param {Here} u @param {string} away */
function machineSkipped(u, away) {
  const line = `the machine: skipped, this checkout is not a deployment here (${away})`;
  u.log(line);
  u.s.did.push(line);
  return 0;
}

/** 3 while something runs, the runtime's exit where it refuses, null where the step may run. @param {Here} u */
function machineUnready(u) {
  if (refuseIfRuns(u, "the machine step waits: the merge stands, and the dispatcher's next tick moves its worktree itself")) return runtimeRefused(u, u.again);
  u.s.left.push(`once nothing runs: ${u.again}`, ...unmoved(u));
  return 3;
}

/** The dispatcher's worktree moved, its activation run; a code where it failed. @param {Here} u */
function dispatcherMoved(u) {
  try {
    const c = config(u.env);
    const ran = versionOf(c.worktree);
    const moved = dispatcherStep(c, runner, { version: COPY_VERSION, home: u.home, deployment: u.deployment, env: u.env, keepNames: true, activate: (a) => u.activate({ ...a, run: u.run, keepNames: true, ...(u.atRoot ? { tag: `v${u.stand.to}` } : {}) }) });
    return { c, ran, moved, code: null };
  } catch (error) {
    return { c: null, ran: undefined, moved: null, code: broke(u, `the dispatcher's worktree: ${firstOf(error)}`) };
  }
}

/** @param {Here} u @param {any} c @param {any} moved */
function movedSaid(u, c, moved) {
  // #1045 C23: an activation that reached no release leaves the names its retry and the older loader still read.
  if (!moved.activation || ['activated', 'current'].includes(moved.activation.state)) u.stepped = c.worktree;
  for (const line of moved.lines) u.log(line);
  const notes = moved.lines.slice(moved.activation ? moved.activation.lines.length : 1);
  u.s.left.push(...notes.filter((/** @type {string} */ l) => l.includes('--install')));
}

/** @param {Here} u @param {Trial | null} at @param {{ c: any, ran: string | undefined, moved: any }} m */
function machineMoved(u, at, { c, ran, moved }) {
  movedSaid(u, c, moved);
  if (moved.activation) return activated(u, moved.activation, c.worktree);
  u.s.did.push(moved.lines[0]);
  // #2261: with no activation to run it, a rollback below 0.8.7 lays the pull back here.
  if (u.stand.down && compareVersions(String(u.stand.to), PULL_SINCE) < 0) u.s.did.push(...pullBack({ home: u.home, deployment: u.deployment, env: u.ticks }));
  return fromCopy(u, c.worktree, at, ran);
}

/** @param {Here} u @param {Trial | null} at @returns {number} */
export function machine(u, at) {
  const away = notDeployedHere(u);
  if (away) return machineSkipped(u, away);
  const unready = machineUnready(u);
  if (unready != null) return unready;
  const m = dispatcherMoved(u);
  if (m.code != null) return m.code;
  return machineMoved(u, at, m);
}

/** The copy of the release to install from: the worktree once on it, else the trial, else this checkout when current. @param {Here} u @param {string} worktree @param {Trial | null} at */
const copyFor = (u, worktree, at) => (versionOf(worktree) === u.stand.to ? worktree : (at?.worktree ?? (u.stand.current ? u.root : null)));

/** #581: from the last migrated version when no range is open, to the copy installed, never short of it. @param {Here} u @param {string | undefined} ran */
const rangeFrom = (u, ran) => u.pending?.from ?? readLedger(u.ledger()).migrated ?? ran ?? u.stand.from;

/**
 * A dispatcher's worktree from before the controller: moved, then migrated from a copy of the release.
 * @param {Here} u @param {string} worktree @param {Trial | null} at @param {string | undefined} ran @returns {number}
 */
function fromCopy(u, worktree, at, ran) {
  const copy = copyFor(u, worktree, at);
  if (!copy) return broke(u, `the watchdog: no copy of ${u.stand.to} to install it from (the dispatcher's worktree is not on ${u.stand.to}, and this checkout's copy is on ${u.from}): pull main here, then ${u.again}`);
  return migrateFrom(u, copy, { from: rangeFrom(u, ran), to: versionOf(copy) ?? u.stand.to }, worktree);
}

/**
 * The copy's own machine step, then the ledger closed at its version and the dispatcher's worktree's health check (#948).
 * @param {Here} u @param {string} copy @param {import('../lib/update-migrations.mjs').Range} range @param {string} worktree
 */
function migrateFrom(u, copy, range, worktree) {
  const m = installFrom(u, path.join(copy, systemFolderOf(copy)), range);
  for (const line of m.lines) u.log(line);
  u.s.did.push(...m.did);
  u.s.left.push(...m.left);
  if (!m.ok) return broke(u, m.why ?? 'the machine step failed');
  keepMigrated(u.ledger(), range.to);
  deferred(u, worktree, healthOf(u, worktree));
  return 0;
}

/** @param {Here} u @param {string} worktree */
function healthOf(u, worktree) {
  const h = checkHealth({ wt: worktree, run: u.run, env: machineEnv(u, worktree) });
  if (h) {
    for (const line of h.lines) u.log(line);
    healthSaid(u, h);
  }
  return h;
}

/** @param {Here} u @param {string} worktree */
const machineEnv = (u, worktree) => ({ ...u.env, HOME: u.home, RT_DEPLOYMENT: u.deployment ?? '', DISPATCH_WORKTREE: worktree });

/** #951 G8: an installed copy already current, perhaps by a tick, gets its health check and what the tick leaves; never under --check. @param {Here} u */
export function settle(u) {
  if (notDeployedHere(u)) return;
  let wt;
  try {
    wt = config(u.env).worktree;
    if (whatRuns({ home: u.home, env: u.env, deployment: u.deployment }).length) {
      u.s.left.push(`the shared Gemini job: not synced while something runs here; once nothing runs: ${u.atRoot ? 'node train/update.mjs' : `node ${SYSTEM_DIR}/train/update.mjs`}`);
      return;
    }
  } catch (error) {
    u.s.did.push(`the shared Gemini job: not synced (${firstOf(error)})`);
    return;
  }
  deferred(u, wt, healthOf(u, wt));
}

/** @param {Here} u @param {Said | undefined} r */
const logLines = (u, r) => {
  for (const line of r?.lines ?? []) u.log(line);
};

/** @param {Here} u @param {string} worktree */
function jobSynced(u, worktree) {
  const r = u.sync({ worktree, env: machineEnv(u, worktree) });
  logLines(u, r);
  if (r?.ok) u.s.did.push(`the shared Gemini job: ${r.line}`);
  else if (r) u.s.left.push(`the shared Gemini job: ${r.line}; once fixed: node ${path.join(worktree, systemFolderOf(worktree), JOB_SYNC)}, or the next plain update.mjs`);
}

/** #956 D4: the factory's own update only, never a product's, a tick's or activate.mjs's. @param {Here} u @param {string} worktree */
function receiverDeployed(u, worktree) {
  const d = u.atRoot ? u.receiver({ worktree, env: machineEnv(u, worktree), repo: u.repo, version: u.stand.to }) : null;
  if (d?.ok) u.s.did.push(`the telemetry receiver: ${d.line}`);
  else if (d) u.s.left.push(`the telemetry receiver: ${d.line}; once fixed, the next plain node train/update.mjs deploys it`);
}

/**
 * #951 D3: the resources a tick leaves for this person's command, from the installed copy, only after a passing health check.
 * @param {Here} u @param {string} worktree @param {import('./activate.mjs').Health | null} h
 */
function deferred(u, worktree, h, down = u.stand.down) {
  if (down) return void u.s.did.push('the shared Gemini job: left as it is, a rollback keeps the newer job (expand, then contract)');
  if (h?.verdict !== VERDICTS.passed) return void u.s.did.push(`the shared Gemini job: left as it is, ${h ? 'the health check did not pass' : 'the installed copy has no health check'}`);
  jobSynced(u, worktree);
  receiverDeployed(u, worktree);
}

/** @param {Here} u @param {import('./activate.mjs').Health} h */
function healthSaid(u, h) {
  u.s.did.push(`the health check: ${h.line.replace(/^health: /, '')}`);
  if (h.verdict === 'health_failed' && h.paused === 'held') u.s.left.push(`the dispatcher is paused by its health check: fix what it names; a newer release whose check passes clears it, or ${SYSTEM_DIR}/train/dispatch.sh --resume`);
}

/** @param {Here} u @param {import('./activate.mjs').Activation} r */
function activationSaid(u, r) {
  const line = r.lines.filter((l) => l.startsWith('activation: ')).at(-1) ?? `activation: ${r.state}`;
  u.s.did.push(`the machine: ${line.slice('activation: '.length)}`, ...r.did);
  u.s.left.push(...r.left);
  if (r.health) healthSaid(u, r.health);
}

/** @param {Here} u @param {import('./activate.mjs').Activation} r */
function activationFailed(u, r) {
  if (r.code === 3) {
    u.s.left.push(`once nothing runs: ${u.again}`, ...unmoved(u));
    return 3;
  }
  u.s.left.push(`fix what the activation names, then: ${u.again}`);
  return 1;
}

/** Whether the dispatcher's worktree is short of the target: a rollback's other than it, an update's below it. @param {Here} u @param {boolean} down @param {string} version */
const shortOf = (u, down, version) => (down ? u.stand.down && version !== u.stand.to : compareVersions(version, u.stand.to) < 0);

/** @param {import('./activate.mjs').Activation} r @param {string | null | undefined} migrated @param {string} version */
const migratedAlready = (r, migrated, version) => r.state !== 'current' || (migrated && compareVersions(migrated, version) >= 0);

/** @param {Here} u @param {import('./activate.mjs').Activation} r @param {string} worktree */
const healthFor = (u, r, worktree) => r.health ?? (r.state === 'current' ? healthOf(u, worktree) : null);

/** @param {Here} u @param {import('./activate.mjs').Activation} r @param {{ worktree: string, version: string, down: boolean }} o */
function activatedAt(u, r, { worktree, version, down }) {
  const migrated = readLedger(u.ledger()).migrated;
  if (migratedAlready(r, migrated, version)) return (deferred(u, worktree, healthFor(u, r, worktree), down), 0);
  return migrateFrom(u, worktree, { from: u.pending?.from ?? migrated ?? version, to: version }, worktree);
}

/**
 * The controller migrated, installed and recorded the release, or rolled it all back (#934): no ledger is written after it. A
 * release it finds current whose machine step never passed (moved there by a tick from before 0.7.24) is migrated here, from its own copy.
 * @param {Here} u @param {import('./activate.mjs').Activation} r @param {string} worktree @returns {number}
 */
function activated(u, r, worktree) {
  activationSaid(u, r);
  if (r.code !== 0) return activationFailed(u, r);
  const version = String(r.version);
  const down = rolledBack(u, r, version);
  if (shortOf(u, down, version)) return broke(u, `the dispatcher's worktree is on origin/main's ${version}, not ${u.stand.to}: ${u.stand.to} is not on main yet`);
  return activatedAt(u, r, { worktree, version, down });
}

/** @param {import('./activate.mjs').Activation} r @param {string} from @param {string} version */
const belowRan = (r, from, version) => [r.from?.version, from].some((v) => v != null && compareVersions(v, version) > 0);

/**
 * #1045 L14: a revert merged by hand, run with no range and no --to: a release below the one the machine ran, or below this
 * checkout's, is the rollback the summary then reads. @param {Here} u @param {import('./activate.mjs').Activation} r @param {string} version
 */
function rolledBack(u, r, version) {
  if (u.stand.down) return true;
  const down = !u.pending && !u.o.to && belowRan(r, u.stand.from, version);
  if (down) Object.assign(u.s, { down, to: version });
  return down;
}

/** @param {{ status: number | null }} p @param {any} out */
const installedOk = (p, out) => p.status === 0 && out?.ok === true;

/** @param {any} out @param {number | null} status */
const installedSaid = (out, status) => {
  const o = out ?? {};
  return { did: o.did ?? [], left: o.left ?? [], why: o.why ?? `exit ${status}` };
};

/**
 * The copy's own migration and install as its child, or this updater's install where it has none (a downgrade).
 * @param {Here} u @param {string} source @param {import('../lib/update-migrations.mjs').Range} range @returns {import('./update-migrate.mjs').Installed}
 */
function installFrom(u, source, range) {
  const tool = path.join(source, MIGRATE);
  if (!fs.existsSync(tool)) return installMachine({ source, home: u.home, deployment: u.deployment, env: u.env, run: u.run });
  // #950: it holds the plugin's refresh, which no outer kill may stop between its removal and its restore; each of its steps bounds itself.
  const p = u.run(process.execPath, [tool, '--machine', ...rangeArgs(range, range.to)], { env: { ...u.env, ...u.claudeHome, RT_DEPLOYMENT: u.deployment ?? '' }, ...REFRESH_UNKILLED });
  const lines = p.stdout.trim().split('\n');
  const out = lastJson(lines);
  if (out === undefined) return { ok: false, lines, did: [], left: [], why: `${tool} printed no JSON line (exit ${p.status}): ${firstOf(p.stderr || p.stdout)}` };
  return { ok: installedOk(p, out), lines: lines.slice(0, -1), ...installedSaid(out, p.status) };
}

/** @param {Here} u @param {Trial} at @param {{ gone: { ok: boolean, lines: string[] }, remote: { stderr: string }, remoteOk: boolean }} o */
function goneSaid(u, at, { gone, remote, remoteOk }) {
  for (const line of gone.lines) u.log(line);
  u.log(remoteOk ? `the remote branch ${at.branch} is gone` : `the remote branch ${at.branch} stays (${firstOf(remote.stderr)})`);
  u.s.did.push(`the trial: ${gone.ok && remoteOk ? 'removed, with its branch here and on origin' : 'not all removed'}`);
}

/** @param {Here} u @param {{ at: Trial, gone: { ok: boolean, lines: string[] }, remoteOk: boolean, inside: boolean }} o */
function goneLeft(u, { at, gone, remoteOk, inside }) {
  /** @type {string[]} */
  const first = [];
  if (!gone.ok) first.push(...gone.lines.filter((l) => l.startsWith('not removed')));
  if (!remoteOk) first.push(`git -C ${quote(u.base)} push origin --delete ${quote(at.branch)}`);
  if (inside) first.push(`this run's folder was the trial, now removed: cd ${quote(u.base)}`);
  return first;
}

/** The trial removed here and on origin; what is left of it. @param {Here} u @param {Trial} at */
function trialGone(u, at) {
  const inside = real(u.root) === real(at.worktree);
  const gone = discard({ repo: u.base, worktree: at.worktree, branch: at.branch, run: u.run });
  const remote = u.git(u.base, ['push', '-q', 'origin', '--delete', at.branch]);
  const remoteOk = remote.status === 0 || /remote ref does not exist/.test(remote.stderr);
  goneSaid(u, at, { gone, remote, remoteOk });
  return goneLeft(u, { at, gone, remoteOk, inside });
}

/** Its lines go first in what is left: the rest runs from the primary checkout on main: #666 @param {Here} u @param {Trial | null} at @param {number} code */
function dropTrial(u, at, code) {
  const first = at ? trialGone(u, at) : [];
  if ((at || u.pending) && versionOf(u.base) !== u.stand.to) behindMain(u, first, code);
  u.s.left.unshift(...first);
}

/** #1032: the hook moves only a checkout on main, and only to the commit this machine's activation record names (#935). @param {Here} u */
function hookMoves(u) {
  const recorded = readActivation(u.home, u.deployment)?.sha;
  return typeof recorded === 'string' && recorded === u.git(u.base, ['rev-parse', '-q', '--verify', 'origin/main^{commit}']).stdout.trim() && u.git(u.base, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim() === 'main' && hookFollows(u);
}

/** @param {Here} u */
const hookSaid = (u) => `your checkout: the session hook moves it to origin/main at the next session start (RT_PRIMARY_FOLLOWS_MAIN=yes); until then its check reads ${versionOf(u.base) ?? 'the old copy'}`;

/** #2541: the catch-up, where this checkout holds it and its deployment is this machine's: it moves the checkout to main, among the rest. @param {Here} u */
function finishLine(u) {
  const tool = path.posix.join(systemFolderOf(u.base), 'train/catch-up.mjs');
  if (notDeployedHere({ ...u, root: u.base }) || !fs.existsSync(path.join(u.base, tool))) return null;
  return `${FINISH}, whose copy is not ${u.stand.to} yet (its check reads the old copy until then): press Finish update on the upgrade screen, or run: ${copyText(['node', tool, '--to', u.stand.to], u.base)}`;
}

/** @param {Here} u @param {string[]} first @param {number} code */
function behindMain(u, first, code) {
  const pull = `git -C ${quote(u.base)} checkout main && git -C ${quote(u.base)} pull --ff-only origin main`;
  // #1045 L13: the older copy's updater lacks the rollback's steps.
  if (u.stand.down && code !== 0) first.push(`do not pull main yet: retry this machine's rollback from this checkout as it is, whose ${u.from} updater carries the rollback's steps; once it has passed: ${pull}`);
  else if (code === 0 && hookMoves(u)) u.s.did.push(hookSaid(u));
  else first.push((code === 0 && !u.s.down && finishLine(u)) || `pull main into your checkout, whose copy is not ${u.stand.to} yet (its check reads the old copy until then): ${pull}`);
}
