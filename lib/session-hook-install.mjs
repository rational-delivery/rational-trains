#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/session-hook-install.mjs --install [--dry-run | --held] [--repo <checkout> --follows yes|no]: the session hook's
// copy in the state root and its SessionStart and UserPromptSubmit entries in each Claude folder's settings.json, while a
// deployment here says yes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { quote, runner } from './command-result.mjs';
import { readSchedule } from './schedule.mjs';
import { applyFile, planFile } from './settings-file.mjs';
import { activationHolder, activationLock, heldBy, holdActivation, stateRoot } from './files.mjs';
import { followsMain, primaryOf } from './primary.mjs';
import { ConfigError, isMainModule, isNewer, SYSTEM_FILE } from './settings.mjs';
import { configFolders, dispatcherSystems, scheduleUnread } from './skill-pointers.mjs';
import { systemPrefix, systemRoot } from './system-root.mjs';
import { rtVersion, VERSION_FILE } from './version.mjs';

const COPY_DIR = 'session-hook';
/** The system's own version file and defaults, never the product's: the hook's copy reads them beside itself. */
const BESIDE = [SYSTEM_FILE, VERSION_FILE].map((f) => path.relative(systemRoot(), f));
/** What own-git.mjs loads of each host, and the two processes that start from it: git's helper and the one that asks for a token (#2961). */
const ACCOUNTS = { github: ['own', 'web', 'ci-folders', 'gh/calls', 'app/account', 'app/git', 'app/credential', 'app/token', 'app/mint', 'app/rights'] };
const OWN_GIT = ['own-git', 'remotes', ...Object.entries(ACCOUNTS).flatMap(([host, files]) => files.map((file) => `${host}/${file}`))].map((file) => `lib/code-host/${file}.mjs`);
export const COPIED = Object.freeze(['lib/session-hook.mjs', 'lib/files.mjs', 'lib/git-credentials.mjs', 'lib/primary.mjs', ...OWN_GIT, 'lib/release.mjs', 'lib/settings.mjs', 'lib/env-names.mjs', 'lib/lock.mjs', 'lib/platform.mjs', 'lib/pin.mjs', 'lib/system-root.mjs', 'train/status/mcp-sessions.mjs', 'bin/rt-node', ...BESIDE]);
/** @param {string} dir */
const versionIn = (dir) => rtVersion(path.join(dir, BESIDE[1]));
export const MARK = 'rt-session-hook';
export const HELD = 'session-hook-held.json';
const MATCHER = 'startup|resume';
const TIMEOUT_S = 90;
const PROMPT_TIMEOUT_S = 10;
const USAGE = `usage: node ${systemPrefix()}lib/session-hook-install.mjs --install [--dry-run | --held] [--repo <checkout> --follows yes|no]`;

/**
 * @typedef {typeof runner} Run
 * @typedef {{ folder: string, file: string, before: string | null, after: string | null, note: string | null }} Entry  after null: kept as it is
 * @typedef {ReturnType<typeof hookPlan>} Plan
 */

/** @param {string} home */
export const copyDir = (home) => path.join(stateRoot(home), COPY_DIR);

/** What an entry's line runs, whatever starts it: a release before #2671 wrote a bare `node`. @param {string} dir @param {'session-start' | 'prompt'} what */
const callOf = (dir, what) => `${quote(path.join(dir, 'lib', 'session-hook.mjs'))} --${what}`;

/** Through `sh`, so the copy's bin/rt-node needs no mode; `|| true`: a node that cannot even load the hook still never fails a session. @param {string} dir @param {'session-start' | 'prompt'} what */
const lineOf = (dir, what) => `sh ${quote(path.join(dir, 'bin', 'rt-node'))} ${callOf(dir, what)} || true  # ${MARK}`;

/** @param {string} dir */
export const entryCommand = (dir) => lineOf(dir, 'session-start');

/** #2212: the prompt's entry, which only reads. @param {string} dir */
export const promptCommand = (dir) => lineOf(dir, 'prompt');

/** @param {unknown} hook */
const ours = (hook) => typeof (/** @type {any} */ (hook)?.command) === 'string' && /** @type {any} */ (hook).command.includes(MARK);

