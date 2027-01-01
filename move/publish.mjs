#!/usr/bin/env node
// @ts-check
//   node move/publish.mjs --dry-run --tag <v<x.y.z> | rt-v<x.y.z>> [--repo <checkout>] [--exclude <file>]
//   node move/publish.mjs --tag <v<x.y.z> | rt-v<x.y.z>> --author <ID+login@users.noreply.github.com> [--target <url|path>] [--repo <checkout>] [--exclude <file>]
// The tag's tree as the public repository gets it (#1782 step 2): every path published or left out with its reason,
// then gitleaks and the taboo patterns over the exported tree. Without --dry-run, once that is green: one commit of the
// tree on the target's main, by --author, tagged v<x.y.z> and pushed without force, then the release's artifact from it
// (#1971); the target is the public source (#1969), whose releases the journal then records (#2607), or a local bare
// repository. Exit 0 green, published or there already; 1 red, or a step failed; 2 usage or refused. The dry run writes
// only inside a temporary folder.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { compareVersions, Refused } from '../ci/copy-refresh.mjs';
import { releaseRepo } from '../lib/release-names.mjs';
import { CONFIG_FILE, scanFolder, UNREASONED, unreasonedAllowlists } from '../ci/static/gitleaks.mjs';
import { globRe } from '../lib/glob.mjs';
import { ghOnce } from '../lib/code-host/github/gh/once.mjs';
import { isRelease, RELEASE_WORDS } from '../lib/release.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { productRoot, PUBLIC_SOURCE, systemRoot } from '../lib/system-root.mjs';
import { isBinary, parseTaboo, scanned } from '../lib/taboo.mjs';
import { buildArtifact, publishArtifact } from '../train/release-artifact.mjs';
import { exportPaths, INSTALL_FILES, keptBy, rootLayout } from './paths.mjs';

