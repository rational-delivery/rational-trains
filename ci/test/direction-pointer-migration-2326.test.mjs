// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DIRECTION_STRENGTHS_SINCE, directionPointer, SESSIONS_POINTER, strengthsFiles, TODO_POINTER } from '../../lib/instructions.mjs';
import { ENV_FILE } from '../../lib/settings.mjs';
import { FACTORY_REPO, systemRoot } from '../../lib/system-root.mjs';
import { todoPointerAlone } from '../../train/copy-update.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const PLACES = { product: 'docs/product.md', principles: 'docs/principles.md' };
const BEFORE = '0.8.3';
const OLD_POINTER = `The product's direction is [\`docs/product.md\`](docs/product.md) and its principles [\`docs/principles.md\`](docs/principles.md): the to-do step and \`train-groom\` check every item and car against both as well as the to-do list, and a conflict is one question to the owner (${FACTORY_REPO}#1578).`;
const AGENTS = `# Our rules\n\nKeep the tests green.\n\n${TODO_POINTER}\n\n${OLD_POINTER}\n\n${SESSIONS_POINTER}\n\nOur last line.\n`;
const DOCS = { 'docs/product.md': '# Where we go\n\nFar.\n', 'docs/principles.md': '# Ours\n\n- Never ship on a Friday.\n' };
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A product checkout, a git repository, with the files given. @param {Record<string, string>} files */
function product(files) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strengths-migration-2326-')));
  const root = path.join(home, 'checkout');
  fs.mkdirSync(root);
  git(root, 'init', '-q');
  for (const [rel, text] of Object.entries({ '.gitignore': `${ENV_FILE}\n`, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  const read = (/** @type {string} */ rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);
  const update = (/** @type {string} */ from, /** @type {string} */ to) => ((r) => ({ ...r, files: r.files.filter((f) => !f.startsWith('.claude/')) }))(migrateSettings({ root, from, to, env: { HOME: home } }));
  const commit = (/** @type {string} */ m) => {
    git(root, 'add', '-A');
    git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', m);
    return git(root, 'rev-parse', 'HEAD');
  };
  return { root, read, update, commit, done: () => fs.rmSync(home, { recursive: true, force: true }) };
}

test('[2326-0c7cea] the update crossing 0.8.4 rewrites the marked pointer line alone, leaves every other line and both documents byte for byte, runs once, and the copy update takes it as its own', () => {
  assert.equal(DIRECTION_STRENGTHS_SINCE, '0.8.4');
  const p = product({ 'AGENTS.md': AGENTS, 'CLAUDE.md': '@AGENTS.md\n', ...DOCS, 'rational-trains/VERSION': `${BEFORE}\n`, 'rational-trains/settings.defaults.conf': fs.readFileSync(path.join(systemRoot(), 'settings.defaults.conf'), 'utf8') });
  try {
    const base = p.commit('base');
    assert.deepEqual(p.update('0.8.2', BEFORE).files, [], 'a range before the release changes nothing');
    const first = p.update(BEFORE, DIRECTION_STRENGTHS_SINCE);
    assert.deepEqual(first.files, ['AGENTS.md']);
    assert.ok(first.steps.includes("AGENTS.md: the direction's pointer line, in the words of its two strengths"), first.steps.join('\n'));
    assert.equal(p.read('AGENTS.md'), AGENTS.replace(OLD_POINTER, String(directionPointer(PLACES))));
    for (const [rel, text] of Object.entries(DOCS)) assert.equal(p.read(rel), text, rel);
    assert.deepEqual(p.update(BEFORE, DIRECTION_STRENGTHS_SINCE).files, [], 'a second run changes nothing');
    fs.writeFileSync(path.join(p.root, 'rational-trains/VERSION'), `${DIRECTION_STRENGTHS_SINCE}\n`);
    p.commit('the update');
    const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: p.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.ok(todoPointerAlone(sh, { base, head: 'HEAD', prefix: 'rational-trains/' })('AGENTS.md'), "the copy update's check recognises the line");
    fs.appendFileSync(path.join(p.root, 'AGENTS.md'), 'A hand line.\n');
    p.commit('a hand edit');
    assert.ok(!todoPointerAlone(sh, { base, head: 'HEAD', prefix: 'rational-trains/' })('AGENTS.md'), 'a hand line beside it is not the update');
  } finally {
    p.done();
  }
});

// protects: the refresh adding a pointer the owner took out, drafting a document, or touching an AGENTS.md whose line says it already
test('the refresh writes nothing where AGENTS.md has no marked line, says it already, or no document is kept', () => {
  const read = (/** @type {Record<string, string>} */ files) => (/** @type {string} */ rel) => files[rel] ?? null;
  assert.deepEqual(strengthsFiles(read({ 'AGENTS.md': '# Ours\n' }), PLACES), {}, 'no marked line: none added');
  assert.deepEqual(strengthsFiles(read({}), PLACES), {}, 'no AGENTS.md, and no document drafted');
  assert.deepEqual(strengthsFiles(read({ 'AGENTS.md': `${directionPointer(PLACES)}\n` }), PLACES), {});
  assert.deepEqual(strengthsFiles(read({ 'AGENTS.md': AGENTS }), { product: null, principles: null }), {}, 'both none: the line is left to the direction step');
  const p = product({ 'AGENTS.md': '# Ours\n' });
  try {
    assert.deepEqual(p.update(BEFORE, DIRECTION_STRENGTHS_SINCE).files.filter((f) => f.startsWith('docs/')), [], 'no draft at this boundary');
  } finally {
    p.done();
  }
});
