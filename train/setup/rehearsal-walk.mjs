// @ts-check
// #958: the bridge walk, a checkout installed at the pre-bridge release, updated to the bridge, a candidate whose smoke fails
// pushed to main for the bridge's controller to refuse, then updated to the candidate.
import fs from 'node:fs';
import path from 'node:path';

import { SYSTEM_DIR } from '../../ci/copy-integrity.mjs';
import { FIRST_ARTIFACT, versionAt } from '../../ci/copy-refresh.mjs';
import { dispatcherWorktree } from '../../lib/files.mjs';
import { ROLLBACK_FLOOR } from '../update-changes.mjs';
import { FINISH } from '../update-run.mjs';
import { checkRed, profileEnv } from './rehearsal-machine.mjs';
import { bad, follow, lastLine, leftIn, ok, runTool, TO_MAIN, tried, waiting } from './rehearsal-repos.mjs';

/**
 * @typedef {import('./rehearsal.mjs').Ctx} Ctx
 * @typedef {import('./rehearsal.mjs').Repo} Repo
 * @typedef {import('./rehearsal.mjs').Said} Said
 */

/** #958: the pre-bridge release, then the bridge, whose controller (#933) activates a release only once its smoke passes. */
export const BRIDGE_WALK = Object.freeze([FIRST_ARTIFACT, ROLLBACK_FLOOR]);
export const WALK_RUNGS = Object.freeze(['bridge', 'inject', 'candidate', 'remove']);
/** Only the smoke imports it, so a candidate it breaks passes every step of the activation before the smoke. */
const BROKEN = path.join(SYSTEM_DIR, 'cloud-reviewer', 'car-report.mjs');
const INJECTED = "throw new Error(\"the rehearsal's injected activation failure (#958)\");\n";
const UPDATE_MS = 3 * 60 * 60_000;
/** #1032: an updater from before it asks for this pull, which the rung makes as the session hook does since. */
const PULL = 'pull main into your checkout';
/** #1052: N's updater from before #1032 asks for the pull and each person's plugin refresh, which the session hook takes over since; #2541: the catch-up makes that pull. */
export const HOOKS = Object.freeze([PULL, FINISH, "once main is pulled, each person's plugin to v"]);

/** @param {Ctx} c @param {Repo} repo */
const cloneOf = (c, repo) => path.join(c.scratch, repo.name);
/** #1063: the walk, a release check's alone, on the repository's own machine. @param {Ctx} c @param {Repo} repo */
const envOf = (c, repo) => profileEnv(c, repo, 'profile');
/** @param {Ctx} c @param {Repo} repo @param {string[]} args */
const git = (c, repo, args) => c.io.run('git', ['-C', cloneOf(c, repo), ...args], { env: envOf(c, repo) });
/** @param {Ctx} c */
const walkOf = (c) => c.state.system?.walk ?? BRIDGE_WALK;

/** What the dispatcher's worktree runs: its release and its commit. @param {Ctx} c @param {Repo} repo */
function installed(c, repo) {
  const wt = dispatcherWorktree(cloneOf(c, repo), repo.name);
  return { wt, version: versionAt(path.join(wt, SYSTEM_DIR, 'VERSION')), head: c.io.run('git', ['-C', wt, 'rev-parse', 'HEAD'], { env: envOf(c, repo) }).stdout.trim() };
}

/** A tool of the installed release, from its worktree, as dispatch.sh runs it. @param {Ctx} c @param {Repo} repo @param {string} wt @param {string} rel @param {string[]} args */
const fromInstalled = (c, repo, wt, rel, args) => runTool(c, path.join(wt, SYSTEM_DIR), rel, args, { cwd: wt, env: { ...envOf(c, repo), DISPATCH_WORKTREE: wt } });

/**
 * One step of the walk, the clone's own update.mjs: the dispatcher's worktree activated at `to`, the check green. The lines an
 * updater from before #1032 leaves for the session hook are listed in the report, never ❌; any other line left for a person is ❌,
 * the candidate's machine step's among them. @param {Ctx} c @param {Repo} repo @param {string} from @param {string} to @param {string} rung @returns {Said}
 */
