// @ts-check
// node rational-trains/lib/lay.mjs [--root DIR] [--no-fetch]
// Lays the release a checkout's rational-trains.pin names into its rational-trains/, and lays it again where a file differs: the one
// writer of that folder, which git ignores (docs/designs/binary-install.md).
// 0 laid, laid already, or a checkout with no pin; 1 failed; 2 usage; 3 with --no-fetch, the release is not installed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { refuseRealHome } from './files.mjs';
import { contentsOf, counted, difference, fileAt, LAID_MANIFEST, laidCheck, manifestOf, sha256 } from './laid.mjs';
import { holdWithin } from './lock.mjs';
import { IGNORE_LINE, PIN_FILE, pinText, readPin } from './pin.mjs';
import { installInTurn, LAY_MS } from './release-install.mjs';
import { isMainModule } from './settings.mjs';
import { productRoot, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemFolderOf } from './system-root.mjs';

/** @typedef {import('./pin.mjs').Pin} Pin */
/** @typedef {{ bytes: Buffer, mode: number }} Source  a release's file, checked against its manifest */
/** @typedef {{ bytes: Buffer, manifest: import('./laid.mjs').Manifest, sources: Map<string, Source> }} Release  bytes: its manifest.json, as `manifest` reads it */
/** @typedef {{ marked: boolean, write: [string, Source][], remove: string[], named: string[] }} Plan  marked: a manifest is there; named: the files that differ from what was laid there */
/** @typedef {{ state: 'current' | 'laid', release: string, wrote: string[], removed: string[] }} Lay  paths from the product's root */

const USAGE = 'usage: node rational-trains/lib/lay.mjs [--root DIR] [--no-fetch]';
const LOCK_MS = 60_000;
const GIT_MS = 30_000;
const MAX_NAMED = 20;

/**
 * A refusal in one line, with its remedy: an Error named LayError. notInstalled: the release is not here, and fetching it was not allowed;
 * busy: another process holds the checkout's lay lock.
 * @param {string} message @param {{ notInstalled?: boolean, busy?: boolean, cause?: unknown }} [o]
 */
const layError = (message, { notInstalled = false, busy = false, cause } = {}) => Object.assign(new Error(message, { cause }), { name: 'LayError', notInstalled, busy });

/** @param {string} root @param {NodeJS.ProcessEnv} env @param {string[]} args */
function git(root, env, args) {
  // A hook's own would answer for another repository, as in pin.mjs.
  const own = { ...env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined };
  const r = spawnSync('git', ['-C', root, ...args], { env: own, encoding: 'utf8', timeout: GIT_MS });
  if (r.status === 0 || r.status === 1) return { yes: r.status === 0, out: r.stdout };
  throw layError(`git does not answer in ${root} (${(r.error?.message ?? r.stderr).trim().split('\n')[0]}): nothing is laid; run this again once git status works there`);
}

/** @param {string} root */
const hasGit = (root) => fs.existsSync(path.join(root, '.git'));

/** The checkout's lock, in its own git folder, or the temporary one with no git. @param {string} root @param {NodeJS.ProcessEnv} env */
function lockOf(root, env) {
  if (!hasGit(root)) return path.join(os.tmpdir(), `rt-lay-${sha256(root).slice(0, 16)}.lock`);
  return path.join(git(root, env, ['rev-parse', '--absolute-git-dir']).out.trimEnd(), 'rt-lay.lock');
}

/**
 * `act` under the checkout's lay lock, so no lay writes there meanwhile. Where another process holds it for all of `waitMs`, a busy
 * layError() and nothing done. @template T @param {string} root @param {() => T} act @param {{ env?: NodeJS.ProcessEnv, waitMs?: number }} [o] @returns {T}
 */
export function underLayLock(root, act, { env = process.env, waitMs = LOCK_MS } = {}) {
  const lock = refuseRealHome(lockOf(fs.realpathSync(root), env));
  const fd = holdWithin(lock, waitMs);
  if (fd === null) throw layError(`another process lays ${path.join(root, SYSTEM_FOLDER)} (its lock is ${lock}): run this again once it ends`, { busy: true });
  try {
    return act();
  } finally {
    fs.closeSync(fd);
  }
}

