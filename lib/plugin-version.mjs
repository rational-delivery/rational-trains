#!/usr/bin/env node
// @ts-check
// node <the plugin's root or rational-trains>/lib/plugin-version.mjs [--root <product>] [--plugin-root <dir>] [--config-dir <dir>] [--json] [--train <T>]
//   the plugin's version beside the copy's: 0 equal, a plugin of pointers (#2867) or not applicable, 1 a skew (its sentence), 2 a version not read (its cause),
//   3 the copy's own skill text: a plugin ahead inside the copy's window (#950), or a skew under train T, admitted on this copy; 64 usage
// node rational-trains/lib/plugin-version.mjs --gate --train <T> | --admit --train <T> --car <N>    gate.sh's: 0 pass, 2 WAIT (its `WAIT: ` line)
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from './main.mjs';
import { catalog, hasPointers } from './plugin-settings.mjs';
import { resultOf } from './command-result.mjs';
import { claudeToRun } from './config.mjs';
import { stateDir } from './files.mjs';
import { PIN_FILE, readPin } from './pin.mjs';
import { compareReleases as compare, isRelease } from './release.mjs';
import { loadSettings } from './settings.mjs';
import { COPY_FILE, productRoot, SYSTEM_FOLDER, systemFolderOf, systemRoot } from './system-root.mjs';

export const MANIFEST = '.claude-plugin/plugin.json';
/** The first release whose reader knows a plugin of pointers: a product runs its own release's, so one below it keeps its own rule (#2867). */
export const POINTER_READERS_SINCE = '0.8.14';
const LIST_TIMEOUT_MS = 20_000;
const USAGE = 'usage: node lib/plugin-version.mjs [--root <product>] [--plugin-root <dir>] [--config-dir <dir>] [--json] [--train <T>]\n       node lib/plugin-version.mjs --gate --train <T> | --admit --train <T> --car <N>';

/**
 * @typedef {{ version: string | null, cause?: string, pinned?: true }} Read  pinned: a pin's release, not a committed copy's
 * @typedef {{ id?: unknown, scope?: unknown, enabled?: unknown, installPath?: unknown, readFromFolder?: unknown, projectPath?: unknown }} Entry
 * @typedef {{ status: number | null, stdout: string, stderr?: string, error?: string | null }} Ran
 * @typedef {(root: string, env: Record<string, string | undefined>) => Ran} List
 * @typedef {{ state: 'found', root: string, scope: string } | { state: 'absent' } | { state: 'failed', cause: string }} Found
 * @typedef {{ state: 'equal' | 'pointers' | 'plugin-ahead' | 'copy-ahead' | 'not-applicable' | 'unread' | 'undiscovered', plugin: string | null, copy: string | null, line: string, within?: boolean, pinned?: true }} Versions
 *   within: a plugin ahead inside the copy's window, which a newer product on the account installed (#950); pointers: another
 *   release's plugin that holds no skill's text, so nothing of it calls this product's commands (#2867)
 */

/** @param {string} file @param {(text: string) => unknown} pick @returns {Read} */
function readVersion(file, pick) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { version: null, cause: /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? `${file} is missing` : `${file} cannot be read` };
  }
  let value;
  try {
    value = pick(text);
  } catch {
    return { version: null, cause: `${file} does not parse` };
  }
  return isRelease(value) ? { version: value } : { version: null, cause: `${file} names no <major>.<minor>.<patch> version (${JSON.stringify(value)?.slice(0, 40)})` };
}

/** Whether `root` is a pinned product, whatever its pin says. @param {string} root */
const hasPin = (root) => systemFolderOf(root) !== '' && fs.existsSync(path.join(root, PIN_FILE));

/** @param {string} root @returns {Read} */
function pinVersion(root) {
  try {
    const pin = readPin(root);
    return pin ? { version: pin.release, pinned: true } : { version: null, cause: `${PIN_FILE} is missing`, pinned: true };
  } catch (error) {
    return { version: null, cause: /** @type {Error} */ (error).message, pinned: true };
  }
}

/** The pin's release, laid or not, else the copy's VERSION; rational-trains.copy is read for nothing but its presence. @param {string} root @returns {Read | null} null: neither */
export function copyVersion(root) {
  if (hasPin(root)) return pinVersion(root);
  if (!fs.existsSync(path.join(root, COPY_FILE))) return null;
  return readVersion(path.join(root, SYSTEM_FOLDER, 'VERSION'), (text) => text.trim());
}

