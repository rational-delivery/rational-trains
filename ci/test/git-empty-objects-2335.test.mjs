// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runner } from '../../train/command-result.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { brokenRefs, emptyObjects, readStore } from '../../train/git-store.mjs';
import { beat, heartbeatFile } from '../../train/heartbeat.mjs';
import { copySystem } from './fixtures/product.mjs';
import { git, localInstall } from './lib/local-install.mjs';

/** @type {string[]} */
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'store-2335-')));
  made.push(dir);
  return dir;
};

/** A repository with one commit per branch, each with a folder of its own, and `linked`, a worktree detached at feat/blob. */
function repository() {
  const dir = tmp();
  const root = path.join(dir, 'primary');
  const linked = path.join(dir, 'linked');
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'shared.txt'), 'shared\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'main');
  for (const name of ['commit', 'tree', 'blob', 'sound']) {
    git(root, 'switch', '-q', '-c', `feat/${name}`, 'main');
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(path.join(root, name, 'file.txt'), `${name}\n`);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', name);
  }
  git(root, 'worktree', 'add', '-q', '--detach', linked, 'feat/blob');
  return { root, linked };
}

/** Empties the object `rev` names, as a host crash does. @param {string} root @param {string} rev @returns {{ id: string, path: string }} */
function emptied(root, rev) {
  const id = git(root, 'rev-parse', rev);
  const file = path.join(root, '.git/objects', id.slice(0, 2), id.slice(2));
  fs.chmodSync(file, 0o644);
  fs.truncateSync(file);
  return { id, path: file };
}

const checks = CORE.filter((c) => c.id === 'git.objects');
const doctorRows = (/** @type {string | null} */ root, /** @type {object} */ over = {}) => runChecks(defaultIo({ root, ...over }), checks).checks;