const USAGE = [
  'node move/publish.mjs --dry-run --tag <v<x.y.z> | rt-v<x.y.z>> [--repo <checkout>] [--exclude <file>]',
  'node move/publish.mjs --tag <v<x.y.z> | rt-v<x.y.z>> --author <ID+login@users.noreply.github.com> [--target <url|path>] [--repo <checkout>] [--exclude <file>]',
].join('\n');
export const EXCLUDE_FILE = 'move/publish-exclude.json';
export const PATTERNS_FILE = 'ci/test/fixtures/taboo/patterns.json';
export const OVERLAY = 'public/';
const TAG = new RegExp(`^(?:rt-)?v${RELEASE_WORDS}$`);
const TAG_FORMS = 'v<x.y.z>[.<w>] or rt-v<x.y.z>[.<w>]';
const GLOB = /[*?]/;
const REGULAR = new Set(['100644', '100755']);
const TEST = /(?:^|\/)test\/|\.test\.[cm]?js$/;
const CODE = /\.[cm]?[jt]s$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)(['"])(\.\.?\/[^'"\n]+)\1/g;
const GIT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE'];
/** Every commit the publish writes on the target's main carries it, its value the release; any other commit there is foreign. */
export const TRAILER = 'Rational-Trains-Release';
const NOREPLY = /^(?:\d+\+)?([A-Za-z\d](?:[A-Za-z\d-]*[A-Za-z\d])?)@users\.noreply\.github\.com$/;
const GITHUB = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;
const REMOTE = /^[\w+.-]+:\/\/|^[^/]+:/;
const [MAIN_REF, TAG_REF] = ['refs/target/main', 'refs/target/tag'];

/** Exit 2. @param {string} message */
const usage = (message) => Object.assign(new Error(message), { usage: true });

/** @typedef {{ path: string, why: string }} Exclude */
/** @typedef {{ mode: string, type: string, id: string, file: string }} Entry */
/** @typedef {{ path: string, from: string, id: string, mode: string, overlay: boolean }} Published */
/** @typedef {{ scan: 'gitleaks' | 'taboo' | 'imports' | 'binary', rule: string, file: string, line?: number }} Finding */
/** @typedef {import('../lib/taboo.mjs').Taboo} Taboo */
/** @typedef {(o: { dir: string, config: string, tmp: string }) => { rule: string, file: string, line?: number }[]} Gitleaks */
/** @typedef {import('../train/release-artifact.mjs').Gh} Gh */
/** @typedef {{ url: string, name: string }} Target */
/** @typedef {{ name: string, email: string }} Author */
/** @typedef {{ main: string | null, tag: string | null, tagTree: string | null }} There */

/** @param {string} text @param {string} source @param {'exclude' | 'binary'} key @returns {Exclude[]} */
function listOf(text, source, key) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source}: not JSON (${/** @type {Error} */ (error).message})`);
  }
  const list = key === 'binary' ? (raw?.binary ?? []) : raw?.exclude;
  if (!Array.isArray(list)) throw new Error(`${source}: no "${key}" list`);
  const where = key === 'binary' ? 'binary entry' : 'entry';
  return list.map((/** @type {any} */ e, /** @type {number} */ i) => {
    if (typeof e?.path !== 'string' || !e.path.trim()) throw new Error(`${source}: ${where} ${i + 1} names no path: ${JSON.stringify(e)}`);
    if (typeof e.why !== 'string' || !e.why.trim()) throw new Error(`${source}: ${where} ${i + 1}, ${e.path}, has no reason: give it its "why"`);
    return { path: e.path.trim(), why: e.why.trim() };
  });
}

/** @param {string} text @param {string} source @returns {Exclude[]} */
export const parseExclude = (text, source) => listOf(text, source, 'exclude');

/** The published binary files a person has read, which the taboo scan cannot (#2059); none where the file lists none. @param {string} text @param {string} source @returns {Exclude[]} */
export const parseBinary = (text, source) => listOf(text, source, 'binary');

/** @param {Exclude} e @param {string} file */
const excludes = (e, file) => (GLOB.test(e.path) ? globRe(e.path).test(file) : file === e.path.replace(/\/$/, '') || file.startsWith(e.path.replace(/\/?$/, '/')));

/** @param {Entry} e @param {string | undefined} to @param {Exclude[]} exclude @param {string} layout @returns {string | null} */
function leftOutWhy(e, to, exclude, layout) {
  if (!REGULAR.has(e.mode)) return `a ${e.mode === '120000' ? 'symbolic link' : 'submodule'}: the export carries files only`;
  if (to === undefined) return `not a system path: the ${layout} layout's inventory (move/paths.mjs) does not place it`;
  if (to.startsWith(OVERLAY)) return to.slice(OVERLAY.length).startsWith(OVERLAY) ? `an overlay of ${OVERLAY} itself, which is never published` : null;
  return exclude.find((x) => excludes(x, to))?.why ?? null;
}

/**
 * Each entry published at its place or left out with its reason; a `public/` file replaces the path it names (#1987).
 * @param {Entry[]} entries @param {Exclude[]} exclude
 */
