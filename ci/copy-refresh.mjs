#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/copy-refresh.mjs --to v<version> [--root DIR] [--source <owner/repo>] [--from <url|path>]
// Lays the system's files of a release, from its artifact on GitHub once checked, into the product's rational-trains/,
// writes rational-trains.copy and prints the changes between the two versions, breaking first. --from fetches the tag
// through git instead. 0 refreshed, 1 a step failed, 2 usage or refused.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { systemRepo } from '../lib/product.mjs';
import { artifactFiles, releaseRepo, REPOSITORY_OWN } from '../lib/release-names.mjs';
import { compareReleases, isRelease, RELEASE_HEAD, RELEASE_TAG } from '../lib/release.mjs';
import { runtimeVerdict } from '../lib/runtime.mjs';
import { loadSettings, REPO_ROOT } from '../lib/settings.mjs';
import { limitedSync } from '../lib/supervise.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../lib/system-root.mjs';
import { ghRun } from '../quality/gh.mjs';
import { check, COPY_FILE, ignoredFiles, integrityLines, LICENCE, parseRecord, SYSTEM_DIR } from './copy-integrity.mjs';

const USAGE = 'node rational-trains/ci/copy-refresh.mjs --to v<version> [--root DIR] [--source <owner/repo>] [--from <url|path>]';
export const TAG = RELEASE_TAG;
export const SOURCE = /^[\w.-]+\/[\w.-]+$/;
/** Older than every release: a recorded copy with no VERSION is on it, never a first copy (rt#178). */
export const FLOOR = '0.0.0';
/** The first release with an artifact, as train/queue-artifacts.mjs publishes them (#943): only an older one has none. */
export const FIRST_ARTIFACT = '0.7.23';
/** gh's words where GitHub, or gh itself, says no; anything else is a failure to try again (#944). */
const DENIED = /HTTP 4(?!29)\d\d\b|not found|gh auth login|bad credentials|saml/i;

export class Refused extends Error {}

export const compareVersions = compareReleases;

/**
 * CHANGELOG.md's entries above `from` up to `to`, oldest first, each entry's bullets split by its `Breaking:` group.
 * @param {string} text @param {string} from @param {string} to
 * @returns {{ version: string, breaking: string[], rest: string[] }[]}
 */
export function changesBetween(text, from, to) {
  /** @type {{ version: string, breaking: string[], rest: string[] }[]} */
  const entries = [];
  let inBreaking = false;
  for (const line of text.split('\n')) {
    const head = RELEASE_HEAD.exec(line);
    const entry = entries.at(-1);
    if (head) {
      entries.push({ version: head[1], breaking: [], rest: [] });
      inBreaking = false;
    } else if (!entry) continue;
    else if (line.trim() === 'Breaking:') inBreaking = true;
    else if (line.startsWith('- ')) (inBreaking ? entry.breaking : entry.rest).push(line);
    else if (/^\s+\S/.test(line) && (inBreaking ? entry.breaking : entry.rest).length) {
      const list = inBreaking ? entry.breaking : entry.rest;
      list[list.length - 1] += ` ${line.trim()}`;
    } else if (line === '' && entry.breaking.length) inBreaking = false;
  }
  return entries.filter((e) => compareVersions(e.version, from) > 0 && compareVersions(e.version, to) <= 0).reverse();
}

/** A call that hangs ends as a failure with all it started, git's own transport helper too, never holds the release queue's lock (#1020, #2854). */
export const RUN_TIMEOUT_MS = 600_000;

/** @param {string} cmd @param {string[]} args @param {Buffer} [input] @param {number} [timeout] @returns {Buffer} */
function run(cmd, args, input, timeout = RUN_TIMEOUT_MS) {
  const what = `${cmd} ${args.filter((a) => !a.startsWith('/')).slice(0, 4).join(' ')}`;
  const r = limitedSync(cmd, args, { encoding: 'buffer', input, maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_TERMINAL_PROMPT: '0' } }, { limitMs: timeout, step: what });
  if (r.error) throw r.error.code === 'ETIMEDOUT' ? r.error : new Error(`${what} failed: ${r.error.message.split('\n')[0]}`);
  if (r.status !== 0) throw new Error(`${what} failed: ${String(r.stderr).trim().split('\n')[0]}`);
  return r.stdout;
}

/**
 * The tag's tree as `git archive` gives it (no test/ folder), unpacked under `dir`.
 * @param {{ from: string, tag: string, dir: string, timeout?: number }} o @returns {{ tree: string, commit: string }}
 */
