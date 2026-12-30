#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/copy-integrity.mjs --write --source <owner/repo> --commit <sha> [--root DIR]
//   node rational-trains/ci/copy-integrity.mjs --check [--root DIR] [--out <file>]: 0 as recorded, as pinned or absent, 1 differs, 2 usage
// rational-trains.copy records where a product's copy of the system came from and a sha256 of every file under it. A product with a
// rational-trains.pin is held to that release's manifest instead, and --write is refused there (exit 1): its record is the pin.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { isMain } from '../lib/main.mjs';
import { copiedAdapters, counted, LAID_MANIFEST, LAUNCHER_FILES, laidCheck } from '../lib/laid.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { REPO_ROOT as ROOT } from '../lib/settings.mjs';
import { COPY_FILE, installationOf } from '../lib/system-root.mjs';

export { COPY_FILE, LAUNCHER_FILES };
export const SYSTEM_DIR = 'rational-trains';
const USAGE = 'node rational-trains/ci/copy-integrity.mjs --write --source <owner/repo> --commit <sha> [--root DIR] | --check [--root DIR] [--out <file>]';
const MAX_NAMED = 20;
/** What puts a laid folder right (lib/lay.mjs). */
const CURE = 'rt lay';

/** The terms a release ships in its copy, which `--write` lays as rational-trains/LICENSE: the copy's tarball leaves out the root's (#2059). */
export const LICENCE = 'lib/licenses/LICENSE';

/** Laid before the record, so an updater of any release that runs the target's `--write` records it. @param {string} root @returns {string | null} the laid path, from the root */
function layLicence(root) {
  const from = path.join(root, SYSTEM_DIR, LICENCE);
  if (!fs.existsSync(from)) return null;
  fs.copyFileSync(from, path.join(root, SYSTEM_DIR, 'LICENSE'));
  return `${SYSTEM_DIR}/LICENSE`;
}

/**
 * A committed copy's files under rational-trains/, sorted: git's tracked and unignored files where `root` is a checkout (the set
 * cloud-test.sh uploads), otherwise every file found (the cloud run's tree, which has no .git). Never a laid folder's, which git ignores.
 * @param {string} root @returns {string[]}
 */
export function systemFiles(root) {
  const git = fs.existsSync(path.join(root, '.git')) ? spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', SYSTEM_DIR], { cwd: root, encoding: 'utf8' }) : null;
  /** @type {string[]} */
  let files;
  if (git && git.status === 0) files = git.stdout.split('\0').filter((f) => f && fs.lstatSync(path.join(root, f), { throwIfNoEntry: false })?.isFile());
  else files = fs.existsSync(path.join(root, SYSTEM_DIR)) ? fs.readdirSync(path.join(root, SYSTEM_DIR), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/')) : [];
  const copied = git ? new Set() : copiedAdapters(root);
  return [...new Set(files)].filter((rel) => counted(rel) && !copied.has(rel)).sort();
}

/** Of `paths` under a checkout's root, those its git ignores and does not track, which systemFiles leaves out. @param {string} root @param {string[]} paths @returns {string[]} */
export function ignoredFiles(root, paths) {
  if (!paths.length || !fs.existsSync(path.join(root, '.git'))) return [];
  const r = spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd: root, input: `${paths.join('\0')}\0`, encoding: 'utf8' });
  if (r.status === 1) return [];
  if (r.status !== 0) throw new Error(`git check-ignore could not tell which of the copy's files ${root}'s git ignores: ${String(r.stderr ?? r.error ?? '').trim().split('\n')[0]}`);
  return r.stdout.split('\0').filter(Boolean).sort();
}