/** Refused where a commit would take the laid folder, or holds it. @param {string} root @param {NodeJS.ProcessEnv} env @param {boolean} overCopy */
function refuseCommitted(root, env, overCopy) {
  if (!hasGit(root)) return;
  if (!overCopy && git(root, env, ['ls-files', '-z', '--', SYSTEM_FOLDER]).out) throw layError(`git tracks ${SYSTEM_FOLDER}/ in ${root}, and a release is never laid over a committed copy: take it out of git (git rm -r --cached ${SYSTEM_FOLDER}) and run this again, or take ${PIN_FILE} out`);
  // The slash asks about a folder, there or not yet; the index alone would answer for a tracked one.
  if (!git(root, env, ['check-ignore', '-q', '--no-index', '--', `${SYSTEM_FOLDER}/`]).yes) throw layError(`git does not ignore ${SYSTEM_FOLDER}/ in ${root}, so a commit could take the laid files: add the line ${IGNORE_LINE} to its .gitignore`);
}

/** The checkout's own pin, to be compared alone, and what it names in words. @param {string} root @returns {{ text: string | null, names: string }} */
function ownPin(root) {
  try {
    const pin = readPin(root);
    return pin ? { text: pinText(pin), names: `release ${pin.release} (${pin.source}, sha256:${pin.manifest.slice(0, 12)})` } : { text: null, names: 'no release' };
  } catch (error) {
    return { text: /** @type {Error} */ (error).message, names: 'nothing that can be read' };
  }
}

/** @param {string} root @param {ReturnType<typeof ownPin>} was */
function refuseMoved(root, was) {
  const now = ownPin(root);
  if (now.text !== was.text) throw layError(`${PIN_FILE} in ${root} changed while this waited: it named ${was.names}, and names ${now.names} now. Nothing is written; run this again, which goes by the pin as it is then`);
}

/** @param {Pin} pin @param {string} version */
const mixedPin = ({ release }, version) => layError(`${PIN_FILE} names release ${release} with the digest of release ${version}: nothing is written; RT_PIN_RELEASE and RT_PIN_MANIFEST have to be of one release`);

/** A pin of two releases is named so where one of `files` is the manifest its digest names. @param {Pin} pin @param {string[]} files */
function refuseMixed(pin, files) {
  const own = files.map(fileAt).find((bytes) => bytes && sha256(bytes) === pin.manifest);
  const version = own && manifestOf(own)?.version;
  if (version && version !== pin.release) throw mixedPin(pin, version);
}

/** The release's folder under ~/.local, fetched first where it is not installed. @param {Pick<Pin, 'release' | 'source'>} pin @param {{ home: string, env: NodeJS.ProcessEnv, fetch: boolean, log: (line: string) => void }} o */
export function installed({ release, source }, { home, env, fetch, log }) {
  const dir = path.join(releasesDir(home), release);
  if (fs.existsSync(path.join(dir, 'manifest.json'))) return dir;
  if (!fetch) throw layError(`release ${release} is not installed on this machine, and it was not to be fetched: run this again without --no-fetch`, { notInstalled: true });
  if (source !== PUBLIC_SOURCE) throw layError(`release ${release} is not installed on this machine, and ${PIN_FILE} takes it from ${source}, where the installer reads ${PUBLIC_SOURCE} alone: nothing is laid; name that source in the pin, or lay the release as ${dir} by hand`);
  log(`fetching ${release}`);
  const { why } = installInTurn(['--release-only'], LAY_MS, { home, env, version: release });
  if (why) throw layError(`release ${release} is not installed: ${why}; run this again once that is put right`);
  return dir;
}

/** A path of the release's own under rational-trains/, which the check counts too. @param {string} rel */
export const isOwn = (rel) => rel.startsWith(`${SYSTEM_FOLDER}/`) && path.posix.normalize(rel) === rel && counted(rel) && rel !== LAID_MANIFEST;

/** The installed release as the pin names it, every file read and held to the manifest. @param {string} dir @param {Pin} pin @returns {Release} */
function releaseAt(dir, pin) {
  const again = `remove ${dir}, then run this again, which fetches it anew`;
  const bytes = fileAt(path.join(dir, 'manifest.json'));
  const digest = bytes && sha256(bytes);
  if (digest !== pin.manifest) {
    const releases = path.dirname(dir);
    refuseMixed(pin, fs.readdirSync(releases).map((version) => path.join(releases, version, 'manifest.json')));
    throw layError(`the installed release ${pin.release} is not the one ${PIN_FILE} names: its manifest.json is sha256:${digest}, and the pin's is sha256:${pin.manifest}: nothing is written; where the pin is right, ${again}`);
  }
  const manifest = manifestOf(bytes);
  if (!manifest || !Object.keys(manifest.files).every(isOwn)) throw layError(`release ${pin.release}'s manifest.json does not name files under ${SYSTEM_FOLDER}/ alone: nothing is written; ${PIN_FILE} has to name a release that was published`);
  if (manifest.version !== pin.release) throw mixedPin(pin, manifest.version);
  const sources = Object.entries(manifest.files).map(([rel, sha]) => {
    const from = path.join(dir, rel);
    const own = fileAt(from);
    if (!own || sha256(own) !== sha) throw layError(`${from} is ${own ? 'not as its release has it' : 'not there'}, so the installed release is damaged: nothing is written; ${again}`);
    return /** @type {[string, Source]} */ ([rel, { bytes: own, mode: fs.statSync(from).mode }]);
  });
  return { bytes: /** @type {Buffer} */ (bytes), manifest, sources: new Map(sources) };
}

