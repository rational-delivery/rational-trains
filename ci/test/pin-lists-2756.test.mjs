// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PIN_FILE, pinText, readPin } from '../../lib/pin.mjs';
import { COPY_FILE, OLD_PUBLIC_SOURCES, PUBLIC_SOURCE, sourceOf } from '../../lib/system-root.mjs';
import { MIGRATIONS, moveSources, sourceMoves } from '../../lib/update-migrations.mjs';
import { outsideRange } from '../../train/update-migrate.mjs';
import { ownersPaths, repairRefused } from '../../train/update-repair.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-lists-2756-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SOURCE = 'example-owner/example-system';
const pinOf = (source = SOURCE) => pinText({ release: '0.8.2', manifest: 'a'.repeat(64), source });
const recordOf = (source = 'example-owner/old-system') => `source ${source}\ncommit c0ffee0\n${'a'.repeat(64)}  rational-trains/VERSION\n`;

/** A product's checkout holding `files`. @param {Record<string, string>} files */
function product(files) {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text);
  return root;
}
const read = (/** @type {string} */ root, /** @type {string} */ rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// protects: [2756-dcdbf7] a reinstall that clones the old record's source, or an <owner>/<repository> to fill in, for a pinned product (integration)
test('the reinstall outside the range names the source the pin has, else the record', () => {
  const changelog = path.join(dir, 'CHANGELOG.md');
  fs.writeFileSync(changelog, ['0.9.1', '0.9.0', '0.8.5', '0.8.2'].map((v) => `## ${v} — 2026-12-01\n\n- **R** (#1).\n`).join('\n'));
  const said = (/** @type {Record<string, string>} */ files) => String(outsideRange({ from: '0.8.2', to: '0.9.1' }, product(files), changelog));
  assert.ok(said({ [PIN_FILE]: pinOf() }).includes(`https://github.com/${SOURCE}.git`));
  assert.ok(said({ [PIN_FILE]: pinOf(), [COPY_FILE]: recordOf() }).includes(`https://github.com/${SOURCE}.git`), 'the pin wins over a record left beside it');
  assert.ok(said({ [COPY_FILE]: recordOf() }).includes('https://github.com/example-owner/old-system.git'));
  assert.deepEqual([product({}), product({ [COPY_FILE]: 'commit c0ffee0\n' })].map(sourceOf), [null, null]);
  assert.throws(() => sourceOf(product({ [PIN_FILE]: 'RT_PIN_RELEASE=latest\n', [COPY_FILE]: recordOf() })), /RT_PIN_RELEASE is not/, 'never the record in its place');
});

// protects: [2756-72bbfd] a pin left on a public source's old name, which the installer does not read, or a fork's moved (integration)
test('the update that moves an old public source moves it in the pin as in the record', () => {
  const [old] = OLD_PUBLIC_SOURCES;
  const at = String(MIGRATIONS.find((m) => m.source?.[1] === PUBLIC_SOURCE)?.version);
  const moves = sourceMoves('0.8.0', at);
  const noted = `# ours\n${pinOf(old)}`;
  const root = product({ [PIN_FILE]: noted, [COPY_FILE]: recordOf(old) });
  const moved = moveSources(root, moves);
  assert.deepEqual(moved.files, [COPY_FILE, PIN_FILE]);
  assert.deepEqual(moved.steps, [COPY_FILE, PIN_FILE].map((f) => `${f}: its source moved to ${PUBLIC_SOURCE} (was ${old})`));
  assert.deepEqual([read(root, PIN_FILE), read(root, COPY_FILE)], [`# ours\n${pinOf(PUBLIC_SOURCE)}`, recordOf(PUBLIC_SOURCE)]);
  assert.equal(readPin(root)?.source, PUBLIC_SOURCE);
  assert.deepEqual(moveSources(root, moves), { files: [], steps: [] }, 'once');

  moveSources(root, sourceMoves(at, '0.8.0'));
  assert.equal(read(root, PIN_FILE), noted, 'a rollback takes it back');
  const fork = product({ [PIN_FILE]: pinOf() });
  assert.deepEqual([moveSources(fork, moves).files, read(fork, PIN_FILE)], [[], pinOf()]);
});

/** Why a completed repair that changed `file` is refused, its git stood in. @param {string} file @param {string[]} owners */
function refusalOf(file, owners) {
  /** @type {Record<string, string>} */
  const answers = { 'rev-parse': 'b'.repeat(40), 'merge-base': '', status: '', diff: `${file}\0` };
  const kept = /** @type {any} */ ({ head: 'a'.repeat(40), repair: { start: 'a'.repeat(40), head: 'b'.repeat(40), done: true } });
  return repairRefused({ git: ([verb]) => ({ status: 0, stdout: answers[verb] }), path: '/trial', kept, remote: '', owners });
}

// protects: [2756-0bd406] a session's repair that moves the pin, or shows the laid release to git, carried into the update (unit)
test('a repair that edits the pin or .gitignore is refused as one of the record is', () => {
  const owners = ownersPaths('/product', () => ({ status: 0, stdout: 'RT_APP_DIR=.\n', stderr: '' }));
  for (const file of [COPY_FILE, PIN_FILE, '.gitignore']) assert.deepEqual(refusalOf(file, owners), { why: `the repair changes ${file}, which only the owner changes`, theirs: false });
  assert.equal(refusalOf('src/app.js', owners), null);
});
