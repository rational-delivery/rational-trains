// knip over the factory's own code (#881): every way the factory is started is read from where it is named, never
// listed by hand (docs/designs/static-analysis/knip.md#the-factorys-own-entries-881).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OLD_SCOPE } from './ci/static/knip.mjs';
import { staticScope } from './lib/product.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const { folders, extensions } = staticScope(OLD_SCOPE);
const EXT = `{${extensions.map((e) => e.slice(1)).join(',')}}`;
const TREES = '**/test/fixtures/*/**';
const inScope = (glob) => folders.map((folder) => `${folder}/${glob}`);
const isFile = (rel) => extensions.includes(path.extname(rel)) && Boolean(fs.statSync(path.join(ROOT, rel), { throwIfNoEntry: false })?.isFile());
const isTest = (rel) => /\.test\.[^/]+$/.test(rel);
const underTest = (rel) => /(?:^|\/)test\//.test(rel);

/** @param {string} rel @returns {string[]} */
function walk(rel) {
  return fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }).flatMap((e) => {
    const child = path.posix.join(rel, e.name);
    if (e.isDirectory()) return ['node_modules', 'fixtures'].includes(e.name) ? [] : walk(child);
    return e.isFile() ? [child] : [];
  });
}

/** Code's starters that are not code: a shell script, an executable with no extension, a Dockerfile, the hooks' manifest, Orca's. @param {string} rel */
function isStarter(rel) {
  const name = path.basename(rel);
  if (name.endsWith('.sh') || ['Dockerfile', 'hooks.json', 'orca-plugin.json'].includes(name)) return true;
  return !path.extname(name) && (fs.statSync(path.join(ROOT, rel)).mode & 0o111) !== 0;
}

/** The code files a text names, by any tail of each path in it, from the root or from the text's folder. @param {string} from */
function namedBy(from) {
  const found = new Set();
  for (const [token] of fs.readFileSync(path.join(ROOT, from), 'utf8').matchAll(/[\w.-]+(?:\/[\w.-]+)*\.m?[jt]s\b/g)) {
    const parts = token.split('/');
    const tails = parts.map((_, i) => parts.slice(i).join('/'));
    for (const rel of tails.flatMap((tail) => [tail, path.posix.join(path.posix.dirname(from), tail)])) if (isFile(rel)) found.add(path.posix.normalize(rel));
  }
  return [...found];
}

const files = folders.filter((folder) => fs.existsSync(path.join(ROOT, folder))).flatMap(walk);
const started = [
  // Outside the factory: package.json's bin (knip reads it itself), and every command a text, a build or a unit names.
  ...Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'ci/public-paths.json'), 'utf8')).paths).filter(isFile),
  ...files.filter(isStarter).flatMap(namedBy),
  // A test's helper it runs by path; a source file a test only names stays a finding.
  ...files.filter(isTest).flatMap(namedBy).filter(underTest),
];

export default {
  // Each tool's config at the root, and every test.
  entry: [...new Set(started)].sort().concat('*.config.mjs', inScope(`**/*.test.${EXT}`)),
  project: inScope(`**/*.${EXT}`),
  include: ['files', 'exports', 'types', 'dependencies', 'unlisted', 'binaries'],
  // A command here is a library too, its exports what its tests import: an entry's export nothing imports counts.
  includeEntryExports: true,
  ignoreIssues: {
    // A fixture tree is data a test hands a tool by its folder; a fixture module beside them is held as code.
    [TREES]: ['files', 'exports', 'types', 'unlisted', 'binaries'],
    // Written by quality/schema-types.mjs: what it exports is the generator's choice.
    'types/journal.generated.d.ts': ['exports', 'types'],
  },
  ignoreDependencies: [
    // Loaded through createRequire, or run from node_modules/.bin by the static stage (ctx.appBin), which knip cannot follow.
    'eslint',
    'espree',
    'jscpd',
    '@babel/parser',
    // The product's own, resolved from its package.json by quality/replay-selection.mjs.
    'vitest',
    // The engine's own kit, which `claude plugin test` gives a render test (#1644).
    'claude-code',
    // The module Orca gives its own plugin's panel (#2873).
    'orca',
  ],
  // The machine's commands and the cloud's and the reviewers' CLIs, never npm packages.
  ignoreBinaries: ['codex', 'crontab', 'flock', 'gcloud', 'gemini', 'mutator', 'oras', 'plutil', 'script', 'taskset', 'xattr'],
};