/** @param {string} pluginRoot @returns {Read} */
export const pluginVersion = (pluginRoot) => readVersion(path.join(pluginRoot, MANIFEST), (text) => JSON.parse(text)?.version);

/** A skill's `${CLAUDE_PLUGIN_ROOT}` left as written, or an empty one, names no root. @param {string | undefined} value */
export const givenRoot = (value) => (value?.trim() && !value.includes('$') ? path.resolve(value.trim()) : null);

/** @param {string} dir */
const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** @type {List} */
export const listPlugins = (root, env) => {
  const all = { ...process.env, ...env };
  let claude;
  try {
    claude = claudeToRun(all);
  } catch (error) {
    return { status: null, stdout: '', stderr: '', error: /** @type {Error} */ (error).message };
  }
  return resultOf(spawnSync(claude, ['plugin', 'list', '--json'], { cwd: root, env: all, encoding: 'utf8', timeout: LIST_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }));
};

/** @param {Ran} r @returns {Entry[] | string} the entries, or why there are none */
export function listed(r) {
  if (r.error || r.status !== 0) return `claude plugin list failed: ${String(r.error || r.stderr || `exit ${r.status}`).trim().split('\n')[0].slice(0, 160)}`;
  let all;
  try {
    all = JSON.parse(r.stdout);
  } catch {
    all = null;
  }
  return Array.isArray(all) ? all : 'claude plugin list printed no JSON list';
}

/** An installation of a project or local scope serves its own project only. @param {Entry} e @param {string} root */
export const servesHere = (e, root) => (e.scope === 'project' || e.scope === 'local' ? typeof e.projectPath === 'string' && real(e.projectPath) === real(root) : true);

/**
 * Claude Code loads a plugin only where a settings scope enables it, so no listing runs where none does; a file that does
 * not parse may, and is listed. @param {string} root @param {string} key @param {Record<string, string | undefined>} env
 */
function enabledSomewhere(root, key, env) {
  const account = env.CLAUDE_CONFIG_DIR?.trim() || path.join(env.HOME || os.homedir(), '.claude');
  return [path.join(account, 'settings.json'), path.join(root, '.claude', 'settings.json'), path.join(root, '.claude', 'settings.local.json')].some((file) => {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return false;
    }
    try {
      return JSON.parse(text)?.enabledPlugins?.[key] === true;
    } catch {
      return true;
    }
  });
}

/** Most specific first, as the settings' scopes stack: #778 */
const SPECIFIC = ['local', 'project', 'user'];
/** @param {Entry} e */
const rank = (e) => {
  const i = SPECIFIC.indexOf(String(e.scope));
  return i < 0 ? SPECIFIC.length : i;
};

/** The enabled installations that serve this product, the most specific first, or why they are not listed. @param {{ root: string, env: Record<string, string | undefined>, list: List, key: string }} o @returns {Entry[] | string} */
function serving({ root, env, list, key }) {
  const entries = listed(list(root, env));
  return typeof entries === 'string' ? entries : entries.filter((e) => e?.id === key && e.enabled === true && servesHere(e, root)).sort((a, b) => rank(a) - rank(b));
}

/** @param {Entry} e */
const folderOf = (e) => e.readFromFolder ?? e.installPath;

/**
 * Outside a skill: the enabled installation of the plugin that serves this product, for this account (CLAUDE_CONFIG_DIR).
 * @param {{ root: string, env?: Record<string, string | undefined>, list?: List, key?: string }} o @returns {Found}
 */
export function discover({ root, env = process.env, list = listPlugins, key = catalog().key }) {
  const entries = serving({ root, env, list, key });
  if (typeof entries === 'string') return { state: 'failed', cause: entries };
  const [first] = entries;
  if (!first) return { state: 'absent' };
  const at = folderOf(first);
  if (typeof at !== 'string' || !at) return { state: 'failed', cause: `claude plugin list names no folder for ${key}` };
  return { state: 'found', root: at, scope: String(first.scope) };
}

/** A folder `--plugin-dir` names lists the texts, whatever its marketplace's entry says, and no installation is recorded there. @param {string} at @param {Parameters<typeof serving>[0]} o */
function installedAt(at, o) {
  const entries = serving(o);
  return Array.isArray(entries) && entries.some((e) => typeof folderOf(e) === 'string' && real(String(folderOf(e))) === real(at));
}