function walked(c, repo, from, to, rung) {
  const dir = cloneOf(c, repo);
  const own = (/** @type {string} */ rel, /** @type {string[]} */ args, /** @type {number | undefined} */ timeoutMs = undefined) => runTool(c, path.join(dir, SYSTEM_DIR), rel, args, { cwd: dir, timeoutMs, env: envOf(c, repo) });
  const r = own('train/update.mjs', ['--to', `v${to}`, '--source', String(c.state.system?.repo), '--yes'], UPDATE_MS);
  const left = ((repo.lines ??= {})[rung] = leftIn(r.stdout));
  const theirs = left.filter((l) => !HOOKS.some((h) => l.startsWith(h)));
  if (theirs.length) return bad(`update.mjs --to v${to} --yes left ${theirs.length} step(s) for a person besides the lines the session hook takes over, listed below: ${theirs[0]}`);
  if (r.status !== 0) return bad(`update.mjs --to v${to} --yes exit ${r.status}: ${lastLine(r)}`);
  const why = follow(c, dir, envOf(c, repo));
  if (why) return bad(why);
  const { version } = installed(c, repo);
  if (version !== to) return bad(`update.mjs --to v${to} exit 0, and the dispatcher's worktree runs ${version ? `v${version}` : 'no release'}`);
  const red = checkRed(c, own('train/deployment.mjs', ['--check', '--root', dir]));
  if (red) return bad(`the check at v${to}: ${red}`);
  return ok(`update.mjs --to v${to} --yes from v${from}: the dispatcher's worktree activated at v${to}, the check green${left.length ? '; the lines the session hook takes over, its pull made by the rung, listed below' : ''}`);
}

/**
 * The injected candidate, on main once, as a merge brings a release there; the commit the worktree ran then is kept with it.
 * @param {Ctx} c @param {Repo} repo @param {string} over @returns {string | null} why not
 */
function pushBroken(c, repo, over) {
  if (repo.injected) return null;
  fs.appendFileSync(path.join(cloneOf(c, repo), BROKEN), INJECTED);
  for (const args of [['commit', '-q', '-m', 'A candidate whose smoke fails, injected by the rehearsal (#958)', '--', BROKEN], TO_MAIN]) {
    const r = git(c, repo, args);
    if (r.status !== 0) return `git ${args[0]} of the injected candidate: ${lastLine(r)}`;
  }
  repo.injected = { sha: git(c, repo, ['rev-parse', 'HEAD']).stdout.trim(), over };
  c.save();
  return null;
}

/** The injected candidate reverted on main, its revert made once. @param {Ctx} c @param {Repo} repo @returns {string | null} why not */
function revertBroken(c, repo) {
  const held = fs.readFileSync(path.join(cloneOf(c, repo), BROKEN), 'utf8').includes(INJECTED);
  for (const args of [...(held ? [['revert', '--no-edit', String(repo.injected?.sha)]] : []), TO_MAIN]) {
    const r = git(c, repo, args);
    if (r.status !== 0) return `git ${args[0]} of the injected candidate: ${lastLine(r)}`;
  }
  return null;
}

/**
 * The bridge's controller, run as a tick runs it, refuses the injected candidate at its smoke; the installed release stays and
 * runs a dry tick; then main takes the candidate out again. @param {Ctx} c @param {Repo} repo @returns {Said}
 */
function inject(c, repo) {
  const was = installed(c, repo);
  if (was.version !== walkOf(c)[1]) return bad(`the dispatcher's worktree runs ${was.version ? `v${was.version}` : 'no release'}, not the bridge, v${walkOf(c)[1]}`);
  const pushed = pushBroken(c, repo, was.head);
  if (pushed) return bad(pushed);
  const over = String(repo.injected?.over);
  const a = fromInstalled(c, repo, was.wt, 'train/activate.mjs', ['--check']);
  if (a.status === 3) return waiting(`the activation waits for what runs here (${lastLine(a)}): --release-check again`);
  const got = tried(() => JSON.parse(a.stdout.trim().split('\n').at(-1) ?? ''));
  if (got?.state !== 'failed' || got.step !== 'smoke') return bad(`the injected candidate was not refused at its smoke: activate.mjs --check exit ${a.status}, ${got?.state ? `${got.state}${got.step ? ` at ${got.step}` : ''}` : lastLine(a)}`);
  const now = installed(c, repo);
  if (now.head !== over) return bad(`the activation failed, and the dispatcher's worktree is at ${now.head.slice(0, 8) || 'no commit'}, not at ${over.slice(0, 8)}, where the injection found it`);
  const dry = fromInstalled(c, repo, was.wt, 'train/dispatch.mjs', ['--dry-run']);
  if (dry.status !== 0) return bad(`dispatch.mjs --dry-run on the installed v${was.version}: exit ${dry.status}: ${lastLine(dry)}`);
  const reverted = revertBroken(c, repo);
  if (reverted) return bad(reverted);
  return ok(`a candidate whose smoke fails, pushed to main: the bridge's controller refused it at the smoke, v${was.version} stays installed at ${over.slice(0, 8)} and runs dispatch.mjs --dry-run, the candidate reverted on main`);
}

/** @type {Record<string, (c: Ctx, repo: Repo) => Said>} */
export const WALK = {
  bridge: (c, repo) => walked(c, repo, walkOf(c)[0], walkOf(c)[1], 'bridge'),
  inject,
  candidate: (c, repo) => walked(c, repo, walkOf(c)[1], String(c.state.system?.target), 'candidate'),
};
