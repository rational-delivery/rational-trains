// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inDir, shIn, trainCar } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { LAY_POINTER, layRuleFiles } from '../../lib/instructions.mjs';
import { LAID_MANIFEST, sha256 } from '../../lib/laid.mjs';
import { clearLaid, layWorktree } from '../../lib/lay-worktree.mjs';
import { IGNORE_LINE, PIN_FILE } from '../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { check, formatRecord } from '../copy-integrity.mjs';
import { copy, pin, pr, refused, versioned } from './fixtures/copy-update-pr.mjs';
import { installRelease, pinned, putAll, releaseIn } from './fixtures/laid-release.mjs';

/** @typedef {import('./fixtures/copy-update-pr.mjs').Tree} Tree */

const R = '0.8.13';
/** The one the queue's car is cut under, apart from the pins above. */
const CUT = '0.8.15';
const RULES = '# Our rules\n\nA rule.\n';
/** Entry files with the line as a move to a pin lays it. @param {Tree} entry @returns {Tree} */
const laid = (entry) => ({ ...entry, ...layRuleFiles((rel) => entry[rel] ?? null) });

// protects: a move the queue stops on the line it lays itself, or somebody's own rule merged inside one with no version (integration)
test("[2828-c4d5de] the queue takes the line on rt lay as it comes with a pin and goes with a copy, under none and under version, and no other line of AGENTS.md", () => {
  const ENTRY = { 'AGENTS.md': RULES, 'CLAUDE.md': '@AGENTS.md\n' };
  const [on, off] = [{ ...pin(R), ...laid(ENTRY) }, { ...copy(R), ...ENTRY }];
  assert.equal(on['AGENTS.md'], `${RULES}\n${LAY_POINTER}\n`);
  for (const [base, head] of [[off, on], [on, off]]) {
    assert.ok(pr(base, head).merged().files.includes('AGENTS.md'));
    assert.equal(pr(versioned(base, '1.0.0.0'), versioned(head, '1.0.0.1')).said(), '1.0.0.1');
  }
  assert.ok(pr({ ...copy(R), 'AGENTS.md': RULES }, on).merged().files.includes('CLAUDE.md'), 'a product with no CLAUDE.md gains its import');
  const outside = /outside the copy: AGENTS\.md:/;
  refused(off, { ...on, 'AGENTS.md': `${on['AGENTS.md']}Another rule.\n` }, outside);
  refused(off, { ...on, 'AGENTS.md': on['AGENTS.md'].replace('| sh', '| sudo sh') }, outside);
  refused(on, { ...off, 'AGENTS.md': '# Our rules\n' }, outside);
  refused({ ...off, 'AGENTS.md': on['AGENTS.md'] }, { ...copy('0.8.14'), ...ENTRY }, outside);
  refused({ ...pin('0.8.12'), ...ENTRY }, on, outside);
});


// protects: a move back held for good on a .gitignore with Windows line ends, which the move itself has taken the line out of (integration)
test('the ignore line goes with a Windows line end too, and every other line end stays as it was', () => {
  const [on, off] = [{ ...pin(R), '.gitignore': `node_modules/\r\n${IGNORE_LINE}\r\n` }, { ...copy(R), '.gitignore': 'node_modules/\r\n' }];
  assert.ok(pr(on, off).merged().files.includes('.gitignore'));
  refused(on, { ...off, '.gitignore': 'node_modules/\n' }, /outside the copy: \.gitignore:/);
});

const release = installRelease(os.homedir(), CUT, { 'lib/a.mjs': 'export {};\n' });
/** The committed copy, a file fewer than the laid release: that one is the lay's alone. */
const COPY = { VERSION: `${CUT}\n`, 'lib/a.mjs': 'export {};\n' };

/** A car cut while its train's branch had the pin, laid as the lane lays it, and that branch back on a copy since. */
function car() {
  const c = trainCar();
  after(() => fs.rmSync(c.dir, { recursive: true, force: true }));
  c.g('checkout', '-q', 'train/0.5.x');
  putAll(c.work, pinned(release));
  c.g('add', '-A');
  c.g('commit', '-qm', 'a pin');
  c.g('checkout', '-q', 'feat/9-car');
  c.g('merge', '-q', '--no-edit', 'train/0.5.x');
  c.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
  c.g('add', '-A');
  c.g('commit', '-qm', "the car's kind");
  c.g('checkout', '-q', 'train/0.5.x');
  c.g('rm', '-q', PIN_FILE, '.gitignore');
  const files = Object.fromEntries(Object.entries(COPY).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, text]));
  putAll(c.work, { ...files, [COPY_FILE]: formatRecord({ source: PUBLIC_SOURCE, commit: 'c0ffee1', files: new Map(Object.entries(files).map(([rel, text]) => [rel, sha256(text)])) }) });
  c.g('add', '-A');
  c.g('commit', '-qm', 'back to a copy');
  c.g('push', '-q', 'origin', 'train/0.5.x');
  c.g('checkout', '-q', 'feat/9-car');
  layWorktree(c.work);
  return c;
}
/** @param {ReturnType<typeof car>} c @returns {Promise<any>} */
const queue = (c) => inDir(c.work, () => releaseCar({ pr: 9, target: 'train/0.5.x', train: 7, sh: shIn(c.work).sh, tag: () => null, headWaitMs: 0, recordImpl: async () => ({ ok: true }), log: () => {} }));

// protects: every car of a product that went back to a copy stopped on files nobody wrote, or somebody's own file deleted (integration)
test("[2828-84fb02] a car whose target went back to a copy passes the copy's check after the queue's merge; a file the laid manifest does not name stays, and the queue stops on it by name", async () => {
  const c = car();
  assert.ok(fs.existsSync(path.join(c.work, LAID_MANIFEST)));
  await queue(c);
  assert.deepEqual([check(c.work).state, c.g('status', '--porcelain')], ['ok', '']);

  const own = car();
  const stray = `${SYSTEM_FOLDER}/lib/mine.mjs`;
  own.w(stray, 'export {};\n');
  await assert.rejects(queue(own), { step: 'regenerate the generated files', message: `regenerate the generated files: files other than the release files changed: ${stray}` });
});

// protects: a product's own file deleted by a manifest that names one outside the folder, or a pinned checkout emptied (integration)
test('what a lay left goes by the names of its manifest, inside the folder alone, and never from a checkout with a pin', () => {
  const c = car();
  assert.deepEqual([clearLaid(c.work), releaseIn(c.work), fs.existsSync(path.join(c.work, LAID_MANIFEST))], [[], CUT, true]);
  c.g('checkout', '-q', 'train/0.5.x');
  const file = path.join(c.work, LAID_MANIFEST);
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.files = { ...manifest.files, 'src/shared.js': '0', [`${SYSTEM_FOLDER}/../outside.txt`]: '0' };
  fs.writeFileSync(file, JSON.stringify(manifest));
  c.w('outside.txt', 'mine\n');
  c.w(`${SYSTEM_FOLDER}/mine.mjs`, 'export {};\n');
  assert.deepEqual(clearLaid(c.work), [`${SYSTEM_FOLDER}/lib/only-${CUT}.mjs`, LAID_MANIFEST]);
  assert.deepEqual([c.g('status', '--porcelain').trim().split('\n'), clearLaid(c.work)], [['?? outside.txt', `?? ${SYSTEM_FOLDER}/mine.mjs`], []]);
});