/** Every file under `dir` with its bytes' hash and its time. @param {string} dir */
const bytesOf = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
  const file = path.join(e.parentPath, e.name);
  return `${file} ${fs.statSync(file).mtimeMs} ${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
}).sort();

// protects: a crash's empty commit left for a person to find by hand; git's own empty files read as damage (integration)
test("[2335-57c1e0] the doctor's git.objects row is ok on a healthy store, and a warn naming the branch and the path of its emptied tip commit", () => {
  const { root } = repository();
  fs.writeFileSync(path.join(root, '.git/objects/pack/pack-1.keep'), '');
  fs.mkdirSync(path.join(root, '.git/objects/00'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git/objects/00/tmp_obj_abc'), '');
  assert.deepEqual(doctorRows(root).map((r) => [r.level, r.found, r.fix]), [['ok', 'no empty object', null]]);
  const lost = emptied(root, 'feat/commit');
  const [row] = doctorRows(root);
  assert.deepEqual([row.level, row.required, row.found], ['warn', false, `1 empty object(s) (${lost.path}); branch feat/commit: points at an empty commit`]);
  assert.match(String(row.fix), /^move the empty files aside.*point each branch named back at its last sound commit.*then fetch$/);
  assert.doesNotMatch(String(row.fix), /\brm\b|delete|prune/);
});

// protects: a worktree's own .git file read in place of the store it shares (integration)
test('[2335-8c7d77] the store read from the second worktree gives the same empty objects', () => {
  const { root, linked } = repository();
  const lost = emptied(root, 'feat/commit');
  assert.deepEqual(emptyObjects(linked), [lost]);
  assert.deepEqual(emptyObjects(linked), emptyObjects(root));
});

// protects: a sound commit over an empty tree or file object read as a healthy branch, or a healthy branch named (integration)
test('[2335-e5db04] an empty tree and an empty file object name their branch, and a detached head; a branch they do not touch is not named', () => {
  const { root, linked } = repository();
  emptied(root, 'feat/tree^{tree}');
  emptied(root, 'feat/blob:blob/file.txt');
  const store = readStore(root);
  assert.equal(store.empty.length, 2);
  assert.deepEqual(store.broken, [
    { branch: 'feat/blob', worktree: null, why: 'the object of a file in its last commit is empty' },
    { branch: 'feat/tree', worktree: null, why: 'git cannot walk its last commit' },
    { branch: null, worktree: linked, why: 'the object of a file in its last commit is empty' },
  ]);
});

// protects: a check that repairs, prunes or refreshes what it reads (integration)
test('[2335-6a261b] the empty files, the refs and both indexes are byte for byte the same after the check', () => {
  const { root } = repository();
  for (const rev of ['feat/blob:blob/file.txt', 'feat/tree^{tree}', 'feat/commit']) emptied(root, rev);
  const before = bytesOf(path.join(root, '.git'));
  assert.equal(doctorRows(root)[0].level, 'warn');
  assert.equal(readStore(root).broken.length, 4);
  assert.deepEqual(bytesOf(path.join(root, '.git')), before);
});

/** One run of the heartbeat's own command from the system's copy in the product at `root`, with a gh that answers nothing. @param {string} root */
function command(root) {
  const install = localInstall('rt-2335-');
  made.push(install.root);
  const bin = path.join(install.root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = { ...install.env, PATH: `${bin}${path.delimiter}${install.env.PATH}` };
  const r = spawnSync(process.execPath, [path.join(root, 'rational-trains/train/heartbeat.mjs'), '--train', '2329'], { encoding: 'utf8', env, cwd: root, timeout: 120_000 });
  return { status: r.status, said: r.stdout.split('\n').filter((l) => l.startsWith('!! git store:')), file: JSON.parse(fs.readFileSync(heartbeatFile(2329, path.dirname(install.journal)), 'utf8')), all: r.stdout + r.stderr };
}

// protects: a broken store the conductor hears nothing of, or a beat lost to a store that cannot be read (process)
test("[2335-0c3935] the heartbeat's command prints the broken branch and keeps gitStore; an unreadable store prints not read and the beat's file is still written", () => {
  const { root } = repository();
  copySystem(path.join(root, 'rational-trains'), { tests: false });
  const lost = emptied(root, 'feat/commit');
  const hurt = command(root);
  assert.equal(hurt.status, 0, hurt.all);
  assert.deepEqual(hurt.said, [`!! git store: 1 empty object(s) (${lost.path}); branch feat/commit broken: points at an empty commit`], hurt.all);
  assert.deepEqual(hurt.file.gitStore, { empty: [lost], broken: [{ branch: 'feat/commit', worktree: null, why: 'points at an empty commit' }], unread: null });
  fs.renameSync(path.join(root, '.git'), path.join(root, 'moved'));
  const blind = command(root);
  assert.equal(blind.status, 0, blind.all);
  assert.deepEqual([blind.said.length, blind.file.train, blind.file.gitStore], [1, 2329, undefined], blind.all);
  assert.match(blind.said[0], /^!! git store: not read \(fatal: not a git repository/);
});

// protects: a walk cut by its time limit read as a broken branch, or as a store with none (integration)
test('a walk that is cut leaves the branches not read, the empty objects still named; an object no branch reaches breaks none', async () => {
  const { root } = repository();
  for (const rev of ['feat/commit', 'feat/tree', 'feat/blob', 'feat/sound']) emptied(root, rev);
  const cut = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (args.includes('rev-list') ? { status: null, stdout: '', stderr: '', error: 'spawnSync git ETIMEDOUT' } : runner(cmd, args));
  assert.throws(() => brokenRefs(root, [], { run: cut }), /ETIMEDOUT/);
  const store = readStore(root, { run: cut });
  assert.deepEqual([store.empty.length, store.broken, store.unread], [4, [], 'spawnSync git ETIMEDOUT']);
  const dir = tmp();
  const opts = { dir, gh: () => { throw new Error('no gh'); }, account: null, clock: null, load: null, leasesImpl: async () => [] };
  const s = await beat(2329, { ...opts, gitStore: () => store });
  assert.match(String(s.store), /^4 empty object\(s\) \(.*, …\); the branches not read \(spawnSync git ETIMEDOUT\)$/);
  const loose = { empty: store.empty.slice(0, 1), broken: [], unread: null };
  assert.deepEqual((await beat(2329, { ...opts, gitStore: () => loose })).store, [`1 empty object(s) (${store.empty[0].path}); no branch broken`]);
  assert.deepEqual((await beat(2329, { ...opts, gitStore: () => ({ empty: [], broken: [], unread: null }) })).store, []);
  assert.equal(JSON.parse(fs.readFileSync(heartbeatFile(2329, dir), 'utf8')).gitStore, undefined, 'a store mended is gone from the next beat');
});

// protects: a doctor that fails or invents a row where there is no store to read (unit)
test('the doctor: no row with no root; a store that cannot be read is a warn, not read', () => {
  assert.deepEqual(doctorRows(null), []);
  const run = () => ({ status: 128, stdout: '', stderr: 'fatal: not a git repository\n' });
  const [row] = doctorRows('/nowhere', { run });
  assert.deepEqual([row.level, row.found, row.fix], ['warn', 'not read (fatal: not a git repository)', 'git -C /nowhere status says what git finds wrong there']);
  const relative = () => ({ status: 0, stdout: '.git\n', stderr: '' });
  assert.equal(doctorRows('/nowhere', { run: relative })[0].found, 'not read (git named no common folder)');
});
