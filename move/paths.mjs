// @ts-check
// What moves to the system's own repository: the system's side of lib/boundary.mjs, never typed, plus past names.
import path from 'node:path';

import { HOSTED, layoutOf, SYSTEM_DOCS, TOP } from '../lib/boundary.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../lib/system-root.mjs';

/** @typedef {{ path: string, why: string, from: 'TOP' | 'HOSTED' | 'SYSTEM_DOCS' | 'ROOT' }} MovePath */

const ANALYSER = "a static analyser's settings for the system's own code (rt#888)";

/** The root layout's own inventory, never the nested boundary's (#1970, the grill of 2026-12-03): a top-level entry it does not name is left out. */
const ROOT_PATHS = Object.freeze({
  '.claude-plugin/': "the plugin's manifest and the marketplace that serves the tree as the plugin",
  '.claude/': "the skills' tracked copies (#1423) and the repository's Claude Code settings",
  '.mcp.json': "the plugin's MCP server, the trains' status tools",
  'hooks/': "the plugin's hooks",
  'skills/': "the skills' sources (#1423)",
  'plugin/': "the pointers the plugin lists in place of the skills' texts (#2866)",
  'orca/': "the Orca plugin: the hub's answer in Orca's status bar (#2872)",
  'instructions/': "the rules each role reads on demand (#1443)",
  'prompts/': "the words the system's roles are given (#1444)",
  'bin/': "the runtime: the release's install script and the launcher it lays (#2667)",
  'train/': 'the runtime: the trains, the setup and the release',
  'lib/': 'the runtime: the settings and the shared modules',
  'ci/': 'the runtime: the test runs and the static analysis',
  'cloud-reviewer/': 'the runtime: the reviewers and the car report',
  'quality/': 'the runtime: the journal and its figures',
  'market/': 'the runtime: the market panel',
  'report/': "the runtime: the weekly report's charts",
  'move/': 'the runtime: the move and this export',
  'types/': "the runtime's type declarations",
  'package.json': "npm's manifest",
  'package-lock.json': "the lockfile of the system's own devDependencies",
  'settings.defaults.conf': "every setting's default",
  'rational-trains.env.example': "the template of a deployment's names file (#944)",
  'rational-trains.product.conf': "the system's own repository's product file (rt#2208)",
  VERSION: "the release's version",
  'CHANGELOG.md': "every release's notes",
  'changelog.d/': "the cars' notes until their train releases (#1747)",
  LICENSE: 'the licence (#1782)',
  'EVALUATION.md': "the private releases' evaluation terms",
  'README.md': "the repository's front page",
  'AGENTS.md': "the rules every coding agent here reads",
  'docs/': "the system's pages and its glossary",
  '.github/': 'the issue templates and the security policy',
  '.gitattributes': "what git's archive leaves out of the plugin (#2154)",
  '.gitignore': "the repository's ignore list",
  '.gitleaks.toml': "the secret scan's settings (#1612)",
  '.semgrep.yml': ANALYSER,
  '.semgrepignore': ANALYSER,
  '.jscpd.json': ANALYSER,
  '.dependency-cruiser.cjs': ANALYSER,
  'eslint.config.mjs': ANALYSER,
  'eslint.factory.config.mjs': ANALYSER,
  'knip.config.mjs': ANALYSER,
  'osv-scanner.toml': ANALYSER,
  'tsconfig.json': ANALYSER,
  'tsconfig.strict.json': ANALYSER,
  'public/': 'the overlay: each file replaces the path it names, never published under its own name (#1987)',
});

/** An exported tree without one of these is refused (#1970). */
export const INSTALL_FILES = Object.freeze({
  'package.json': "npm's manifest",
  VERSION: 'the version the plugin and every copy check',
  LICENSE: 'the licence the public repository is published under (#1782)',
  '.claude-plugin/plugin.json': "the plugin's manifest",
  '.claude-plugin/marketplace.json': 'the marketplace a person adds to install the plugin',
  'settings.defaults.conf': "every setting's default, which the settings loader reads",
  'lib/settings.mjs': 'the settings loader',
  'skills/rt-setup/SKILL.md': 'the install skill',
  'plugin/skills/rt-setup/SKILL.md': 'the pointer to it, which the plugin lists (#2866)',
  'train/setup/bootstrap.mjs': "the bootstrap that lays a product's first copy",
  'train/setup/wizard.mjs': 'the wizard the install skill runs',
});

/**
 * The system's paths for the tree's own layout, in its coordinates: the nested one's `rootLayout` maps to the root.
 * @param {string[]} files @returns {{ layout: 'root' | 'nested', paths: MovePath[] }}
 */
export function exportPaths(files) {
  const layout = layoutOf(files);
  if (layout === 'copy') throw new Error(`the tree holds ${COPY_FILE}: a product's copy of the system, never a release of it`);
  if (layout === 'nested') return { layout, paths: boundaryPaths() };
  return { layout, paths: Object.entries(ROOT_PATHS).map(([p, why]) => ({ path: p, why, from: /** @type {const} */ ('ROOT') })) };
}

