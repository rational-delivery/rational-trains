#!/usr/bin/env node
// @ts-check
// rt prune [--dry-run]: removes the installed releases and Nodes that nothing on this machine uses. rt upgrade runs it too (#2679).
// 0 pruned, or nothing to remove; 1 stopped, or a folder not removed; 2 usage. What it keeps: docs/designs/binary-install.md
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { holdActivation, holdLock, refuseRealHome, upgradeLock } from '../lib/files.mjs';
import { letGo, markHeld } from '../lib/lock.mjs';
import { readPin } from '../lib/pin.mjs';
import { processPlaces } from '../lib/platform.mjs';
import { processArgs, processesUnder } from '../lib/processes.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { readIfThere } from '../lib/settings.mjs';
import { releasesDir, systemRoot } from '../lib/system-root.mjs';
import { firstLine } from './command-result.mjs';
import { hubPlaces } from './machine.mjs';
import { FIRST } from './ops/hub-address.mjs';
import { liveCopies } from './release-fetch.mjs';
import { startOf } from './status/mcp-sessions.mjs';
import { readUpgrade } from './upgrade-record.mjs';
import { worktreesOf } from './worktree-reaper.mjs';

/**
 * @typedef {{ places: import('../lib/platform.mjs').ProcessPlace[], args: Map<number, import('../lib/processes.mjs').Argv> }} Live
 * @typedef {Live & { led: { pid: number, to: string }[] }} Seen  led: each path an argument leads to, and each release it names
 * @typedef {{ home: string, env: NodeJS.ProcessEnv, live: () => Live | null }} Machine
 * @typedef {{ name: string, words: string, at: string, given: string, node?: string | null }} Folder  name: `9.0.0` or `node-24.0.0`; at: its real path; given: by the home as named; node: the Node a release names
 * @typedef {Map<string, string>} Keep  each name that stays, with its reason
 * @typedef {{ ok: boolean, lines: string[], kept: string[] }} Pruned  lines: what was removed, or why not; kept: each folder that stays, with its reason
 */

const NODE = /^node-\d+\.\d+\.\d+$/;
/** In `pruned/`, before the name of a folder whose deletion has begun: it may be half there, so it never goes back. */
const HALF = 'half-';
const GIT_MS = 30_000;
/** What a release starts: a process of one of these that is closed to its user may be running from one. */
const RUNS_A_RELEASE = /^(?:-?(?:ba|da|z|k)?sh|node|rt|rational-trains)?$/;

const messageOf = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error));
const lstat = (/** @type {string} */ file) => fs.lstatSync(file, { throwIfNoEntry: false });

/** @param {string} file @returns {any} its JSON object; throws, the file named */
function objectIn(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value === null || typeof value !== 'object') throw new Error('no JSON object');
    return value;
  } catch (error) {
    throw new Error(`${file} is not read: ${messageOf(error)}`);
  }
}

/** The folders the install laid in `dir`: real ones of its names, `mark` in each. @param {string} dir @param {(name: string) => boolean} named @param {string} mark @param {(name: string) => string} words @returns {Folder[]} */
function laidIn(dir, named, mark, words) {
  const s = lstat(dir);
  if (!s) return [];
  if (!s.isDirectory()) throw new Error(`${dir} is no folder`);
  const laid = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && named(e.name) && lstat(path.join(dir, e.name, mark)));
  return laid.map(({ name }) => ({ name, words: words(name), at: path.join(fs.realpathSync(dir), name), given: path.join(dir, name) }));
}

/** @param {any} node a Node record @param {string} file @returns {string | null} its folder's name; null: from before the record */
function nodeOf(node, file) {
  if (node === undefined) return null;
  if (typeof node?.version !== 'string') throw new Error(`${file} is not read: its Node names no version`);
  return `node-${node.version}`;
}

/** The entry of `dir` that `place` is in, by both real paths. @param {string} dir @param {string} place @returns {string | null} */
function entryOver(dir, place) {
  if (!fs.existsSync(dir) || !fs.existsSync(place)) return null;
  const [name, ...rest] = path.relative(fs.realpathSync(dir), fs.realpathSync(place)).split(path.sep);
  return name === '..' || path.isAbsolute([name, ...rest].join(path.sep)) ? null : name;
}