/**
 * The dispatcher's copy's version while it is older than `system`'s, whose loader refuses a name it does not know (#533); else null.
 * @param {string | null} dispatcher @param {string | null} system
 */
export function olderCopy(dispatcher, system) {
  const mine = system && versionIn(system);
  if (!dispatcher || !mine) return null;
  const theirs = versionIn(dispatcher);
  return !theirs || isNewer(mine, theirs) ? (theirs ?? 'no version') : null;
}

/**
 * In the deployment's state folder, which no loader reads, until its tick runs a copy that knows them (#533); null takes them back.
 * @param {string} dir @param {{ file: string, entries: { variable: string, value: string }[] } | null} held
 */
export function holdKeys(dir, held) {
  if (held) put(path.join(dir, HELD), `${JSON.stringify(held)}\n`, 0o600);
  else fs.rmSync(path.join(dir, HELD), { force: true });
}

/** @param {string} dir @returns {{ variable: string, value: string }[]} none for a file that is not there or not read */
export function heldEntries(dir) {
  try {
    const entries = JSON.parse(fs.readFileSync(path.join(dir, HELD), 'utf8')).entries;
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

/** @param {string} dir @param {boolean} dry @returns {string | null} */
function releaseHeld(dir, dry) {
  const file = path.join(dir, HELD);
  if (!fs.existsSync(file)) return null;
  try {
    const held = JSON.parse(fs.readFileSync(file, 'utf8'));
    const plan = planFile({ file: held.file, level: 'local', entries: held.entries });
    const what = `${plan.diff.join('; ') || 'nothing new'} to ${held.file}`;
    if (dry) return `would write the held ${what}`;
    applyFile(plan);
    fs.rmSync(file);
    return `wrote the held ${what}`;
  } catch (error) {
    return `the held settings in ${file} are not written yet (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}); each tick tries again`;
  }
}

/**
 * The operator's settings with this system's entries put last (command, and prompt beside it) or taken out (null); every other
 * key and hook as it was. @param {Record<string, any>} json @param {string | null} command @param {string | null} [prompt]
 */
export function withEntry(json, command, prompt = null) {
  /** @type {Record<string, string | null>} */
  const wanted = { SessionStart: command, UserPromptSubmit: command && prompt };
  /** @type {(event: string) => ({ hooks?: unknown[] } & Record<string, unknown>)[]} */
  const listOf = (event) => (Array.isArray(json.hooks?.[event]) ? json.hooks[event] : []);
  if (!command && !Object.keys(wanted).some((event) => listOf(event).some((g) => Array.isArray(g?.hooks) && g.hooks.some(ours)))) return json;
  const hooks = { ...json.hooks };
  for (const [event, line] of Object.entries(wanted)) {
    const kept = listOf(event).flatMap((g) => {
      if (!Array.isArray(g?.hooks) || !g.hooks.some(ours)) return [g];
      const rest = g.hooks.filter((h) => !ours(h));
      return rest.length ? [{ ...g, hooks: rest }] : [];
    });
    if (line) kept.push({ ...(event === 'SessionStart' && { matcher: MATCHER }), hooks: [{ type: 'command', command: line, timeout: event === 'SessionStart' ? TIMEOUT_S : PROMPT_TIMEOUT_S }] });
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  const out = { ...json, hooks };
  // #759: no `"hooks": {}` left once the system's entry was the last hook.
  if (!Object.keys(hooks).length) delete out.hooks;
  return out;
}

/** @param {string} file @returns {{ json: Record<string, any> | null, text: string | null, note: string | null }} */
function readClaudeSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return { json: {}, text: null, note: null };
    return { json: null, text: null, note: `kept: ${file} cannot be read` };
  }
  try {
    const json = JSON.parse(text);
    if (json && typeof json === 'object' && !Array.isArray(json) && (json.hooks == null || (typeof json.hooks === 'object' && !Array.isArray(json.hooks)))) return { json, text, note: null };
  } catch {
    // Not JSON: refused below, never written over.
  }
  return { json: null, text, note: `kept: ${file} is not a JSON object whose hooks are an object, so it is never written over` };
}

/** Whether a folder's settings.json holds our entry for `event` that makes `call`, by any release's line. @param {string} folder @param {string} event @param {string} call */
const entryIn = (folder, event, call) => (readClaudeSettings(path.join(folder, 'settings.json')).json?.hooks?.[event] ?? []).some((/** @type {any} */ g) => g?.hooks?.some((/** @type {any} */ h) => ours(h) && h.command.includes(call)));

/** #2671: every Claude folder here holds both entries through bin/rt-node, which an older release's check reads as none. @param {NodeJS.ProcessEnv} env */
export function entriesByRtNode(env) {
  const home = env.HOME || os.homedir();
  const dir = copyDir(home);
  let folders;
  try {
    folders = configFolders({ ...env, HOME: home }).filter((f) => fs.existsSync(f));
  } catch {
    return false;
  }
  return folders.length > 0 && folders.every((f) => entryIn(f, 'SessionStart', entryCommand(dir)) && entryIn(f, 'UserPromptSubmit', promptCommand(dir)));
}

/**
 * What would change, written nowhere: `on` while a deployment says yes, `off` while none does and every one was read, else `held`.
 * @param {{ env: NodeJS.ProcessEnv, home: string, run?: Run, schedule?: string, repo?: { checkout: string, follows: boolean } | null }} o
 */
export function hookPlan({ env, home, run = runner, schedule, repo = null }) {
  const text = schedule ?? readSchedule({ home, crontab: env.DISPATCH_CRONTAB || 'crontab' }, run);
  const systems = dispatcherSystems(text);
  /** @type {Map<string, boolean | null>} */
  const said = new Map();
  const unread = scheduleUnread(text);
  for (const system of systems) {
    const primary = primaryOf(system, run);
    if (primary) said.set(primary, null);
    else unread.push(`unread: ${system} is in no repository`);
  }
  if (repo) said.set(primaryOf(repo.checkout, run) ?? repo.checkout, repo.follows);
  const yes = [];
  for (const [primary, given] of said) {
    try {
      if (given ?? followsMain(primary, env)) yes.push(primary);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      unread.push(`unread: ${primary}'s settings (${error.message.split('\n')[0].slice(0, 160)})`);
    }
  }
  const action = yes.length ? 'on' : unread.length ? 'held' : 'off';
  const dir = copyDir(home);
  const mine = versionIn(systemRoot());
  const theirs = versionIn(dir);
  const complete = COPIED.every((f) => fs.existsSync(path.join(dir, f)));
  const copy = action === 'on' ? (!complete || (mine && (!theirs || isNewer(mine, theirs))) ? 'write' : 'keep') : action === 'off' && fs.existsSync(dir) ? 'remove' : 'keep';
  const command = entryCommand(dir);
  /** @type {Entry[]} */
  const entries = configFolders({ ...env, HOME: home }).map((folder) => {
    const file = path.join(folder, 'settings.json');
    if (!fs.existsSync(folder)) return { folder, file, before: null, after: null, note: `skipped: ${folder} is not there` };
    const { json, text, note } = readClaudeSettings(file);
    if (!json || action === 'held') return { folder, file, before: text, after: null, note };
    const next = withEntry(json, action === 'on' ? command : null, promptCommand(dir));
    return { folder, file, before: text, after: next === json ? null : `${JSON.stringify(next, null, 2)}\n`, note: null };
  });
  const writes = entries.filter((e) => e.after != null && e.after !== e.before);
  return { action, yes, unread, dir, version: action === 'on' && copy === 'write' ? mine : theirs, copy, command, entries, writes, changed: writes.length + (copy === 'keep' ? 0 : 1) };
}

/** Beside, then renamed over: no reader sees half a file. @param {string} file @param {string | Buffer} data @param {number} mode */
function put(file, data, mode) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const part = `${target}.${process.pid}.part`;
  fs.writeFileSync(part, data, { mode });
  fs.renameSync(part, target);
}