export function planExport(entries, exclude) {
  const { layout, paths } = exportPaths(entries.map((e) => e.file));
  const system = paths.map((p) => p.path);
  const kept = entries.map((e) => e.file).filter((f) => keptBy(f, system));
  const place = new Map(layout === 'nested' ? rootLayout(kept).map((p) => [p.from, p.to]) : kept.map((f) => [f, f]));
  /** @type {Map<string, Published>} */
  const published = new Map();
  /** @type {Exclude[]} */
  const leftOut = [];
  /** @type {Published[]} */
  const overlays = [];
  for (const e of entries) {
    const to = place.get(e.file);
    const why = leftOutWhy(e, to, exclude, layout);
    if (why || to === undefined) leftOut.push({ path: e.file, why: why ?? '' });
    else if (to.startsWith(OVERLAY)) overlays.push({ path: to.slice(OVERLAY.length), from: e.file, id: e.id, mode: e.mode, overlay: true });
    else published.set(to, { path: to, from: e.file, id: e.id, mode: e.mode, overlay: false });
  }
  for (const o of overlays) {
    const replaced = published.get(o.path);
    if (replaced) leftOut.push({ path: replaced.from, why: `replaced by its overlay, ${o.from}` });
    published.set(o.path, o);
  }
  const missing = Object.entries(INSTALL_FILES)
    .filter(([file]) => !published.has(file))
    .map(([file, why]) => ({ file, why }));
  const byPath = (/** @type {{ path: string }} */ a, /** @type {{ path: string }} */ b) => a.path.localeCompare(b.path);
  return { layout, published: [...published.values()].sort(byPath), leftOut: leftOut.sort(byPath), missing };
}

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !GIT_VARS.includes(k)));

/** git's refusal: a push's rejected refs, else its last line that is no hint. @param {unknown} stderr */
const gitWhy = (stderr) => {
  const lines = String(stderr).trim().split('\n').filter((l) => l.trim() && !l.startsWith('hint:'));
  return (lines.filter((l) => l.startsWith(' ! ')).map((l) => l.trim()).join('; ') || lines.at(-1) || '').trim();
};

/** @param {string} repo @param {string[]} args @param {string} [input] @param {Record<string, string>} [env] @returns {Buffer} */
function git(repo, args, input, env = {}) {
  const r = spawnSync('git', ['-C', repo, ...args], { input, maxBuffer: 1024 ** 3, env: { ...cleanEnv(), GIT_TERMINAL_PROMPT: '0', ...env }, timeout: 600_000, killSignal: 'SIGKILL' });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]}: ${r.error ? r.error.message : gitWhy(r.stderr)}`);
  return r.stdout;
}

/** git's objects alone, never the working tree. @param {string} repo @param {string} tag @returns {{ commit: string, entries: Entry[] }} */
function readTag(repo, tag) {
  if (!TAG.test(tag)) throw usage(`--tag takes a release tag, ${TAG_FORMS}: ${JSON.stringify(tag)}`);
  let commit;
  try {
    commit = git(repo, ['rev-parse', '--verify', '-q', `refs/tags/${tag}^{commit}`]).toString().trim();
  } catch {
    throw usage(`${repo} has no tag ${tag}, or is no git repository: fetch the tags, or name the checkout with --repo`);
  }
  const entries = git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit])
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode, type, id] = line.slice(0, tab).split(' ');
      return { mode, type, id, file: line.slice(tab + 1) };
    });
  return { commit, entries };
}

/** @param {string} repo @param {string[]} ids @returns {Map<string, Buffer>} */
export function blobs(repo, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const batch = git(repo, ['cat-file', '--batch'], `${ids.join('\n')}\n`);
  for (let at = 0; at < batch.length; ) {
    const nl = batch.indexOf(10, at);
    const [id, , size] = batch.subarray(at, nl).toString().split(' ');
    out.set(id, batch.subarray(nl + 1, nl + 1 + Number(size)));
    at = nl + 2 + Number(size);
  }
  return out;
}

/** @param {Published[]} published @param {Map<string, Buffer>} content @param {string} dir */
export function writeTree(published, content, dir) {
  for (const p of published) {
    const to = path.join(dir, ...p.path.split('/'));
    if (!to.startsWith(`${dir}${path.sep}`)) throw new Error(`${p.from} names a place outside the exported tree`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, /** @type {Buffer} */ (content.get(p.id)), { mode: p.mode === '100755' ? 0o755 : 0o644 });
  }
}

/**
 * A relative import, outside the tests, that the exported tree cannot resolve from the importer's new place: a file
 * left out, or a place above its root (a nested system's import of its product).
 * @param {Published[]} published @param {(file: string) => string} read @returns {Finding[]}
 */
function brokenImports(published, read) {
  const there = new Set(published.map((p) => p.path));
  const held = (/** @type {string} */ p) => ['', '.js', '.mjs', '.cjs', '/index.js'].some((ext) => there.has(`${p}${ext}`));
  /** @type {Finding[]} */
  const out = [];
  for (const { path: file } of published.filter((p) => CODE.test(p.path) && !TEST.test(p.path))) {
    const text = read(file);
    for (const m of text.matchAll(IMPORT)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[2]));
      if (target.startsWith('../') || !held(target)) out.push({ scan: 'imports', rule: `${m[2]}, which the exported tree does not hold`, file, line: text.slice(0, m.index).split('\n').length });
    }
  }
  return out;
}

/** A binary file the taboo scan skips: published only where the binary list names it. */
export const UNREAD = 'a binary file, which the taboo scan cannot read: left out, or named in the binary list with its reason';
export const STALE = 'an exception that matches no line: take it off the list';

/** Each of the fence's exceptions carries its reason, as an exclude entry does (#2085). @param {Taboo} taboo */
function reasoned(taboo) {
  taboo.exceptions.forEach((e, i) => {
    if (typeof e.why !== 'string' || !e.why.trim()) throw new Error(`the fence's exception ${i + 1}, ${e.pattern} in ${e.file}, has no reason: give it its "why"`);
  });
}

