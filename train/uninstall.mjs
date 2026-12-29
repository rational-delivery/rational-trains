#!/usr/bin/env node
// @ts-check
// node <a checkout of the system>/train/uninstall.mjs --root <product> [--dry-run] [--remove-product] [--keep-journal] [--drop-edits]
// node <a checkout of the system>/train/uninstall.mjs --root <product> --obsolete <where it moved> [--dry-run]   in place of the removal (#2420)
//   this machine's side of the product's deployment, then one commit on a branch removing the copy; exit 0 done,
//   1 a step failed, 2 refused (nothing written), 3 something runs (nothing written), 64 usage
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { COPY_FILE, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { socketsOf } from './arrival.mjs';
import { firstLine, quote, runner, withUserBus } from '../lib/command-result.mjs';
import { conductorSessions, socketFor } from './conductor-pane.mjs';
import { closeFinished } from './dispatch.mjs';
import { removePull } from './journal-pull-schedule.mjs';
import { lockOf, onMac, placesOf, TAG, taggedLines, uninstall as unschedule, withoutCronLine } from './dispatch-cron.mjs';
import { linesOf, readSchedule } from '../lib/schedule.mjs';
import { hubRecord, installHub, removeHub, twLinked, twPlaces, WATCHDOG_FILES, WATCHDOG_NODE, watchdogPlaces } from './machine.mjs';
import { lineRunsIn, masked } from './watch/schedule-line.mjs';
import { uninstall as guardOut } from './push-guard.mjs';
import { sideLabel } from './setup/bootstrap.mjs';
import { gateAccounts } from './setup/claude-accounts.mjs';
import { ANNOUNCE_TOOLS, factoryRules, withoutRules } from './setup/claude-settings.mjs';
import { catalog, CLAUDE_SETTINGS, changeLines, readClaudeSettings, ruledIn, skillsIn, withoutPlugin, writeClaudeSettings } from '../lib/plugin-settings.mjs';
import { releasedTemplates } from './setup/templates.mjs';
import { defaultAccount } from './usage.mjs';
import { DROP_EDITS, dropLaid, laidForHub, laidRefusal, nextSupplier, pinnedAt, pinnedLines, shippedSkills, skillsRefusal, unignored } from './uninstall-pin.mjs';
import { guardOf, heldBack, lockHeld, SANDBOX, worktreesOf } from './worktree-reaper.mjs';
import { loadConfig } from '../lib/config.mjs';
import { markObsolete, movedWords, OBSOLETE_FILE, obsoleteOf, predating, SKIPPERS } from '../lib/deployment-obsolete.mjs';
import { listed, listPlugins, servesHere } from '../lib/plugin-version.mjs';
import { activationLock, conductorsDir, DEPLOYMENTS_DIR, dispatcherWorktrees, INSTALL_FILE, installOf, keyed, markRemoved, named, OLD_CACHES, readJson, refuseRealHome, stateDir, stateRoot, upgradeLock, whatRuns } from '../lib/files.mjs';
import { tokenCacheDir } from '../lib/gcloud.mjs';
import { PROCESSED } from '../lib/inbox.mjs';
import { agentFile, labelOf, unloadAgent } from '../lib/launchd.mjs';
import { tryHold } from '../lib/lock.mjs';
import { processCwds } from '../lib/platform.mjs';
import { holdsPath, LOCKS, LOG as REFRESH_LOG } from '../lib/plugin-refresh.mjs';
import { doorbellTrain, processesUnder } from '../lib/processes.mjs';
import { AFTER_LOG, REFRESH_LOG as SESSION_REFRESH_LOG } from '../lib/session-hook.mjs';
import { applyHook, hookPlan, MARK } from '../lib/session-hook-install.mjs';
import { ENV_FILE, inboxSpec, LOCAL_FILES, loadSettings, localFilesOf, MACHINE_DIR, MACHINE_NAMES, machinePath, OLD_MACHINE_NAMES, parseRemote, primaryCheckout, PRODUCT_FILE, readIfThere } from '../lib/settings.mjs';
import { applyPointers, configFolders, dispatcherSystems, MARKER, pointerPlan, writePointers } from '../lib/skill-pointers.mjs';
import { skillOf, SKILLS_HOST } from '../lib/skills.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { sourceOf, systemRoot } from '../lib/system-root.mjs';
import { copyWord, rtVersion } from '../lib/version.mjs';
import { nightlyScripts } from '../lib/test-executor/schedule.mjs';
import { LOCK as JOURNAL_LOCK } from '../quality/journal-install.mjs';
import { worktreePrefix } from '../quality/sessions.mjs';
import { machineFile, outboxDir } from '../quality/telemetry.mjs';

export const ENV_EXAMPLE = 'rational-trains.env.example';
export const BRANCH = `${SYSTEM_DIR}/uninstall`;
/** #436 G1: the journal and the databases stay; only these, never the folder, go. */
export const DISPOSABLE = /^(?:(?:heartbeat|lanes|doorbell)-\d+\.json|heartbeat-\d+\.done\.json|todo-written\.json|dispatch-(?:paused|state)\.json|dispatch-(?:tick|pause)\.lock|health\.json|host-clock\.json|host-sleeps\.jsonl|train-(?:signal|inputs)\.json|train-inputs\.read|go-config\.json|snapshot\.json|migration-ledger\.json|snapshot\.write\.lock|(?:waits|health)-told\.json|health-memory\.json|session-hook-held\.json|pending-names\.json|update-migrations(?:\.left)?\.json|activation\.json|setup-answers\.json|settings-digest\.json|review-rounds-active\.json|test-reach\.json|doorbell-\d+\.(?:owner\.json|read\.json|lock)|(?:lane-watch|reviewer-push)-\d+\.json|dispatch-lock\.json|journal-pull\.json|ops-center\.json|cloud-commands\.sh|self-wait-watch\.json|push-requests|upgrade(?:-run)?\.log)$/;
/** What the state folder keeps on purpose: every database, the test runs' reports, the session hook's logs, the person's diagnostic bundles, the lanes' briefs (#2340), and what a reinstall that keeps the records carries on with (#1991: a clean start drops the Codex answer). */
export const KEPT = /^(?:.+\.db(?:-wal|-shm)?|reports|codex-choice\.json|board-attempt\.json|diagnostic-bundle-.+\.json|(?:primary-after-move|plugin-refresh)\.log|lane-briefs)$/;
/** In the state root, every deployment's: named by the last one's removal (#668). */
export const MACHINE_OWN = /^(?:(?:leases|state)\.db(?:-wal|-shm)?|release(?:-[a-z0-9._-]+-[0-9a-f]{16})?\.lock(?:\.json)?|usage-cache\.json)$/;
/** A lane's sandbox (#680), which the uninstall's own clean-tree check leaves to the worktree step. */
const SANDBOXES = '.claude/worktrees';
/** How long a closed conductor's processes are given to end before their worktrees are judged (#670). */
const SETTLE_MS = 10_000;
/** #1107: a finished train's conductor silent this long is idle; the uninstall does not wait the dispatcher's 15 minutes. */
const IDLE_MINUTES = 1;
const GATE_WAITS = 'gate-waits';
/** tw's loop for one deployment, as train/watch/tw's `loop` writes it, and the view it runs. */
const TW_LOOP = /\bwhile true; do RT_DEPLOYMENT=(\S*) .*\/train\/watch\/train-watch\b/;
const TW_VIEW = /\/train\/watch\/train-watch$/;
/** train/watch/tw's own tmux server. */
const TW_SOCKET = 'watch';
const USAGE = 'usage: node <a checkout of the system>/train/uninstall.mjs --root <product> [--dry-run] [--remove-product] [--keep-journal] [--drop-edits] | --root <product> --obsolete <where it moved> [--dry-run]';

/** @typedef {typeof runner} Run */

/** @param {string} root @param {string[]} args */
function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: String(r.stderr ?? r.error ?? '').trim().split('\n')[0] };
}

