#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/update-trial.mjs --to v<version> [--source <owner/repo>] [--keep] [--root DIR]
// Lays a release in a fresh worktree of origin/main (at the system's own root, a worktree of the release's tag), then the settings check (a newly red item alone blocks), the new
// copy's machine step as a dry run (#947) and the smoke; the worktree and its branch are discarded unless --keep. 0 passed, 1 a step failed, 2 usage or refused by the refresh.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { ignoredFiles, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { compareVersions, fetchRelease, FLOOR, refresh, Refused, SOURCE, TAG } from '../ci/copy-refresh.mjs';
import { FAILED_MARK, systemFolderOf } from '../ci/system-smoke.mjs';
import { deploymentOf, named } from '../lib/files.mjs';
import { globRe } from '../lib/glob.mjs';
import { labelOf } from '../lib/launchd.mjs';
import { layWorktree } from '../lib/lay-worktree.mjs';
import { compareReleases } from '../lib/release.mjs';
import { runtimeVerdict } from '../lib/runtime.mjs';
import { entriesByRtNode } from '../lib/session-hook-install.mjs';
import { ENV_FILE, localFilesOf, machinePath, NONE, ownVersion, parseEnvFile, primaryCheckout, PRODUCT_FILE, readIfThere, REGISTRY } from '../lib/settings.mjs';
import { installationOf } from '../lib/system-root.mjs';
import { bridgedDown, bridgeRefusal, migrateText, namesIn, namesOut, rangeArgs, rollbackBridges, sessionsBack, valueBridges } from '../lib/update-migrations.mjs';
import { quote } from '../lib/command-result.mjs';
import { COPY_VERSION } from './copy-offer.mjs';
import { agentByLink } from './machine.mjs';
import { ownedAt, withoutOwned } from './setup/claude-settings.mjs';
import { CLAUDE_SETTINGS, readClaudeSettings, VERSIONS_ITEM, writeClaudeSettings } from '../lib/plugin-settings.mjs';
import { ownRepository, rootAsked } from './update-changes.mjs';
import { layPin } from './update-pin.mjs';

const USAGE = 'node rational-trains/train/update-trial.mjs --to v<version> [--source <owner/repo>] [--keep] [--root DIR]';
const TRIAL_FOLDER = 'rational-trains-update';
const CHECK = 'train/deployment.mjs';
const SMOKE = 'ci/system-smoke.mjs';
export const MIGRATE = 'train/update-migrate.mjs';
const SKILLS = 'lib/skills.mjs';
/** The folder the new copy's loader reads in place of ~/.config/rt-train/ (lib/settings.mjs). */
export const LOCAL_SETTINGS = 'RT_LOCAL_SETTINGS_DIR';
export const TIMEOUT_MS = 300_000;
export const CHECK_DIED = 'the deployment check runs';
const STACK = /^\s+at .+:\d+:\d+\)?$/m;
const OUT_OF_STEP = /^\d+ things? out of step$/;
const MARK_LINE = new RegExp(`^\\s*${FAILED_MARK} (.+?)(?:: (.*))?$`);
/** What a run pushed and opened, for the one that takes it up (#2673): in the trial worktree's own git folder, so it goes with it. */
const RUN_FILE = 'rational-trains-update.json';
export const STEPS = Object.freeze({ worktree: 'the trial worktree', refresh: 'laying the release (step 3)', skills: 'the skills sync (step 3)', migrate: 'the settings migration (step 3)', settings: 'the settings check (step 4)', machine: 'the machine step, dry (step 4)', smoke: 'the smoke (step 5)' });

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} Ran
 * @typedef {(cmd: string, args: string[], options?: { cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }) => Ran} Run
 * @typedef {Map<string, string>} Marks
 * @typedef {{ label: string, note: string }} Mark
 * @typedef {keyof typeof STEPS} Step
 * @typedef {{ files: string[], localDir: string | null }} Migrated the tracked files the migration changed, and its copy of ~/.config/rt-train/
 * @typedef {{ ok: boolean, lines: string[], why?: string }} DryMachine
 * @typedef {Pick<ReturnType<typeof refresh>, 'version' | 'before'> & Partial<Pick<import('./update-move.mjs').Laid, 'files' | 'left'>>} Refreshed
 * @typedef {{ word: string, lay: (o: import('./update-move.mjs').LayOf) => import('./update-move.mjs').Laid }} Moving  a move's own word for the trial's place, and its lay (#2828)
 * @typedef {{ start: string, head: string, done: boolean }} Repair  a session's (#2678): the update's commit it began at; head: where it left the branch; done: it asked for the update to go on from there
 * @typedef {{ pr: string | null, url: string, head: string, checked: boolean, released: import('./update-release.mjs').Release | null, local: string | null, pin: boolean, back: boolean,
 *   before?: string[] | null, branch?: string, made?: boolean, mended?: boolean, repair?: Repair }} Kept
 *   pr: null for a trial kept by a failure before its pull request; head: the last commit the update made; checked: its tests passed and the baselines are lowered;
 *   local: the trial's copy of ~/.config/rt-train/; before: the ❌ items of main's own check; branch: the update's own, for a trial kept with no pull request; made: the release step ran; mended: with no pull request, it holds a repair the update took
 */

/** @type {Run} */
export const runCommand = (cmd, args, { cwd, env, timeout = TIMEOUT_MS } = {}) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr || String(r.error ?? '') };
};

