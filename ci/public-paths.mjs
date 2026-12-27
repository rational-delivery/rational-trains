#!/usr/bin/env node
// @ts-check
// node ci/public-paths.mjs [--write | --check | --previous --out <file>]: every path outside the system calls, for a person;
// --write adds what discovery finds to ci/public-paths.json and drops nothing; --check prints each problem and exits 1;
// --previous writes the previous release's manifest for the cloud run, which has no .git (docs/designs/public-paths.md).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { compareReleases, isRelease } from '../lib/release.mjs';
import { rtVersion } from '../lib/version.mjs';
import { WATCHDOG_FILES, WATCHDOG_NODE, WATCHDOG_READER } from '../train/machine.mjs';
import { callerKind, CI_FOLDERS } from './pin-callers.mjs';

/** @typedef {'bin' | 'ci' | 'command' | 'product' | 'spawn' | 'unit' | 'watchdog' | 'image'} Kind */
/** @typedef {{ path: string, kind: Kind, caller: string }} Typed */
/** @typedef {Map<string, { kinds: Set<Kind>, callers: Set<string> }>} Manifest */
/** @typedef {{ kinds: Kind[], to: string, since: string, until: string }} Rename */
/** @typedef {{ paths: Record<string, Kind[]>, renamed: Record<string, Rename> }} Recorded */
/** @typedef {Recorded & { version: string }} Previous */

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE = 'ci/public-paths.json';
export const PREVIOUS = 'ci/public-paths-previous.json';
const POLICY_FROM = '0.8.0';
const TEXT_SOURCES = Object.freeze(['README.md', 'skills', '.claude/skills', '.github/ISSUE_TEMPLATE', 'instructions', 'docs', 'settings.defaults.conf', 'cloud-reviewer/entrypoint.sh']);
const BUILD_DIRS = ['ci', 'cloud-reviewer', 'quality'];
const BUILD_FILE = /-build\.(?:yaml|json)$/;
const SYSTEM_DIRS = 'bin|train|ci|cloud-reviewer|quality|lib|market|report|move';
const COMMAND = new RegExp(String.raw`(?:(?<![\w.-])rational-trains\/|<[^>\n]*>\/|(?<![\w./-])(?:\.\/|\$\{?\w+\}?\/)?)((?:${SYSTEM_DIRS})\/[\w.-]+(?:\/[\w.-]+)*)`, 'g');
const NODE_BEFORE = /\bnode(?:\s+--?[\w-]+(?:=\S+)?)*\s+(?:<[^>\n]*>\/|\S*\/)?$/;
const KINDS = new Set(['bin', 'ci', 'command', 'product', 'spawn', 'unit', 'watchdog', 'image']);
const RUN_KINDS = new Set(['bin', 'command', 'spawn', 'unit', 'watchdog']);
const LINKS = new Set(['ImportDeclaration', 'ExportAllDeclaration', 'ExportNamedDeclaration', 'ExportDefaultDeclaration', 'FunctionDeclaration', 'ClassDeclaration', 'VariableDeclaration']);