/** @param {string} root @param {{ product?: boolean, dropEdits?: boolean, home: string }} o @returns {string | null} why the uninstall cannot run */
function repoRefusal(root, { product = false, dropEdits = false, home }) {
  try {
    for (const p of [home, root]) refuseRealHome(p);
  } catch (error) {
    return String(/** @type {Error} */ (error).message);
  }
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok || fs.realpathSync(top.out) !== fs.realpathSync(root)) return `${root} is not a git checkout's root`;
  if (fs.realpathSync(root) === systemRoot()) return "it is the system's own checkout: --root names the product's";
  if (git(root, ['status', '--porcelain', '--untracked-files=all', '--', '.', `:(exclude)${SANDBOXES}`]).out) return 'its tree has uncommitted changes or untracked files: commit, stash or move them first';
  const refusal = laidRefusal(root, dropEdits) ?? skillsRefusal(root, home);
  if (refusal) return refusal;
  return repoRemovals(root, { product, home }).length && git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`]).ok ? `the branch ${BRANCH} is there already` : null;
}

/** What the commit removes: the product file only when asked. @param {string} root @param {{ product: boolean, home: string }} o @returns {string[]} */
function repoRemovals(root, { product, home }) {
  const has = (/** @type {string} */ rel) => Boolean(fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false }));
  const shipped = shippedSkills(root, home);
  const skills = [...shipped.map((name) => `${SKILLS_HOST}${name}`), ...obsoleteSkills(root, shipped).gone];
  const origin = parseRemote(git(root, ['remote', 'get-url', 'origin']).out);
  const label = sideLabel(root, origin?.name ?? 'product');
  const templates = releasedTemplates(root, label);
  const tracked = new Set(git(root, ['ls-files']).out.split('\n'));
  const isTracked = (/** @type {string} */ rel) => tracked.has(rel) || [...tracked].some((f) => f.startsWith(`${rel}/`));
  return [SYSTEM_DIR, COPY_FILE, PIN_FILE, ENV_EXAMPLE, ...skills, ...templates, ...(product ? [PRODUCT_FILE] : [])].filter((rel) => has(rel) && isTracked(rel));
}

/**
 * #1393: the host copies of skills HEAD's history once shipped and the copy no longer does. A file goes only where the copy's
 * source once held its exact bytes at its path; a folder goes whole only when every file of it does.
 * @param {string} root @param {string[]} shipped @returns {{ gone: string[], kept: string[] }}
 */
function obsoleteSkills(root, shipped) {
  const source = `${SYSTEM_DIR}/skills/`;
  const lines = (/** @type {string[]} */ args) => git(root, ['-c', 'core.quotePath=false', ...args]).out.split('\n');
  const once = new Set(lines(['log', 'HEAD', '--full-history', '--format=', '--raw', '--no-abbrev', '--no-renames', '--', source]).flatMap((l) => /^:\S+ \S+ \S+ (\S+) [^D]\S*\t(.+)$/.exec(l)?.slice(1).reverse().join('\0') ?? []));
  const names = new Set([...once].map((k) => k.slice(source.length).split('/')[0]).filter((n) => !shipped.includes(n)));
  const host = git(root, ['ls-files', '-s', '-z', '--', SKILLS_HOST]).out.split('\0').flatMap((l) => {
    const [, blob, rel] = /^\d+ (\S+) \d+\t(.+)$/s.exec(l) ?? [];
    return rel && names.has(String(skillOf(rel))) ? [{ rel, name: String(skillOf(rel)), ok: once.has(`${source}${rel.slice(SKILLS_HOST.length)}\0${blob}`) }] : [];
  });
  const whole = [...names].filter((n) => host.some((f) => f.name === n) && host.every((f) => f.name !== n || f.ok));
  return {
    gone: [...whole.map((n) => `${SKILLS_HOST}${n}`), ...host.filter((f) => f.ok && !whole.includes(f.name)).map((f) => f.rel)],
    kept: host.filter((f) => !f.ok).map((f) => f.rel),
  };
}

/**
 * The deployment this checkout is on this machine, or why it is none (rt#394: a sibling worktree of another repository is not ours).
 * @param {{ root: string, env: NodeJS.ProcessEnv, home: string }} o
 */
function ownDeployment({ root, env, home }) {
  const primary = primaryCheckout(root) ?? root;
  if (![root, primary].some((d) => fs.existsSync(path.join(d, ENV_FILE)))) return { away: `no ${ENV_FILE}` };
  const deployment = /** @type {string | null} */ (loadSettings({ env, root, repoRoot: root }).get('deployment') ?? null);
  const c = /** @type {any} */ (Object.defineProperties({ env, home, crontab: env.DISPATCH_CRONTAB || 'crontab' }, Object.getOwnPropertyDescriptors(placesOf({ env, home, checkout: () => primary, deployment }))));
  const wt = /** @type {string} */ (c.worktree);
  // #494: both its names, the old one's while a machine still has it.
  const wts = env.DISPATCH_WORKTREE ? [wt] : dispatcherWorktrees(primary, deployment);
  const common = (/** @type {string} */ dir) => git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).out;
  // #580: a rerun after a failed step finds the worktree gone and still owes the rest, keyed on the env file's deployment.
  const foreign = wts.find((w) => fs.existsSync(w) && (!common(root) || common(w) !== common(root)));
  if (foreign) return { away: `${foreign} is not a worktree of this repository` };
  return { deployment, primary, c, wt, wts };
}

/** #1340: the journal's pull taken out, its dataset's entry handed to another deployment's copy or removed. @returns {boolean} failed, this step's or before it */
function pullSide({ deployment, home, crontab, run, dry, say, failed }) {
  try {
    for (const line of removePull({ home, deployment, run, crontab, dry, platform: onMac() ? 'darwin' : 'linux' })) say(line);
    return failed;
  } catch (error) {
    say(`FAILED: the journal's pull is not taken out (${firstOf(error)}): node ${quote(path.join(systemRoot(), 'train', 'journal-pull-schedule.mjs'))} --remove`);
    return true;
  }
}

/**
 * The machine's side, in the order a tick could notice: the schedule, the worktrees, the watchdog, the state, telemetry and folders, then the shared hook and pointers.
 * @param {{ own: any, root: string, home: string, env: NodeJS.ProcessEnv, run: Run, dry: boolean, say: (line: string) => void, system?: string, keep: { repo: string | null } | null }} o @returns {boolean} failed
 */
function machineSide({ own, root, home, env, run, dry, say, system = systemRoot(), keep }) {
  const { deployment, primary, c, wt, wts = [wt] } = own;
  let failed = false;
  const would = (/** @type {string} */ what) => say(`${dry ? 'would remove' : 'removed'} ${what}`);
  /** @type {Set<string>} #667: a path reached through the old names' link is the same path */
  const seen = new Set();
  // #641: read before the deployment's own settings file goes, which may be the one that names them.
  const accounts = accountsOf({ root, home, env });
  const trusted = [...new Set([conductorsDir(home, deployment), real(conductorsDir(home, deployment))])];
  const before = readSchedule(c, run);
  const tagged = taggedLines(before, deployment);
  const kept = tagged.length > 0 && !tagged.some((l) => wts.some((/** @type {string} */ w) => lineRunsIn(l, w)));
  if (kept) say(`kept: the schedule's line for this deployment runs another worktree (${masked(tagged[0])}); its worktrees, watchdog, state, telemetry and inbox kept too`);
  else if (dry) say(tagged.length ? "would remove the dispatcher's schedule line" : 'no dispatcher line in the schedule');
  else say(unschedule(c, run).split('\n')[0]);
  try {
    if (!kept) closeConductors({ c, root, home, env, run, dry, say, wts });
  } catch (error) {
    say(`no conductor closed (${firstOf(error)}): the worktree step below names what still runs`);
  }
  failed = hubSide({ kept, failed, deployment, home, schedule: before, run, dry, say });
  const there = wts.filter((/** @type {string} */ w) => fs.existsSync(w));
  const wtThere = there.length > 0;
  if (!wtThere) say(`no dispatcher worktree at ${wt}`);
  for (const w of there) {
    const ours = holdsRoot(root, real(w)) ?? runsIn(w);
    if (ours) say(`kept: the dispatcher's worktree ${w}, ${ours}; once the uninstall is done: git -C ${primary} worktree unlock ${w}; git -C ${primary} worktree remove ${w}`);
    else if (dry) would(`the dispatcher's worktree ${w}`);
    else {
      const r = removeDispatcher(run, primary, w);
      failed ||= !r.ok;
      say(r.line);
    }
  }
  if (!kept) {
    failed = deploymentWorktrees({ deployment, primary, root, home, env, run, dry, say }) || failed;
    guardOut({ cwd: primary, dryRun: dry }).lines.forEach((line) => say(line));
    failed = pullSide({ deployment, home, crontab: c.crontab, run, dry, say, failed });
    watchdogAndState({ deployment, home, wtThere, run, dry, say, would, seen, keep });
    failed = deploymentFiles({ deployment, root, home, env, run, dry, say, would, seen, system, keep }) || failed;
    cachesAndSockets({ deployment, home, env, run, dry, say, would, seen });
    refreshLocks({ home, dry, say, would });
    const state = stateDir(home, deployment);
    const install = path.join(state, INSTALL_FILE);
    // #759: only what is there is named.
    const onPurpose = /** @type {[string, string][]} */ ([
      [fs.existsSync(state) && fs.readdirSync(state).some((n) => n.endsWith('.db')) ? state : '', `every database in ${state} (the journal among them)`],
      [path.dirname(install), deployment == null ? '' : `${install} (marked removed by this uninstall: an installation under ${deployment} again ${nextStart(keep)})`],
      ...[
        [path.join(state, 'reports'), ''],
        [c.log, "the dispatcher's log "],
        [c.cronLog, 'its cron log '],
        [path.join(home, '.claude', 'logs', `${named('watchdog', deployment)}.log`), "the watchdog's log "],
        [path.join(state, AFTER_LOG), "the session hook's log "],
        // One file, named once, for a deployment with no name.
        ...[...new Set([path.join(state, SESSION_REFRESH_LOG), path.join(stateRoot(home), REFRESH_LOG)])].map((p) => [p, "the plugin refresh's log "]),
        ...LOCAL_FILES.filter((f) => localFilesOf(deployment).includes(f)).map((f) => [machinePath(home, f), '']),
      ].map(([p, what]) => [p, `${what}${p}`]),
    ]).filter(([p, what]) => what && fs.existsSync(p));
    if (onPurpose.length) say(`kept on purpose: ${onPurpose.map(([, what]) => what).join(', ')}`);
  }
  const schedule = !dry ? readSchedule(c, run) : kept ? before : withoutCronLine(before, deployment);
  const last = !kept && !linesOf(schedule).some((l) => l.includes(TAG));
  if (last) machineLevel({ deployment, home, dry, say, would });
  if (!kept) {
    oldSharedCaches({ deployment, home, env, last, dry, say, would, seen });
    claudeTrust({ folders: trusted, home, env, accounts, say });
  }
  const shared = sharedSide({ root, home, env, run, dry, schedule, say, accounts });
  twSide({ home, last, dry, say, would, seen });
  twSocket({ env, run, last, dry, say, would });
  // After the shared side, whose pointers take the activation lock again.
  machineLocks({ home, last, dry, say, would });
  if (last) emptyFolders({ home, dry, say, would });
  return shared || failed;
}