/** The Node the stable link leads to; throws where that is not the installer's link, or is not read. @param {string} data */
function linkedNode(data) {
  const link = path.join(data, 'node');
  const s = lstat(link);
  if (!s) return null;
  if (!s.isSymbolicLink()) throw new Error(`${link} is not the installer's link`);
  try {
    return entryOver(path.join(data, 'runtimes'), fs.realpathSync(link));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
    throw new Error(`${link} is not read: ${messageOf(error)}`);
  }
}

/** Where a path leads, its links followed to what was just moved away too. @param {string} place @param {number} [hops] @returns {string} */
function leadsTo(place, hops = 40) {
  try {
    return fs.realpathSync(place);
  } catch {
    const dir = path.dirname(place);
    if (dir === place) return place;
    const link = hops > 0 && lstatOrNull(place)?.isSymbolicLink() ? fs.readlinkSync(place) : null;
    return link === null ? path.join(leadsTo(dir, hops), path.basename(place)) : leadsTo(path.resolve(dir, link), hops - 1);
  }
}

/** @param {string} place */
function lstatOrNull(place) {
  try {
    return lstat(place);
  } catch {
    return null;
  }
}

/** @param {import('../lib/platform.mjs').ProcessPlace} place @param {import('../lib/processes.mjs').Argv | undefined} argv @returns {Seen['led']} */
function ledBy({ pid, cwd }, argv = []) {
  const words = (Array.isArray(argv) ? argv : argv.split(/\s+/)).map((word) => word.replace(/^-[^=/]*=/, ''));
  return words.flatMap((word) => {
    const release = word.replace(/^v/, '');
    if (isRelease(release)) return [{ pid, to: release }];
    return word.includes('/') ? [{ pid, to: leadsTo(path.resolve(cwd ?? path.sep, word)) }] : [];
  });
}

/** What runs now; throws where that, or a process that may run from a release, is not read. @param {Machine['live']} live @returns {Seen} */
function readLive(live) {
  const seen = live();
  if (!seen) throw new Error('which processes run here could not be read');
  for (const { pid } of seen.places.filter((p) => p.own && p.cwd === null)) {
    const argv = seen.args.get(pid);
    const program = path.basename((Array.isArray(argv) ? argv[0] : argv?.trim().split(/\s/)[0]) ?? '');
    if (RUNS_A_RELEASE.test(program) && (argv || startOf(pid) !== null)) throw new Error(`process ${pid} ${program ? `(${program}) ` : ''}may run from a release, and where it runs could not be read`);
  }
  return { ...seen, led: seen.places.filter((p) => p.pid !== process.pid).flatMap((p) => ledBy(p, seen.args.get(p.pid))) };
}

/**
 * The first live process of a folder: by its working directory, its program, a path among its arguments, or the release it
 * names, as an rt upgrade that has not taken its lock yet does. @param {Seen} seen @param {Folder} f @param {string} [moved] where it is now @returns {number | undefined}
 */
function userOf(seen, f, moved) {
  const at = [f.at, f.given, ...(moved ? [moved] : [])];
  const led = seen.led.find(({ to }) => to === f.name || at.some((dir) => to === dir || to.startsWith(dir + path.sep)));
  return led?.pid ?? at.flatMap((dir) => processesUnder(dir, { cwds: () => seen.places, args: () => seen.args }) ?? [])[0]?.pid;
}

/** @param {Keep} keep @param {unknown} name @param {string} why its first reason stands */
const hold = (keep, name, why) => void (typeof name === 'string' && !keep.has(name) && keep.set(name, why));

/**
 * What ran before `version`. The record names it only where the deployment still runs the release it was moved to; else every
 * older one here stays. An updater's rollback goes to the release just before, so that stays too.
 * @param {string} version @param {import('./upgrade-record.mjs').Shown | undefined} e @param {string[]} releases oldest first @returns {(string | undefined)[]}
 */
function before(version, e, releases) {
  const older = releases.filter((v) => compareReleases(v, version) < 0);
  return e?.from && e.to === version && compareReleases(e.from, version) < 0 ? [e.from, older.at(-1)] : older;
}