/** @type {ReadonlyArray<Typed>} */
const TYPED = Object.freeze([
  { path: 'ci/flag-context.mjs', kind: 'product', caller: "the product's flag tests, which its own type check compiles" },
  { path: 'lib/system-root.mjs', kind: 'product', caller: 'ci/flag-context.mjs, compiled with it by the product' },
  { path: 'lib/pin.mjs', kind: 'product', caller: 'lib/system-root.mjs, compiled with it by the product' },
  { path: 'lib/pin-line.mjs', kind: 'ci', caller: "a product's CI, whose lay step is its laySnippet() word for word (ci/pin-callers.mjs looks for it)" },
  { path: 'lib/files.mjs', kind: 'spawn', caller: 'train/watchdog.mjs (deploymentOf spawns it by path)' },
  { path: 'lib/settings.mjs', kind: 'spawn', caller: 'train/watchdog.mjs (notifyCommand) and train/notify.sh spawn it by path' },
  { path: 'lib/config.mjs', kind: 'spawn', caller: 'ci/flag-context.mjs (CONFIG_CLI spawns it by path)' },
  { path: 'lib/product.mjs', kind: 'spawn', caller: 'ci/flag-context.mjs (PRODUCT_CLI spawns it by path)' },
  { path: 'bin/install.sh', kind: 'spawn', caller: "the installed launcher, ~/.local/bin/rt, which starts an installed release's by path (bin/rt)" },
  { path: 'bin/rt', kind: 'command', caller: 'a person and every host, as ~/.local/bin/rt, which bin/install.sh lays' },
  { path: 'bin/rt-node', kind: 'spawn', caller: "the plugin's .mcp.json, which a host starts by itself, and the session hook's installed lines, from the hook's own copy (lib/session-hook-install.mjs COPIED)" },
  { path: WATCHDOG_NODE.from, kind: 'watchdog', caller: "the watchdog's installed copy, as rt-node.sh (train/machine.mjs WATCHDOG_NODE)" },
  { path: 'train/rt.mjs', kind: 'spawn', caller: "the installed launcher, ~/.local/bin/rt, whatever release it came from (bin/rt)" },
  { path: 'train/dispatch.sh', kind: 'unit', caller: "the dispatcher's installed crontab line and LaunchAgent (train/dispatch-cron.mjs)" },
  { path: 'cloud-reviewer/entrypoint.sh', kind: 'unit', caller: "the reviewer image's ENTRYPOINT (cloud-reviewer/Dockerfile)" },
  { path: 'cloud-reviewer/review.mjs', kind: 'image', caller: 'cloud-reviewer/entrypoint.sh, in the reviewer image' },
  { path: 'cloud-reviewer/lib/comment.mjs', kind: 'image', caller: 'cloud-reviewer/entrypoint.sh imports it, in the reviewer image' },
  ...[...WATCHDOG_FILES, WATCHDOG_READER].map((f) => /** @type {Typed} */ ({ path: `train/${f.name}`, kind: 'watchdog', caller: "the watchdog's installed copy (train/machine.mjs WATCHDOG_FILES and WATCHDOG_READER, the units' ExecStart)" })),
]);

/** @param {string} root @param {string} rel @returns {string[]} */
function filesUnder(root, rel) {
  const abs = path.join(root, rel);
  const st = fs.statSync(abs, { throwIfNoEntry: false });
  if (!st) return [];
  if (!st.isDirectory()) return [rel];
  return fs.readdirSync(abs).flatMap((name) => (name === 'node_modules' ? [] : filesUnder(root, path.posix.join(rel, name))));
}

/** @param {Manifest} m @param {string} rel @param {Kind} kind @param {string} caller */
function add(m, rel, kind, caller) {
  const entry = m.get(rel) ?? { kinds: new Set(), callers: new Set() };
  entry.kinds.add(kind);
  entry.callers.add(caller);
  m.set(rel, entry);
}