/** Each exception's line that passed no published line, by the exception's place in the list. @param {Taboo} taboo @param {import('../lib/taboo.mjs').Passed[]} passed @returns {Finding[]} */
const staleExceptions = (taboo, passed) =>
  taboo.exceptions.flatMap((e, i) =>
    e.lines.flatMap((line, j) => (passed.some((p) => p.file === e.file && p.pattern === e.pattern && p.line === line) ? [] : [{ scan: /** @type {const} */ ('taboo'), rule: `${e.pattern}, exception ${i + 1} line ${j + 1}: ${STALE}`, file: e.file }])),
  );

/**
 * gitleaks by the exported tree's own settings, gitleaks' defaults where it has none; the taboo patterns over every
 * published file, each exception that passed no line, and each binary one the binary list does not name; and the
 * imports the exported tree cannot resolve. `passed`: the lines the exceptions let through.
 * @param {{ dir: string, tmp: string, published: Published[], content: Map<string, Buffer>, taboo: Taboo, gitleaks: Gitleaks, binary: Exclude[] }} o @returns {{ findings: Finding[], passed: number }}
 */
function scanExport({ dir, tmp, published, content, taboo, gitleaks, binary }) {
  const own = path.join(dir, CONFIG_FILE);
  const config = fs.existsSync(own) ? own : path.join(tmp, 'default.toml');
  if (config !== own) fs.writeFileSync(config, '[extend]\nuseDefault = true\n');
  /** @type {Finding[]} */
  const findings = unreasonedAllowlists(fs.readFileSync(config, 'utf8')).map((/** @type {number} */ line) => ({ scan: 'gitleaks', rule: UNREASONED, file: CONFIG_FILE, line }));
  for (const f of gitleaks({ dir, config, tmp })) findings.push({ scan: 'gitleaks', ...f });
  const id = new Map(published.map((p) => [p.path, p.id]));
  const read = (/** @type {string} */ file) => String(content.get(String(id.get(file))));
  const { hits, passed } = scanned(published.map((p) => ({ file: p.path, rel: p.path })), read, taboo);
  for (const h of hits) findings.push({ scan: 'taboo', rule: h.pattern, file: h.file, line: h.at });
  findings.push(...staleExceptions(taboo, passed));
  for (const p of published) if (isBinary(read(p.path)) && !binary.some((b) => excludes(b, p.path))) findings.push({ scan: 'binary', rule: UNREAD, file: p.path });
  findings.push(...brokenImports(published, read));
  return { findings, passed: new Set(passed.map((p) => `${p.file}:${p.at}`)).size };
}