export function fetchTag({ from, tag, dir, timeout = RUN_TIMEOUT_MS }) {
  const repo = path.join(dir, 'repo.git');
  const tree = path.join(dir, 'tree');
  run('git', ['init', '-q', '--bare', repo], undefined, timeout);
  run('git', ['-C', repo, 'fetch', '-q', '--depth', '1', from, `refs/tags/${tag}:refs/tags/${tag}`], undefined, timeout);
  const commit = run('git', ['-C', repo, 'rev-parse', `refs/tags/${tag}^{commit}`], undefined, timeout).toString().trim();
  fs.mkdirSync(tree);
  run('tar', ['-x', '-C', tree], run('git', ['-C', repo, 'archive', '--format=tar', `refs/tags/${tag}`], undefined, timeout), timeout);
  return { tree, commit };
}

/** @typedef {(args: string[]) => string} Gh gh's output; a failure throws, gh's stderr on it */

/** Through the wrapper, which waits out a rate limit (#1736). @type {Gh} */
const ghCall = (args) => ghRun(args, { timeout: 600_000, killSignal: 'SIGKILL' });

/** @param {Buffer | string} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A refusal where GitHub or gh says no, which no git fallback may answer; else a failure to try again. @param {unknown} error @param {string} what */
function ghFailure(error, what) {
  const e = /** @type {{ code?: string, stderr?: string, message?: string }} */ (error);
  const line = String(e?.stderr || e?.message || error).trim().split('\n')[0];
  if (e?.code === 'ENOENT') return new Refused(`gh, which reads ${what}, is not installed: install the GitHub CLI, then gh auth login; nothing is copied`);
  if (DENIED.test(line) && !/rate limit/i.test(line)) return new Refused(`GitHub refused ${what} to gh (${line}): gh auth login as an account that reads it (gh auth status names the one now), then refresh again; nothing is copied`);
  return new Error(`gh could not read ${what} (${line}): nothing is copied; refresh again once GitHub answers`);
}

/** @template T @param {() => T} call @param {string} what @returns {T} */
function viaGh(call, what) {
  try {
    return call();
  } catch (error) {
    throw ghFailure(error, what);
  }
}

/** The release's asset names; null where the repository reads and the tag has no release, never where it does not read. @param {Gh} gh @param {string} source @param {string} tag @returns {string[] | null} */
function releaseAssets(gh, source, tag) {
  /** @type {{ isDraft?: boolean, assets?: { name: string }[] }} */
  let release;
  try {
    release = JSON.parse(gh(['release', 'view', tag, '--repo', source, '--json', 'isDraft,assets']));
  } catch (error) {
    if (!/release not found/i.test(String(/** @type {{ stderr?: string }} */ (error)?.stderr ?? ''))) throw ghFailure(error, `${source}'s release ${tag}`);
    viaGh(() => gh(['api', `repos/${source}`, '--jq', '.full_name']), `the repository ${source}`);
    return null;
  }
  if (release.isDraft) throw new Refused(`${tag} of ${source} is a draft release, which a copy never installs from: nothing is copied`);
  return (release.assets ?? []).map((a) => a.name);
}

/**
 * The copy's and the manifest's sha256 as SHA256SUMS names them, the copy's as the manifest does, and the manifest's
 * version, tag and commit as the tag's own; Refused otherwise, each difference one line.
 * @param {string} got @param {string} version @param {Record<'version' | 'tag' | 'commit', string>} want @param {string} what
 * @returns {{ files: unknown, digest: string }}
 */
function checkedArtifact(got, version, want, what) {
  const [copyName, sumsName, manifestName] = artifactFiles(version);
  const [copy, sums, text] = [copyName, sumsName, manifestName].map((name) => fs.readFileSync(path.join(got, name)));
  const named = new Map(String(sums).split('\n').flatMap((line) => {
    const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(line);
    return m ? [/** @type {[string, string]} */ ([m[2], m[1]])] : [];
  }));
  /** @type {Record<string, any>} */
  let manifest = {};
  try {
    manifest = JSON.parse(String(text)) ?? {};
  } catch {
    manifest = {};
  }
  const recorded = Array.isArray(manifest.assets) ? manifest.assets.find((/** @type {any} */ a) => a?.name === copyName)?.sha256 : undefined;
  const off = (/** @type {string} */ name, /** @type {Buffer} */ bytes, /** @type {unknown} */ sum, /** @type {string} */ by) => (sha256(bytes) === sum ? [] : [`${name}: its sha256 is not the one ${by} names`]);
  const problems = [
    ...off(copyName, copy, named.get(copyName), sumsName),
    ...off(manifestName, text, named.get(manifestName), sumsName),
    ...off(copyName, copy, recorded, manifestName),
    ...Object.entries(want).filter(([k, v]) => manifest[k] !== v).map(([k, v]) => `${manifestName}: its ${k} reads ${JSON.stringify(manifest[k] ?? null)}, the tag's ${v}`),
  ];
  if (problems.length) throw new Refused([`${what} does not match its artifact, so nothing is copied:`, ...problems.map((p) => `   ${p}`)].join('\n'));
  return { files: manifest.files, digest: sha256(text) };
}