/**
 * #2094: the dispatcher's worktree removed, never forced: its lock lifted for the remove alone, and put back with its reason
 * when the remove fails, as the reaper does. @param {Run} run @param {string} primary @param {string} w @returns {{ ok: boolean, line: string }}
 */
export function removeDispatcher(run, primary, w) {
  const reason = lockOf(run, primary, w);
  const locked = typeof reason === 'string';
  const unlocked = !locked || run('git', ['-C', primary, 'worktree', 'unlock', refuseRealHome(w)]).status === 0;
  const r = unlocked ? run('git', ['-C', primary, 'worktree', 'remove', refuseRealHome(w)]) : { status: 1, stdout: '', stderr: 'git worktree unlock refused it', error: null };
  if (r.status !== 0 && locked && unlocked) run('git', ['-C', primary, 'worktree', 'lock', ...(reason ? ['--reason', reason] : []), w]);
  return { ok: r.status === 0, line: r.status === 0 ? `removed the dispatcher's worktree ${w}` : `FAILED: git worktree remove ${w} (${firstLine(r)}): clean it, then remove it by hand` };
}

/**
 * #2011: the hub this deployment's dispatcher worktree supplies, before that worktree goes: to a surviving deployment's worktree
 * whose copy ships the hub's unit, on the same address and checkouts, else, with the last deployment, its service removed. One an
 * installed release supplies stays until the last deployment goes (#2676).
 * @param {{ kept?: boolean, failed?: boolean, deployment: string | null, home: string, schedule: string, run: Run, dry: boolean, say: (line: string) => void, platform?: NodeJS.Platform }} o @returns {boolean} failed, this step's or before it
 */
export function hubSide({ kept = false, failed = false, deployment, home, schedule, run, dry, say, platform = onMac() ? 'darwin' : 'linux' }) {
  const record = hubRecord(home);
  if (kept || !record || (!record.release && (record.deployment ?? null) !== deployment)) return failed;
  const others = linesOf(schedule).filter((l) => l.includes(TAG)).map((l) => ({ name: /^, deployment ([a-z0-9-]+)/.exec(l.slice(l.indexOf(TAG) + TAG.length))?.[1] ?? null, system: dispatcherSystems(l)[0] })).filter((d) => d.name !== deployment);
  if (record.release && others.length) return failed;
  const next = nextSupplier(others);
  if (!next) {
    for (const line of removeHub({ home, run: /** @type {any} */ (run), platform, dry })) say(line);
    return failed;
  }
  const to = next.name ?? 'the first deployment';
  if (dry) {
    say(`would move the Factory Center hub to ${to}'s dispatcher worktree (${next.system})`);
    return failed;
  }
  laidForHub(next.system, home).forEach((line) => say(line));
  const r = installHub({ from: next.system, home, deployment: next.name, run: /** @type {any} */ (run), platform, keep: { port: record.port, products: record.products } });
  for (const line of r.lines) say(line);
  say(r.ok ? `moved the Factory Center hub to ${to}'s dispatcher worktree` : `FAILED: the Factory Center hub is not moved to ${to}'s dispatcher worktree, so it goes with this one's: node ${path.join(next.system, 'train', 'machine.mjs')} --hub, with RT_DEPLOYMENT=${next.name ?? ''}`);
  return failed || !r.ok;
}

/**
 * #759: the caches every deployment here shared before 0.7.18, `ratio-<what>` with no deployment's name; the last deployment
 * removes them, any other names them.
 * @param {{ deployment: string | null, home: string, env: NodeJS.ProcessEnv, last: boolean, dry: boolean, say: (line: string) => void, would: (what: string) => void, seen: Set<string> }} o
 */
function oldSharedCaches({ deployment, home, env, last, dry, say, would, seen }) {
  if (deployment == null) return;
  const caches = env.XDG_CACHE_HOME || path.join(home, '.cache');
  for (const at of Object.values(OLD_CACHES).map((n) => path.join(caches, n)).filter((p) => fs.existsSync(p))) {
    const busy = last ? runsIn(at) : null;
    if (!last) say(`kept: the old shared cache ${at}, another deployment here may read it; once none is left: rm -rf ${at}`);
    else if (busy) say(`kept: the old shared cache ${at}, ${busy}; once it has ended: rm -rf ${at}`);
    else removeOnce(at, { seen, dry, would });
  }
}

/**
 * #759: Claude Code's trust of the conductors' folder, in each account's `.claude.json`, named with its command and never edited
 * here: a reinstall under the same name asks again once the person removes it.
 * @param {{ folders: string[], home: string, env: NodeJS.ProcessEnv, accounts: { value?: unknown, error?: unknown }, say: (line: string) => void }} o
 */
function claudeTrust({ folders, home, env, accounts, say }) {
  let dirs;
  try {
    dirs = gateAccounts(/** @type {any} */ ({ get: () => accounts.value }), { ...env, HOME: home }).map((a) => a.dir);
  } catch {
    return;
  }
  const own = path.resolve(defaultAccount({ HOME: home }).dir);
  for (const file of new Set(dirs.map((d) => path.join(path.resolve(d) === own ? home : d, '.claude.json')))) {
    let projects;
    try {
      projects = JSON.parse(fs.readFileSync(file, 'utf8'))?.projects;
    } catch {
      continue;
    }
    for (const folder of folders.filter((f) => projects?.[f]?.hasTrustDialogAccepted === true)) {
      const drop = `node -e 'const fs=require("fs"),[f,k]=process.argv.slice(1),j=JSON.parse(fs.readFileSync(f,"utf8"));delete j.projects[k];fs.writeFileSync(f,JSON.stringify(j,null,2))' ${quote(file)} ${quote(folder)}`;
      say(`kept: Claude Code's trust of ${folder} in ${file}, so a reinstall under the same name would not ask again; to remove it, with Claude Code closed: ${drop}`);
    }
  }
}

/**
 * #759: the folders an install made, once nothing is left in them and no deployment is left to log there; #828: then the old
 * name's link to the settings folder, once it leads nowhere. @param {{ home: string, dry: boolean, say: (line: string) => void, would: (what: string) => void }} o
 */
function emptyFolders({ home, dry, say, would }) {
  for (const dir of [path.join(home, '.local', 'lib'), path.join(home, '.claude', 'logs'), path.join(home, '.config', MACHINE_DIR)].filter((d) => fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory())) {
    if (dry) would(`${dir} once empty`);
    else if (!fs.readdirSync(dir).length) {
      fs.rmdirSync(refuseRealHome(dir));
      would(dir);
    }
  }
  const link = path.join(home, '.config', OLD_MACHINE_NAMES.dir);
  if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  if (dry) would(`the link ${link} once it leads nowhere`);
  else if (fs.existsSync(link)) say(`kept: the link ${link}, as ${real(link)} holds what is kept`);
  else {
    fs.unlinkSync(refuseRealHome(link, process.env, { link: true }));
    would(`the link ${link}`);
  }
}

