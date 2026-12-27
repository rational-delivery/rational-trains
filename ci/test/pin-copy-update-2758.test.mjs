// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatRecord } from '../copy-integrity.mjs';
import { DIRECTION_SINCE, directionFiles } from '../../lib/instructions.mjs';
import { sha256 } from '../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { COPY_FILE, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { copyAlone, copyUpdateCheck, mainStart } from '../../train/copy-update.mjs';
import { factoryRules } from '../../train/setup/claude-settings.mjs';
import { CLAUDE_SETTINGS } from '../../train/setup/plugin-settings.mjs';

/** @typedef {Record<string, string>} Tree */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-copy-update-2758-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const PREFIX = `${SYSTEM_FOLDER}/`;
const SKILL = 'skills/rt-demo/SKILL.md';
const HOST = `.claude/${SKILL}`;
const PRODUCT = Object.freeze({ VERSION: '1.0.0.0\n', 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\nRT_COPY_UPDATE_RELEASE=none\n', '.gitignore': 'node_modules/\n' });
const textsOf = (/** @type {string} */ version, /** @type {Tree} */ more = {}) => Object.fromEntries(Object.entries({ VERSION: `${version}\n`, 'lib/a.mjs': 'export {};\n', [SKILL]: `the skill of ${version}\n`, ...more }).map(([rel, text]) => [`${PREFIX}${rel}`, text]));

/** @param {string} root @param {Tree} files */
function put(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}
const recordOf = (/** @type {string} */ version, source = PUBLIC_SOURCE) => formatRecord({ source, commit: 'c0ffee1', files: new Map(Object.entries(textsOf(version)).map(([rel, text]) => [rel, sha256(text)])) });
/** A product with a committed copy. @param {string} version @param {string} [source] @returns {Tree} */
const copy = (version, source) => ({ ...PRODUCT, ...textsOf(version), [HOST]: `the skill of ${version}\n`, [COPY_FILE]: recordOf(version, source) });
/** A product on a pin, its release installed under this process's made-up home. @param {string} version @param {{ source?: string, more?: Tree }} [o] @returns {Tree} */
function pin(version, { source = PUBLIC_SOURCE, more } = {}) {
  const texts = textsOf(version, more);
  const manifest = `${JSON.stringify({ version, commit: 'c0ffee1', files: Object.fromEntries(Object.entries(texts).map(([rel, text]) => [rel, sha256(text)])) })}\n`;
  put(path.join(releasesDir(), version), { 'manifest.json': manifest, ...texts });
  return { ...PRODUCT, '.gitignore': `node_modules/\n${IGNORE_LINE}\n`, [HOST]: `the skill of ${version}\n`, [PIN_FILE]: pinText({ release: version, manifest: sha256(manifest), source }) };
}

/** The PR from `base` to `head` in a real repository, main at `before` first where given: the queue's start, and its check of the tree as it merges, main one commit on. @param {Tree} base @param {Tree} head @param {Tree} [before] */
function pr(base, head, before) {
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
  const start = () => copyUpdateCheck({ sh, target: 'main', head: 'up', release, none: true, copy: () => PREFIX });
  return {
    start,
    said() {
      /** @type {string[]} */
      const lines = [];
      mainStart({ sh, target: 'main', head: 'up', release, readFile: () => assert.fail('no version is read'), log: (l) => lines.push(l), check: start });
      return lines.join('\n');
    },
    merged() {
      const update = /** @type {import('../../train/copy-update.mjs').CopyUpdate} */ (start());
      git('fetch', '-q', 'origin', 'main');
      git('merge', '-q', '--no-edit', 'origin/main');
      copyAlone(git('diff', '--name-only', 'origin/main...HEAD').split('\n').filter(Boolean), update, { sh, target: 'main' });
      return update;
    },
  };
}
const without = (/** @type {Tree} */ tree, /** @type {string} */ file) => Object.fromEntries(Object.entries(tree).filter(([f]) => f !== file));
const refused = (/** @type {Tree} */ base, /** @type {Tree} */ head, /** @type {RegExp} */ why) => assert.throws(pr(base, head).start, (/** @type {any} */ e) => e.step === 'start' && why.test(e.message) || assert.fail(e.message));

// protects: [2758-57eda9] under none, a pinned product whose every update the queue refuses, with the old record beside the pin or not (integration)
test('an update of the pin alone passes, at the start and as it merges, with and without the legacy record', () => {
  const [was, next, now] = [pin('0.8.10'), pin('0.8.12', { more: { [SKILL]: 'the skill of 0.8.10\n' } }), pin('0.8.11')];
  for (const legacy of [{}, { [COPY_FILE]: recordOf('0.8.9') }]) {
    assert.deepEqual(pr({ ...was, ...legacy }, { ...next, [HOST]: was[HOST], ...legacy }).merged(), { version: '0.8.12', files: [PIN_FILE], prefix: PREFIX, pinned: true });
  }
  assert.deepEqual(pr({ ...was, [COPY_FILE]: recordOf('0.8.9') }, now).merged().files, [HOST, COPY_FILE, PIN_FILE], 'the old record may go');
  assert.equal(pr(was, now).said(), "== a copy update (RT_COPY_UPDATE_RELEASE=none): rational-trains.pin 0.8.11, 2 file(s), all the pin's: no version, no notes, no tag (#599)");
});

// protects: [2758-57eda9] a pin of a release that is not here, or that no release has, merged and found out only after it (integration)
test('an update of the pin alone stops at the start where its release is not installed, or is not the one the pin names', () => {
  const [was, now] = [pin('0.8.10'), { ...pin('0.8.11'), [HOST]: pin('0.8.10')[HOST] }];
  refused(was, { ...now, [PIN_FILE]: now[PIN_FILE].replace('v0.8.11', 'v0.8.20') }, /cannot be told: release 0\.8\.20 is not installed on this machine: RT_VERSION=0\.8\.20 sh /);
  refused(was, { ...now, [PIN_FILE]: now[PIN_FILE].replace(/sha256:[0-9a-f]{64}/, `sha256:${'e'.repeat(64)}`) }, /cannot be told: the installed release 0\.8\.11 is not the one rational-trains\.pin names/);
});

// protects: [2758-57eda9] the move off a committed copy refused, or a rollback over it (integration)
test('the move from a copy to a pin passes with the legacy record out or left, and back', () => {
  const [was, now] = [copy('0.8.10'), pin('0.8.11')];
  const moved = pr(was, now).merged();
  assert.deepEqual({ ...moved, files: moved.files.length }, { version: '0.8.11', files: 7, prefix: PREFIX, pinned: true });
  assert.ok(!pr(was, { ...now, [COPY_FILE]: was[COPY_FILE] }).merged().files.includes(COPY_FILE));
  assert.ok(pr(without(was, '.gitignore'), { ...now, '.gitignore': `${IGNORE_LINE}\n` }).merged(), 'a product with no .gitignore gains one');
  const back = pr(now, was).merged();
  assert.deepEqual({ ...back, files: back.files.length }, { version: '0.8.10', files: 7, prefix: PREFIX });
});

// protects: [2758-57eda9] a product's change merged with no version inside the move, or a pin that points a product at another repository (integration)
test('the move is refused by name for a file left or edited under the folder, one more .gitignore line, another source, or a record changed', () => {
  const [was, now] = [copy('0.8.10'), pin('0.8.11')];
  const file = `${PREFIX}lib/a.mjs`;
  for (const text of ['export {};\n', 'export const edited = 1;\n']) refused(was, { ...now, [file]: text }, /git holds 1 file\(s\) under rational-trains\/ beside rational-trains\.pin: rational-trains\/lib\/a\.mjs:/);
  refused(was, { ...now, '.gitignore': `${now['.gitignore']}dist/\n` }, /outside the copy: \.gitignore:/);
  refused(was, { ...now, '.gitignore': `${IGNORE_LINE}\n` }, /outside the copy: \.gitignore:/);
  refused(was, pin('0.8.12', { source: 'example-owner/a-fork' }), /takes the system from example-owner\/a-fork, where it came from rational-delivery\/rational-trains:/);
  refused(now, copy('0.8.10', 'example-owner/a-fork'), /takes the system from example-owner\/a-fork/);
  refused(without(was, COPY_FILE), now, /where it came from none named/);
  refused(was, { ...now, [COPY_FILE]: recordOf('0.8.11') }, /outside the copy: rational-trains\.copy:/);
  refused(was, { ...now, 'app.mjs': 'export {};\n' }, /outside the copy: app\.mjs:/);
});

// protects: a pinned update refused where a release moved the system's own repository, or taken over it to a third (integration)
test('a source moves only as the releases between the two sides move it', () => {
  const [old] = OLD_PUBLIC_SOURCES;
  assert.ok(pr(copy('0.7.40', old), pin('0.8.11')).merged());
  assert.ok(pr(pin('0.7.40', { source: old }), pin('0.8.11')).merged());
  refused(pin('0.8.10'), pin('0.8.11', { source: old }), new RegExp(`takes the system from ${old}`));
});

// protects: [2758-57eda9] after the move, a file under the folder or a .gitignore line merged as the update's (integration)
test('after the move, the folder and .gitignore are outside the update', () => {
  const [was, now] = [pin('0.8.10'), pin('0.8.11')];
  refused(was, { ...now, [`${PREFIX}lib/a.mjs`]: 'export {};\n' }, /outside the copy: rational-trains\/lib\/a\.mjs:/);
  refused(was, { ...now, '.gitignore': `${now['.gitignore']}dist/\n` }, /outside the copy: \.gitignore:/);
  refused(was, { ...now, [COPY_FILE]: recordOf('0.8.11') }, /outside the copy: rational-trains\.copy:/);
});

// protects: [2758-d06544] a move at one release refused as no update, or a pin rewritten at its own release taken for one (integration)
test('the move of the same release passes both ways, the check as it merges included; a pin of the same release is refused', () => {
  const [was, now] = [copy('0.8.11'), pin('0.8.11')];
  assert.deepEqual([pr(was, now).merged().version, pr(now, was).merged().version], ['0.8.11', '0.8.11']);
  const rewritten = { ...now, [PIN_FILE]: now[PIN_FILE].replace(/sha256:[0-9a-f]{64}/, `sha256:${'e'.repeat(64)}`) };
  refused(now, rewritten, /this PR leaves rational-trains\.pin at 0\.8\.11:/);
  refused(was, { ...was, [`${PREFIX}lib/a.mjs`]: 'export const edited = 1;\n' }, /this PR leaves rational-trains\/VERSION at 0\.8\.11:/);
  refused(now, without(now, PIN_FILE), /this PR leaves rational-trains\.pin at nothing:/);
});

// protects: [2758-257c8d] a synced skill of a pinned product refused as the product's file, or an edited one carried in (integration)
test("a skill copy passes by the pinned release's bytes, one removed with its source too; a changed one is refused, and so is a release that is not installed", () => {
  const [was, now] = [pin('0.8.10'), pin('0.8.11')];
  assert.deepEqual(pr(was, now).merged().files, [HOST, PIN_FILE]);
  refused(was, { ...now, [HOST]: 'the skill of 0.8.11, edited\n' }, /outside the copy: \.claude\/skills\/rt-demo\/SKILL\.md:/);
  refused(was, without(now, HOST), /outside the copy: \.claude\/skills\/rt-demo\/SKILL\.md:/);

  const more = '.claude/skills/rt-more/SKILL.md';
  const [with2, gone] = [{ ...pin('0.8.10', { more: { 'skills/rt-more/SKILL.md': 'more\n' } }), [more]: 'more\n' }, pin('0.8.11')];
  assert.ok(pr(with2, gone).merged().files.includes(more));

  fs.renameSync(path.join(releasesDir(), '0.8.11'), path.join(releasesDir(), 'aside'));
  try {
    refused(was, now, /^whether this PR is a copy update cannot be told: release 0\.8\.11 is not installed on this machine: RT_VERSION=0\.8\.11 sh .*install\.sh --release-only/);
  } finally {
    fs.renameSync(path.join(releasesDir(), 'aside'), path.join(releasesDir(), '0.8.11'));
  }
  refused(was, { ...now, [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' }, /cannot be told: rational-trains\.pin, line 1/);
});

// protects: the direction's files an update lays refused in a pinned product, whose defaults git does not hold (integration)
test("a pinned update carries the direction's files as the release's own defaults place them", () => {
  const places = { product: 'docs/where.md', principles: null };
  const defaults = { 'settings.defaults.conf': 'RT_PRODUCT_DOC=docs/where.md\nRT_PRINCIPLES_DOC=none\n' };
  const entry = { 'AGENTS.md': '# Our rules\n', 'CLAUDE.md': '# Claude\n' };
  const laid = directionFiles((rel) => /** @type {Tree} */ (entry)[rel] ?? null, places);
  const [was, now] = [{ ...pin('0.7.39'), ...entry }, { ...pin(DIRECTION_SINCE, { more: defaults }), ...entry, ...laid }];
  assert.ok(Object.hasOwn(laid, places.product));
  assert.deepEqual(pr(was, now).merged().files.filter((f) => f in laid).toSorted(), Object.keys(laid).toSorted());
  refused(was, { ...now, [places.product]: `${laid[places.product]}A hand line.\n` }, /outside the copy: docs\/where\.md:/);
});

// protects: #2156 the factory's allow rules a pinned update added, kept in for good: their removal ahead of a rollback refused (integration)
test("a pinned product's queue takes the removal of the allow rules its last update added, and nothing beside it", () => {
  const [was, now] = [pin('0.8.10'), pin('0.8.11')];
  const settings = (/** @type {string[]} */ allow, more = {}) => ({ [CLAUDE_SETTINGS]: `${JSON.stringify({ permissions: { allow }, ...more }, null, 2)}\n` });
  const [before, updated, out] = [{ ...was, ...settings(['Bash(npm test)']) }, { ...now, ...settings(['Bash(npm test)', ...factoryRules()]) }, { ...now, ...settings(['Bash(npm test)']) }];
  assert.deepEqual(pr(updated, out, before).merged(), { version: '0.8.11', files: [CLAUDE_SETTINGS], prefix: PREFIX, allowOut: true });
  assert.throws(pr(updated, { ...now, ...settings(['Bash(npm test)'], { model: 'sonnet' }) }, before).start, /this PR leaves rational-trains\.pin at 0\.8\.11:/);
});

// protects: [2758-3b27fe] a committed copy's update judged by a pinned product's rules (integration)
test('a product with a committed copy is checked as before', () => {
  const [was, now] = [copy('0.8.10'), copy('0.8.11')];
  const update = pr(was, now).merged();
  assert.deepEqual(update, { version: '0.8.11', files: [HOST, COPY_FILE, `${PREFIX}VERSION`, `${PREFIX}${SKILL}`], prefix: PREFIX });
  refused(was, { ...now, '.gitignore': `node_modules/\n${IGNORE_LINE}\n` }, /outside the copy: \.gitignore:/);
  assert.ok(pr(was, copy('0.8.11', 'example-owner/a-fork')).merged(), 'its record is checked at the merge commit');
});