/** Which of the `changing` files differ from what was laid there, how first. @param {string} root @param {Map<string, string | null>} found @param {Set<string>} changing @param {Pick<Release, 'bytes' | 'manifest'>} release */
function namesOf(root, found, changing, { bytes, manifest }) {
  // Another release's manifest tells an edit from what the move replaces; one that says it is this release's was edited itself.
  const there = fileAt(path.join(root, LAID_MANIFEST));
  const own = manifestOf(there);
  const moves = own !== null && own.version !== manifest.version;
  const { changed, added, missing } = difference(moves ? own.files : manifest.files, found);
  if (there && !moves && !there.equals(bytes)) changed.unshift(LAID_MANIFEST);
  return Object.entries({ changed, added, missing: there ? missing : [] }).flatMap(([how, list]) => list.filter((rel) => changing.has(rel)).map((rel) => `${how} ${rel}`));
}

/** What a lay changes, all of it decided before the first change. @param {string} root @param {Release} release @returns {Plan} */
function planOf(root, { bytes, manifest, sources }) {
  const found = contentsOf(root);
  const isLink = (/** @type {string} */ rel) => fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false })?.isSymbolicLink();
  const link = [...found].find(([rel, sha]) => sha === null && isLink(rel))?.[0];
  if (link) throw layError(`${path.join(root, link)} is a symbolic link, and nothing is written through one: nothing is changed; remove it, then run this again`);

  const runs = (/** @type {number} */ mode) => (mode & 0o100) !== 0;
  const write = [...sources].filter(([rel, { mode }]) => found.get(rel) !== manifest.files[rel] || runs(fs.statSync(path.join(root, rel)).mode) !== runs(mode));
  const remove = [...found.keys()].filter((rel) => rel !== LAID_MANIFEST && !sources.has(rel));

  const named = namesOf(root, found, new Set([LAID_MANIFEST, ...write.map(([rel]) => rel), ...remove]), { bytes, manifest });
  return { marked: found.has(LAID_MANIFEST), write, remove, named };
}

/** @param {string[]} named @param {string} release */
function namedLines(named, release) {
  if (!named.length) return [];
  const more = named.length > MAX_NAMED ? [`   … and ${named.length - MAX_NAMED} more`] : [];
  return [`${named.length} of the files in ${SYSTEM_FOLDER}/ differed, and are laid again as release ${release} has them:`, ...named.slice(0, MAX_NAMED).map((line) => `   ${line}`), ...more];
}

/** @param {string} folder */
function refuseLinked(folder) {
  const there = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (there && !there.isDirectory()) throw layError(`${folder} is ${there.isSymbolicLink() ? 'a symbolic link' : 'no folder'}, and nothing is written through it: nothing is changed; remove it, then run this again`);
}

/** Whether `rel`'s folder is there, or made where `make` says so, each step to it a real folder: another process may have put a link there since the plan. @param {string} root @param {string} rel @param {boolean} make */
function reached(root, rel, make) {
  let dir = root;
  for (const step of path.posix.dirname(rel).split('/')) {
    dir = path.join(dir, step);
    const there = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (there && !there.isDirectory()) throw new Error(`${dir} became ${there.isSymbolicLink() ? 'a symbolic link' : 'a file'} meanwhile`);
    if (!there && !make) return false;
    if (!there) fs.mkdirSync(dir);
  }
  return true;
}

/** Beside its place, then renamed over it, so no reader meets half a file. @param {string} root @param {string} rel @param {Source} source */
function put(root, rel, { bytes, mode }) {
  const to = refuseRealHome(path.join(root, rel));
  const beside = refuseRealHome(`${to}.${process.pid}`);
  reached(root, rel, true);
  // What is left of a folder in a file's place: empty folders, or packages the check does not count.
  if (fs.lstatSync(to, { throwIfNoEntry: false })?.isDirectory()) fs.rmSync(to, { recursive: true });
  fs.writeFileSync(beside, bytes, { flag: 'wx', mode: 0o666 | (mode & 0o111) });
  fs.renameSync(beside, to);
}