/** @param {Plan} plan @param {{ dryRun?: boolean }} [o] @returns {{ lines: string[], changed: number }} */
export function applyHook(plan, { dryRun = false } = {}) {
  const lines = [...plan.unread, ...plan.entries.flatMap((e) => (e.note ? [e.note] : []))];
  const would = (/** @type {'write' | 'remove'} */ verb) => (dryRun ? `would ${verb}` : { write: 'wrote', remove: 'removed' }[verb]);
  if (plan.copy === 'write') {
    lines.push(`${would('write')} the hook's copy (${plan.version ?? 'no version'}) in ${plan.dir}`);
    if (!dryRun) for (const f of COPIED) put(path.join(plan.dir, f), fs.readFileSync(path.join(systemRoot(), f)), 0o644);
  }
  for (const e of plan.writes) {
    lines.push(`${would(plan.action === 'on' ? 'write' : 'remove')} the SessionStart and UserPromptSubmit entries ${plan.action === 'on' ? 'in' : 'from'} ${e.file}`);
    if (!dryRun) put(e.file, /** @type {string} */ (e.after), fs.existsSync(e.file) ? fs.statSync(e.file).mode & 0o777 : 0o644);
  }
  if (plan.copy === 'remove') {
    lines.push(`${would('remove')} the hook's copy in ${plan.dir}`);
    if (!dryRun) fs.rmSync(plan.dir, { recursive: true, force: true });
  }
  const folders = plan.entries.filter((e) => !e.note?.startsWith('skipped')).length;
  const head = `session hook${dryRun ? ' (a dry run, nothing written)' : ''}`;
  const sum =
    plan.action === 'on'
      ? `${head}: on, RT_PRIMARY_FOLLOWS_MAIN=yes in ${plan.yes.join(', ')}; its copy ${plan.version ?? '(no version)'} in ${plan.dir}, its entry in ${folders} folder(s): ${plan.writes.length} written`
      : plan.action === 'off'
        ? `${head}: off, no deployment here says RT_PRIMARY_FOLLOWS_MAIN=yes; ${plan.writes.length} entry(ies) removed`
        : `${head}: held as it is, ${plan.unread.length} deployment(s) unread and none says yes`;
  return { lines: [...lines, sum], changed: plan.changed };
}