/** @param {string} v */
const lineOf = (v) => v.split('.').slice(0, 2).join('.');

/** #950 G6: one version per account, the newest pin winning, so a copy admits a plugin ahead on its own minor line. @param {string} plugin @param {string} copy */
const withinWindow = (plugin, copy) => compare(plugin, copy) > 0 && lineOf(plugin) === lineOf(copy);

/** @param {{ pinned?: true } | undefined} held */
const wordOf = (held) => (held?.pinned ? 'pin' : 'copy');
/** @param {{ pinned?: true } | undefined} held */
const follow = (held) => `follow this skill's text in ${held?.pinned ? 'the release the pin names' : 'the copy'}, ${SYSTEM_FOLDER}/skills/<this skill>/SKILL.md, from its step after **Versions**`;
/** @param {string} version @param {{ pinned?: true } | undefined} held */
const moveTo = (version, held) => (held?.pinned ? `move the pin (\`rt upgrade --to v${version}\`)` : `update the copy (\`node ${SYSTEM_FOLDER}/train/update.mjs --to v${version}\`)`);

/** The sentence a skill says. @param {string} plugin @param {string} copy @param {{ pinned?: true }} [held] */
export function skewLine(plugin, copy, held) {
  const word = wordOf(held);
  const head = `the plugin is ${plugin} and this product's ${word} ${copy}`;
  if (withinWindow(plugin, copy)) return `${head}: a newer product on this account holds ${plugin}, inside the ${lineOf(copy)} line this ${word} admits: ${follow(held)}`;
  if (compare(plugin, copy) > 0) return `${head}: ${plugin} is past the ${lineOf(copy)} line this ${word} admits: ${moveTo(plugin, held)}`;
  return `${head}: update the plugin to the pin: the next session start that moves this checkout to origin/main does it, then restart the session; without the session hook, \`${held?.pinned ? 'rt lay && ' : ''}node ${SYSTEM_FOLDER}/lib/plugin-refresh.mjs --refresh\``;
}

/** @param {string} plugin @param {Read} copy @param {() => boolean} pointers asked only where the two differ @returns {Versions} */
function compared(plugin, { version: copy, cause, pinned }, pointers) {
  const held = pinned ? { pinned } : {};
  const head = `the plugin is ${plugin} and this product's ${wordOf(held)}`;
  if (!copy) return { state: 'unread', plugin, copy: null, line: `${head} names no version (${cause}): ${pinned ? `put ${PIN_FILE} right` : moveTo(plugin, held)}`, ...held };
  const order = compare(plugin, copy);
  if (!order) return { state: 'equal', plugin, copy, line: `the plugin and this product's ${wordOf(held)} are both ${copy}`, ...held };
  if (pointers()) return { state: 'pointers', plugin, copy, line: `${head} ${copy}: fine, since the plugin holds pointers and no skill's text, so each skill comes from the release this product runs`, ...held };
  const within = withinWindow(plugin, copy);
  return { state: order > 0 ? 'plugin-ahead' : 'copy-ahead', plugin, copy, line: skewLine(plugin, copy, held), ...(within ? { within } : {}), ...held };
}

/**
 * Both versions, one reading: a version not read is said with its cause, never taken as equal or absent.
 * @param {{ root: string, pluginRoot?: string | null, env?: Record<string, string | undefined>, list?: List, system?: string }} o @returns {Versions}
 */
export function readVersions({ root, pluginRoot = null, env = process.env, list = listPlugins, system = systemRoot() }) {
  const none = (/** @type {string} */ why) => ({ state: /** @type {const} */ ('not-applicable'), plugin: null, copy: null, line: `not applicable: ${why}` });
  if (real(root) === real(system) && !fs.existsSync(path.join(root, SYSTEM_FOLDER))) return none("the system's own repository, which never loads the plugin");
  const copy = copyVersion(root);
  if (!copy) return none(`no ${COPY_FILE} at ${root}: no copy of the system here`);
  let at = pluginRoot;
  if (!at) {
    const key = catalog(system).key;
    if (!enabledSomewhere(root, key, env)) return { ...none(`no settings scope enables ${key} for this product`), copy: copy.version };
    const found = discover({ root, env, list, key });
    if (found.state === 'failed') return { state: 'undiscovered', plugin: null, copy: copy.version, line: `the plugin's installation could not be read (${found.cause}): run \`claude plugin list\` from ${root} to see it` };
    if (found.state === 'absent') return { ...none('the plugin is not installed for this product'), copy: copy.version };
    at = found.root;
  }
  const plugin = pluginVersion(at);
  if (!plugin.version) return { state: 'unread', plugin: null, copy: copy.version, line: `the plugin's version is not read (${plugin.cause}): reinstall the plugin (\`/plugin\`)` };
  const folder = at;
  return compared(plugin.version, copy, () => hasPointers(folder) && (!pluginRoot || installedAt(folder, { root, env, list, key: catalog(system).key })));
}