/** @param {string} text */
const firstLine = (text) => text.trim().split('\n')[0];
/** @param {string} text @returns {any} its last line as JSON, undefined where that is none */
const lastJson = (text) => {
  try {
    return JSON.parse(text.trim().split('\n').at(-1) ?? '');
  } catch {
    return undefined;
  }
};
/** @param {string} text */
const errorLine = (text) => text.split('\n').find((l) => /^\w*Error\b/.test(l)) ?? firstLine(text);
/** @param {unknown} error */
const messageOf = (error) => String(/** @type {Error} */ (error)?.message ?? error);
/** @param {string} dir */
const real = (dir) => (fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir));
/** @param {Run} run @param {string} repo @param {string[]} args */
const git = (run, repo, args) => run('git', ['-C', repo, ...args]);

/** The deployment's own trial folder; the first deployment's takes its checkout's name, which named() would refuse when dotted: #683 @param {string} primary @param {string | null} [deployment] */
export const trialFolder = (primary, deployment = null) => (deployment == null ? `${TRIAL_FOLDER}-${path.basename(primary)}` : named(TRIAL_FOLDER, deployment));

/** Every git command runs from the primary checkout, never from the trial it removes: #665 @param {{ repo: string, version: string, deployment?: string | null }} o */
export function trialPlace({ repo, version, deployment = null }) {
  const primary = primaryCheckout(repo) ?? repo;
  const worktree = path.join(path.dirname(primary), trialFolder(primary, deployment));
  const branch = `${SYSTEM_DIR}/v${version}`;
  return { primary, worktree, branch, discard: discardCommands(primary, worktree, branch), was: deployment == null ? [path.join(path.dirname(primary), TRIAL_FOLDER)] : [] };
}

/** @param {string} primary @param {string} worktree @param {string} branch */
const discardCommands = (primary, worktree, branch) => [`git -C ${quote(primary)} worktree remove --force ${quote(worktree)}`, `git -C ${quote(primary)} branch -D ${quote(branch)}`];

/** @param {string} primary @param {string} branch */
export const dropRemote = (primary, branch) => `git -C ${quote(primary)} push origin --delete ${quote(branch)}`;

/** A trial's branch on origin, whoever pushed it: its commit, '' for none, null where that was not read. @param {string} dir @param {string} branch @param {Run} [run] @returns {string | null} */
export function onOrigin(dir, branch, run = runCommand) {
  const r = git(run, dir, ['ls-remote', 'origin', `refs/heads/${branch}`]);
  return r.status === 0 ? r.stdout.split(/\s/)[0] : null;
}

/** The commands that drop an update, its branch on origin with it unless origin has none: left there, it refuses the next push of the same release. @param {string} primary @param {string} worktree @param {string} branch @param {Run} [run] */
export const dropCommands = (primary, worktree, branch, run = runCommand) => [...discardCommands(primary, worktree, branch), ...(onOrigin(primary, branch, run) === '' ? [] : [dropRemote(primary, branch)])];

/** Every worktree of the repository, one whose folder is gone too. @param {string} primary @param {Run} run */
const worktreesOf = (primary, run) => git(run, primary, ['worktree', 'list', '--porcelain']).stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice('worktree '.length)));

/** The trial folder of this repository, the one a 0.7.18 or older update left in the shared folder too: #683 @param {ReturnType<typeof trialPlace>} place @param {Run} [run] */
export function trialOf(place, run = runCommand) {
  const listed = worktreesOf(place.primary, run);
  return [place.worktree, ...place.was].find((w) => fs.existsSync(w) && listed.includes(fs.realpathSync(w))) ?? null;
}

/** @param {string} worktree @param {Run} run */
function runFile(worktree, run) {
  const dir = git(run, worktree, ['rev-parse', '--absolute-git-dir']).stdout.trim();
  if (!path.isAbsolute(dir)) throw new Error(`${worktree} is no git worktree`);
  return path.join(dir, RUN_FILE);
}

/** @param {string} worktree @param {Kept} kept @param {Run} [run] */
export const keepRun = (worktree, kept, run = runCommand) => fs.writeFileSync(runFile(worktree, run), `${JSON.stringify(kept)}\n`);

/** Null where no run recorded it, or its record is not read. @param {string} worktree @param {Run} [run] @returns {Kept | null} */
export function keptRun(worktree, run = runCommand) {
  try {
    const kept = JSON.parse(readIfThere(runFile(worktree, run)) ?? 'null');
    return /^[0-9a-f]{40}$/.test(kept?.head) && (kept.pr === null || /^\d+$/.test(kept.pr)) ? kept : null;
  } catch {
    return null;
  }
}

/**
 * The release's runtime verdict for this machine, read from its tree in a scratch folder: nothing of the product is touched.
 * The tree is the one the refresh lays, its artifact checked first (#944).
 * @param {{ tag: string, source: string, from?: string, gh?: import('../ci/copy-refresh.mjs').Gh }} o @returns {import('../lib/runtime.mjs').Verdict}
 */