/**
 * The copy's tarball unpacked under `root` once it holds only files and folders under rational-trains/; then each file a
 * refresh lays must carry the manifest's sha256, and the manifest name no other; Refused otherwise.
 * @param {string} file @param {string} root @param {unknown} files @param {string} what @returns {string} the tree
 */
function unpacked(file, root, files, what) {
  const entries = run('tar', ['-tzf', file]).toString().split('\n').filter(Boolean);
  const kinds = run('tar', ['-tvzf', file]).toString().split('\n').filter(Boolean);
  if (!entries.length || entries.some((e) => !e.startsWith(`${SYSTEM_FOLDER}/`) || e.split('/').includes('..')) || kinds.some((l) => !/^[-d]/.test(l))) throw new Refused(`${what}: its copy's tarball is not only files and folders under ${SYSTEM_FOLDER}/, so nothing is copied`);
  fs.mkdirSync(root);
  run('tar', ['-xzf', file, '-C', root]);
  const recorded = new Map(Object.entries(files && typeof files === 'object' ? files : {}));
  const laid = copiedFiles(path.join(root, SYSTEM_FOLDER)).map((rel) => `${SYSTEM_FOLDER}/${rel}`);
  const there = new Set(laid);
  const off = [...laid.filter((key) => recorded.get(key) !== sha256(fs.readFileSync(path.join(root, key)))), ...[...recorded.keys()].filter((key) => !there.has(key))];
  if (off.length) throw new Refused([`${what}: its copy's files are not the ones its manifest.json records, so nothing is copied:`, ...off.slice(0, 20).map((key) => `   ${key}`)].join('\n'));
  return path.join(root, SYSTEM_FOLDER);
}

/**
 * The release's tree under `dir`, as fetchTag lays it: from its artifact on GitHub once that checks, or through git for a
 * release older than FIRST_ARTIFACT that has none, saying so. `from` is the git seam alone, for tests and local sources.
 * @param {{ source: string, tag: string, dir: string, from?: string, gh?: Gh, log?: (line: string) => void }} o
 * @returns {{ tree: string, commit: string, digest: string | null }}
 */