/** @param {string} root @param {string} text @returns {Set<string>} */
function commandsIn(root, text) {
  const out = new Set();
  for (const m of text.matchAll(COMMAND)) {
    const rel = m[1].replace(/\.+$/, '');
    if (/(?:^|\/)(?:test|fixtures)\//.test(rel)) continue;
    const ext = path.extname(rel);
    const st = fs.statSync(path.join(root, rel), { throwIfNoEntry: false });
    const ran = ext === '.sh' || (ext === '.mjs' && NODE_BEFORE.test(text.slice(Math.max(0, m.index - 80), m.index))) || (!ext && !!st?.isFile() && (st.mode & 0o111) !== 0);
    if (ran) out.add(rel);
  }
  return out;
}

/** @param {string} root @param {ReadonlyArray<Typed>} [typed] @returns {Manifest} */
export function manifest(root = ROOT, typed = TYPED) {
  /** @type {Manifest} */
  const m = new Map();
  for (const dir of ['', ...fs.readdirSync(root)]) {
    const pkg = path.posix.join(dir, 'package.json');
    if (!fs.existsSync(path.join(root, pkg))) continue;
    const { name: own, bin = {} } = JSON.parse(fs.readFileSync(path.join(root, pkg), 'utf8'));
    for (const [name, to] of Object.entries(typeof bin === 'string' ? { [own]: bin } : bin)) add(m, path.posix.join(dir, String(to)), 'bin', `${pkg} bin ${name}`);
  }
  const top = fs.readdirSync(root, { withFileTypes: true }).flatMap((e) => (e.isFile() ? [e.name] : []));
  const callers = [...top, ...[...CI_FOLDERS, ...BUILD_DIRS].flatMap((d) => filesUnder(root, d))].filter((f) => (callerKind(f) || BUILD_FILE.test(f)) && !/\/test\//.test(f));
  for (const file of new Set([...TEXT_SOURCES.flatMap((s) => filesUnder(root, s)), ...callers])) {
    const read = fs.readFileSync(path.join(root, file), 'utf8');
    const text = path.basename(file) === 'package.json' ? Object.values(JSON.parse(read).scripts ?? {}).join('\n') : read;
    const image = file === 'cloud-reviewer/entrypoint.sh' ? text.replaceAll('/opt/reviewer/', 'cloud-reviewer/').replaceAll('/opt/rational-trains/', '') : text;
    for (const rel of commandsIn(root, image)) add(m, rel, 'command', file);
  }
  for (const t of typed) add(m, t.path, t.kind, t.caller);
  return new Map([...m].sort(([a], [b]) => a.localeCompare(b)));
}

/** A list without kinds reads as kind-less paths, which --check fails until --write records them (rt#383). @param {string} text @returns {Recorded} */
function parseRecorded(text) {
  const { paths = {}, renamed = {} } = JSON.parse(text);
  return { paths: Array.isArray(paths) ? Object.fromEntries(paths.map((p) => [p, []])) : paths, renamed };
}

/** @param {string} root @returns {Recorded} */
export function readRecorded(root = ROOT) {
  const file = path.join(root, BASELINE);
  return fs.existsSync(file) ? parseRecorded(fs.readFileSync(file, 'utf8')) : { paths: {}, renamed: {} };
}

/** @param {string} root */
export const readBaseline = (root = ROOT) => readRecorded(root).paths;

/** Adds, never drops, a path or a kind, and never re-adds a renamed one: a path leaves only by hand. @param {string} root @param {Manifest} m */
export function writeBaseline(root, m) {
  const { paths: before, renamed } = readRecorded(root);
  const kept = new Map(Object.entries(before).map(([rel, kinds]) => [rel, new Set(kinds)]));
  for (const [rel, { kinds }] of m) if (!Object.hasOwn(renamed, rel)) kept.set(rel, new Set([...(kept.get(rel) ?? []), ...kinds]));
  const paths = Object.fromEntries([...kept].sort(([a], [b]) => a.localeCompare(b)).map(([rel, kinds]) => [rel, [...kinds].sort()]));
  const lines = Object.entries(paths).map(([rel, kinds]) => `    ${JSON.stringify(rel)}: ${JSON.stringify(kinds)}`);
  const tail = Object.keys(renamed).length ? `,\n  "renamed": ${JSON.stringify(renamed, null, 2).replaceAll('\n', '\n  ')}` : '';
  fs.writeFileSync(path.join(root, BASELINE), `{\n  "paths": {\n${lines.join(',\n')}\n  }${tail}\n}\n`);
  return paths;
}

export const compareVersions = compareReleases;

/** The earliest release that may delete a shim renamed in `since`: the next minor (#1168). @param {string} since */
export const removableFrom = (since) => {
  const [major, minor] = since.split('.').map(Number);
  return `${major}.${minor + 1}.0`;
};

/** The trusted input: main's manifest where this branch left it, which no car's commit can change. @param {string} root @returns {Previous} */
function previousRelease(root = ROOT, git = (/** @type {string[]} */ args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })) {
  const base = git(['merge-base', 'HEAD', 'origin/main']).trim();
  const version = git(['show', `${base}:./VERSION`]).trim();
  if (!isRelease(version)) throw new Error(`VERSION at ${base.slice(0, 8)} reads ${JSON.stringify(version)}`);
  return { version, ...parseRecorded(git(['show', `${base}:./${BASELINE}`])) };
}

/** The packed file where cloud-test.sh wrote one, else git. @param {string} root @returns {Previous} */
function readPrevious(root = ROOT) {
  const file = path.join(root, PREVIOUS);
  if (!fs.existsSync(file)) return previousRelease(root);
  const read = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (read.error) throw new Error(read.error);
  if (!isRelease(read.version) || typeof read.paths !== 'object' || typeof read.renamed !== 'object') throw new Error(`${PREVIOUS} holds no version, paths and renamed`);
  return read;
}

/** @param {string} file @returns {any} */
function parse(file) {
  const espree = createRequire(import.meta.url)('espree');
  return espree.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
}

/** Static imports only: a dynamic import is a guarded absence. @param {any} program @returns {string[]} */
const importsOf = (program) => program.body.filter((/** @type {any} */ s) => s.source).map((/** @type {any} */ s) => String(s.source.value));

/** Every import(), a computed one as its source text. @param {any} node @param {string} text @returns {string[]} */
const dynamicImportsOf = (node, text) =>
  !node || typeof node !== 'object'
    ? []
    : node.type === 'ImportExpression'
      ? [node.source.type === 'Literal' ? String(node.source.value) : text.slice(node.source.start, node.source.end)]
      : Object.values(node).flatMap((v) => dynamicImportsOf(v, text));

/** @param {string} root @param {string} start @param {string} by @returns {string[]} */
function closureProblems(root, start, by) {
  const out = [];
  const seen = new Set();
  const walk = (/** @type {string} */ rel, /** @type {string} */ from) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const file = path.join(root, rel);
    if (!rel.endsWith('.mjs')) return out.push(`${rel} is not .mjs, and the product's type check of ${start} reads it (via ${from})`);
    if (!fs.existsSync(file)) return out.push(`${rel} does not exist; ${from} imports it`);
    if (/^\s*\/\/\s*@ts-check\b/m.test(fs.readFileSync(file, 'utf8'))) out.push(`${rel} carries // @ts-check, and the product's type check of ${start} reads it (via ${from})`);
    for (const spec of importsOf(parse(file))) {
      if (spec.startsWith('node:')) continue;
      if (!spec.startsWith('.')) out.push(`${rel} imports ${spec}, which the product's type check of ${start} cannot resolve`);
      else walk(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)), rel);
    }
  };
  walk(start, by);
  return out;
}