export function releaseRuntime({ tag, source, from, gh }) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'update-runtime-'));
  try {
    return runtimeVerdict({ tree: fetchRelease({ source, tag, dir: scratch, from, gh }).tree });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A fresh worktree of origin/main, or of the release tag `at` (#949), on its own branch, with the release it pins; an earlier run's folder or branch is
 * refused, never removed here. A local tag that differs from origin's fails the fetch, never moved.
 * @param {{ repo: string, version: string, deployment?: string | null, run?: Run, at?: string }} o
 */
export function trialWorktree({ repo, version, deployment = null, run = runCommand, at }) {
  const place = trialPlace({ repo, version, deployment });
  const folder = fs.existsSync(place.worktree) ? place.worktree : trialOf(place, run);
  const there = [folder && `the folder ${folder}`, git(run, repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${place.branch}`]).status === 0 && `the branch ${place.branch}`];
  if (there.some(Boolean)) {
    const listed = worktreesOf(place.primary, run).includes(path.join(real(path.dirname(place.worktree)), path.basename(place.worktree)));
    // Chained in the outcome's command, one for what is not there would stop the rest.
    const drop = discardCommands(place.primary, folder ?? place.worktree, place.branch).filter((_, i) => [folder || listed, there[1]][i]);
    throw new Refused([`${there.filter(Boolean).join(' and ')} from an earlier trial: remove them, then run the trial again`, ...drop.map((c) => `  ${c}`)].join('\n'));
  }
  const [ref, base] = at ? [`refs/tags/${at}:refs/tags/${at}`, `refs/tags/${at}`] : ['+refs/heads/main:refs/remotes/origin/main', 'origin/main'];
  for (const args of [['fetch', '-q', 'origin', ref], ['worktree', 'add', '-q', '-b', place.branch, place.worktree, base]]) {
    const r = git(run, repo, args);
    if (r.status !== 0) throw new Error(`git ${args.slice(0, 2).join(' ')} failed: ${firstLine(r.stderr)}`);
  }
  try {
    layWorktree(place.worktree);
  } catch (error) {
    discard({ repo, worktree: place.worktree, branch: place.branch, run });
    throw error;
  }
  return place;
}

/**
 * The check's ❌ items, label to note; null where the copy has no check. A check that dies is one ❌ of its own.
 * Each checkout's own tool: its copy's in a product, the root's at the factory (#933).
 * @param {string} root @param {Run} [run] @param {NodeJS.ProcessEnv} [env] @returns {Marks | null}
 */
export function checkMarks(root, run = runCommand, env = {}) {
  const tool = path.join(root, systemFolderOf(root), CHECK);
  if (!fs.existsSync(tool)) return null;
  const r = run(process.execPath, [tool, '--check', '--root', root], { cwd: root, env: { ...env, RT_PRODUCT_ROOT: root } });
  /** @type {Marks} */
  const marks = new Map();
  for (const m of r.stdout.split('\n').map((line) => MARK_LINE.exec(line))) if (m) marks.set(m[1], m[2] ?? '');
  if (r.status !== 0 && (!(r.status === 1 && marks.size) || STACK.test(r.stderr))) marks.set(CHECK_DIED, `exit ${r.status}: ${firstLine(r.stderr)}`);
  return marks;
}

/** An item's label without its issue citation, which a release may qualify or drop (#734). @param {string} label */
const labelKey = (label) => label.replace(/ \((?:[\w.-]+\/[\w.-]+)?#\d+\)|, (?:[\w.-]+\/[\w.-]+)?#\d+(?=\))/g, '');

/** @param {Mark} m */
export const markLine = (m) => `${FAILED_MARK} ${m.label}${m.note ? `: ${m.note}` : ''}`;

/** skewLine's words in lib/plugin-version.mjs, of a committed copy or a pin */
const SKEW = /^the plugin is (\d+(?:\.\d+){2,3}) and this product's (?:copy|pin) (\d+(?:\.\d+){2,3}):/;

/** hookVerdict's label in train/deployment.mjs and its words in lib/session-hook-install.mjs, the older copy its one lack (#2410: the gaps its machine step lays follow the command) */
const HOOK_ITEM = 'the session hook (the primary checkout follows main)';
const HOOK_SKEW = /^not installed as it should be \(its copy is (\d+(?:\.\d+){2,3}), older than (\d+(?:\.\d+){2,3})\):/;

/** #2260: a rollback below 0.8.7 finds the tick at its deployment's minute until the activation moves it back. */
const TICK_ITEMS = Object.freeze(["the dispatcher's crontab line", "the dispatcher's schedule (LaunchAgent)"]);

/** The words of a release from before bin/rt-node for this one's hook lines and watchdog LaunchAgent, each as its item's one lack (#2671). */
const HOOK_ENTRY = /^not installed as it should be \(no entry in [^;]+\): /;
const WATCHDOG_ITEM = "the watchdog's installed copies";
const AGENT_PATH = /^not the dispatcher worktree's: ([^;,\s]+)\.plist \(its PATH is not this node's, [^;]+: node moved since the install\?\): /;

/** The check prints no value: a setting's name in its note stands for whatever its label holds there. @param {string | undefined} said @param {string} label */
const labelled = (said, label) => said !== undefined && globRe(said.replace(/RT_(?:DEPLOYMENT|GCP_PROJECT|DATASET)/g, '*')).test(label);

/**
 * #2671: a rollback to a release from before bin/rt-node, `root` its tree, reads what this one laid here as red until its own
 * machine step lays it back.
 * @param {Mark} m @param {{ root: string | null, env: NodeJS.ProcessEnv, deployment: string | null }} o
 */
const laidByRtNode = (m, { root, env, deployment }) => {
  if (!root || fs.existsSync(path.join(root, systemFolderOf(root), 'bin', 'rt-node'))) return false;
  const here = { ...process.env, ...env };
  const key = labelKey(m.label);
  if (key === HOOK_ITEM) return HOOK_ENTRY.test(m.note) && entriesByRtNode(here);
  return key === WATCHDOG_ITEM && labelled(AGENT_PATH.exec(m.note)?.[1], labelOf('watchdog', deployment)) && agentByLink({ home: here.HOME || os.homedir(), deployment });
};

/**
 * #909: the copy just laid ahead of a user-scope plugin, which follows it only once the update merges; #936: the hook's copy,
 * which the machine step lays; #953: a rollback's copy behind the plugin, which its machine step moves down.
 * @param {Mark} m @param {boolean} down
 */
const followsCopy = (m, down) => {
  const key = labelKey(m.label);
  if (down && TICK_ITEMS.includes(key) && /does not run /.test(m.note)) return true;
  const skew = key === VERSIONS_ITEM ? SKEW.exec(m.note) : key === HOOK_ITEM && !down ? HOOK_SKEW.exec(m.note) : null;
  return skew != null && compareReleases(skew[down ? 1 : 2], skew[down ? 2 : 1]) > 0;
};

/**
 * Only an item ❌ after and not before blocks, the update's own plugin skew never; with `before` unknown every other ❌
 * does, and a new check that dies always does. `down`: the new copy, in `root`, is a rollback's (#953).
 * @param {Marks | null} before @param {Marks | null} after @param {{ down?: boolean, root?: string | null, env?: NodeJS.ProcessEnv, deployment?: string | null }} [o]
 * @returns {{ ok: boolean, blocking: Mark[], already: Mark[], skew: Mark[], lines: string[] }}
 */
export function settingsStep(before, after, { down = false, root = null, env = {}, deployment = null } = {}) {
  if (!after) return { ok: false, blocking: [], already: [], skew: [], lines: [`the new copy has no ${SYSTEM_DIR}/${CHECK}: its settings cannot be checked`] };
  const marks = [...after].map(([label, note]) => ({ label, note }));
  const red = new Set([...(before?.keys() ?? [])].map(labelKey));
  const died = (/** @type {Mark} */ m) => m.label === CHECK_DIED;
  const already = marks.filter((m) => !died(m) && red.has(labelKey(m.label)));
  const skew = marks.filter((m) => !died(m) && !already.includes(m) && (followsCopy(m, down) || (down && laidByRtNode(m, { root, env, deployment }))));
  const blocking = marks.filter((m) => !already.includes(m) && !skew.includes(m));
  const lines = [
    `the settings check: ${blocking.length} newly ${FAILED_MARK}, ${already.length} already ${FAILED_MARK}${skew.length ? `, the plugin ${down ? 'ahead of' : 'behind'} the new copy until the ${down ? 'rollback' : 'update'} merges` : ''}${before ? '' : ` (the old copy's check is unknown: every ${skew.length ? 'other ' : ''}one blocks)`}`,
    ...blocking.map((m) => `  ${markLine(m)}`),
    ...already.map((m) => `  already red, not blocking: ${markLine(m)}`),
    ...skew.map((m) => `  the update's own skew, not blocking: ${markLine(m)}`),
    ...(blocking.length ? ['add what each newly red line names to the product\'s files, then run the trial again'] : []),
  ];
  return { ok: !blocking.length, blocking, already, skew, lines };
}

/** @param {string} root @param {Run} [run] @param {NodeJS.ProcessEnv} [env] @returns {{ ok: boolean, lines: string[] }} */
export function smokeStep(root, run = runCommand, env = {}) {
  const r = run(process.execPath, [path.join(root, systemFolderOf(root), SMOKE), '--root', root], { cwd: root, env: { ...env, RT_PRODUCT_ROOT: root } });
  const out = r.stdout.trim().split('\n');
  if (r.status === 0) return { ok: true, lines: [out.at(-1) ?? 'system smoke: ok'] };
  const failed = out.filter((l) => l.startsWith('FAILED'));
  return { ok: false, lines: [...(failed.length ? failed : [`exit ${r.status}: ${firstLine(r.stderr)}`]), 'the new copy does not start: report it to the system\'s repository'] };
}

/**
 * The new copy's own migration of the trial's settings (#561), and its machine step's dry run (#947), which a copy from before
 * it has not; none where it has no update-migrate.mjs.
 * @param {string} root @param {string} from @param {string} to @param {Run} [run] @param {NodeJS.ProcessEnv} [env]
 * @returns {Migrated & { ok: boolean, lines: string[], machine: DryMachine | null, refused?: boolean }} refused: the target's range refuses `from` (#1982)
 */
export function migrateStep(root, from, to, run = runCommand, env = {}) {
  const tool = path.join(root, systemFolderOf(root), MIGRATE);
  if (!fs.existsSync(tool)) return { ok: true, files: [], localDir: null, lines: [], machine: null };
  const r = run(process.execPath, [tool, '--settings', '--root', root, ...rangeArgs({ from, to }, to)], { cwd: root, env: { ...env, RT_PRODUCT_ROOT: root } });
  const out = lastJson(r.stdout);
  const machine = Array.isArray(out?.machine?.lines) && Array.isArray(out?.steps) ? out.machine : null;
  if ((r.status === 0 && out?.ok === true) || machine) return { ok: true, files: out.files, localDir: out.localDir ?? null, lines: out.steps.map((/** @type {string} */ l) => `the settings migration: ${l}`), machine };
  return { ok: false, files: [], localDir: null, lines: [`the settings migration: ${out?.why ?? `exit ${r.status}: ${firstLine(r.stderr || r.stdout)}`}`], machine: null, refused: out?.refused === true };
}

/** This machine's files of the local level, each with its name, as the loader reads them. @param {NodeJS.ProcessEnv} env @param {string | null} deployment */
export const localFiles = (env, deployment) => {
  const dir = env[LOCAL_SETTINGS];
  return localFilesOf(deployment).map((name) => ({ name, file: dir ? path.join(dir, name) : machinePath(env.HOME || os.homedir(), name) }));
};

/** @param {ReturnType<typeof valueBridges>} bridges @param {string} line */
const bridgeSaid = (bridges, line) => `the rollback's bridge (${bridges[0]?.version}): ${line}`;

/**
 * #2168: a rollback below a release that brought a value its older loader refuses (valueBridges): the trial's own
 * rational-trains.env reads the older one. The live file waits for the activation.
 * @param {{ worktree: string, bridges: ReturnType<typeof valueBridges> }} o @returns {string[]}
 */
function envDown({ worktree, bridges }) {
  const own = path.join(worktree, ENV_FILE);
  const read = fs.existsSync(own) ? own : path.join(primaryCheckout(worktree) ?? worktree, ENV_FILE);
  const next = bridges.length ? bridgedDown(readIfThere(read) ?? '', read, bridges) : null;
  if (!next) return [];
  fs.writeFileSync(own, next.text, { mode: 0o600 });
  return next.changed.map((c) => bridgeSaid(bridges, `${own}, read by the trial in place of ${read}: ${c}`));
}

/**
 * #2168: the same for the machine's files, in a folder the trial reads whole in place of ~/.config/rt-train/, the migration's
 * copies taken where it made them. @param {{ worktree: string, bridges: ReturnType<typeof valueBridges>, deployment: string | null, env: NodeJS.ProcessEnv, localDir: string | null }} o
 * @returns {{ lines: string[], localDir: string | null }}
 */
function machineDown({ worktree, bridges, deployment, env, localDir }) {
  const files = localFiles(env, deployment).map(({ name, file }) => {
    const at = localDir && fs.existsSync(path.join(localDir, name)) ? path.join(localDir, name) : file;
    const text = readIfThere(at);
    return { name, file, text, next: text == null || !bridges.length ? null : bridgedDown(text, at, bridges) };
  });
  if (!files.some((f) => f.next)) return { lines: [], localDir };
  const view = localDir ?? path.join(git(runCommand, worktree, ['rev-parse', '--absolute-git-dir']).stdout.trim(), 'rational-trains-bridged');
  fs.mkdirSync(view, { recursive: true, mode: 0o700 });
  for (const f of files) if (f.text != null) fs.writeFileSync(path.join(view, f.name), f.next?.text ?? f.text, { mode: 0o600 });
  return { lines: files.flatMap((f) => (f.next?.changed ?? []).map((c) => bridgeSaid(bridges, `${f.file}, read by the trial from ${view}: ${c}`))), localDir: view };
}

/**
 * #1415 G1, #2158: each of `values` into `write`, the text of `read` (the env file a loader reads now, a new one where there is
 * none), where no file of the local level sets the name: an override and every other line stay. Null where nothing is written.
 * @param {{ values: Record<string, string>, read: string, write: string, deployment: string | null, env: NodeJS.ProcessEnv }} o @returns {string | null}
 */
export function keepLocally({ values, read, write, deployment, env }) {
  const local = localFiles(env, deployment).map((l) => l.file);
  const next = namesIn(readIfThere(read) ?? '', read, local.map((file) => ({ file, text: readIfThere(file) ?? '' })), values);
  if (next == null) return null;
  fs.writeFileSync(write, next.text, { mode: 0o600 });
  return `${next.written.join(', ')} into ${write}${write === read ? '' : `, read by the trial in place of ${read}`}, where the release's loader reads ${next.written.length === 1 ? 'it' : 'them'}`;
}

/**
 * #1415 G1, #2158: a rollback lays a loader that refuses, in the product file, each name a release it rolls back let the project
 * level set (rollbackBridges): their lines go from the trial's (the rollback's PR carries that), and their values, the product's
 * on main, into the trial's own rational-trains.env, under each entry's version.
 * @param {{ worktree: string, repo: string, at: string | undefined, from: string, version: string, deployment: string | null, env: NodeJS.ProcessEnv }} o
 *   at: the tag a root trial's worktree is, whose product file names nothing yet: the repository's names it
 * @returns {{ files: string[], lines: string[] }}
 */
function levelsDown({ worktree, repo, at, from, version, deployment, env }) {
  const conf = path.join(worktree, PRODUCT_FILE);
  const own = path.join(worktree, ENV_FILE);
  /** @type {{ files: string[], lines: string[] }} */
  const out = { files: [], lines: [] };
  for (const { version: bridge, names } of rollbackBridges(from, version)) {
    const text = readIfThere(conf) ?? '';
    const taken = namesOut(text, conf, names);
    const values = at ? namesOut(readIfThere(path.join(repo, PRODUCT_FILE)) ?? '', PRODUCT_FILE, names).values : taken.values;
    const said = (/** @type {string} */ l) => `the rollback's bridge (${bridge}): ${l}`;
    if (taken.text !== text) {
      fs.writeFileSync(conf, taken.text);
      out.files = [PRODUCT_FILE];
      out.lines.push(said(`${taken.found.join(', ')} out of ${PRODUCT_FILE}, whose line${taken.found.length === 1 ? '' : 's'} the release's loader refuses; the PR carries that`));
    }
    const local = keepLocally({ values, read: fs.existsSync(own) ? own : path.join(primaryCheckout(worktree) ?? worktree, ENV_FILE), write: own, deployment, env });
    if (local) out.lines.push(said(local));
  }
  return out;
}

/**
 * #2073: a rollback's product file without each line of a setting this release reads and the release laid does not know, or
 * with the name it knew where this release renamed it (the entry's `was`). That release's project loader refuses such a line
 * for a named deployment whose RT_DEPLOYMENT is not in the environment (0.7.47's reads no rational-trains.env, so no pending
 * name), and on every checkout that pulls main. The PR carries that.
 * @param {{ worktree: string, at: string | undefined, version: string, old: string, run: Run, env: NodeJS.ProcessEnv }} o `old`: the
 *   copy on origin/main before the lay, never an open range's start (#2073 C1)
 * @returns {{ files: string[], lines: string[] }}
 */
function newerOut({ worktree, at, version, old, run, env }) {
  if (at || compareVersions(version, old) >= 0) return { files: [], lines: [] };
  const said = (/** @type {string} */ l) => `the rollback's product file: ${l}`;
  const r = run(process.execPath, [path.join(worktree, systemFolderOf(worktree), 'lib/settings.mjs'), '--names'], { cwd: worktree, env: { ...env, RT_PRODUCT_ROOT: worktree } });
  const target = lastJson(r.stdout);
  if (!Array.isArray(target?.names) || !Array.isArray(target?.was)) return { files: [], lines: [said(`kept as main has it, ${version}'s names not read (exit ${r.status}: ${firstLine(r.stderr || r.stdout)})`)] };
  const known = new Set([...target.names, ...target.was]);
  const newer = REGISTRY.filter((e) => !known.has(e.variable)).map((e) => ({ name: e.variable, was: e.was && known.has(e.was) ? String(e.was) : null }));
  const conf = path.join(worktree, PRODUCT_FILE);
  const text = readIfThere(conf) ?? '';
  const renamed = newer.flatMap((e) => (e.was ? [/** @type {[string, string]} */ ([e.name, e.was])] : []));
  let m;
  try {
    m = migrateText(text, conf, { renamed, removed: newer.filter((e) => !e.was).map((e) => e.name) });
  } catch (error) {
    return { files: [], lines: [said(`kept as main has it: ${messageOf(error)}`)] };
  }
  if (!m.changed.length) return { files: [], lines: [] };
  fs.writeFileSync(conf, m.text);
  return { files: [PRODUCT_FILE], lines: [...m.changed.map(said), said(`those are ${old}'s settings, which ${version}'s loader refuses; the PR carries the file, and an update back to ${old} writes them again where its migration wrote them (one set by hand is yours to set again)`)] };
}

/**
 * #2156: a rollback's settings without the allow rules the last update added (its own commit records them), every other rule and
 * key kept, a container they made gone; a file git ignores is the product's. @param {string} worktree @param {Run} [run]
 * @returns {{ files: string[], lines: string[] }}
 */
export function allowBack(worktree, run = runCommand) {
  try {
    const owned = ownedAt((args) => {
      const r = git(run, worktree, args);
      return r.status === 0 ? r.stdout : null;
    }, 'HEAD');
    if (!owned || ignoredFiles(worktree, [CLAUDE_SETTINGS]).length) return { files: [], lines: [] };
    const value = readClaudeSettings(worktree);
    const next = withoutOwned(value, owned);
    if (next === value) return { files: [], lines: [] };
    if (next) writeClaudeSettings(worktree, next);
    else fs.rmSync(path.join(worktree, CLAUDE_SETTINGS));
    return { files: [CLAUDE_SETTINGS], lines: [`the rollback's settings: ${owned.rules.length} allow rule(s) the last update added taken out of ${CLAUDE_SETTINGS}${next ? ', every other rule and key kept' : ', which it made: removed'}`] };
  } catch (error) {
    return { files: [], lines: [`the rollback's settings: ${CLAUDE_SETTINGS} kept as main has it: ${messageOf(error)}`] };
  }
}

/** allowBack on a product's rollback, nothing else. @param {{ worktree: string, at: string | undefined, from: string, to: string, run: Run }} o */
const rollbackAllow = ({ worktree, at, from, to, run }) => (at || compareVersions(to, from) >= 0 ? { files: [], lines: [] } : allowBack(worktree, run));

/** @param {DryMachine | null} m @returns {{ ok: boolean, lines: string[] }} */
function dryStep(m) {
  const said = (/** @type {string} */ l) => `the machine step, dry: ${l}`;
  if (!m) return { ok: true, lines: [said('skipped: the new copy has no dry machine step')] };
  const lines = m.lines.map(said);
  return m.ok ? { ok: true, lines } : { ok: false, lines: [...lines, said(`FAILED: ${m.why ?? 'no reason given'}`), 'the install after the merge would stop there: fix what it names, then run the update again'] };
}

/**
 * The new copy's skills into .claude/skills/, as setup lays them (#755); none where the copy has no lib/skills.mjs.
 * #824: out-of-step notes (a product's own skill) pass; a sync that dies before its summary line fails the trial.
 * @param {string} root @param {Run} [run] @param {NodeJS.ProcessEnv} [env] @returns {{ ok: boolean, files: string[], lines: string[] }}
 */
export function skillsStep(root, run = runCommand, env = {}) {
  const tool = path.join(root, SYSTEM_DIR, SKILLS);
  if (!fs.existsSync(tool)) return { ok: true, files: [], lines: [] };
  const r = run(process.execPath, [tool, '--sync', root], { cwd: root, env: { ...env, RT_PRODUCT_ROOT: root } });
  const out = r.stdout.trim().split('\n').map((l) => l.trim()).filter(Boolean);
  const files = out.flatMap((l) => /^(?:wrote|removed) (\S+)$/.exec(l)?.[1] ?? []);
  const synced = files.length ? [`the skills: ${files.length} cop${files.length === 1 ? 'y' : 'ies'} synced to the new copy (${files.join(', ')})`] : [];
  if (r.status === 0) return { ok: true, files, lines: synced };
  if (OUT_OF_STEP.test(out.at(-1) ?? '')) return { ok: true, files, lines: [...synced, ...out.filter((l) => !/^(?:wrote|removed) /.test(l)).map((l) => `the skills (a note): ${l}`)] };
  return { ok: false, files: [], lines: [`the skills sync: exit ${r.status}: ${errorLine(r.stderr) || out.at(-1) || 'no output'}`] };
}

/**
 * Where a trial starts: origin/main, its copy's version and its own check; at the system's own root (#949) the release tag,
 * this checkout's version and check. @param {string} repo @param {string} worktree @param {string} tag
 * @returns {{ at: string | undefined, version: string, checked: string }}
 */
const startOf = (repo, worktree, tag) => (ownRepository(repo) ? { at: tag, version: path.join(repo, 'VERSION'), checked: repo } : { at: undefined, version: path.join(worktree, COPY_VERSION), checked: worktree });

/**
 * A product's trial lays the release as its copy, or by its pin where main has one, or as a move between the two does (#2828), then syncs its skills (#755).
 * @param {{ worktree: string, tag: string, source?: string, from?: string, gh?: import('../ci/copy-refresh.mjs').Gh, move?: Moving, run: Run, env: NodeJS.ProcessEnv, lines: string[] }} o
 * @returns {{ refreshed: Refreshed | null, skills: string[], step: Step | null, more: string[], refused?: boolean }}
 */
function layRelease({ worktree, tag, source, from, gh, move, run, env, lines }) {
  const log = (/** @type {string} */ line) => void lines.push(line);
  let refreshed;
  try {
    refreshed = move ? move.lay({ root: worktree, tag, from, gh, run, env, log }) : installationOf(worktree)?.kind === 'pin' ? layPin({ root: worktree, version: tag.slice(1), env, log }) : refresh({ root: worktree, tag, source, from, gh, log });
  } catch (error) {
    return { refreshed: null, skills: [], step: 'refresh', more: [messageOf(error)], refused: error instanceof Refused };
  }
  const synced = skillsStep(worktree, run, env);
  lines.push(...synced.lines);
  return { refreshed, skills: synced.files, step: synced.ok ? null : 'skills', more: [] };
}

/**
 * The laid copy proved: its settings migration, its check, its machine step dry and its smoke; asked again of a session's repair (#2678).
 * @param {{ worktree: string, from: string, to: string, before: Marks | null, bridges?: ReturnType<typeof valueBridges>, deployment: string | null, run: Run, env: NodeJS.ProcessEnv }} o
 * @returns {{ step: Step | null, lines: string[], migrated: Migrated, refused?: boolean }}
 */
export function prove({ worktree, from, to, before, bridges = [], deployment, run, env }) {
  const migration = migrateStep(worktree, from, to, run, { ...env, RT_DEPLOYMENT: deployment ?? '' });
  const machineFiles = machineDown({ worktree, bridges, deployment, env, localDir: migration.localDir });
  const migrated = { files: migration.files, localDir: machineFiles.localDir };
  const lines = [...migration.lines, ...machineFiles.lines];
  if (!migration.ok) return { step: 'migrate', lines, migrated, refused: migration.refused };
  const view = migrated.localDir ? { ...env, [LOCAL_SETTINGS]: migrated.localDir } : env;
  const settings = settingsStep(before, checkMarks(worktree, run, view), { down: compareVersions(to, from) < 0, root: worktree, env, deployment });
  lines.push(...settings.lines);
  if (!settings.ok) return { step: 'settings', lines, migrated };
  const dry = dryStep(migration.machine);
  lines.push(...dry.lines);
  if (!dry.ok) return { step: 'machine', lines, migrated };
  const smoke = smokeStep(worktree, run, view);
  return { step: smoke.ok ? null : 'smoke', lines: [...lines, ...smoke.lines], migrated };
}

/**
 * The trial: nothing committed or pushed, nothing touched outside its worktree and branch. At the system's own root (#949) its
 * worktree is the release tag itself, checked against this checkout: no copy is laid and no skill synced.
 * @param {{ repo: string, tag: string, source?: string, from?: string, gh?: import('../ci/copy-refresh.mjs').Gh, since?: string, deployment?: string | null, move?: Moving, run?: Run, env?: NodeJS.ProcessEnv }} o
 *   `since`: the version the update migrates from, else the copy on origin/main (this checkout's own VERSION at the root)
 * @returns {{ ok: boolean, step: Step | null, worktree: string, branch: string, refreshed: Refreshed | null, migrated: Migrated, skills: string[], lines: string[], discard: string[], before: string[] | null, refused?: boolean }}
 */
export function trial({ repo, tag, source, from, gh, since, deployment = null, move, run = runCommand, env = {} }) {
  const version = TAG.exec(tag)?.[1];
  if (!version) throw new Refused(`--to takes a release tag of the system, v<major>.<minor>.<patch>: ${JSON.stringify(tag)}`);
  const word = move?.word ?? version;
  const { worktree, branch, discard } = trialPlace({ repo, version: word, deployment });
  const start = startOf(repo, worktree, tag);
  /** @type {string[]} */
  const lines = [];
  /** @type {Refreshed | null} */
  let refreshed = null;
  /** @type {Migrated} */
  let migrated = { files: [], localDir: null };
  /** @type {string[]} */
  let skills = [];
  /** @type {Marks | null} */
  let before = null;
  /** @param {Step | null} step @param {string[]} more */
  const end = (step, more, refused = false) => ({ ok: step == null, step, worktree, branch, refreshed, migrated, skills, lines: [...lines, ...more], discard, before: before && [...before.keys()], ...(refused ? { refused } : {}) });
  try {
    trialWorktree({ repo, version: word, deployment, run, at: start.at });
  } catch (error) {
    return end('worktree', [messageOf(error)]);
  }
  lines.push(`the trial worktree: ${worktree} (${branch}) at ${start.at ?? 'origin/main'}`);
  const old = since ?? ownVersion(start.version) ?? FLOOR;
  const onMain = ownVersion(start.version) ?? old;
  before = checkMarks(start.checked, run, env);
  if (!start.at) {
    const laid = layRelease({ worktree, tag, source, from, gh, move, run, env, lines });
    ({ refreshed, skills } = laid);
    if (laid.step) return end(laid.step, laid.more, laid.refused);
  }
  const newest = /** @type {string} */ ([old, onMain].sort(compareVersions).at(-1));
  const values = valueBridges(newest, version);
  const refused = bridgeRefusal(env, values, version);
  if (refused) return end('settings', [refused], true);
  const bridged = levelsDown({ worktree, repo, at: start.at, from: newest, version, deployment, env });
  const ownEnv = envDown({ worktree, bridges: values });
  const newer = newerOut({ worktree, at: start.at, version, old: onMain, run, env });
  const copyOnly = () => parseEnvFile(readIfThere(path.join(worktree, PRODUCT_FILE)) ?? '', PRODUCT_FILE).RT_COPY_UPDATE_RELEASE === NONE;
  const sessions = sessionsBack(worktree, { from: onMain, to: version, ignores: (paths) => ignoredFiles(worktree, paths), copyOnly });
  const allow = rollbackAllow({ worktree, at: start.at, from: onMain, to: version, run });
  lines.push(...bridged.lines, ...ownEnv, ...newer.lines, ...sessions.steps.map((l) => `the rollback's entry file: ${l}`), ...allow.lines);
  const proved = prove({ worktree, from: old, to: version, before, bridges: values, deployment, run, env });
  migrated = { files: [...new Set([...proved.migrated.files, ...bridged.files, ...newer.files, ...sessions.files, ...allow.files, ...(refreshed?.files ?? [])])], localDir: proved.migrated.localDir };
  return end(proved.step, proved.lines, proved.refused);
}

/** @param {{ repo: string, worktree: string, branch: string, run?: Run }} o @returns {{ ok: boolean, lines: string[] }} */
export function discard({ repo, worktree, branch, run = runCommand }) {
  const primary = primaryCheckout(repo) ?? repo;
  const steps = [['worktree', 'remove', '--force', worktree], ['branch', '-D', branch]].map((args) => ({ args, r: git(run, primary, args) }));
  const lines = steps.map(({ args, r }) => (r.status === 0 ? `removed: git ${args.slice(0, 2).join(' ')} ${quote(args.at(-1) ?? '')}` : `not removed (${firstLine(r.stderr)}): git -C ${quote(primary)} ${args.map(quote).join(' ')}`));
  return { ok: steps.every((s) => s.r.status === 0), lines };
}

if (isMain(import.meta.url)) {
  /** @type {{ to?: string, source?: string, keep?: boolean, root?: string } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { to: { type: 'string' }, source: { type: 'string' }, keep: { type: 'boolean' }, root: { type: 'string' } } }));
  } catch {
    a = null;
  }
  if (!a?.to || !TAG.test(a.to) || (a.source !== undefined && !SOURCE.test(a.source))) {
    console.error(USAGE);
    process.exit(2);
  }
  let repo;
  let result;
  try {
    repo = rootAsked(a.root);
    result = trial({ repo, tag: a.to, source: a.source, deployment: deploymentOf(process.env, repo) });
  } catch (error) {
    console.error(`update-trial: ${firstLine(messageOf(error))}`);
    process.exit(2);
  }
  for (const line of result.lines) console.log(line);
  if (result.step !== 'worktree') {
    if (a.keep) console.log([`kept ${result.worktree} (${result.branch}); to remove it:`, ...result.discard.map((c) => `  ${c}`)].join('\n'));
    else for (const line of discard({ repo, worktree: result.worktree, branch: result.branch }).lines) console.log(line);
  }
  console.log(result.ok ? `update trial: passed, ${a.to} lays, checks and starts; the product's checkouts still run the old version` : `update trial: FAILED at ${STEPS[/** @type {Step} */ (result.step)]}; the product's checkouts still run the old version`);
  process.exit(result.ok ? 0 : result.refused ? 2 : 1);
}