/**
 * What a pin names in any worktree of the checkout that holds `system`: a train's may be on an older release than its deployment.
 * @param {string} id the deployment @param {string} system @param {Keep} keep
 */
function holdPinned(id, system, keep) {
  // A hook's own would answer for another repository, as in lib/pin.mjs.
  const env = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined };
  const listed = spawnSync('git', ['-C', system, 'worktree', 'list', '--porcelain', '-z'], { env, encoding: 'utf8', timeout: GIT_MS });
  if (listed.status !== 0) throw new Error(`which worktrees ${id} has is not known (git worktree list: ${firstLine(listed)})`);
  for (const { path: worktree } of worktreesOf(listed.stdout)) {
    try {
      hold(keep, readPin(worktree)?.release, `${worktree} is pinned to it`);
    } catch (error) {
      throw new Error(`which release ${worktree} is pinned to is not known: ${messageOf(error)}`);
    }
  }
}

/** What each live deployment runs, what ran before it, and what an upgrade of it names. @param {Machine} m @param {string[]} releases oldest first @param {Keep} keep */
function holdDeployments({ home, env }, releases, keep) {
  const { copies, unread } = liveCopies({ home, env });
  if (unread.length) throw new Error(`which deployments run here is not known: ${unread.join('; ')}`);
  const record = readUpgrade(home)?.deployments ?? {};
  for (const { deployment, system, version } of copies) {
    const id = deployment ?? FIRST;
    if (!system || !version) throw new Error(`${id}'s release is not read (${system ? path.join(system, 'VERSION') : 'its folder is not known'})`);
    hold(keep, version, `${id} runs it`);
    for (const v of before(version, record[id], releases)) hold(keep, v, `before ${id}'s ${version}`);
    const own = path.join(system, 'lib', 'node-release.json');
    if (lstat(own)) hold(keep, nodeOf(objectIn(own), own), `${id}'s copy names it`);
    holdPinned(id, system, keep);
  }
  for (const [id, e] of Object.entries(record)) for (const v of [e.from, e.to]) hold(keep, v, `${id}'s last upgrade names it`);
}

/** Every folder the install laid, and why each that stays does. Throws where something is not known. @param {Machine} m @param {string} data @returns {{ folders: Folder[], keep: Keep }} */
function look(m, data) {
  const releases = laidIn(releasesDir(m.home), isRelease, 'manifest.json', (v) => `release ${v}`).sort((a, b) => compareReleases(a.name, b.name));
  const nodes = laidIn(path.join(data, 'runtimes'), (n) => NODE.test(n), path.join('bin', 'node'), (n) => `Node ${n.slice('node-'.length)}`);
  for (const f of releases) {
    const manifest = path.join(f.given, 'manifest.json');
    f.node = nodeOf(objectIn(manifest).node, manifest);
  }
  /** @type {Keep} */
  const keep = new Map();
  holdDeployments(m, releases.map((f) => f.name), keep);
  hold(keep, releases.at(-1)?.name, 'the newest installed');
  const hub = hubPlaces(m.home).record;
  if (lstat(hub)) hold(keep, objectIn(hub).release, 'the Factory Center hub runs from it');
  hold(keep, entryOver(releasesDir(m.home), systemRoot()), 'this command runs from it');
  hold(keep, entryOver(path.join(data, 'runtimes'), process.execPath), 'this command runs on it');
  hold(keep, linkedNode(data), 'the Node link names it');
  const seen = readLive(m.live);
  const folders = [...releases, ...nodes];
  for (const f of folders.filter(({ name }) => !keep.has(name))) {
    const pid = userOf(seen, f);
    if (pid !== undefined) hold(keep, f.name, `process ${pid} runs from it`);
  }
  for (const f of releases) if (keep.has(f.name)) hold(keep, f.node, `${f.words} names it`);
  return { folders, keep };
}

/** Where a folder waits to be deleted. @param {string} data */
function outOf(data) {
  const out = path.join(data, 'pruned');
  if (lstat(out)?.isDirectory() === false) throw new Error(`${out} is no folder`);
  return out;
}

/**
 * What goes back, with its reason: a folder a process began to use since the look, and the Node of such a release; every one
 * where that is not read. @param {Folder[]} moved @param {string} out @param {Machine['live']} live @returns {{ why: string | null, back: Keep }}
 */