/** @param {string} dir @returns {string | null} why the dispatcher's worktree stays: a process in it, a conductor's doorbell among them (#679) */
function runsIn(dir) {
  // Without ps, the working directories alone, as the reaper's guard reads them.
  const live = processesUnder(dir) ?? processesUnder(dir, { args: () => new Map((processCwdsOrNull() ?? []).map((p) => [p.pid, ''])) });
  if (live == null) return 'whether a process runs in it is not known (the process list could not be read)';
  const tabs = live.flatMap((p) => {
    const d = TW_LOOP.exec(p.args)?.[1];
    return d == null ? [] : [`tw's tab for ${/^(?:''|"")?$/.test(d) ? 'the first deployment' : d} runs in it: close it, or kill ${p.pid}`];
  });
  // #1107: the view a tab's loop runs ends with its tab.
  const rest = live.filter((p) => !TW_LOOP.test(p.args) && !(tabs.length && TW_VIEW.test(p.args)));
  const who = rest.map((p) => `${p.pid}${doorbellTrain(p.args) == null ? '' : ` (#${doorbellTrain(p.args)}'s doorbell)`}`);
  const others = rest.length ? [`process ${who.join(', ')} still runs in it; stop it: kill ${rest.map((p) => p.pid).join(' ')}`] : [];
  return [...tabs, ...others].join('; ') || null;
}

/**
 * #670: the idle conductors of finished trains closed as the dispatcher closes them, before their worktrees are judged; one left
 * open is named with the command that stops it. Their processes are given a moment to end.
 * @param {{ c: any, root: string, home: string, env: NodeJS.ProcessEnv, run: Run, dry: boolean, say: (line: string) => void, wts: string[] }} o
 */
function closeConductors({ c, root, home, env, run, dry, say, wts }) {
  const settings = loadSettings({ env: { ...env, HOME: home }, root, repoRoot: root });
  let trainRepo = null;
  try {
    trainRepo = loadConfig({ env: { ...env, HOME: home }, root }).repo;
  } catch {
    trainRepo = null;
  }
  const t = Object.create(c, { tmux: { value: env.DISPATCH_TMUX || 'tmux' }, gh: { value: env.DISPATCH_GH || 'gh' }, idleMinutes: { value: Math.min(IDLE_MINUTES, Number(settings.get('idleMinutes'))) }, trainRepo: { value: trainRepo } });
  const stop = (/** @type {number} */ n) => `tmux -L ${socketFor(t, n)} kill-session -t =train-${n}`;
  const open = conductorSessions(t, run) ?? [];
  // Never this checkout's repository in its place: closeFinished would judge another product's trains.
  const lines = trainRepo ? closeFinished(t, run, { dry, now: new Date() }) : [];
  /** @type {Set<number>} */
  const closed = new Set();
  for (const line of lines) {
    const n = Number(/^(?:CLOSED |would close |)tmux train-(\d+)/.exec(line)?.[1]);
    if (/^CLOSED /.test(line)) closed.add(n);
    say(/^tmux train-\d+ /.test(line) ? `kept: the conductor's ${line.replace(/^tmux (train-\d+) /, 'tmux session $1, ')}; to stop it: ${stop(n)}` : line);
  }
  const judged = new Set(lines.map((l) => Number(/train-(\d+)/.exec(l)?.[1])));
  for (const n of open.filter((x) => !judged.has(x))) say(`kept: the conductor's tmux session train-${n}, its train ${trainRepo ? 'not finished' : 'not read (no repository named)'}; to stop it: ${stop(n)}`);
  const conductors = conductorsDir(home, c.deployment);
  const lingering = () => [...closed].some((n) => (processesUnder(path.join(conductors, String(n))) ?? []).length) || wts.some((w) => (processesUnder(w) ?? []).some((p) => closed.has(Number(doorbellTrain(p.args)))));
  for (const until = Date.now() + SETTLE_MS; closed.size && Date.now() < until && lingering(); ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
}

/**
 * #668: the deployment's caches under both their names and its tmux sockets once no server answers on them; a socket whose
 * server still runs is named with its command.
 * @param {{ deployment: string | null, home: string, env: NodeJS.ProcessEnv, run: Run, dry: boolean, say: (line: string) => void, would: (what: string) => void, seen: Set<string> }} o
 */
function cachesAndSockets({ deployment, home, env, run, dry, say, would, seen }) {
  const caches = env.XDG_CACHE_HOME || path.join(home, '.cache');
  const install = installOf(home, deployment)?.id ?? null;
  for (const [what, was] of Object.entries(OLD_CACHES)) {
    const now = named(`rt-${what}`, deployment);
    for (const name of [now, keyed(now, install), named(was, deployment)]) {
      const at = path.join(caches, name);
      // #727: a standalone review holds no lock whatRuns reads, and its checkout and output live here.
      const busy = fs.existsSync(at) ? runsIn(at) : null;
      if (busy) say(`kept: the cache ${at}, ${busy}; once it has ended: rm -rf ${at}`);
      else removeOnce(at, { seen, dry, would });
    }
  }
  removeOnce(tokenCacheDir({ ...env, HOME: home }, deployment), { seen, dry, would });
  for (const socket of socketsOf(deployment)) dropSocket(socket, { env, run, dry, say, would });
}

/** @param {NodeJS.ProcessEnv} env */
const socketDir = (env) => path.join(env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid?.() ?? ''}`);

/** A tmux socket goes once no server answers on it; one whose server runs is named with its command. @param {string} socket @param {{ env: NodeJS.ProcessEnv, run: Run, dry: boolean, say: (line: string) => void, would: (what: string) => void }} o */
function dropSocket(socket, { env, run, dry, say, would }) {
  const file = path.join(socketDir(env), socket);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return;
  if (dry) return would(`the tmux socket ${file} once no server answers on it`);
  const r = run(env.DISPATCH_TMUX || 'tmux', ['-L', socket, 'list-sessions'], /** @type {any} */ ({ timeout: 30_000 }));
  if (r.status !== 0 && /no server running|error connecting to/.test(String(r.stderr))) {
    fs.rmSync(refuseRealHome(file), { force: true });
    would(`the tmux socket ${file}, no server on it`);
  } else say(`kept: the tmux socket ${file}, ${r.status === 0 ? `its server still runs; once its sessions are done: tmux -L ${socket} kill-server` : `tmux could not be asked about it (${firstLine(r)}); once no server runs on it: rm ${file}`}`);
}

/** #1189: tw's socket is the machine's, as tw is. @param {{ env: NodeJS.ProcessEnv, run: Run, last: boolean, dry: boolean, say: (line: string) => void, would: (what: string) => void }} o */
function twSocket({ env, run, last, dry, say, would }) {
  const file = path.join(socketDir(env), TW_SOCKET);
  if (!last && fs.lstatSync(file, { throwIfNoEntry: false })) say(`kept: tw's tmux socket ${file}, as the deployments left here use it`);
  else if (last) dropSocket(TW_SOCKET, { env, run, dry, say, would });
}

/**
 * #1189: the state root's locks every deployment here takes, named while one is left; with the last, each free one goes while
 * held, and a held one is named. @param {{ home: string, last: boolean, dry: boolean, say: (line: string) => void, would: (what: string) => void }} o
 */
function machineLocks({ home, last, dry, say, would }) {
  const files = [activationLock(home), path.join(stateRoot(home), JOURNAL_LOCK), upgradeLock(home)].filter((f) => fs.existsSync(f));
  if (!last && files.length) say(`kept: the machine's locks ${files.join(' and ')}, as the deployments left here take them`);
  for (const file of last ? files : []) {
    const fd = dry ? null : tryHold(file);
    if (dry) would(`the machine's lock ${file} once free`);
    else if (fd == null) say(`kept: the machine's lock ${file}, something holds it; once it ends: rm ${file}`);
    else {
      if (holdsPath(fd, file)) fs.rmSync(refuseRealHome(file), { force: true });
      fs.closeSync(fd);
      would(`the machine's lock ${file}`);
    }
  }
}

/**
 * #957: the plugin refresh's locks, one per Claude account, are disposable, so each free one goes while held and a held one is
 * named; its log stays. A refresh that locked a removed file takes the new one (`holdsPath`, #1047 C13). @param {{ home: string, dry: boolean, say: (line: string) => void, would: (what: string) => void }} o
 */
function refreshLocks({ home, dry, say, would }) {
  const dir = path.join(stateRoot(home), LOCKS);
  if (!fs.existsSync(dir)) return;
  if (dry) return would(`the plugin refresh's free locks in ${dir}`);
  for (const file of fs.readdirSync(dir).map((n) => path.join(dir, n))) {
    const fd = tryHold(file);
    if (fd == null) say(`kept: the plugin refresh's lock ${file}, a refresh holds it; once it ends: rm ${file}`);
    else {
      if (holdsPath(fd, file)) fs.rmSync(refuseRealHome(file), { force: true });
      fs.closeSync(fd);
    }
  }
  if (fs.readdirSync(dir).length) return;
  fs.rmdirSync(refuseRealHome(dir));
  would(`the plugin refresh's locks, ${dir}`);
}

/** Once each by its real path (#667); a link goes as a link, which `fs.rmSync` leaves in place when it leads nowhere (#618). @param {string} p @param {{ seen: Set<string>, dry: boolean, would: (what: string) => void }} o */
function removeOnce(p, { seen, dry, would }) {
  const was = fs.lstatSync(p, { throwIfNoEntry: false });
  const at = real(p);
  if (!was || (!was.isSymbolicLink() && seen.has(at))) return;
  if (!dry && was.isSymbolicLink()) fs.unlinkSync(refuseRealHome(p, process.env, { link: true }));
  else if (!dry) fs.rmSync(refuseRealHome(p), { recursive: true, force: true });
  if (was.isSymbolicLink()) would(`the link ${p}`);
  else {
    seen.add(at);
    would(p);
  }
}

/**
 * #668: with no deployment left on this machine, the files every deployment here shared are named, and the telemetry folder
 * goes once empty.
 * @param {{ deployment: string | null, home: string, dry: boolean, say: (line: string) => void, would: (what: string) => void }} o
 */
function machineLevel({ deployment, home, dry, say, would }) {
  const telemetry = path.dirname(outboxDir({ home, deployment }));
  if (fs.existsSync(telemetry) && dry) would(`${telemetry} once empty`);
  else if (fs.existsSync(telemetry) && !fs.readdirSync(telemetry).length) {
    fs.rmdirSync(refuseRealHome(telemetry));
    would(telemetry);
  }
  const root = stateRoot(home);
  const files = (fs.existsSync(root) ? fs.readdirSync(root) : []).filter((n) => MACHINE_OWN.test(n) && !(deployment == null && KEPT.test(n))).sort().map((n) => path.join(root, n));
  const journals = path.join(root, DEPLOYMENTS_DIR);
  if (files.length) say(`kept on purpose, no deployment being left here: ${files.join(', ')}${fs.existsSync(journals) && fs.readdirSync(journals).length ? `, and each deployment's journal in ${journals}` : ''}`);
}

/**
 * #732: tw is the machine's, so it stays while any deployment is left here, and goes with the last; a file of the person's at
 * ~/.local/bin/tw or ~/bin/tw is never touched.
 * @param {{ home: string, last: boolean, dry: boolean, say: (line: string) => void, would: (what: string) => void, seen: Set<string> }} o
 */
function twSide({ home, last, dry, say, would, seen }) {
  const p = twPlaces(home);
  const linked = twLinked(home);
  if (!linked && !fs.existsSync(p.copy)) return;
  if (!last) return say(`kept: tw (${linked ? `${p.link}, ` : ''}${p.copy}), as the deployments left here use it`);
  if (linked) removeOnce(p.link, { seen, dry, would });
  removeOnce(p.copy, { seen, dry, would });
  removeOnce(p.reader, { seen, dry, would });
  const dir = path.dirname(p.copy);
  if (!dry && fs.existsSync(dir) && !fs.readdirSync(dir).length) {
    fs.rmdirSync(refuseRealHome(dir));
    would(dir);
  }
}

/** @param {{ deployment: string | null, home: string, wtThere: boolean, run: Run, dry: boolean, say: (line: string) => void, would: (what: string) => void, seen: Set<string>, keep: { repo: string | null } | null }} o */
function watchdogAndState({ deployment, home, wtThere, run, dry, say, would, seen, keep }) {
  let unloaded = false;
  // #494: the names from before rt-* too, which an older install left; the LaunchAgent's label is one under both.
  for (const names of [MACHINE_NAMES, OLD_MACHINE_NAMES]) {
    const p = watchdogPlaces({ home, deployment, names });
    const copies = deployment == null ? [...[...WATCHDOG_FILES, WATCHDOG_NODE].map((f) => path.join(p.dir, f.name)), ...(onMac() ? [] : p.units.map((u) => path.join(p.unitDir, u)))] : [p.dir];
    const there = copies.filter((f) => fs.existsSync(f) && !seen.has(real(f)));
    const enabled = onMac() ? agentFile(home, labelOf('watchdog', deployment)) : path.join(p.unitDir, 'timers.target.wants', p.timer);
    if (((names === MACHINE_NAMES && wtThere) || there.length || fs.lstatSync(enabled, { throwIfNoEntry: false })) && !unloaded) {
      if (onMac()) {
        unloaded = true;
        if (dry) would(`the watchdog's LaunchAgent ${labelOf('watchdog', deployment)}`);
        else for (const line of unloadAgent({ home, label: labelOf('watchdog', deployment), run: /** @type {any} */ (run) })) say(line);
      } else if (dry) would(`the watchdog's timer ${p.timer}`);
      else {
        const r = withUserBus(run)('systemctl', ['--user', 'disable', '--now', p.timer]);
        say(r.status === 0 ? `disabled the watchdog's timer ${p.timer}` : `the watchdog's timer ${p.timer}: not disabled (${firstLine(r)})`);
      }
    }
    for (const file of there) removeOnce(file, { seen, dry, would });
  }
  const dir = stateDir(home, deployment);
  const gone = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => DISPOSABLE.test(name)) : [];
  if (!dry) for (const name of gone) fs.rmSync(refuseRealHome(path.join(dir, name)), { force: true, recursive: true });
  if (gone.length) would(`from ${dir}: ${gone.join(', ')} (the journal kept)`);
  // #674: so an install under the name again starts clean, never reading this one's journal, inbox or reviews.
  if (deployment != null && !dry) markRemoved(home, deployment, new Date(), keep);
}

/** #674's clean start, or #1982's keep for a reinstall. @param {unknown} keep */
const nextStart = (keep) => (keep ? 'offers to carry on with these records, its start question answered keep by default' : 'starts clean');

/** @param {string} p */
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

const processCwdsOrNull = () => {
  try {
    return processCwds();
  } catch {
    return null;
  }
};

/** @param {number} pid */
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error)?.code !== 'ESRCH';
  }
};