/** @param {Kind[]} had @param {Kind[] | undefined} has */
const lostKinds = (had, has) => had.filter((k) => !has?.includes(k));

/** @param {string} root */
const changelogText = (root) =>
  [...filesUnder(root, 'changelog.d'), 'CHANGELOG.md']
    .filter((f) => f.endsWith('.md') && fs.existsSync(path.join(root, f)))
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8'))
    .join('\n');

/** @typedef {{ root: string, version: string, previous: Previous, recorded: Recorded }} Policy */

/** @param {Policy} p */
function removedProblems({ previous, recorded }) {
  return Object.entries(previous.paths).flatMap(([rel, kinds]) => {
    const now = Object.hasOwn(recorded.paths, rel) ? recorded.paths[rel] : recorded.renamed[rel]?.kinds;
    if (!now) return [`${rel} left ${BASELINE} after ${previous.version}: from ${POLICY_FROM} a public path stays, or renames read-both (an entry under "renamed" and a shim), a **Change:** breaking fragment notwithstanding`];
    const lost = lostKinds(kinds, now);
    return lost.length ? [`${rel} lost the kinds ${lost.join(', ')} it had in ${previous.version}'s ${BASELINE}: a recorded kind stays`] : [];
  });
}

/** @param {Policy} p */
function carriedProblems({ version, previous, recorded }) {
  return Object.entries(previous.renamed).flatMap(([rel, was]) => {
    const restored = Object.hasOwn(recorded.paths, rel) && !lostKinds(was.kinds, recorded.paths[rel]).length;
    if (restored || compareVersions(version, was.until) >= 0) return [];
    const now = recorded.renamed[rel];
    if (!now) return [`${rel}, renamed to ${was.to} in ${was.since}, keeps its shim and its "renamed" entry in ${BASELINE} until ${was.until}`];
    const weaker = now.to !== was.to || now.since !== was.since || compareVersions(now.until, was.until) < 0 || lostKinds(was.kinds, now.kinds).length > 0;
    return weaker ? [`${rel}'s "renamed" entry is weaker than ${previous.version}'s ${JSON.stringify(was)}: its target, release, removal version and kinds stay`] : [];
  });
}