function usedSince(moved, out, live) {
  /** @type {Keep} */
  const back = new Map();
  try {
    const seen = readLive(live);
    for (const f of moved) {
      const pid = userOf(seen, f, path.join(out, f.name));
      if (pid === undefined) continue;
      for (const name of [f.name, f.node]) hold(back, name, `process ${pid} has just begun to run from ${f.words}`);
    }
    return { why: null, back };
  } catch (error) {
    return { why: messageOf(error), back: new Map(moved.map((f) => [f.name, 'what runs now is not known'])) };
  }
}

/** Deletes what was moved out, but what goes back. @param {Folder[]} moved @param {string} out @param {Machine['live']} live @returns {{ ok: boolean, lines: string[] }} */
function deleteMoved(moved, out, live) {
  const { why, back } = usedSince(moved, out, live);
  let ok = why === null;
  const lines = why === null ? [] : [`nothing was removed: ${why}`];
  for (const f of moved) {
    const at = path.join(out, f.name);
    try {
      if (back.has(f.name)) {
        fs.renameSync(at, f.given);
        if (why === null) lines.push(`kept ${f.words}: ${back.get(f.name)}`);
      } else {
        const half = refuseRealHome(path.join(out, `${HALF}${f.name}`));
        fs.renameSync(at, half);
        fs.rmSync(half, { recursive: true, force: true });
        lines.push(`removed ${f.words} (${f.given})`);
      }
    } catch (error) {
      ok = false;
      lines.push(`${f.words} is moved to ${out} and stays there: ${messageOf(error)}`);
    }
  }
  return { ok, lines };
}

/** What a prune that was killed left moved out: deleted now, but what a process uses. @param {string} data @param {Machine['live']} live @returns {{ ok: boolean, lines: string[] }} */
function finish(data, live) {
  const out = outOf(data);
  const ours = (/** @type {string} */ name) => isRelease(name) || NODE.test(name);
  const left = lstat(out) ? fs.readdirSync(out) : [];
  const stuck = left.filter((n) => n.startsWith(HALF) && ours(n.slice(HALF.length))).flatMap((name) => {
    const half = refuseRealHome(path.join(out, name));
    try {
      fs.rmSync(half, { recursive: true, force: true });
      return [];
    } catch (error) {
      return [`${half} is not removed: ${messageOf(error)}`];
    }
  });
  const rest = left.filter(ours);
  if (!rest.length) return { ok: !stuck.length, lines: stuck };
  const seen = readLive(live);
  const folders = rest.map((name) => {
    const [dir, words] = NODE.test(name) ? ['runtimes', `Node ${name.slice('node-'.length)}`] : ['versions', `release ${name}`];
    const manifest = path.join(out, name, 'manifest.json');
    return { name, words, at: path.join(fs.realpathSync(data), dir, name), given: path.join(data, dir, name), node: dir === 'versions' ? nodeOf(objectIn(manifest).node, manifest) : null };
  });
  const r = deleteMoved(folders, out, () => seen);
  return { ok: r.ok && !stuck.length, lines: [...stuck, ...r.lines] };
}

/** Each folder is renamed out first, so none is ever half there under its own name. @param {Folder[]} go @param {string} data @param {Machine['live']} live @returns {{ ok: boolean, lines: string[] }} */
function remove(go, data, live) {
  const out = outOf(data);
  fs.mkdirSync(out, { recursive: true });
  const moved = [];
  const stuck = [];
  for (const f of go) {
    try {
      fs.renameSync(refuseRealHome(f.given), path.join(out, f.name));
      moved.push(f);
    } catch (error) {
      stuck.push(`${f.words} is not removed: ${messageOf(error)}`);
    }
  }
  const r = moved.length ? deleteMoved(moved, out, live) : { ok: true, lines: [] };
  if (!fs.readdirSync(out).length) fs.rmdirSync(refuseRealHome(out));
  return { ok: r.ok && !stuck.length, lines: [...r.lines, ...stuck] };
}

/** @param {string} dir @returns {boolean} false: it is there already */
function made(dir) {
  try {
    fs.mkdirSync(dir);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EEXIST') return false;
    throw error;
  }
}