/**
 * The dry run: the tag's tree planned, written into a temporary folder that is removed after, and scanned.
 * @param {{ repo: string, tag: string, exclude: Exclude[], taboo: Taboo, gitleaks?: Gitleaks, binary?: Exclude[] }} o
 */
export function dryRun({ repo, tag, exclude, taboo, gitleaks = scanFolder, binary = [] }) {
  reasoned(taboo);
  const { commit, entries } = readTag(repo, tag);
  const plan = planExport(entries, exclude);
  const content = blobs(repo, [...new Set(plan.published.map((p) => p.id))]);
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'rt-publish-'));
  try {
    const dir = path.join(tmp, 'tree');
    fs.mkdirSync(dir);
    writeTree(plan.published, content, dir);
    return { tag, commit, ...plan, ...scanExport({ dir, tmp, published: plan.published, content, taboo, gitleaks, binary }) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** @param {ReturnType<typeof dryRun>} r @returns {string[]} */
export function report(r) {
  const from = new Map(r.published.filter((p) => p.from !== p.path).map((p) => [p.path, ` (${p.from})`]));
  const red = r.missing.length + r.findings.length;
  return [
    `== ${r.tag} at ${r.commit.slice(0, 12)}, the ${r.layout} layout`,
    `== published: ${r.published.length} (${r.published.filter((p) => p.overlay).length} from ${OVERLAY})`,
    ...r.published.map((p) => [p.overlay ? 'published (overlay)' : 'published', p.path, ...(p.from === p.path ? [] : [p.from])].join('\t')),
    `== left out: ${r.leftOut.length}`,
    ...r.leftOut.map((l) => `left out\t${l.path}\t${l.why}`),
    `== the fence's exceptions passed ${r.passed} line${r.passed === 1 ? '' : 's'}, each by its file, pattern and exact text`,
    ...r.missing.map((m) => `!! ${m.file} is not in the exported tree, and an install reads it: ${m.why}`),
    ...r.findings.map((f) => `!! ${f.file}${f.line ? `:${f.line}` : ''}${from.get(f.file) ?? ''}: ${f.scan} ${f.rule}`),
    red ? `!! red: ${r.missing.length} install file(s) missing, ${r.findings.length} finding(s); nothing is published until both are 0` : '== green: gitleaks and the taboo patterns find nothing, no binary file goes unread, and every install file is there',
  ];
}

/** The owner's GitHub noreply address, its login the name: never another address in a public commit. @param {string} address @returns {Author} */
function authorOf(address) {
  const login = NOREPLY.exec(address)?.[1];
  if (!login) throw usage(`--author takes the owner's GitHub noreply address, ID+login@users.noreply.github.com as GitHub's email settings show it: ${JSON.stringify(address)}`);
  return { name: login, email: address };
}

/** @param {string} dir */
function isBare(dir) {
  try {
    return git(dir, ['rev-parse', '--is-bare-repository']).toString().trim() === 'true';
  } catch {
    return false;
  }
}

/** The public source by its URL, the default, or a local bare repository, the tests' seam; Refused otherwise. @param {string | undefined} target @returns {Target} */
function targetOf(target) {
  if (target === undefined) return { url: releaseRepo(PUBLIC_SOURCE), name: PUBLIC_SOURCE };
  const named = GITHUB.exec(target)?.[1];
  if (named?.toLowerCase() === PUBLIC_SOURCE.toLowerCase()) return { url: target, name: PUBLIC_SOURCE };
  if (!named && !REMOTE.test(target) && isBare(target)) return { url: path.resolve(target), name: path.resolve(target) };
  throw new Refused(`the target ${JSON.stringify(target.replace(/\/\/[^@/]*@/, '//'))} is neither the public source, ${PUBLIC_SOURCE} (#1969), nor a local bare repository: nothing is published`);
}

/** A bare repository in `tmp` that reads the source's objects in place. @param {string} tmp @param {string} repo */
export function scratchRepo(tmp, repo) {
  const scratch = path.join(tmp, 'scratch.git');
  git(tmp, ['init', '-q', '--bare', scratch]);
  fs.writeFileSync(path.join(scratch, 'objects/info/alternates'), `${path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'objects']).toString().trim())}\n`);
  return scratch;
}

/** The exported tree's id, from the tag's own blobs, as the dry run published them. @param {string} scratch @param {Published[]} published @param {string} index */
function exportedTree(scratch, published, index) {
  const env = { GIT_INDEX_FILE: index };
  git(scratch, ['update-index', '-z', '--add', '--index-info'], `${published.map((p) => `${p.mode} ${p.id}\t${p.path}`).join('\0')}\0`, env);
  return git(scratch, ['write-tree'], undefined, env).toString().trim();
}

/** The target's main and its tag, fetched into `scratch`, each null where the target has none. @param {string} scratch @param {Target} target @param {string} tag @returns {There} */
function readTarget(scratch, target, tag) {
  const listed = new Set(git(scratch, ['ls-remote', target.url, 'refs/heads/main', `refs/tags/${tag}`]).toString().split('\n').map((l) => l.split('\t')[1]));
  const wanted = [['refs/heads/main', MAIN_REF], [`refs/tags/${tag}`, TAG_REF]].filter(([ref]) => listed.has(ref));
  if (wanted.length) git(scratch, ['fetch', '-q', '--no-tags', target.url, ...wanted.map(([ref, to]) => `+${ref}:${to}`)]);
  const peel = (/** @type {string} */ ref, /** @type {string} */ kind) => (wanted.some(([, to]) => to === ref) ? git(scratch, ['rev-parse', `${ref}^{${kind}}`]).toString().trim() : null);
  return { main: peel(MAIN_REF, 'commit'), tag: peel(TAG_REF, 'commit'), tagTree: peel(TAG_REF, 'tree') };
}

/** Each commit of the target's main, newest first, with the release its trailer names, null on a commit the publish did not write. @param {string} scratch */
function mainHistory(scratch) {
  return git(scratch, ['log', '-z', `--format=%H%n%(trailers:key=${TRAILER},valueonly)`, MAIN_REF])
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((record) => {
      const [commit, value = ''] = record.split('\n');
      return { commit, release: isRelease(value.trim()) ? value.trim() : null };
    });
}

/** Refused where main holds a foreign commit, the tag names another tree, or main holds a release not older than this one. @param {string} scratch @param {There} there @param {{ tag: string, tree: string, version: string }} o */
function refuseOver(scratch, there, { tag, tree, version }) {
  const history = there.main ? mainHistory(scratch) : [];
  const foreign = history.filter((c) => !c.release);
  if (foreign.length) throw new Refused(`the target's main holds ${foreign.length} commit(s) with no ${TRAILER} trailer, which the publish did not write, the newest ${foreign[0].commit.slice(0, 12)}: nothing is published over them`);
  if (there.tag && there.tagTree !== tree) throw new Refused(`the target's ${tag} is at ${there.tag.slice(0, 12)}, whose tree is not the export's (${tree.slice(0, 12)}): a published tag is never moved, so nothing is published`);
  const later = there.tag ? undefined : history.find((c) => compareVersions(String(c.release), version) >= 0);
  if (later) throw new Refused(`the target's main already holds the release ${later.release} (${later.commit.slice(0, 12)}), not older than ${version}: one commit per release, in their order, so nothing is published`);
}

/**
 * The commit and its tag, checked as an artifact before they leave, then pushed together: a main that moved since it
 * was read, even back to an older release, refuses both.
 * @param {{ scratch: string, tmp: string, target: Target, there: There, tree: string, tag: string, version: string, author: Author }} o @returns {string}
 */
function commitAndPush({ scratch, tmp, target, there, tree, tag, version, author }) {
  const env = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
  const title = `Rational Trains ${version}`;
  const parent = there.main ? ['-p', there.main] : [];
  const commit = git(scratch, ['commit-tree', '--no-gpg-sign', ...parent, '-m', `${title}\n\n${TRAILER}: ${version}`, tree], undefined, env).toString().trim();
  git(scratch, ['tag', '-a', '--no-sign', '-m', title, tag, commit], undefined, env);
  try {
    buildArtifact({ tag, out: path.join(tmp, 'artifact'), from: scratch });
  } catch (error) {
    const e = /** @type {Error} */ (error);
    e.message = `the commit's artifact does not build (${e.message}), so nothing is pushed`;
    throw e;
  }
  // The lease is the main it read, the commit's parent: the push is a fast-forward of exactly that, or nothing.
  git(scratch, ['push', '--atomic', `--force-with-lease=refs/heads/main:${there.main ?? ''}`, '-q', target.url, `${commit}:refs/heads/main`, `refs/tags/${tag}:refs/tags/${tag}`]);
  return commit;
}

/**
 * Only where the release service's tag names the target's commit, as an install checks.
 * @param {{ target: Target, tag: string, commit: string, gh: Gh, log: (line: string) => void }} o
 */
function artifactFrom({ target, tag, commit, gh, log }) {
  try {
    const seen = gh(['api', `repos/${PUBLIC_SOURCE}/commits/refs/tags/${tag}`, '--jq', '.sha']);
    if (seen.status !== 0) throw new Error(`the release service does not answer for ${PUBLIC_SOURCE}'s ${tag}: ${seen.stderr.trim().split('\n')[0]}`);
    if (seen.stdout.trim() !== commit) throw new Refused(`${PUBLIC_SOURCE}'s ${tag} is at ${seen.stdout.trim().slice(0, 12) || 'nothing'} on the release service, the target's at ${commit.slice(0, 12)}: no artifact is published for another commit than the one an install checks`);
    // The artifact is the public commit's, never this checkout's: a copy that runs the publish makes the same release.
    return publishArtifact({ tag, repo: PUBLIC_SOURCE, from: target.url, gh, copy: false, log });
  } catch (error) {
    const e = /** @type {Error} */ (error);
    e.message = `${tag} is on ${target.name} at ${commit.slice(0, 12)}, and its artifact is not published (${e.message})${e instanceof Refused ? '' : ': the same publish again retries it'}`;
    throw e;
  }
}

/**
 * The commit and its tag where the target lacks them, then the artifact where its release lacks it; "nothing to do"
 * only where both were there.
 * @param {{ repo: string, r: ReturnType<typeof dryRun>, author: Author, target: Target, gh: Gh, log: (line: string) => void }} o
 */
function publishTree({ repo, r, author, target, gh, log }) {
  const version = r.tag.replace(/^(?:rt-)?v/, '');
  const tag = `v${version}`;
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'rt-publish-'));
  try {
    const scratch = scratchRepo(tmp, repo);
    const tree = exportedTree(scratch, r.published, path.join(tmp, 'index'));
    const there = readTarget(scratch, target, tag);
    refuseOver(scratch, there, { tag, tree, version });
    const commit = there.tag ?? commitAndPush({ scratch, tmp, target, there, tree, tag, version, author });
    log(there.tag ? `== ${tag} is on ${target.name} already, at ${commit.slice(0, 12)}, its tree the export's: no commit` : `== ${tag} is published on ${target.name}: commit ${commit.slice(0, 12)} on main (its parent ${there.main?.slice(0, 12) ?? 'none, the first'}), its tree the export's ${r.published.length} files, by ${author.email}`);
    const artifact = artifactFrom({ target, tag, commit, gh, log });
    if (there.tag && !artifact.published) log(`== nothing to do: ${tag} on ${target.name} holds the export of ${r.tag}, and its release its artifact`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** @typedef {(cmd: string, args: string[], o: { encoding: 'utf8', timeout: number, killSignal: 'SIGKILL' }) => { status: number | null, stdout: string, stderr: string, error?: Error }} Child */

/** Far inside the queue's limit on the whole publish (CALL_LIMIT_MS.other), which a recorder that waits would spend: the queue would then stop a release that is out. */
export const RECORDER_LIMIT_MS = 60_000;

/** The public source's releases put in the journal by a child: its failure is one line, never the publish's. @param {Child} child @param {(line: string) => void} log */
function recordPublications(child, log) {
  const recorder = path.join(systemRoot(), 'quality/published.mjs');
  const r = child(process.execPath, [recorder, '--post'], { encoding: 'utf8', timeout: RECORDER_LIMIT_MS, killSignal: 'SIGKILL' });
  for (const line of String(r.stdout ?? '').split('\n').filter(Boolean)) log(line);
  const said = String(r.stderr ?? '').trim().split('\n').at(-1)?.replace(/^!! /, '');
  if (r.status !== 0) log(`!! the publication is not in the journal (${r.error?.message ?? (said || `exit ${r.status}`)}); the publish stands: node ${recorder} --post`);
}

/** @param {string[]} argv */
function parsed(argv) {
  /** @type {{ 'dry-run'?: boolean, tag?: string, repo?: string, exclude?: string, author?: string, target?: string }} */
  const a = parseArgs({ args: argv, options: { 'dry-run': { type: 'boolean' }, tag: { type: 'string' }, repo: { type: 'string' }, exclude: { type: 'string' }, author: { type: 'string' }, target: { type: 'string' } } }).values;
  if (!a.tag) throw usage('name the release tag');
  if (!a['dry-run'] && !a.author) throw usage("the publish names its author, the owner's GitHub noreply address; the dry run is --dry-run");
  return { ...a, tag: a.tag, author: a['dry-run'] ? undefined : authorOf(String(a.author)) };
}

/**
 * @param {string[]} argv
 * @param {{ log?: (line: string) => void, error?: (line: string) => void, gitleaks?: Gitleaks, gh?: Gh, taboo?: Taboo, child?: Child }} [io] `taboo`: a fence in place of the factory's
 * @returns {number}
 */
export function main(argv, { log = console.log, error = console.error, gitleaks, gh = ghOnce, taboo, child = spawnSync } = {}) {
  let a;
  try {
    a = parsed(argv);
  } catch (e) {
    error(`publish: ${/** @type {Error} */ (e).message}\n${USAGE}`);
    return 2;
  }
  try {
    const target = a.author && targetOf(a.target);
    const excludeFile = a.exclude ?? path.join(systemRoot(), EXCLUDE_FILE);
    const list = fs.readFileSync(excludeFile, 'utf8');
    const [exclude, binary] = [parseExclude, parseBinary].map((parse) => parse(list, a.exclude ?? EXCLUDE_FILE));
    const fence = taboo ?? parseTaboo(fs.readFileSync(path.join(systemRoot(), PATTERNS_FILE), 'utf8'), PATTERNS_FILE);
    const repo = path.resolve(a.repo ?? productRoot());
    const r = dryRun({ repo, tag: a.tag, exclude, taboo: fence, gitleaks, binary });
    for (const line of report(r)) log(line);
    if (r.missing.length || r.findings.length) return 1;
    if (a.author && target) {
      publishTree({ repo, r, author: a.author, target, gh, log });
      if (target.name === PUBLIC_SOURCE) recordPublications(child, log);
    }
    return 0;
  } catch (e) {
    error(`!! publish: ${/** @type {Error} */ (e).message}`);
    return /** @type {{ usage?: boolean }} */ (e).usage || e instanceof Refused ? 2 : 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