/** @param {Policy} p @param {string} rel @param {Rename} r */
function newRenameProblems({ root, version, previous }, rel, r) {
  const shipping = compareVersions(version, previous.version) > 0 ? version : null;
  const out = [];
  if (shipping ? r.since !== shipping : compareVersions(r.since, previous.version) <= 0) out.push(`${rel} is renamed in ${r.since}, and the rename ships in ${shipping ?? `the release after ${previous.version}`}`);
  if (compareVersions(r.until, removableFrom(r.since)) < 0) out.push(`${rel} keeps its shim until ${r.until}, before ${removableFrom(r.since)}: a renamed path stays a shim for at least one minor release`);
  if (!changelogText(root).includes(r.to)) out.push(`${rel} is renamed to ${r.to}, and no changelog fragment names ${r.to}`);
  return out;
}

/** @param {Policy} p */
function renamedProblems(p) {
  return Object.entries(p.recorded.renamed).flatMap(([rel, r]) => {
    if (!Array.isArray(r.kinds) || !r.to || ![r.since, r.until].every((v) => isRelease(v))) return [`${rel}'s "renamed" entry in ${BASELINE} needs kinds, to, since and until (x.y.z or x.y.z.w)`];
    const target = Object.hasOwn(p.recorded.paths, r.to) ? [] : [`${rel} renames to ${r.to}, which is not in ${BASELINE}'s paths`];
    return [...target, ...(Object.hasOwn(p.previous.renamed, rel) ? [] : newRenameProblems(p, rel, r))];
  });
}

/** From 0.8.0 the previous release's manifest holds every path it promised (#842 N5). @param {string} root @param {{ version: string | null, recorded: Recorded, previous: () => Previous }} o @returns {string[]} */
function policyProblems(root, { version, recorded, previous }) {
  if (!version) return [`VERSION is missing or not x.y.z or x.y.z.w: which side of ${POLICY_FROM} this tree is on cannot be read`];
  if (compareVersions(version, POLICY_FROM) < 0) return [];
  let before;
  try {
    before = previous();
  } catch (error) {
    return [`the previous release's ${BASELINE} cannot be read (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]}): from ${POLICY_FROM} it is what a removed path is checked against; cloud-test.sh packs it as ${PREVIOUS}, a checkout reads it from git`];
  }
  const p = { root, version, previous: before, recorded };
  return [...removedProblems(p), ...carriedProblems(p), ...renamedProblems(p)];
}

/** @param {string} rel @param {Record<string, Rename>} renamed */
const missing = (rel, renamed) =>
  Object.hasOwn(renamed, rel)
    ? `${rel} is renamed to ${renamed[rel].to} in ${BASELINE} and does not exist: it stays a shim that calls ${renamed[rel].to}'s main(argv) until ${renamed[rel].until}`
    : `${rel} is in ${BASELINE} and does not exist: a product's script or an installed unit may still name it; restore it, or take it out by hand: before ${POLICY_FROM} with a **Change:** breaking fragment, from it as a rename read-both (docs/designs/public-paths.md)`;

/**
 * @param {string} [root]
 * @param {{ typed?: ReadonlyArray<Typed>, baseline?: Record<string, Kind[]>, renamed?: Record<string, Rename>, version?: string | null, previous?: () => Previous }} [o]
 * @returns {string[]}
 */