export function fetchRelease({ source, tag, dir, from, gh = ghCall, log = () => {} }) {
  if (from) return { ...fetchTag({ from, tag, dir }), digest: null };
  const version = TAG.exec(tag)?.[1];
  if (!version) throw new Refused(`a release of the system is a tag v<major>.<minor>.<patch>: ${JSON.stringify(tag)}`);
  const names = artifactFiles(version);
  const assets = releaseAssets(gh, source, tag);
  const missing = names.filter((name) => !assets?.includes(name));
  if (missing.length === names.length && compareVersions(version, FIRST_ARTIFACT) < 0) {
    log(`${tag} of ${source} has no artifact (${assets ? 'its release holds none' : 'no release'}), as no release older than v${FIRST_ARTIFACT} has: its tag is fetched through git, with no checksum`);
    return { ...fetchTag({ from: releaseRepo(source), tag, dir }), digest: null };
  }
  if (missing.length) throw new Refused(`${tag} of ${source} ${assets ? `has a release without its artifact's ${missing.join(', ')}` : 'has no release'}: a release from v${FIRST_ARTIFACT} on, or one with part of an artifact, installs from its whole artifact alone, so nothing is copied`);
  const what = `the release ${tag} of ${source}`;
  const got = path.join(dir, 'artifact');
  fs.mkdirSync(got);
  viaGh(() => gh(['release', 'download', tag, '--repo', source, '--dir', got, ...names.flatMap((name) => ['--pattern', name])]), what);
  const commit = viaGh(() => gh(['api', `repos/${source}/commits/refs/tags/${tag}`, '--jq', '.sha']), `the commit of ${source}'s tag ${tag}`).trim();
  const { files, digest } = checkedArtifact(got, version, { version, tag, commit }, what);
  return { tree: unpacked(path.join(got, names[0]), path.join(dir, 'unpacked'), files, what), commit, digest };
}

/** The tree's files a copy holds, relative to it. @param {string} tree @returns {string[]} */
export function copiedFiles(tree) {
  return fs
    .readdirSync(tree, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(tree, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter((rel) => !REPOSITORY_OWN.includes(rel.split('/')[0]) && !rel.split('/').includes('test'))
    .sort();
}

/** @param {string} file @returns {string | null} */
export const versionAt = (file) => {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  return isRelease(text) ? text : null;
};

/**
 * A recorded file the release no longer lays; never the LICENSE its `--write` lays again from LICENCE (#2059).
 * @param {string[]} old @param {string[]} next @returns {string[]}
 */
const removedOf = (old, next) => {
  const there = new Set(next.map((rel) => `${SYSTEM_DIR}/${rel}`));
  const laid = next.includes(LICENCE) ? `${SYSTEM_DIR}/LICENSE` : null;
  return old.filter((rel) => !there.has(rel) && rel !== laid);
};

/** @param {string} folder @param {string} file */
function removeFile(folder, file) {
  fs.rmSync(file, { force: true });
  for (let dir = path.dirname(file); dir.startsWith(`${folder}${path.sep}`) && fs.readdirSync(dir).length === 0; dir = path.dirname(dir)) fs.rmdirSync(dir);
}

/** The copy as a refresh finds it, or absent; Refused where one would lose an edit, or lay over a folder that is no recorded copy. @param {string} root @param {string} folder */
function standing(root, folder) {
  const state = check(root);
  if (state.pinned) throw new Refused(`this product is pinned (${PIN_FILE}) and holds no copy to refresh, so nothing is fetched or written: rt upgrade takes it to a newer release, and rt upgrade --unpin back to a committed copy`);
  if (state.state === 'failed') throw new Refused([`${SYSTEM_DIR}/ differs from ${COPY_FILE}, so a refresh would lose it: put the edit in the system's repository, keep a note beside the folder, never in it`, ...integrityLines(state)].join('\n'));
  if (state.state === 'absent' && fs.existsSync(folder)) throw new Refused(`${SYSTEM_DIR}/ is there with no ${COPY_FILE}: record it first (copy-integrity.mjs --write), or move it away for a first copy`);
  return state;
}

/** The laid copy's own check, under `supervisor`. @param {string} root @param {string[]} args @param {string} supervisor @param {number} [timeout] */
const runIntegrity = (root, args, supervisor, timeout = RUN_TIMEOUT_MS) =>
  limitedSync(process.execPath, [path.join(root, SYSTEM_DIR, 'ci/copy-integrity.mjs'), ...args, '--root', root], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_ROOT: root } }, { limitMs: timeout, supervisor });

/**
 * @param {{ root: string, tag: string, source?: string, from?: string, gh?: Gh, log?: (line: string) => void, timeout?: number }} o
 * @returns {{ version: string, before: string | null, commit: string, added: string[], changed: string[], removed: string[] }}
 */
export function refresh({ root, tag, source, from, gh, log = console.log, timeout }) {
  const wanted = TAG.exec(tag)?.[1];
  if (!wanted) throw new Refused(`--to takes a release tag of the system, v<major>.<minor>.<patch>, never a branch: ${JSON.stringify(tag)}`);
  if (path.resolve(root) === systemRoot()) throw new Refused("the system's own repository holds no copy of itself: --root names the product's checkout");
  const folder = path.join(root, SYSTEM_DIR);
  const state = standing(root, folder);
  const installed = versionAt(path.join(folder, 'VERSION'));
  const era = state.state === 'ok' && !installed;
  const src = source ?? (era ? systemRepo({ settings: loadSettings({ root, repoRoot: root }) }) : state.source);
  if (era && !src) throw new Refused(`this copy was recorded from ${state.source} before the system had its own releases: give --source <owner/repo>, or RT_SYSTEM_REPO in rational-trains.product.conf`);
  if (!src || !SOURCE.test(src)) throw new Refused(`--source <owner/repo> names the system's repository: ${state.state === 'absent' ? `no ${COPY_FILE} names it` : JSON.stringify(src)}`);
  const old = state.state === 'ok' ? [...parseRecord(fs.readFileSync(path.join(root, COPY_FILE), 'utf8')).files.keys()] : [];
  const before = installed ?? (state.state === 'ok' ? FLOOR : null);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-refresh-'));
  try {
    const { tree, commit, digest } = fetchRelease({ source: src, tag, dir: scratch, from, gh, log });
    const version = versionAt(path.join(tree, 'VERSION'));
    if (version !== wanted) throw new Error(`${tag}'s VERSION reads ${version ?? 'nothing'}, not ${wanted}: nothing is copied`);
    const runtime = runtimeVerdict({ tree });
    if (!runtime.ok) throw new Refused(`${runtime.reason}: ${runtime.fix}, then refresh again; nothing is copied`);
    const next = copiedFiles(tree);
    const nextSet = new Set(next.map((rel) => `${SYSTEM_DIR}/${rel}`));
    const ignored = ignoredFiles(root, [...nextSet]);
    if (ignored.length) throw new Refused([`the product's git ignores ${ignored.length} of ${tag}'s files, so its record and a fresh checkout would lack them: un-ignore them (git check-ignore -v <path> names the rule), then refresh again; nothing is copied`, ...ignored.slice(0, 20).map((rel) => `   ignored ${rel}`), ...(ignored.length > 20 ? [`   … and ${ignored.length - 20} more`] : [])].join('\n'));
    const removed = removedOf(old, next);
    const added = [...nextSet].filter((rel) => !old.includes(rel));
    const changed = next.filter((rel) => old.includes(`${SYSTEM_DIR}/${rel}`) && !fs.readFileSync(path.join(tree, rel)).equals(fs.readFileSync(path.join(folder, rel))));
    // A refresh run from this copy lays the other release over its own files, which may hold no supervisor.
    const supervisor = path.join(scratch, 'supervise.mjs');
    fs.copyFileSync(path.join(systemRoot(), 'lib/supervise.mjs'), supervisor);
    for (const rel of removed) removeFile(folder, path.join(root, rel));
    for (const rel of next) {
      fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
      fs.copyFileSync(path.join(tree, rel), path.join(folder, rel));
    }

    const integrity = (/** @type {string[]} */ ...args) => runIntegrity(root, args, supervisor, timeout);
    const written = integrity('--write', '--source', src, '--commit', commit);
    const checked = written.status === 0 ? integrity('--check') : written;
    if (checked.status !== 0) throw new Error(`the copy is laid, but its record is not: ${(checked.stdout + checked.stderr).trim()}`);

    const was = before === FLOOR ? `${FLOOR} (before the system's releases)` : before;
    log(`copy refresh: ${SYSTEM_DIR}/ ${was ?? '(none)'} → ${version} (${src} ${tag} at ${commit.slice(0, 12)}${digest ? `, artifact sha256:${digest}` : ''}): ${added.length} added, ${changed.length} changed, ${removed.length} removed`);
    log(written.stdout.trim());
    log(checked.stdout.trim());
    const changes = before ? changesBetween(fs.readFileSync(path.join(tree, 'CHANGELOG.md'), 'utf8'), before, version) : [];
    /** @param {'breaking' | 'rest'} kind */
    const section = (kind) => changes.filter((e) => e[kind].length).flatMap((e) => [`  ${e.version}`, ...e[kind].map((b) => `  ${b}`)]);
    const between = was ? `between ${was} and ${version}` : 'for a first copy';
    const breaking = section('breaking');
    log(breaking.length ? `Breaking ${between}, the manual steps for the product train's **Manual:** line (oldest first):\n${breaking.join('\n')}` : `Breaking: none ${between}`);
    const rest = section('rest');
    log(rest.length ? `Changed ${between} (oldest first):\n${rest.join('\n')}` : `Changed: nothing else ${between}`);
    return { version, before, commit, added, changed: changed.map((rel) => `${SYSTEM_DIR}/${rel}`), removed };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  /** @type {Record<string, string | undefined>} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { to: { type: 'string' }, root: { type: 'string' }, source: { type: 'string' }, from: { type: 'string' } } }));
  } catch {
    a = {};
  }
  if (!a.to) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    refresh({ root: a.root ? path.resolve(a.root) : REPO_ROOT, tag: a.to, source: a.source, from: a.from });
  } catch (error) {
    console.error(`copy-refresh: ${/** @type {Error} */ (error).message}`);
    process.exit(error instanceof Refused ? 2 : 1);
  }
}
