// @ts-check
// A pull request that moves a product's system, in a real repository, as the release queue's rule on a copy update reads it: the product
// on a committed copy or on a pin whose release is installed under this process's made-up home (#2758, #2828).
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sha256 } from '../../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { copyAlone, copyUpdateCheck, mainStart } from '../../../train/copy-update.mjs';
import { formatRecord } from '../../copy-integrity.mjs';

/** @typedef {Record<string, string>} Tree */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-copy-update-2758-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

export const PREFIX = `${SYSTEM_FOLDER}/`;
export const SKILL = 'skills/rt-demo/SKILL.md';
export const HOST = `.claude/${SKILL}`;
const CONF = 'rational-trains.product.conf';
const PRODUCT = Object.freeze({ VERSION: '1.0.0.0\n', [CONF]: 'RT_VERSION_FILE=VERSION\nRT_COPY_UPDATE_RELEASE=none\n', '.gitignore': 'node_modules/\n' });
const textsOf = (/** @type {string} */ version, /** @type {Tree} */ more = {}) => Object.fromEntries(Object.entries({ VERSION: `${version}\n`, 'lib/a.mjs': 'export {};\n', [SKILL]: `the skill of ${version}\n`, ...more }).map(([rel, text]) => [`${PREFIX}${rel}`, text]));

/** @param {string} root @param {Tree} files */
function put(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}
export const recordOf = (/** @type {string} */ version, source = PUBLIC_SOURCE) => formatRecord({ source, commit: 'c0ffee1', files: new Map(Object.entries(textsOf(version)).map(([rel, text]) => [rel, sha256(text)])) });
/** A product with a committed copy. @param {string} version @param {string} [source] @returns {Tree} */
export const copy = (version, source) => ({ ...PRODUCT, ...textsOf(version), [HOST]: `the skill of ${version}\n`, [COPY_FILE]: recordOf(version, source) });
/** A product on a pin, its release installed under this process's made-up home. @param {string} version @param {{ source?: string, more?: Tree }} [o] @returns {Tree} */
export function pin(version, { source = PUBLIC_SOURCE, more } = {}) {
  const texts = textsOf(version, more);
  const manifest = `${JSON.stringify({ version, commit: 'c0ffee1', files: Object.fromEntries(Object.entries(texts).map(([rel, text]) => [rel, sha256(text)])) })}\n`;
  put(path.join(releasesDir(), version), { 'manifest.json': manifest, ...texts });
  return { ...PRODUCT, '.gitignore': `node_modules/\n${IGNORE_LINE}\n`, [HOST]: `the skill of ${version}\n`, [PIN_FILE]: pinText({ release: version, manifest: sha256(manifest), source }) };
}

/** A product whose updates take a version of its own, and the version it has. @param {Tree} tree @param {string} version @returns {Tree} */
export const versioned = (tree, version) => ({ ...tree, VERSION: `${version}\n`, [CONF]: 'RT_VERSION_FILE=VERSION\nRT_COPY_UPDATE_RELEASE=version\n' });

/** The PR from `base` to `head` in a real repository, main at `before` first where given: the queue's start, and its check of the tree as it merges, main one commit on. @param {Tree} base @param {Tree} head @param {Tree} [before] */
export function pr(base, head, before) {
  const root = fs.mkdtempSync(path.join(dir, 'repo-'));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const git = (/** @type {string[]} */ ...args) => sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
  const commit = (/** @type {Tree} */ files) => {
    for (const f of fs.readdirSync(root)) if (f !== '.git') fs.rmSync(path.join(root, f), { recursive: true });
    put(root, files);
    git('add', '-A', '-f');
    git('commit', '-qm', 'a tree');
  };
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', '.');
  if (before) commit(before);
  commit(base);
  git('checkout', '-qb', 'up');
  commit(head);
  git('checkout', '-q', 'main');
  commit({ ...base, 'other.mjs': 'export {};\n' });
  git('checkout', '-q', 'up');
  const release = { version: 'VERSION' };
  const start = () => copyUpdateCheck({ sh, target: 'main', head: 'up', release, none: head[CONF].includes('RT_COPY_UPDATE_RELEASE=none'), copy: () => PREFIX });
  return {
    start,
    said() {
      /** @type {string[]} */
      const lines = [];
      const { carVersion } = mainStart({ sh, target: 'main', head: 'up', release, readFile: (f) => fs.readFileSync(path.join(root, f), 'utf8'), log: (l) => lines.push(l), check: start });
      return lines.concat(carVersion ?? []).join('\n');
    },
    merged() {
      const update = /** @type {import('../../../train/copy-update.mjs').CopyUpdate} */ (start());
      git('fetch', '-q', 'origin', 'main');
      git('merge', '-q', '--no-edit', 'origin/main');
      copyAlone(git('diff', '--name-only', 'origin/main...HEAD').split('\n').filter(Boolean), update, { sh, target: 'main' });
      return update;
    },
  };
}
export const without = (/** @type {Tree} */ tree, /** @type {string} */ file) => Object.fromEntries(Object.entries(tree).filter(([f]) => f !== file));
export const refused = (/** @type {Tree} */ base, /** @type {Tree} */ head, /** @type {RegExp} */ why) => assert.throws(pr(base, head).start, (/** @type {any} */ e) => e.step === 'start' && why.test(e.message) || assert.fail(e.message));