/**
 * The system's side of the boundary's lists, each path with its reason and list. A folder ends with a slash.
 * @param {{ top?: Record<string, { side: string, why: string }>, hosted?: Record<string, { side: string, why: string }>, systemDocs?: readonly string[] }} [lists]
 * @returns {MovePath[]}
 */
export function boundaryPaths({ top = TOP, hosted = HOSTED, systemDocs = SYSTEM_DOCS } = {}) {
  /** @type {MovePath[]} */
  const out = [];
  for (const [entry, e] of Object.entries(top)) if (e.side === 'system') out.push({ path: entry, why: e.why, from: 'TOP' });
  for (const [file, e] of Object.entries(hosted)) if (e.side === 'system') out.push({ path: file, why: e.why, from: 'HOSTED' });
  for (const page of systemDocs) out.push({ path: page, why: 'a system design page (SYSTEM_DOCS): it moves with rational-trains/, whose README links it', from: 'SYSTEM_DOCS' });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** The plan's phrases and the list that carries each; one no list carries says why, so nobody types its path in. */
export const NAMED_BY_1428 = Object.freeze([
  { phrase: 'rational-trains/', carriedBy: 'TOP' },
  { phrase: "the system's design pages in docs/designs/ (lanes, dispatcher, quality metrics, cloud reviewer, conductor rules, the boundary)", carriedBy: 'SYSTEM_DOCS' },
  { phrase: 'the train templates in .github/ISSUE_TEMPLATE/', carriedBy: 'HOSTED' },
  { phrase: 'the skills and instructions (#1423)', carriedBy: 'TOP', note: 'rational-trains/skills/ and rational-trains/instructions/, with the skills\' tracked copies in .claude/skills/ (HOSTED)' },
  {
    phrase: "release process' system half",
    carriedBy: null,
    note: "not a file: the product's Release Process page (release-process.md) holds both sides' rules, and its system half became rational-trains/instructions/release.md (#1443), which moves with the folder. The page stays with the product.",
  },
]);

export const keptBy = (file, paths) => paths.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));

/** `a/b/c.md` -> `a/`, `a/b/`. */
export function foldersOf(files) {
  const out = new Set();
  for (const file of files) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i += 1) out.add(`${parts.slice(0, i).join('/')}/`);
  }
  return out;
}

/**
 * The kept files' past names from `git log --name-status -M --format=commit %H <ref>` (newest first), one chain per file.
 * @param {string} logText
 * @param {Iterable<string>} kept the files kept at the ref
 * @returns {{ old: string, now: string, commit: string }[]}
 */
export function pastNames(logText, kept) {
  /** @type {Map<string, string>} name -> kept file */
  const current = new Map([...kept].map((f) => [f, f]));
  const out = [];
  let commit = '';
  for (const line of String(logText).split('\n')) {
    const head = /^commit ([0-9a-f]{7,64})$/.exec(line);
    if (head) {
      commit = head[1];
      continue;
    }
    const rename = /^R\d*\t([^\t]+)\t([^\t]+)$/.exec(line);
    if (!rename) continue;
    const [, oldName, newName] = rename;
    const now = current.get(newName);
    if (!now || current.has(oldName)) continue;
    current.set(oldName, now);
    out.push({ old: oldName, now, commit });
  }
  return out;
}

/** filter-repo's paths file, all `literal:`: a name starting `#` or `glob:` stays a path. @param {string[]} paths @param {string[]} past */
export const pathsFile = (paths, past) => `${[...new Set([...paths, ...past])].map((p) => `literal:${p}`).join('\n')}\n`;

/**
 * Past names another file has today: that file's later commits would travel too.
 * @param {{ old: string, now: string }[]} past
 * @param {Set<string>} tree the files at the ref
 * @param {string[]} paths the boundary's paths
 */
export const pastNamesInUse = (past, tree, paths) => past.filter((p) => tree.has(p.old) && !keptBy(p.old, paths));

export const posix = (p) => p.split(path.sep).join('/');

/**
 * Each kept file's place in the new repository (#1428, 2026-10-31): the system's folder becomes its root, the hosted
 * files and the system's pages keep their paths. Throws on two files given one place.
 * @param {string[]} kept
 * @returns {{ from: string, to: string }[]}
 */
export function rootLayout(kept) {
  const folder = `${SYSTEM_FOLDER}/`;
  const out = kept.map((from) => ({ from, to: from.startsWith(folder) ? from.slice(folder.length) : from }));
  const seen = new Map();
  for (const { from, to } of out) {
    if (seen.has(to)) throw new Error(`${seen.get(to)} and ${from} both become ${to} at the new repository's root`);
    seen.set(to, from);
  }
  return out;
}