/** The deployment check's item (#778): a skew or a version not read is red, never equal; a listing that failed is a warning, the gate's to hold (#780). @param {string | null} root @param {{ env?: Record<string, string | undefined>, list?: List }} [o] @returns {{ ok: boolean | null, note: string, warn?: boolean }} */
export function versionsVerdict(root, { env = process.env, list = listPlugins } = {}) {
  if (!root) return { ok: null, note: 'no checkout to read' };
  const v = readVersions({ root, env, list });
  if (v.state === 'undiscovered' || v.within) return { ok: true, warn: true, note: v.line };
  return { ok: !exitOf(v), note: v.line };
}

/** 3: a plugin inside the window, whose skill follows the copy's own text. @param {Pick<Versions, 'state' | 'within'>} v */
export const exitOf = (v) => (v.within ? 3 : v.state === 'equal' || v.state === 'pointers' || v.state === 'not-applicable' ? 0 : v.state === 'unread' || v.state === 'undiscovered' ? 2 : 1);

/**
 * @typedef {{ version: string | null, record: string | null, pinned?: true }} Revision  record: the sha256 of the pin, else of the copy's record
 * @typedef {{ train: number, car: number, at: string, copy: Revision }} Admission
 * @typedef {{ state: 'none', file: string } | { state: 'admitted', file: string, admission: Admission } | { state: 'unreadable', file: string, cause: string }} Held
 * @typedef {{ pass: boolean, lines: string[], reason?: string }} Verdict
 */

/** What a train starts on: the pin's release and the digest of its bytes, else the copy's VERSION and its record's digest; both null where there is neither. @param {string} root @returns {Revision} */
export function copyRevision(root) {
  const held = copyVersion(root);
  let record = null;
  try {
    record = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, held?.pinned ? PIN_FILE : COPY_FILE))).digest('hex');
  } catch {
    record = null;
  }
  return { version: held?.version ?? null, record, ...(held?.pinned ? { pinned: true } : {}) };
}

/** @param {Revision | undefined} a @param {Revision} b */
const same = (a, b) => a?.version === b.version && a?.record === b.record;
/** A pin with its digest: two pins of one release may differ in it. @param {Revision} r */
const pinNamed = (r) => `${r.version ? `the pin ${r.version}` : 'a pin that names no release'} (sha256 ${r.record?.slice(0, 12) ?? 'not read'})`;
/** @param {Revision} r */
const named = (r) => (r.pinned ? pinNamed(r) : r.version ? `the copy ${r.version}` : r.record ? 'a copy with no version' : 'no recorded copy');

/** One file per train in the deployment's state folder, outside every checkout: the lane's worktree and the conductor's read the same. @param {{ root: string, env?: Record<string, string | undefined> }} o */
export function admissionsDir({ root, env = process.env }) {
  const given = env.GATE_ADMIT_DIR?.trim();
  if (given) return path.resolve(given);
  return path.join(stateDir(env.HOME?.trim() || os.homedir(), loadSettings({ env, root }).get('deployment') ?? null), 'admitted');
}

/** @param {string} dir @param {number} train @returns {Held} */
export function readAdmission(dir, train) {
  const file = path.join(dir, `${train}.json`);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? { state: 'none', file } : { state: 'unreadable', file, cause: `${file} cannot be read` };
  }
  try {
    const a = JSON.parse(text);
    if (a?.train === train && a.copy && typeof a.copy === 'object') return { state: 'admitted', file, admission: a };
  } catch {
    // Said below, as a record that does not parse.
  }
  return { state: 'unreadable', file, cause: `${file} is no admission of train #${train}` };
}