/** Why the worktree at `at` (a real path) stays: it is, or holds, the checkout the uninstall commits in (#641). @param {string} root @param {string} at */
const holdsRoot = (root, at) => (real(root) === at ? 'it is the --root this uninstall runs on' : real(root).startsWith(at + path.sep) ? `the --root ${root} is inside it` : null);

/**
 * The deployment's conductor and car worktrees, deepest first, each by `git worktree remove`, never forced; one the reaper's guard
 * holds, or that holds a kept one, is named with its command.
 * @param {{ deployment: string | null, primary: string, root: string, home: string, env: NodeJS.ProcessEnv, run: Run, dry: boolean, say: (line: string) => void }} o @returns {boolean} failed
 */
function deploymentWorktrees({ deployment, primary, root, home, env, run, dry, say }) {
  const git = (/** @type {string[]} */ args, /** @type {any} */ opts) => run('git', args, opts);
  const listed = git(['-C', primary, 'worktree', 'list', '--porcelain', '-z']);
  if (listed.status !== 0) return (say(`FAILED: the deployment's worktrees not read (git worktree list: ${firstLine(listed)})`), true);
  const [conductors, beside, prefix] = [real(conductorsDir(home, deployment)), path.dirname(real(primary)), worktreePrefix(deployment, loadSettings({ env, root, repoRoot: root }).get('worktreePrefix') ?? null)];
  // #759: a car's `<prefix><n>` and a close-out's `<prefix>closeout-<n>`; any other name may be the person's.
  const isCar = (/** @type {string} */ at) => path.dirname(at) === beside && path.basename(at).startsWith(prefix) && /^(?:\d+[a-z]?|closeout-\d+)$/.test(path.basename(at).slice(prefix.length));
  // #680: a lane's sandbox in the checkout itself, as the reaper knows it.
  const sandboxes = new Set([primary, root].map((d) => path.join(real(d), SANDBOXES)));
  const isSandbox = (/** @type {string} */ at) => sandboxes.has(path.dirname(at)) && SANDBOX.test(path.basename(at));
  const isOurs = (/** @type {string} */ at) => at.startsWith(conductors + path.sep) || isCar(at) || isSandbox(at);
  const all = worktreesOf(listed.stdout)
    .slice(1)
    .map((w) => ({ w, at: real(w.path) }));
  const ours = all.filter(({ at }) => isOurs(at)).sort((a, b) => b.at.length - a.at.length);
  // #759: every other worktree of the clone is named, never removed: it may be another deployment's or the person's.
  const skip = new Set([real(root), ...dispatcherWorktrees(primary, deployment).map(real)]);
  for (const { w, at } of all.filter(({ at }) => !isOurs(at) && !skip.has(at))) say(`kept: the worktree ${w.path}, not this deployment's; once it is not needed: git -C ${primary} worktree ${w.prunable ? 'prune' : `remove ${w.path}`}`);
  const guard = guardOf(git, real(primary), processCwdsOrNull);
  /** @type {string[]} */
  const held = [];
  let failed = false;
  for (const { w, at } of ours) {
    const inside = held.find((h) => h.startsWith(at + path.sep));
    // Claude Code's own lock on a sandbox whose process is gone holds nothing (#680).
    const lock = lockHeld(w, SANDBOX.exec(path.basename(at))?.[1] ?? null, { reader: { alive } });
    const why = holdsRoot(root, at) ?? (inside ? `the kept worktree ${inside} is inside it` : lock ? lock.said : w.prunable ? 'its folder is missing' : (heldBack(w, at, guard)?.said ?? null));
    const remove = `git -C ${primary} worktree ${w.prunable ? 'prune' : `${w.locked != null ? `unlock ${w.path} && git -C ${primary} worktree ` : ''}remove ${w.path}`}`;
    if (why) {
      held.push(at);
      say(`kept: the worktree ${w.path}, ${why}; once that is settled: ${remove}`);
    } else if (dry) say(`would remove the worktree ${w.path}`);
    else {
      const unlocked = w.locked == null || git(['-C', primary, 'worktree', 'unlock', refuseRealHome(w.path)]).status === 0;
      const r = unlocked ? git(['-C', primary, 'worktree', 'remove', refuseRealHome(w.path)], { timeout: 600_000 }) : { status: 1, stdout: '', stderr: 'git worktree unlock refused it', error: null };
      if (r.status !== 0 && unlocked && w.locked != null) git(['-C', primary, 'worktree', 'lock', '--reason', w.locked, w.path]);
      if (r.status !== 0) held.push(at);
      failed ||= r.status !== 0;
      say(r.status === 0 ? `removed the worktree ${w.path}` : `FAILED: ${remove} (${firstLine(r)})`);
    }
  }
  return failed;
}

/** A folder's files at any depth, but those in its `processed/` (#759). @param {string} dir @returns {number} */
const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory() && path.relative(dir, e.parentPath).split(path.sep)[0] !== PROCESSED).length;

/**
 * The deployment's own settings files to remove: none, each named, under --keep-journal (#2061) or while a failed revoke's token needs them (#1143).
 * @param {string[]} own @param {{ keep: unknown, retry: boolean, say: (line: string) => void }} o @returns {string[]}
 */
function ownGone(own, { keep, retry, say }) {
  if (!keep && !retry) return own;
  const why = keep ? "the deployment's settings, which --keep-journal carries on to the reinstall" : "whose settings the telemetry token's revoke reads; it goes with the token";
  for (const file of own.filter((f) => fs.existsSync(f))) say(`kept: ${file}, ${why}`);
  return [];
}

/**
 * The telemetry token revoked by the running system's telemetry.mjs, bound to this deployment's settings (#1107 G1), then the
 * salt and the outbox; the inbox when empty, a named deployment's dispatch env file but under --keep-journal, the gate's waits, and the conductors' and
 * the watchdogs' folders once empty.
 * @param {{ deployment: string | null, root: string, home: string, env: NodeJS.ProcessEnv, run: Run, dry: boolean, say: (line: string) => void, would: (what: string) => void, seen: Set<string>, system: string, keep: { repo: string | null } | null }} o
 * @returns {boolean} failed
 */