/** bin/install.sh's own lock, by its own rules: a folder with its holder's pid, taken over, one at a time, once that process is gone. @param {string} lock */
function takeInstallLock(lock) {
  if (made(lock)) return;
  const over = refuseRealHome(`${lock}.takeover`);
  if (!made(over)) throw new Error(`an install is taking over ${lock}: run this again once it has ended, or remove ${over} where none runs`);
  try {
    const pid = Number(readIfThere(path.join(lock, 'pid')));
    if (!(pid > 0) || startOf(pid) !== null) throw new Error(`an install runs (its lock ${lock}): run this again once it has ended`);
    fs.rmSync(refuseRealHome(lock), { recursive: true, force: true });
    if (!made(lock)) throw new Error(`an install has just taken ${lock}: run this again once it has ended`);
  } finally {
    fs.rmdirSync(over);
  }
}

/** @template T @param {string} data @param {() => T} act @returns {T} */
function withInstallLock(data, act) {
  const lock = refuseRealHome(path.join(data, 'install.lock'));
  takeInstallLock(lock);
  try {
    fs.writeFileSync(path.join(lock, 'pid'), `${process.pid}\n`);
    return act();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

/** Nothing that lays a release, moves a deployment or moves the hub runs beside `act`. @template T @param {string} home @param {string} data @param {boolean} held rt upgrade's own lock is the caller's @param {() => T} act @returns {T} */
function alone(home, data, held, act) {
  const file = refuseRealHome(upgradeLock(home));
  if (!held) fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const upgrade = held ? null : holdLock(file);
  if (!held && upgrade == null) throw new Error('an rt upgrade or another prune runs: run this again once it has ended');
  try {
    if (upgrade != null) markHeld(upgrade, { by: 'prune', since: new Date().toISOString() });
    const activation = holdActivation({ home, caller: 'rt prune' });
    if (!activation) throw new Error('an activation runs: run this again once it has ended');
    try {
      return withInstallLock(data, act);
    } finally {
      activation.release();
    }
  } finally {
    if (upgrade != null) letGo(upgrade);
  }
}

/** @returns {Live | null} */
function liveNow() {
  const places = processPlaces();
  const args = places && processArgs({ wide: true });
  return places && args && { places, args };
}

/**
 * Removes the releases and Nodes nothing here uses, or, `dry`, names them. Never throws: what is not known removes nothing, named.
 * @param {{ home: string, env: NodeJS.ProcessEnv, dry?: boolean, held?: boolean, live?: Machine['live'] }} o held: the caller holds rt upgrade's lock @returns {Pruned}
 */
export function prune({ home, env, dry = false, held = false, live = liveNow }) {
  /** @type {string[]} */
  let kept = [];
  try {
    const data = refuseRealHome(path.dirname(releasesDir(home)));
    if (!fs.existsSync(data)) return { ok: true, lines: [], kept };
    const unused = () => {
      const { folders, keep } = look({ home, env, live }, data);
      kept = folders.flatMap(({ name, words }) => (keep.has(name) ? [`kept ${words}: ${keep.get(name)}`] : []));
      return folders.filter(({ name }) => !keep.has(name));
    };
    if (dry) return { ok: true, lines: unused().map((f) => `would remove ${f.words} (${f.given})`), kept };
    return alone(home, data, held, () => {
      const [left, now] = [finish(data, live), remove(unused(), data, live)];
      return { ok: left.ok && now.ok, lines: [...left.lines, ...now.lines], kept };
    });
  } catch (error) {
    return { ok: false, lines: [`nothing was removed: ${messageOf(error)}`], kept: [] };
  }
}

/** @param {string[]} argv */
function main(argv) {
  const dry = argv.length === 1 && argv[0] === '--dry-run';
  if (argv.length && !dry) return (console.error('usage: rt prune [--dry-run]'), 2);
  const { ok, lines, kept } = prune({ home: os.homedir(), env: process.env, dry });
  for (const line of kept) console.log(line);
  for (const line of lines) (ok ? console.log : console.error)(ok ? line : `rt prune: ${line}`);
  if (ok && !lines.length) console.log('nothing to remove');
  if (dry && ok) console.log('--dry-run: nothing was removed');
  return ok ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