export function problems(root = ROOT, { typed = TYPED, baseline = readBaseline(root), renamed = readRecorded(root).renamed, version = rtVersion(path.join(root, 'VERSION')), previous = () => readPrevious(root) } = {}) {
  const m = manifest(root, typed);
  const out = policyProblems(root, { version, recorded: { paths: baseline, renamed }, previous });
  const held = { ...baseline, ...Object.fromEntries(Object.entries(renamed).map(([rel, r]) => [rel, r.kinds ?? []])) };
  for (const [rel, kinds] of Object.entries(held)) {
    if (!kinds.length) out.push(`${rel} is in ${BASELINE} with no kind: run node ci/public-paths.mjs --write`);
    for (const k of kinds.filter((k) => !KINDS.has(k))) out.push(`${rel} is in ${BASELINE} with the kind ${JSON.stringify(k)}, which is none of ${[...KINDS].join(', ')}`);
    if (!fs.existsSync(path.join(root, rel))) {
      out.push(missing(rel, renamed));
      continue;
    }
    const lost = kinds.filter((k) => KINDS.has(k) && !m.get(rel)?.kinds.has(k));
    for (const k of lost) add(m, rel, k, `${BASELINE}'s recorded caller (${lost.join(', ')})`);
  }
  const listed = new Set(Object.keys(held));
  for (const [rel, entry] of m) out.push(...entryProblems(root, rel, entry, listed));
  return out;
}

/** @param {string} root @param {string} rel @param {{ kinds: Set<Kind>, callers: Set<string> }} entry @param {Set<string>} listed @returns {string[]} */
function entryProblems(root, rel, { kinds, callers }, listed) {
  const by = [...callers].join(', ');
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) return [`${rel} does not exist; ${by} names it`];
  const out = [];
  if (!listed.has(rel)) out.push(`${rel} is not in ${BASELINE} (named by ${by}): run node ci/public-paths.mjs --write`);
  if (kinds.has('product')) out.push(...closureProblems(root, rel, by));
  if (!rel.endsWith('.mjs')) return out;
  const program = parse(file);
  if ([...kinds].some((k) => RUN_KINDS.has(k)) && program.body.every((/** @type {any} */ s) => LINKS.has(s.type))) {
    out.push(`${rel} runs nothing when ${by} runs it: its top level only imports, exports and declares; a shim calls the implementation's exported main(argv)`);
  }
  if (kinds.has('watchdog')) {
    const all = [...importsOf(program), ...dynamicImportsOf(program, fs.readFileSync(file, 'utf8'))];
    for (const spec of all.filter((s) => !s.startsWith('node:') && s !== `./${WATCHDOG_READER.name}`)) out.push(`${rel} imports ${spec}, and ${by} holds the watchdog's own files alone`);
  }
  return out;
}

/** A failure is written too, so the check reads it, never a stale file. @param {string} root @param {string} out */
function writePrevious(root, out) {
  try {
    fs.writeFileSync(out, `${JSON.stringify(previousRelease(root), null, 2)}\n`);
    return 0;
  } catch (error) {
    const why = String(/** @type {any} */ (error)?.message ?? error).split('\n')[0];
    fs.writeFileSync(out, `${JSON.stringify({ error: why })}\n`);
    console.error(`public-paths: the previous release's manifest could not be read: ${why}`);
    return 1;
  }
}

/** @param {string[]} argv @param {string} [root] */
export function main(argv, root = ROOT) {
  if (argv[0] === '--previous' && argv[1] === '--out' && argv[2] && argv.length === 3) return writePrevious(root, argv[2]);
  if (argv.length > 1 || (argv[0] && !['--write', '--check'].includes(argv[0]))) {
    console.error('usage: node ci/public-paths.mjs [--write | --check | --previous --out <file>]');
    return 2;
  }
  const m = manifest(root);
  if (argv[0] === '--write') return (console.log(`${BASELINE}: ${Object.keys(writeBaseline(root, m)).length} paths`), 0);
  if (argv[0] === '--check') {
    const found = problems(root);
    for (const p of found) console.error(p);
    return found.length ? 1 : 0;
  }
  for (const [rel, { kinds, callers }] of m) console.log(`${rel}  [${[...kinds].join(', ')}]  ${[...callers].slice(0, 3).join('; ')}${callers.size > 3 ? ` (+${callers.size - 3})` : ''}`);
  console.log(`${m.size} paths outside the system's own calls; ${BASELINE} holds ${Object.keys(readBaseline(root)).length}`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