/** A file and the folders it leaves empty. @param {string} root @param {string} rel */
export function drop(root, rel) {
  const file = refuseRealHome(path.join(root, rel));
  if (!reached(root, rel, false)) return;
  fs.rmSync(file, { force: true });
  for (let dir = path.posix.dirname(rel); dir !== SYSTEM_FOLDER && !fs.readdirSync(path.join(root, dir)).length; dir = path.posix.dirname(dir)) fs.rmdirSync(path.join(root, dir));
}

/** The manifest goes first and comes last, so a lay cut short reads as `differs`. Removals come before writes: a release may hold a folder where the last one held a file. @param {string} root @param {Plan} plan @param {Buffer} manifest */
function write(root, plan, manifest) {
  try {
    if (plan.marked) drop(root, LAID_MANIFEST);
    for (const rel of plan.remove) drop(root, rel);
    for (const [rel, source] of plan.write) put(root, rel, source);
    put(root, LAID_MANIFEST, { bytes: manifest, mode: 0 });
  } catch (cause) {
    throw layError(`${path.join(root, SYSTEM_FOLDER)} is laid in part (${/** @type {Error} */ (cause).message}): run this again once that is put right`, { cause });
  }
}

/**
 * `pin`'s release in `root`'s rational-trains/, checked against its manifest and written only where it differs. Every refusal is a
 * layError() and leaves the folder as it was; a lay cut short is finished by the next.
 * @param {string} root the checkout @param {Pin | null} [given] another release than the checkout's own pin names
 * @param {{ home?: string, env?: NodeJS.ProcessEnv, fetch?: boolean, overCopy?: boolean, log?: (line: string) => void }} [o] overCopy: the move off a committed copy alone (#2767)
 * @returns {Lay}
 */
export function lay(root, given, { home = os.homedir(), env = process.env, fetch = true, overCopy = false, log = () => {} } = {}) {
  const at = fs.realpathSync(root);
  const folder = path.join(at, SYSTEM_FOLDER);
  const was = ownPin(at);
  const pin = given === undefined ? readPin(at) : given;
  if (systemFolderOf(at) === '') throw layError(`${at} is the system's own checkout, which runs its own tree: nothing is laid there; --root names a product's`);
  if (!pin) throw layError(`${at} has no ${PIN_FILE}, so no release is named: nothing is laid; --root names a checkout that has one`);
  // Asked again after each wait: the lock's may be a minute, the download's half an hour.
  const mayLay = () => {
    refuseLinked(folder);
    refuseMoved(at, was);
    refuseCommitted(at, env, overCopy);
  };
  /** @type {Lay} */
  const current = { state: 'current', release: pin.release, wrote: [], removed: [] };
  mayLay();
  if (laidCheck(at, pin).state === 'ok') return current;
  refuseMixed(pin, [path.join(at, LAID_MANIFEST)]);

  return underLayLock(at, () => {
    mayLay();
    if (laidCheck(at, pin).state === 'ok') return current;
    const release = releaseAt(installed(pin, { home, env, fetch, log }), pin);
    mayLay();
    const plan = planOf(at, release);
    for (const line of namedLines(plan.named, pin.release)) log(line);
    write(at, plan, release.bytes);
    log(`${folder} is release ${pin.release} now: ${plan.write.length} written, ${plan.remove.length} removed`);
    return { state: 'laid', release: pin.release, wrote: plan.write.map(([rel]) => rel), removed: plan.remove };
  }, { env });
}

/** @param {string[]} argv @returns {{ root?: string, 'no-fetch'?: boolean } | null} */
function parsed(argv) {
  try {
    return parseArgs({ args: argv, options: { root: { type: 'string' }, 'no-fetch': { type: 'boolean' } } }).values;
  } catch {
    return null;
  }
}

/** @param {string[]} argv */
function main(argv) {
  const a = parsed(argv);
  if (!a || a.root === '') return (console.error(USAGE), 2);
  try {
    const root = path.resolve(a.root ?? productRoot());
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) return (console.error(`lay: ${root} is no folder: --root names a checkout`), 2);
    if (!readPin(root)) return (console.log(`${root} has no ${PIN_FILE}: there is nothing to lay`), 0);
    const { state, release } = lay(root, undefined, { fetch: !a['no-fetch'], log: console.log });
    if (state === 'current') console.log(`${path.join(root, SYSTEM_FOLDER)} is release ${release} already: nothing was written`);
    return 0;
  } catch (error) {
    const { message, notInstalled } = /** @type {ReturnType<typeof layError>} */ (error);
    console.error(`lay: ${message}`);
    return notInstalled ? 3 : 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