function deploymentFiles({ deployment, root, home, env, run, dry, say, would, seen, system, keep }) {
  let failed = false;
  const settings = loadSettings({ env: { ...env, HOME: home }, root, repoRoot: root });
  const token = machineFile(home, deployment, 'token');
  if (fs.existsSync(token)) {
    const revoker = path.join(system, 'quality', 'telemetry.mjs');
    const url = String(settings.get('telemetryUrl') ?? '');
    const bound = { HOME: home, RT_DEPLOYMENT: deployment ?? '', RT_TELEMETRY_URL: url };
    const again = `${deployment == null ? '' : `RT_DEPLOYMENT=${deployment} `}${url ? `RT_TELEMETRY_URL=${quote(url)} ` : ''}node ${revoker} --revoke --root ${quote(root)}`;
    if (dry) say(`would revoke the telemetry token ${token} (${revoker} --revoke, with this deployment's settings), which removes it`);
    else {
      const r = run(process.execPath, [revoker, '--revoke', '--root', root], /** @type {any} */ ({ env: { ...env, ...bound }, timeout: 60_000 }));
      const said = `${r.status === 0 ? r.stdout : r.stderr || r.stdout}`.trim().split('\n').at(-1)?.replace(/^telemetry: /, '') || `exit ${r.status}`;
      failed = r.status !== 0 || fs.existsSync(token);
      say(failed ? `FAILED: the telemetry token ${token} is not revoked (${said}): ${again}` : `telemetry: ${said}`);
    }
  }
  const spec = inboxSpec(settings.get('inbox'));
  const unkeyed = spec?.transport === 'folder' && settings.sourceOf('inbox')?.level === 'system' ? named(spec.path.startsWith('~/') ? path.join(home, spec.path.slice(2)) : spec.path, deployment) : null;
  // #759: the keyed inbox, and the unkeyed one a first install under the name left.
  const inboxes = unkeyed ? [...new Set([keyed(unkeyed, installOf(home, deployment)?.id ?? null), unkeyed])] : [];
  const waits = path.join(stateDir(home, deployment), GATE_WAITS);
  // #753: train-watch's cache of GitHub's reads, one file per train
  const watched = path.join(stateDir(home, deployment), 'watch');
  // #828: the gate's admissions, so a reinstall under the name admits its trains anew
  const admitted = path.join(stateDir(home, deployment), 'admitted');
  const own = localFilesOf(deployment).filter((f) => !LOCAL_FILES.includes(f)).flatMap((f) => [MACHINE_NAMES, OLD_MACHINE_NAMES].map((n) => path.join(home, '.config', n.dir, f)));
  // #1143: a token a failed revoke kept is revoked again by a rerun, at the receiver these files may name.
  const retry = !dry && fs.existsSync(token);
  for (const gone of [machineFile(home, deployment, 'salt'), outboxDir({ home, deployment }), waits, watched, admitted, ...ownGone(own, { keep, retry, say })]) removeOnce(gone, { seen, dry, would });
  for (const inbox of inboxes.filter((d) => fs.existsSync(d))) {
    const held = filesIn(inbox);
    if (!held && !dry) fs.rmSync(refuseRealHome(inbox), { recursive: true, force: true });
    if (held) say(`kept: the inbox ${inbox}, ${held} file(s) in it not processed; once read: rm -r ${inbox}`);
    else would(inbox);
  }
  const conductors = conductorsDir(home, deployment);
  for (const dir of [conductors, watchdogPlaces({ home, deployment: null }).dir].filter((d) => fs.existsSync(d))) {
    const left = fs.readdirSync(dir);
    if (dry) would(`${dir} once empty`);
    else if (!left.length) {
      fs.rmdirSync(refuseRealHome(dir));
      would(dir);
    } else if (dir === conductors) say(`kept: ${dir}, which holds ${left.join(', ')}`);
  }
  // The old copies' folder: a link the update left goes with the folder it names; one never moved, once empty.
  const old = watchdogPlaces({ home, deployment: null, names: OLD_MACHINE_NAMES }).dir;
  const was = fs.lstatSync(old, { throwIfNoEntry: false });
  if (was && dry) would(was.isSymbolicLink() ? `the link ${old} once it leads nowhere` : `${old} once empty`);
  else if (was && (was.isSymbolicLink() ? !fs.existsSync(old) : !fs.readdirSync(old).length)) {
    // #618: fs.rmSync leaves a link that leads nowhere where it is.
    if (was.isSymbolicLink()) fs.unlinkSync(refuseRealHome(old, process.env, { link: true }));
    else fs.rmdirSync(refuseRealHome(old));
    would(was.isSymbolicLink() ? `the link ${old}` : old);
  }
  return failed;
}

/** #580: the product's accounts, not those of the system checkout this command runs from. @param {{ root: string, home: string, env: NodeJS.ProcessEnv }} o @returns {{ value?: unknown, error?: unknown }} */
function accountsOf({ root, home, env }) {
  try {
    return { value: loadSettings({ env: { ...env, HOME: home }, root, repoRoot: root }).get('claudeAccounts') };
  } catch (error) {
    return { error };
  }
}

/**
 * The session hook and the skill pointers every deployment here shares, reconciled to `schedule`; never throws, so a rerun can finish them.
 * @param {{ root: string, home: string, env: NodeJS.ProcessEnv, run: Run, dry: boolean, schedule: string, say: (line: string) => void, accounts?: { value?: unknown, error?: unknown } }} o @returns {boolean} failed
 */
function sharedSide({ root, home, env, run, dry, schedule, say, accounts = accountsOf({ root, home, env }) }) {
  /** @type {NodeJS.ProcessEnv} */
  const envHome = { ...env, HOME: home };
  try {
    if (accounts.error) throw accounts.error;
    if (accounts.value) envHome.RT_CLAUDE_ACCOUNTS = String(accounts.value);
    for (const line of applyHook(hookWhereThere(hookPlan({ env: envHome, home, run, schedule })), { dryRun: dry }).lines) say(line);
    const plan = pointerPlan({ env: envHome, run, schedule });
    // Today's refresh writes nothing with no deployment left: #436 G7 prunes every marked pointer then.
    const lines = plan.deployments.length || plan.unread.length ? [...new Set(plan.folders.flatMap((f) => writePointers({ plan: { ...plan, folders: [f], texts: pointersIn(f, plan.texts) }, dryRun: dry }).lines))] : [...applyPointers({ texts: new Map(), folders: configFolders(envHome), prune: true, dryRun: dry }).lines, 'skill pointers: no deployment left here, every marked pointer pruned'];
    for (const line of lines) say(line);
    return false;
  } catch (error) {
    say(`FAILED: the session hook and skill pointers (${firstOf(error)}): fix it, then run the uninstall again`);
    return true;
  }
}

/** #1107: an uninstall writes nothing new into the HOME: the hook's copy only where its folder is, its entry only where one is. @param {ReturnType<typeof hookPlan>} p */
function hookWhereThere(p) {
  if (p.action !== 'on') return p;
  const copy = p.copy === 'write' && !fs.existsSync(p.dir) ? 'keep' : p.copy;
  return { ...p, copy, version: copy === p.copy ? p.version : null, writes: p.writes.filter((e) => e.before?.includes(MARK)) };
}

/** #1107: the pointers a folder already holds, rewritten; none added. @param {string} folder @param {Map<string, string>} texts */
const pointersIn = (folder, texts) => new Map([...texts].filter(([name]) => readIfThere(path.join(folder, 'skills', name, 'SKILL.md'))?.includes(MARKER)));

/** @param {unknown} error */
const firstOf = (error) => String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160);

/**
 * #763: the plugin's two keys and the rule's overrides out of the product's settings, #2156: and the factory's allow rules, every
 * other key kept; null: none there.
 * @param {string} root @returns {{ value: Record<string, any> | null, lines: string[] } | null} value null: the file ends empty, so it goes
 */
export function pluginRemoval(root) {
  const before = readClaudeSettings(root);
  if (!before || !git(root, ['ls-files', '--error-unmatch', '--', CLAUDE_SETTINGS]).ok) return null;
  const system = fs.existsSync(path.join(root, SYSTEM_DIR, '.claude-plugin')) ? path.join(root, SYSTEM_DIR) : systemRoot();
  const cat = catalog(system);
  // #1393: a newer copy's rule a rollback kept, by its exact pair alone. #2377: a bare tool names no script and may be the product's own, so it stays.
  const after = withoutRules(withoutPlugin(before, [...new Set([...skillsIn(system), ...ruledIn(before, cat)])], cat), factoryRules().filter((r) => !ANNOUNCE_TOOLS.includes(r))) ?? {};
  const lines = changeLines(before, after);
  return lines.length ? { value: Object.keys(after).length ? after : null, lines } : null;
}

