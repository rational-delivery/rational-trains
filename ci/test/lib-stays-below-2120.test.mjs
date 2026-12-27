// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';

import { sideOf, treeFiles } from '../../lib/boundary.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();
const FILES = treeFiles(ROOT);
const textOf = (/** @type {string} */ rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** The system's modules `rel` imports, exports from or import()s; a JSDoc import() type is a comment to the scanner. @param {string} rel */
const importsOf = (rel) => ts.preProcessFile(textOf(rel)).importedFiles.filter((i) => i.fileName.startsWith('.')).map((i) => path.posix.join(path.posix.dirname(rel), i.fileName));

/** @param {string} start @returns {string[]} the modules it reaches, itself left out */
function reachOf(start) {
  const seen = new Set([start]);
  for (const rel of seen) if (rel.endsWith('.mjs')) for (const to of importsOf(rel)) seen.add(to);
  return [...seen].slice(1);
}

const CONFIG = path.join(ROOT, '.dependency-cruiser.cjs');
/** @typedef {{ from: { path: string, pathNot?: string[] }, to: { path: string, pathNot?: string[] } }} Entry */
/** The debt's one list is the config's (#2122). @returns {Entry[]} */
const entries = () => createRequire(import.meta.url)(CONFIG).forbidden.filter((/** @type {{ name: string }} */ rule) => rule.name === 'lib-stays-below');
const matches = (/** @type {{ path: string, pathNot?: string[] }} */ side, /** @type {string} */ rel) => new RegExp(side.path).test(rel) && !(side.pathNot ?? []).some((not) => new RegExp(not).test(rel));

// protects: a lib/ module importing a folder above it again, for a small name (integration)
test('[2120-fac215] lib/ imports nothing of train/, quality/, ci/ or cloud-reviewer/ but the listed debt', { skip: fs.existsSync(CONFIG) ? false : 'no root config here' }, () => {
  const lib = FILES.filter((f) => /^lib\/.*\.mjs$/.test(f) && !f.includes('/test/'));
  assert.ok(lib.length > 50, `${lib.length} files read`);
  const up = lib.flatMap((from) => importsOf(from).filter((to) => /^(?:train|quality|ci|cloud-reviewer)\//.test(to)).map((to) => ({ from, to })));
  assert.ok(up.length, 'the walk sees the debt');
  assert.deepEqual(up.filter(({ from, to }) => entries().some((e) => matches(e.from, from) && matches(e.to, to))).map((i) => `${i.from} imports ${i.to}`), []);
  // The scanner leaves out a require(), which is how lib/config.mjs loads its module.
  const required = (/** @type {{ from: string, to: string }} */ { from, to }) => textOf(from).includes(`require('${path.posix.relative(path.posix.dirname(from), to)}')`);
  const plain = (/** @type {string} */ pattern) => pattern.slice(1, -1).replaceAll('[.]', '.');
  const pairs = entries().flatMap((e) => (e.to.pathNot ?? []).map((to) => ({ from: plain(e.from.path), to: plain(to) })));
  assert.ok(pairs.length >= up.length, `${pairs.length} pairs`);
  assert.deepEqual(pairs.filter((pair) => !up.some((i) => i.from === pair.from && i.to === pair.to) && !required(pair)), [], 'a pair no longer imported leaves the list');
});

// protects: one import for a name making the code host's doctor or the settings page carry the conductor's files again (integration)
test("[2120-12c6cc] the code host's doctor reaches fewer than 20 files and the settings page fewer than 25", () => {
  for (const [rel, most] of /** @type {[string, number][]} */ ([['lib/code-host/github/doctor.mjs', 20], ['lib/settings-page.mjs', 25]])) {
    const reach = reachOf(rel);
    assert.ok(reach.includes('lib/settings.mjs'), `the walk follows ${rel}'s imports`);
    assert.ok(reach.length < most, `${rel}, ${reach.length} files: ${reach.join(', ')}`);
  }
});

const MOVED = [['train', 'command-result'], ['train/setup', 'plugin-settings'], ['train/setup', 'settings-file'], ['cloud-reviewer/lib', 'tokens'], ['lib', 'conductor-worktree'], ['cloud-reviewer/lib', 'main']].map(([dir, name]) => `${dir}/${name}.mjs`);
const PLACES = ['lib/command-result.mjs', 'lib/plugin-settings.mjs', 'lib/settings-file.mjs', 'lib/tokens.mjs', 'lib/main.mjs', 'train/conductor-worktree.mjs', 'lib/board-names.mjs', 'lib/issue-templates.mjs', 'lib/release-names.mjs'];

// protects: a moved file on no side of the boundary, or a public path that is no longer there (integration)
test("[2120-cc2b41] each new place is on the system's side and no public path is one that moved", () => {
  for (const rel of PLACES) assert.equal(sideOf(rel, FILES).side, 'system', rel);
  const paths = Object.keys(JSON.parse(textOf('ci/public-paths.json')).paths);
  assert.ok(paths.includes('lib/plugin-refresh.mjs'));
  assert.deepEqual(paths.filter((p) => MOVED.includes(p)), []);
});

// protects: [2121-f2c06f] a command, a document or an import still naming a module's old place (integration)
test('[2120-c4c909] no path of a module that moved is left outside the release notes', () => {
  // An older release's own tree, which keeps its paths.
  const older = { 'ci/test/factory-era-update-1969.test.mjs': [MOVED[1]] };
  const read = FILES.filter((f) => f !== 'CHANGELOG.md' && !f.startsWith('changelog.d/') && /(?:\.(?:mjs|cjs|js|ts|sh|md|json|ya?ml|conf|toml|sql|html|txt)|^bin\/[^.]+)$/.test(f));
  assert.ok(read.includes('ci/lib.sh') && read.includes('docs/designs/setup-wizard.md') && read.includes('bin/rt'), 'the walk reads scripts and documents');
  const left = read.flatMap((f) => {
    const text = textOf(f);
    const relative = [...text.matchAll(/['"`](\.\.?\/[\w./-]+\.mjs)['"`]/g)].map((m) => path.posix.join(path.posix.dirname(f), m[1]));
    return MOVED.filter((old) => text.includes(old) || relative.includes(old)).map((old) => ({ f, old }));
  });
  assert.deepEqual(left.filter(({ f, old }) => !older[/** @type {keyof typeof older} */ (f)]?.includes(old)).map(({ f, old }) => `${f} names ${old}`), []);
});