/** @param {string} root @returns {Map<string, string>} path → sha256 */
export function hashes(root) {
  return new Map(systemFiles(root).map((rel) => [rel, createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex')]));
}

/** @param {{ source: string, commit: string, files: Map<string, string> }} record @returns {string} */
export const formatRecord = ({ source, commit, files }) => [`source ${source}`, `commit ${commit}`, ...[...files].map(([rel, sha]) => `${sha}  ${rel}`)].join('\n') + '\n';

/** @param {string} text @returns {{ source: string, commit: string, files: Map<string, string> }} */
export function parseRecord(text) {
  const [first, second, ...rest] = text.replace(/\n$/, '').split('\n');
  const source = /^source (\S+)$/.exec(first ?? '')?.[1];
  const commit = /^commit ([0-9a-f]{7,64})$/.exec(second ?? '')?.[1];
  if (!source || !commit) throw new Error(`${COPY_FILE} does not open with its source and commit lines`);
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const line of rest) {
    const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(line);
    if (!m || files.has(m[2])) throw new Error(`${COPY_FILE} has a line that is not "<sha256>  <path>" once: ${JSON.stringify(line.slice(0, 120))}`);
    files.set(m[2], m[1]);
  }
  if (!files.size) throw new Error(`${COPY_FILE} records no file`);
  return { source, commit, files };
}

/**
 * @typedef {{ state: 'ok' | 'absent' | 'failed', pinned?: true, release?: string, source?: string, commit?: string, files?: number, changed?: string[], added?: string[], missing?: string[], reason?: string }} Integrity
 */

/** `root`'s pin, or why it does not read; null where the product has none. @param {string} root @returns {{ pin: import('../lib/pin.mjs').Pin } | { why: string } | null} */
function pinOf(root) {
  try {
    const here = installationOf(root);
    return here?.kind === 'pin' ? { pin: here.pin } : null;
  } catch (error) {
    return { why: /** @type {Error} */ (error).message };
  }
}

/** The laid folder against its pin, from the folder alone: a cloud run has no git and no installed release. @param {string} root @param {import('../lib/pin.mjs').Pin} pin @returns {Integrity} */
function checkLaid(root, pin) {
  const { state, manifest, ...differs } = laidCheck(root, pin);
  const of = { pinned: /** @type {const} */ (true), release: pin.release, source: pin.source };
  if (!manifest) return { state: 'failed', ...of, reason: state === 'missing' ? `${SYSTEM_DIR}/ is not laid: ${CURE}` : `${LAID_MANIFEST} is not the one ${PIN_FILE} names, or is not there: ${CURE}` };
  return { state: state === 'ok' ? 'ok' : 'failed', ...of, commit: manifest.commit, files: Object.keys(manifest.files).length, ...differs };
}

/** @param {string} [root] @returns {Integrity} */
export function check(root = ROOT) {
  const pinned = pinOf(root);
  if (pinned) return 'pin' in pinned ? checkLaid(root, pinned.pin) : { state: 'failed', pinned: true, reason: `${pinned.why}: put it right, then ${CURE}` };
  const file = path.join(root, COPY_FILE);
  if (!fs.existsSync(file)) return { state: 'absent' };
  let record;
  try {
    record = parseRecord(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return { state: 'failed', reason: /** @type {Error} */ (error).message };
  }
  const now = hashes(root);
  const changed = [...record.files].filter(([rel, sha]) => now.has(rel) && now.get(rel) !== sha).map(([rel]) => rel);
  const missing = [...record.files.keys()].filter((rel) => !now.has(rel));
  const added = [...now.keys()].filter((rel) => !record.files.has(rel));
  const differs = changed.length + missing.length + added.length > 0;
  return { state: differs ? 'failed' : 'ok', source: record.source, commit: record.commit, files: record.files.size, changed, added, missing };
}

/** @param {Integrity} r @returns {string[]} */
export function integrityLines(r) {
  if (r.state === 'absent') return [`copy integrity: absent (no ${COPY_FILE}: the system is not a copy here)`];
  if (r.reason) return [`copy integrity: FAILED, ${r.reason}`];
  const from = r.pinned ? `${r.files} files of ${r.release} from ${r.source}, as ${PIN_FILE} names` : `${r.files} files from ${r.source} at ${r.commit}`;
  if (r.state === 'ok') return [`copy integrity: ok, ${from}`];
  const named = (what, list = []) => list.slice(0, MAX_NAMED).map((f) => `   ${what} ${f}`).concat(list.length > MAX_NAMED ? [`   … and ${list.length - MAX_NAMED} more ${what}`] : []);
  return [`copy integrity: FAILED, rational-trains/ differs from its ${r.pinned ? 'pin' : 'record'} (${from}): ${r.changed?.length} changed, ${r.added?.length} added, ${r.missing?.length} missing`, ...named('changed', r.changed), ...named('added', r.added), ...named('missing', r.missing), ...(r.pinned ? [`   to put them right: ${CURE}`] : [])];
}

/** @param {string[]} args @returns {Record<string, string | true>} */
function flagsOf(args) {
  /** @type {Record<string, string | true>} */
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, '');
    if (['write', 'check'].includes(name)) flags[name] = true;
    else if (['root', 'out', 'source', 'commit'].includes(name) && args[i + 1]) flags[name] = args[++i];
    else flags.bad = true;
  }
  return flags;
}

/** @param {string} root @param {string} source @param {string} commit @returns {0 | 1} the exit code */
function write(root, source, commit) {
  if (pinOf(root)) {
    console.error(`${PIN_FILE} is this product's record, so no ${COPY_FILE} is written: rt upgrade moves the pin, and ${CURE} lays the release it names`);
    return 1;
  }
  const laid = layLicence(root);
  const [ignored] = laid ? ignoredFiles(root, [laid]) : [];
  if (ignored) {
    console.error(`${ignored}: the product's git ignores it, so the record and a fresh checkout would lack the copy's licence: un-ignore it (git check-ignore -v ${ignored} names the rule), then refresh again; no record written`);
    return 1;
  }
  const files = hashes(root);
  fs.writeFileSync(path.join(root, COPY_FILE), formatRecord({ source, commit, files }));
  console.log(`${COPY_FILE}: ${files.size} files from ${source} at ${commit}`);
  return 0;
}

/** @param {string[]} args @returns {0 | 1 | 2} the exit code */
function main(args) {
  const flags = flagsOf(args);
  const root = typeof flags.root === 'string' ? path.resolve(flags.root) : ROOT;
  const writing = flags.write === true && typeof flags.source === 'string' && /^[\w.-]+\/[\w.-]+$/.test(flags.source) && typeof flags.commit === 'string' && /^[0-9a-f]{7,64}$/.test(flags.commit);
  if (flags.bad || flags.write === flags.check || (flags.write && !writing)) {
    console.error(USAGE);
    return 2;
  }
  if (writing) return write(root, String(flags.source), String(flags.commit));
  const r = check(root);
  if (typeof flags.out === 'string') fs.writeFileSync(flags.out, JSON.stringify(r));
  for (const line of integrityLines(r)) console.log(line);
  return r.state === 'failed' ? 1 : 0;
}

// Never process.exit here: on Node 24 it can hang for ever once the work is done (nodejs/node#64274) (#2879).
if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