/**
 * Create-if-absent, durable before it is seen: the first gate's revision is kept, a later one reads it back. Throws when nothing was written.
 * @param {{ dir: string, train: number, car: number, revision: Revision, now?: Date }} o @returns {{ outcome: 'admitted' } | { outcome: 'kept', held: Held }}
 */
export function admit({ dir, train, car, revision, now = new Date() }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${train}.json`);
  const tmp = path.join(dir, `.${train}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeSync(fd, JSON.stringify({ train, car, at: now.toISOString(), copy: revision }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.linkSync(tmp, file);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
      return { outcome: 'kept', held: readAdmission(dir, train) };
    }
    try {
      const d = fs.openSync(dir, 'r');
      fs.fsyncSync(d);
      fs.closeSync(d);
    } catch {
      // A folder some file systems cannot sync: the record is already linked and seen, so it stands.
    }
    return { outcome: 'admitted' };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** @param {number} train @param {Versions} v */
function heldReason(train, v) {
  const why = v.state === 'plugin-ahead' || v.state === 'copy-ahead' ? 'on a skew' : 'on versions not read';
  const tail = `train #${train} has started no car, so none starts ${why}`;
  if (v.state !== 'plugin-ahead') return `versions: ${v.line}; ${tail}: run the gate again once it is mended`;
  return `versions: ${v.line}; ${tail}, and the updater refuses while it runs: dispatch.sh --pause, end its conductor, signal.mjs --set-state ${train} ready --force, dispatch.sh --unlock, the update, then dispatch.sh --resume (docs/designs/updating.md#a-train-keeps-its-versions-780)`;
}

/** A skew needs a copy or a pin, so the commands are in the product's folder. @param {number} train @param {Versions} v */
const recovery = (train, v) => {
  const p = `${SYSTEM_FOLDER}/`;
  return [
    `versions: to update the ${wordOf(v)} under train #${train}, which has started no car (docs/designs/updating.md#a-train-keeps-its-versions-780):`,
    `  1. ${p}train/dispatch.sh --pause, and let a tick that runs finish`,
    `  2. end #${train}'s conductor (its tmux session train-${train}), then node ${p}train/signal.mjs --set-state ${train} ready --force`,
    `  3. ${p}train/dispatch.sh --unlock, then the update the line above names, its machine step included`,
    `  4. pull the updated main into this checkout, then ${p}train/dispatch.sh --resume: the next tick starts #${train}'s conductor from it`,
  ];
};

/**
 * gate.sh's check before a car: an admitted train goes on the copy it started on, whatever the plugin says now; a train
 * not admitted goes only on confirmed equality, a plugin of pointers or confirmed not applicable.
 * @param {{ root: string, train: number, env?: Record<string, string | undefined>, list?: List, system?: string }} o @returns {Verdict}
 */
export function gateVersions({ root, train, env = process.env, list = listPlugins, system = systemRoot() }) {
  const wait = (/** @type {string} */ reason, /** @type {string[]} */ lines = []) => /** @type {Verdict} */ ({ pass: false, lines, reason });
  let held;
  try {
    held = readAdmission(admissionsDir({ root, env }), train);
  } catch (error) {
    return wait(`versions: the admissions folder could not be named (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): fix the setting it names, then run the gate again`);
  }
  if (held.state === 'unreadable') return wait(`versions: ${held.cause}, so whether train #${train} was admitted is not known: restore it, or remove it while no lane of #${train} runs (#${train} is then admitted on today's versions)`);
  /** @type {Versions} */
  let v;
  try {
    v = readVersions({ root, env, list, system });
  } catch (error) {
    v = { state: 'undiscovered', plugin: null, copy: null, line: `the versions could not be read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): run \`node ${SYSTEM_FOLDER}/lib/plugin-version.mjs\` from ${root} to see it` };
  }
  if (held.state === 'admitted') {
    const now = copyRevision(root);
    const was = held.admission.copy;
    if (!same(was, now)) return wait(`versions: train #${train} was admitted on ${named(was)} and this checkout holds ${named(now)}: an admitted train finishes on the ${wordOf(was)} it started on; restore it, or remove ${held.file} while no lane of #${train} runs to admit #${train} on this one`);
    return { pass: true, lines: [`versions: train #${train} was admitted on ${named(was)} at ${held.admission.at} (car #${held.admission.car}), and finishes on it${exitOf(v) ? `; still said: ${v.line}` : ''}`] };
  }
  if (!exitOf(v) || v.within) return { pass: true, lines: [`versions: ${v.line}`] };
  return wait(heldReason(train, v), v.state === 'plugin-ahead' ? recovery(train, v) : []);
}

/**
 * gate.sh's last step before GO, after every check and the lease: the train's admission, written once and kept.
 * @param {{ root: string, train: number, car: number, env?: Record<string, string | undefined>, now?: Date }} o @returns {Verdict}
 */
export function admitTrain({ root, train, car, env = process.env, now = new Date() }) {
  const revision = copyRevision(root);
  let r;
  try {
    r = admit({ dir: admissionsDir({ root, env }), train, car, revision, now });
  } catch (error) {
    return { pass: false, lines: [], reason: `admission: train #${train}'s admission was not written (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): no car starts unadmitted; free the deployment's state folder, then run the gate again` };
  }
  if (r.outcome === 'admitted') return { pass: true, lines: [`admission: train #${train} admitted on ${named(revision)} by car #${car}: it finishes on it`] };
  const { held } = r;
  if (held.state !== 'admitted') return { pass: false, lines: [], reason: `admission: ${held.state === 'unreadable' ? held.cause : `train #${train}'s admission vanished as it was read`}: run the gate again` };
  if (!same(held.admission.copy, revision)) return { pass: false, lines: [], reason: `admission: train #${train} was admitted by car #${held.admission.car} on ${named(held.admission.copy)}, and this gate read ${named(revision)}: an admitted train finishes on the ${wordOf(held.admission.copy)} it started on` };
  return { pass: true, lines: [`admission: train #${train} was admitted by car #${held.admission.car} at ${held.admission.at}: car #${car} goes on the same ${wordOf(revision)}`] };
}

/** A skill under an admitted train: the copy is the one the train started on, so the copy's own text matches its commands. @returns {string | null} */
function continuation(/** @type {string} */ root, /** @type {number} */ train, /** @type {Record<string, string | undefined>} */ env) {
  try {
    const held = readAdmission(admissionsDir({ root, env }), train);
    if (held.state !== 'admitted' || !same(held.admission.copy, copyRevision(root))) return null;
    return `train #${train} was admitted on ${named(held.admission.copy)} and finishes on it: ${follow(held.admission.copy)}`;
  } catch {
    return null;
  }
}

/** @param {Verdict} v @param {(line: string) => void} say */
const sayVerdict = (v, say) => {
  v.lines.forEach((l) => say(l));
  if (v.pass) return 0;
  say(`WAIT: ${v.reason}`);
  return 2;
};

/** @param {string[]} argv @param {{ say?: (line: string) => void, env?: Record<string, string | undefined>, list?: List, cwd?: string }} [io] @returns {number} */
export function main(argv, { say = console.log, env = process.env, list = listPlugins, cwd = process.cwd() } = {}) {
  let a;
  try {
    ({ values: a } = parseArgs({ args: argv, options: { root: { type: 'string' }, 'plugin-root': { type: 'string' }, 'config-dir': { type: 'string' }, json: { type: 'boolean' }, train: { type: 'string' }, car: { type: 'string' }, gate: { type: 'boolean' }, admit: { type: 'boolean' } } }));
  } catch {
    return (say(USAGE), 64);
  }
  const issue = (/** @type {string | undefined} */ s) => (s !== undefined && /^[1-9]\d*$/.test(s) ? Number(s) : null);
  const [train, car] = [issue(a.train), issue(a.car)];
  if ((a.train !== undefined && train == null) || (a.gate && a.admit) || ((a.gate || a.admit) && train == null) || (a.admit && car == null)) return (say(USAGE), 64);
  const account = a['config-dir'] ? { ...env, CLAUDE_CONFIG_DIR: path.resolve(a['config-dir']) } : env;
  const root = path.resolve(a.root ?? (a.gate || a.admit ? productRoot(env) : cwd));
  if (a.gate) return sayVerdict(gateVersions({ root, train: Number(train), env: account, list }), say);
  if (a.admit) return sayVerdict(admitTrain({ root, train: Number(train), car: Number(car), env: account }), say);
  const v = readVersions({ root, pluginRoot: givenRoot(a['plugin-root']), env: account, list });
  say(a.json ? JSON.stringify(v) : v.line);
  const code = exitOf(v);
  const on = train != null && code !== 0 && code !== 3 ? continuation(root, train, account) : null;
  if (on) say(on);
  return on ? 3 : code;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