/** @param {string} root @param {ReturnType<typeof readsBefore>} r @param {(line: string) => void} say @returns {string | null} the commit, or null when it failed (rolled back) */
function commitRemoval(root, { removals, plugin, pinned }, say) {
  const from = git(root, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const start = git(root, ['rev-parse', 'HEAD']).out;
  const settings = plugin ? [plugin.value ? ['add', '--', CLAUDE_SETTINGS] : ['rm', '-q', '--', CLAUDE_SETTINGS]] : [];
  const steps = [['switch', '-q', '-c', BRANCH], ...(removals.length ? [['rm', '-r', '-q', '--', ...removals.map((rel) => `:(literal)${rel}`)]] : []), ...unignored(root, pinned), ...settings, ['commit', '-q', '-m', 'Rational Trains: removed (uninstall)']];
  let made = false;
  for (const step of steps) {
    if (step === settings[0] && plugin?.value) writeClaudeSettings(root, plugin.value);
    const r = git(root, step);
    if (r.ok) {
      made ||= step[0] === 'switch';
      continue;
    }
    say(`uninstall: git ${step[0]} failed: ${r.err}`);
    git(root, ['reset', '-q', '--hard', start]);
    git(root, ['switch', '-q', ...(from.ok ? [from.out] : ['--detach', start])]);
    if (made) git(root, ['branch', '-q', '-D', BRANCH]);
    return null;
  }
  // What git ignores in the system's folder is the system's too, and bootstrap refuses while the folder is there.
  if (!pinned || pinned.tracked) fs.rmSync(refuseRealHome(path.join(root, SYSTEM_DIR)), { recursive: true, force: true });
  return git(root, ['rev-parse', '--short', 'HEAD']).out;
}

/** The bootstrap in `dir`, a folder still to clone included, with --copy where it knows the word (#2830). @param {string} dir @param {string} root @param {boolean} copied */
const bootstrapOf = (dir, root, copied) => `node ${path.join(dir, 'train/setup/bootstrap.mjs')} --root ${root}${copied ? copyWord(rtVersion(path.join(dir, 'VERSION'))) : ''}`;

/**
 * #671: the bootstrap of the system this command runs from, or, when that is the copy the removal takes, a clone of the copy's
 * source beside the product first; then, after an uninstall --keep-journal, the setup that keeps (#1982).
 * @param {{ root: string, system: string, source: string | null, kept: string | null, copied: boolean }} o copied: a committed copy went, so one comes back @returns {string[]}
 */
function reinstallLines({ root, system, source, kept, copied }) {
  const setup = kept ? [`then /rt-setup in ${root}: its start question reads keep, so ${kept}'s install id and journal carry on (#1982); clean would leave them unread`] : [];
  if (!real(system).startsWith(real(root) + path.sep)) return [bootstrapOf(system, root, copied), ...setup];
  const beside = path.join(path.dirname(root), path.basename(source ?? SYSTEM_DIR));
  const clone = fs.existsSync(path.join(beside, 'train/setup/bootstrap.mjs')) ? [] : [`git clone https://github.com/${source ?? '<owner>/<repository>'}.git ${beside}`];
  return [...clone, bootstrapOf(beside, root, copied), ...setup];
}

/** #1982: --keep-journal's mark, bound to the checkout's repository, else null. @param {string} root @param {boolean | undefined} asked */
const keptFor = (root, asked) => {
  const origin = asked ? parseRemote(git(root, ['remote', 'get-url', 'origin']).out) : null;
  return asked ? { repo: origin && `${origin.owner}/${origin.name}` } : null;
};

/** #1982: the deployment an uninstall --keep-journal just marked, else null. @param {string} home @param {string | null | undefined} deployment */
const keptBy = (home, deployment) => (deployment && installOf(home, deployment)?.keep ? deployment : null);

/**
 * #778: the plugin's own removal, printed and never run: its project scope, then the marketplace only where no other installation
 * of this account takes a plugin from it. @param {{ root: string, cat: import('../lib/plugin-settings.mjs').Catalog, env?: Record<string, string | undefined>, list?: import('../lib/plugin-version.mjs').List }} o
 */
export function pluginLines({ root, cat, env = process.env, list = listPlugins }) {
  const entries = listed(list(root, env));
  const from = Array.isArray(entries) ? entries.filter((e) => typeof e?.id === 'string' && e.id.endsWith(`@${cat.marketplace}`)) : [];
  const here = (/** @type {any} */ e) => e.id === cat.key && (e.scope === 'project' || e.scope === 'local') && servesHere(e, root);
  const others = from.filter((e) => !here(e));
  const scopes = [...new Set(from.filter(here).map((e) => String(e.scope)))];
  const lines = [
    "Then the plugin, which this command never removes (from your own terminal):",
    ...(scopes.length ? scopes : ['project']).map((scope) => `  cd ${quote(root)} && claude plugin uninstall ${cat.key} --scope ${scope}`),
    '  Its saved data goes only with its last installed scope (Claude keeps some by its own rules); add --keep-data to keep it.',
  ];
  if (!Array.isArray(entries)) lines.push(`Optional, shared: the marketplace ${cat.marketplace}; whether another installation needs it could not be read (${entries}): run \`claude plugin list\` first.`);
  else if (others.length) return [...lines, `Kept: the marketplace ${cat.marketplace}, which ${others.length} other installation${others.length === 1 ? '' : 's'} still use${others.length === 1 ? 's' : ''} (${others.map((e) => `${e.id}, ${e.scope}${e.projectPath ? ` in ${e.projectPath}` : ''}`).join('; ')}).`];
  else lines.push(`Optional, shared: the marketplace ${cat.marketplace}, which no other installation uses:`);
  return [
    ...lines,
    `  claude plugin marketplace remove ${cat.marketplace}`,
    '  Without --scope it leaves every scope: every plugin installed from it is uninstalled, and their saved data can go with them.',
  ];
}

/**
 * #1189: trusting the product's folder in another account of this machine adds its marketplace and cache there, which
 * `claude plugin list` above never reads: each named with its command where no other installation there takes a plugin from it.
 * @param {{ root: string, home: string, env: NodeJS.ProcessEnv, accounts: { value?: unknown }, cat: import('../lib/plugin-settings.mjs').Catalog }} o @returns {string[]}
 */
function accountMarketplaces({ root, home, env, accounts, cat }) {
  const listedHere = path.resolve(env.CLAUDE_CONFIG_DIR?.trim() || path.join(env.HOME || home, '.claude'));
  const own = path.resolve(defaultAccount({ HOME: home }).dir);
  const dirs = [...new Set([...(tried(() => gateAccounts(/** @type {any} */ ({ get: () => accounts.value }), { ...env, HOME: home }).map((a) => path.resolve(a.dir))) ?? []), own])];
  return dirs.filter((dir) => dir !== listedHere && readJson(path.join(dir, 'plugins', 'known_marketplaces.json'), {})?.[cat.marketplace]).flatMap((dir) => {
    const plugins = readJson(path.join(dir, 'plugins', 'installed_plugins.json'), {})?.plugins ?? {};
    const from = Object.entries(plugins).filter(([id, list]) => id.endsWith(`@${cat.marketplace}`) && Array.isArray(list)).flatMap(([id, list]) => list.map((/** @type {any} */ e) => ({ ...e, id })));
    const others = from.filter((e) => !(e.id === cat.key && (e.scope === 'project' || e.scope === 'local') && servesHere(e, root)));
    if (others.length) return [`Kept: the marketplace ${cat.marketplace} in ${dir}, which ${others.length} other installation(s) there still use (${others.map((e) => `${e.id}, ${e.scope}${e.projectPath ? ` in ${e.projectPath}` : ''}`).join('; ')}).`];
    const cache = path.join(dir, 'plugins', 'cache', cat.marketplace);
    return [
      `Optional: the marketplace ${cat.marketplace} in ${dir} too (Claude Code adds it where the product's folder is trusted), which no other installation there uses:`,
      `  ${dir === own ? 'env -u CLAUDE_CONFIG_DIR ' : `CLAUDE_CONFIG_DIR=${quote(dir)} `}claude plugin marketplace remove ${cat.marketplace}${fs.existsSync(cache) ? ` && rm -rf ${quote(cache)}` : ''}`,
    ];
  });
}

/** @template T @param {() => T} f @returns {T | null} */
const tried = (f) => {
  try {
    return f();
  } catch {
    return null;
  }
};

/**
 * #2420: the deployment marked obsolete, its state kept here as the backup of one that moved; its journal's pull handed to a
 * live deployment or taken out, nothing else touched. @param {{ own: any, home: string, run: Run, dry: boolean, say: (line: string) => void, to: string }} o
 */
function markMoved({ own, home, run, dry, say, to }) {
  if (!own.c) return (say(`uninstall: refused, nothing written: this checkout is not a deployment here (${own.away})`), 2);
  const dir = stateDir(home, own.deployment);
  const had = obsoleteOf(dir);
  if (!had && !dry) markObsolete(dir, { to });
  say(had ? `uninstall: ${dir} is marked obsolete already: it ${movedWords(had)}; its pull is checked again` : `uninstall: ${dry ? 'would mark' : 'marked'} ${own.deployment ?? 'the first deployment'} obsolete, moved to ${to.trim()} (${path.join(dir, OBSOLETE_FILE)}): the hub greys it, ${SKIPPERS} skip it, and its state stays as the backup`);
  predating({ copies: [own.wt, own.primary], prefix: SYSTEM_DIR, watchdog: watchdogPlaces({ home, deployment: own.deployment }).dir, nightly: nightlyScripts({ crontab: own.c.crontab, run, deployment: own.deployment }) }, path.join(dir, OBSOLETE_FILE)).forEach((line) => say(`  ${line}`));
  return pullSide({ deployment: own.deployment, home, crontab: own.c.crontab, run, dry, say: (line) => say(`  ${line}`), failed: false }) ? 1 : 0;
}

/** @typedef {{ env?: NodeJS.ProcessEnv, home?: string, run?: Run, say?: (line: string) => void, system?: string, list?: import('../lib/plugin-version.mjs').List }} Options */

/** @param {Options} o */
const basicsOf = ({ env = process.env, home = env.HOME || os.homedir(), run = runner, say = console.log }) => ({ env, home, run, say });

/** The arguments, none where they do not parse. @param {string[]} argv @param {Record<string, { type: 'string' | 'boolean' }>} options @returns {Record<string, any>} */
function parsed(argv, options) {
  return tried(() => parseArgs({ args: argv, options }).values) ?? {};
}

/** @param {string} root @param {{ env: NodeJS.ProcessEnv, home: string }} o @returns {any} */
function movedOwn(root, { env, home }) {
  try {
    return fs.existsSync(root) ? ownDeployment({ root, env, home }) : { away: `${root} is not there` };
  } catch (error) {
    return { away: `its settings cannot be read (${firstOf(error)})` };
  }
}

/** 3 where something runs for the deployment, each said; null where nothing does. @param {any} own @param {{ home: string, env: NodeJS.ProcessEnv, say: (line: string) => void }} o */
function busyHere(own, { home, env, say }) {
  const busy = own.c ? whatRuns({ home, env, deployment: own.deployment }) : [];
  for (const r of busy) say(`  ${r}`);
  return busy.length ? (say('uninstall: nothing written; once it ends, run again'), 3) : null;
}

/** @param {string[]} argv @param {Options} [o] @returns {number} */
function moved(argv, o = {}) {
  const { env, home, run, say } = basicsOf(o);
  const a = parsed(argv, { root: { type: 'string' }, 'dry-run': { type: 'boolean' }, obsolete: { type: 'string' } });
  const to = a.obsolete?.trim();
  if (!a.root || !to) return (say(USAGE), 64);
  const own = movedOwn(path.resolve(a.root), { env, home });
  return busyHere(own, { home, env, say }) ?? markMoved({ own, home, run, dry: Boolean(a['dry-run']), say, to });
}

/** The dry run's offer of the obsolete mark in place of the removal (#2420). @param {any} own @param {boolean} dry @param {(line: string) => void} say */
function offerMark(own, dry, say) {
  if (own.c && dry) say('moved to another machine? In place of this removal, --obsolete <where it moved> keeps its state here as the backup, marked obsolete: greyed in the hub, skipped by its tick, watchdog and update');
}

/** @param {string[]} argv @param {Options} [o] @returns {number} */
export function main(argv, o = {}) {
  return argv.some((x) => /^--obsolete(?:=|$)/.test(x)) ? moved(argv, o) : removal(argv, o);
}

/** @typedef {{ root: string, env: NodeJS.ProcessEnv, home: string, run: Run, say: (line: string) => void, system: string, list: import('../lib/plugin-version.mjs').List, dry: boolean, product: boolean, dropEdits: boolean, keepJournal: boolean | undefined }} Removal */

/** @param {string[]} argv @param {Options} [o] @returns {number} */
function removal(argv, o = {}) {
  const { env, home, run, say } = basicsOf(o);
  const { system = systemRoot(), list = listPlugins } = o;
  const a = parsed(argv, { root: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'remove-product': { type: 'boolean' }, 'keep-journal': { type: 'boolean' }, [DROP_EDITS]: { type: 'boolean' } });
  if (!a.root) return (say(USAGE), 64);
  /** @type {Removal} */
  const x = { root: path.resolve(a.root), env, home, run, say, system, list, dry: Boolean(a['dry-run']), product: Boolean(a['remove-product']), dropEdits: Boolean(a[DROP_EDITS]), keepJournal: a['keep-journal'] };
  const own = removable(x);
  if (typeof own === 'number') return own;
  return busyHere(own, x) ?? removeIt(x, own);
}

/** The deployment this checkout is, or 2 with the refusal said. @param {Removal} x @returns {any} */
function removable({ root, env, home, say, product, dropEdits }) {
  const refuse = (/** @type {string} */ why) => (say(`uninstall: refused, nothing written: ${why}`), 2);
  if (!fs.existsSync(root)) return refuse(`${root} is not a git checkout's root`);
  const why = repoRefusal(root, { product, dropEdits, home });
  if (why) return refuse(why);
  try {
    return ownDeployment({ root, env, home });
  } catch (error) {
    return refuse(`its settings cannot be read (${String(/** @type {Error} */ (error).message).split('\n')[0]})`);
  }
}

/** @param {Removal} x @param {any} own @returns {number} */
function removeIt(x, own) {
  const r = readsBefore(x);
  x.say(`uninstall: ${x.root}${x.dry ? ' (a dry run, nothing written)' : ''}`);
  const indented = (/** @type {string} */ line) => x.say(`  ${line}`);
  offerMark(own, x.dry, indented);
  const machineFailed = machineSideOf(x, own, indented);
  sayKept(r, x.say);
  const repoFailed = repositorySide(x, r);
  if (x.dry) return 0;
  sayNext(x, own, r);
  return machineFailed || repoFailed ? 1 : 0;
}

/** What the removal reads before it writes anything. @param {Removal} x */
function readsBefore({ root, env, home, system, product }) {
  const removals = repoRemovals(root, { product, home });
  const kept = obsoleteSkills(root, shippedSkills(root, home)).kept;
  const { plugin, unread } = pluginRead(root);
  // The accounts, before the machine side removes the deployment's own settings file, which may name them.
  return { removals, kept, plugin, unread, cat: catalogRead(root, system), accounts: accountsOf({ root, home, env }), source: tried(() => sourceOf(root)), pinned: pinnedAt(root) };
}

/** @param {string} root */
function pluginRead(root) {
  try {
    return { plugin: pluginRemoval(root), unread: null };
  } catch (error) {
    return { plugin: null, unread: firstOf(error) };
  }
}

/** Read before the commit takes the copy away. @param {string} root @param {string} system @returns {import('../lib/plugin-settings.mjs').Catalog | string} */
function catalogRead(root, system) {
  try {
    return catalog(fs.existsSync(path.join(root, SYSTEM_DIR, '.claude-plugin', 'marketplace.json')) ? path.join(root, SYSTEM_DIR) : system);
  } catch (error) {
    return firstOf(error);
  }
}

/** Whether the machine side failed. @param {Removal} x @param {any} own @param {(line: string) => void} indented */
function machineSideOf({ root, env, home, run, dry, system, keepJournal }, own, indented) {
  if (!own.c) return (indented(`the machine: skipped, this checkout is not a deployment here (${own.away})`), false);
  try {
    return machineSide({ own, root, home, env, run, dry, say: indented, system, keep: keptFor(root, keepJournal) });
  } catch (error) {
    indented(`FAILED: the machine side (${firstOf(error)}): fix it, then run the uninstall again`);
    return true;
  }
}

/** @param {ReturnType<typeof readsBefore>} r @param {(line: string) => void} say */
function sayKept({ kept, unread }, say) {
  if (unread) say(`  kept: ${CLAUDE_SETTINGS}, with any plugin entries it holds (${unread})`);
  kept.forEach((rel) => say(`  kept on purpose: ${rel}, in the folder of a skill the copy once shipped and no longer does, yet no release of the copy held these bytes there: a change or a file of yours`));
}

/** The repository's one commit, said; whether it failed. @param {Removal} x @param {ReturnType<typeof readsBefore>} r */
function repositorySide({ root, dry, product, dropEdits, say }, r) {
  const { removals, plugin, pinned } = r;
  if (!removals.length && !plugin) return (say('  the repository: no copy of the system to remove'), false);
  say(`  the repository: one commit on ${BRANCH}, from its HEAD; nothing is pushed`);
  for (const rel of removals) say(`    - ${rel}`);
  pinnedLines(pinned).forEach((line) => say(line));
  sayPluginEntry(plugin, say);
  say(keptLine(product, pinned));
  return dry ? false : !(saidMade(commitRemoval(root, r, say), say) && dropLaid(root, pinned, { dropEdits, say }));
}

/** @param {boolean} product @param {ReturnType<typeof pinnedAt>} pinned */
const keptLine = (product, pinned) => `    kept: ${product ? '' : `${PRODUCT_FILE}, `}${ENV_FILE}, ${pinned?.ignored ? 'the rest of ' : ''}.gitignore, .prettierignore and every file of the product, its version and changelog among them`;

/** @param {NonNullable<ReturnType<typeof pluginRemoval>>} plugin */
const pluginEntryLine = (plugin) => `    ${CLAUDE_SETTINGS}: ${plugin.value ? "the plugin's entries and the factory's allow rules out, every other key kept" : "removed: the plugin's entries and the factory's allow rules were all it held"}:`;

/** @param {ReturnType<typeof pluginRemoval>} plugin @param {(line: string) => void} say */
function sayPluginEntry(plugin, say) {
  if (plugin) say(pluginEntryLine(plugin));
  for (const line of plugin?.lines ?? []) say(`      ${line}`);
}

/** The commit, said where it was made. @param {string | null} made @param {(line: string) => void} say */
const saidMade = (made, say) => (made ? (say(`  committed on ${BRANCH}: ${made}`), made) : made);

/** The way back, and the plugin's own removal. @param {Removal} x @param {any} own @param {ReturnType<typeof readsBefore>} r */
function sayNext({ root, env, home, say, system, list }, own, { source, cat, accounts, pinned }) {
  say('Next, to reinstall:');
  for (const line of reinstallLines({ root, system, source, kept: keptBy(home, own.deployment), copied: !pinned })) say(`  ${line}`);
  say(`Or, to keep it removed: git -C ${root} push -u origin ${BRANCH}, and open its PR`);
  if (typeof cat === 'string') say(`The plugin: its name could not be read (${cat}): \`claude plugin list\` shows it, and \`claude plugin uninstall <it> --scope project\` from ${root} removes it`);
  else for (const line of [...pluginLines({ root, cat, env, list }), ...accountMarketplaces({ root, home, env, accounts, cat })]) say(line);
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