/** The tick's applyHook under the machine's activation lock (#933), or why it waits; a dry run takes none. @param {Plan} plan @param {string} home @param {boolean} dry @returns {string | null} */
function appliedHeld(plan, home, dry) {
  const hold = holdActivation({ home, held: dry });
  if (!hold) return `session hook not installed: an activation runs (it holds ${activationLock(home)}; ${heldBy(activationHolder(home))}); the next tick installs it`;
  try {
    return applyHook(plan, { dryRun: dry }).lines.at(-1) ?? null;
  } finally {
    hold.release();
  }
}

/**
 * The dispatcher's tick: after dispatch.sh moved its worktree, it writes the held keys, then only what differs from what it would write.
 * @param {{ env: NodeJS.ProcessEnv, [place: string]: any }} c  the tick's config: its worktree, home, state folder and crontab @param {Run} run @param {{ dry: boolean }} o
 * @returns {string | null}
 */
export function hookStep(c, run, { dry }) {
  try {
    if (!fs.existsSync(path.join(c.worktree, `${systemPrefix()}lib`, 'session-hook.mjs'))) return null;
    const released = releaseHeld(c.stateDir, dry);
    const plan = hookPlan({ env: c.env, home: c.home, run, schedule: readSchedule(c, run) });
    return [released, plan.changed ? appliedHeld(plan, c.home, dry) : null].filter(Boolean).join('; ') || null;
  } catch (error) {
    return `session hook not reconciled (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}); the next tick tries again`;
  }
}

/** @param {string[]} folders */
const settingsIn = (folders) => folders.map((f) => path.join(f, 'settings.json')).join(', ');

/**
 * The check's lacks; #2410: an older copy that runs and is entered at session start lacks only its version, every updater's
 * skew, and what else its machine step lays follows the command.
 * @param {string} dir @param {string[]} folders @param {string | null} mine @param {string | null} theirs
 */
function lacksOf(dir, folders, mine, theirs) {
  // #2671: another deployment here, still on an older release, writes its own line back at each tick.
  const unstarted = folders.filter((f) => !entryIn(f, 'SessionStart', callOf(dir, 'session-start')));
  const missing = folders.filter((f) => unstarted.includes(f) || !entryIn(f, 'UserPromptSubmit', callOf(dir, 'prompt')));
  const absent = COPIED.filter((f) => !fs.existsSync(path.join(dir, f)));
  const older = mine && theirs && isNewer(mine, theirs) ? [`its copy is ${theirs}, older than ${mine}`] : [];
  if (older.length && !absent.includes('lib/session-hook.mjs') && !unstarted.length) {
    const gaps = [...(absent.length ? [`no ${absent.join(', ')} in ${dir}`] : []), ...(missing.length ? [`no UserPromptSubmit entry in ${settingsIn(missing)}`] : [])];
    return { lacks: older, also: gaps.length ? `, which also lays what the older copy lacks (${gaps.join('; ')})` : '' };
  }
  return { lacks: [...(absent.length ? [`no copy in ${dir}`] : []), ...older, ...(missing.length ? [`no entry in ${settingsIn(missing)}`] : [])], also: '' };
}

/**
 * The deployment check's item: ➖ where the repository says no; else the copy and every entry, and the primary against origin/main.
 * @param {{ env: NodeJS.ProcessEnv, home: string, checkout: string, git: (args: string[]) => string | null }} o
 * @returns {{ ok: boolean | null, note?: string }}
 */
export function hookVerdict({ env, home, checkout, git }) {
  try {
    if (!followsMain(checkout, env)) return { ok: null, note: "off: this repository's RT_PRIMARY_FOLLOWS_MAIN is not yes (the wizard's machine-install step asks)" };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { ok: false, note: error.message.split('\n')[0].slice(0, 200) };
  }
  const dir = copyDir(home);
  const mine = versionIn(systemRoot());
  const theirs = versionIn(dir);
  const { lacks, also } = lacksOf(dir, configFolders({ ...env, HOME: home }).filter((f) => fs.existsSync(f)), mine, theirs);
  if (lacks.length) return { ok: false, note: `not installed as it should be (${lacks.join('; ')}): node ${systemPrefix()}train/setup/wizard.mjs --only machine-install${also}` };
  const head = git(['-C', checkout, 'rev-parse', '--short', 'HEAD'])?.trim();
  const branch = git(['-C', checkout, 'symbolic-ref', '-q', '--short', 'HEAD'])?.trim();
  const behind = git(['-C', checkout, 'rev-list', '--count', 'HEAD..origin/main'])?.trim();
  const at = head ? `the primary is at ${head} on ${branch || 'a detached HEAD'}, ${behind ?? '?'} commit(s) behind origin/main as last fetched` : 'the primary\'s commit cannot be read';
  return { ok: true, note: `installed (${theirs ?? 'no version'}); ${at}` };
}

if (isMainModule(import.meta.url)) {
  /** @type {{ install?: boolean, 'dry-run'?: boolean, held?: boolean, repo?: string, follows?: string } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { install: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, held: { type: 'boolean' }, repo: { type: 'string' }, follows: { type: 'string' } } }));
  } catch {
    a = null;
  }
  if (!a?.install || (a.repo == null) !== (a.follows == null) || (a.follows != null && !['yes', 'no'].includes(a.follows))) {
    console.error(USAGE);
    process.exitCode = 64;
  } else {
    const home = os.homedir();
    /** @type {ReturnType<typeof holdActivation>} */
    let hold = null;
    try {
      hold = holdActivation({ home, held: Boolean(a.held || a['dry-run']) });
      if (!hold) throw new Error(`an activation runs (it holds ${activationLock(home)}; ${heldBy(activationHolder(home))}); run it again once it ends`);
      const plan = hookPlan({ env: process.env, home, repo: a.repo ? { checkout: path.resolve(a.repo), follows: a.follows === 'yes' } : null });
      for (const line of applyHook(plan, { dryRun: a['dry-run'] }).lines) console.log(line);
    } catch (error) {
      console.log(`session hook not installed: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}`);
      process.exitCode = 1;
    } finally {
      hold?.release();
    }
  }
}
