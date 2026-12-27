// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { LAID_MANIFEST, sha256 } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';
import { copied, filesOf, machine, packed, pinned, put, run, scratch } from './fixtures/pinned-product.mjs';

const on = machine();
const FLAGS = `${SYSTEM_FOLDER}/ci/flag-context.json`;
const RUNNER = `${SYSTEM_FOLDER}/ci/run-tests.sh`;
/** @param {string} root */
const listed = (root) => execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean);
/** @param {string} root */
const laid = (root) => (lay(root, on.pin, { home: on.home }), root);
/** @param {string} root @param {string[]} rels */
const sums = (root, rels) => Object.fromEntries(rels.map((rel) => [rel, sha256(fs.readFileSync(path.join(root, rel)))]));

// protects: a test run whose tree lacks the system, or holds a file of it that is not the release's (process)
test("[2753-5416f6] a bundle packed with no laid folder holds the pin and every file of the release, after the product's and before the launcher's own", async () => {
  const root = pinned(on.pin);
  assert.equal(fs.existsSync(path.join(root, SYSTEM_FOLDER)), false);
  const bundle = await packed(on, root, { [FLAGS]: '{}' }, path.join(on.at, SYSTEM_FOLDER));
  assert.equal(bundle.status, 0, bundle.out);
  assert.ok(bundle.to);
  assert.deepEqual(sums(bundle.to, Object.keys(on.files)), on.files);
  assert.equal(sha256(fs.readFileSync(path.join(bundle.to, LAID_MANIFEST))), on.pin.manifest);
  assert.equal(fs.readFileSync(path.join(bundle.to, PIN_FILE), 'utf8'), pinText(on.pin));
  assert.deepEqual(bundle.names, [...listed(root), LAID_MANIFEST, ...Object.keys(on.files), FLAGS]);
  assert.equal(fs.statSync(path.join(bundle.to, SYSTEM_FOLDER, 'ci/cloud-test.sh')).mode & 0o111, 0o111);
});

// protects: a run green over a file somebody edited in the laid folder, or over a file they added there (process)
test('[2753-c36966] an edited and an added file of the laid folder go up as the release has them, and each is named', async () => {
  const root = laid(pinned(on.pin));
  fs.appendFileSync(path.join(root, RUNNER), 'exit 0\n');
  put(root, { [`${SYSTEM_FOLDER}/ci/mine.mjs`]: 'mine\n' });
  const bundle = await packed(on, root);
  assert.equal(bundle.status, 0, bundle.out);
  assert.match(bundle.out, new RegExp(`^ {3}changed ${RUNNER}$`, 'm'));
  assert.match(bundle.out, new RegExp(`^ {3}added ${SYSTEM_FOLDER}/ci/mine\\.mjs$`, 'm'));
  assert.ok(bundle.to);
  assert.deepEqual(filesOf(bundle.to), [...listed(root), LAID_MANIFEST, ...Object.keys(on.files)].sort());
  assert.deepEqual(sums(bundle.to, [RUNNER]), { [RUNNER]: on.files[RUNNER] });
});

// protects: a build submitted, and paid for, with no system in it or with another release's (process)
test('[2753-02f3a4] a digest that differs, a release that cannot be fetched and a missing launcher each stop the run before any build', async () => {
  const other = { ...on.pin, manifest: 'f'.repeat(64) };
  const absent = { ...other, release: '0.9.2' };
  const bootstrap = ['bash', `${SYSTEM_FOLDER}/ci/cloud-test.sh`, '--no-local-static'];
  for (const [pin, why] of /** @type {[typeof other, RegExp][]} */ ([
    [other, /the installed release 0\.9\.1 is not the one rational-trains\.pin names/],
    [absent, /release 0\.9\.2 is not installed: \S/],
  ])) {
    const root = laid(pinned(on.pin));
    put(root, { [PIN_FILE]: pinText(pin) });
    const stopped = await run(on, root, bootstrap, { RT_GCP_PROJECT: 'example-project' });
    assert.deepEqual([stopped.status, stopped.calls], [1, []], stopped.out);
    assert.match(stopped.out, why);
    const bundle = await packed(on, root);
    assert.deepEqual([bundle.status, bundle.to], [1, null], bundle.out);
    const last = bundle.out.trimEnd().split('\n').at(-1) ?? '';
    assert.ok(last.startsWith(`!! release ${pin.release}, which rational-trains.pin names, is not packed: `), last);
    assert.match(last, why);
  }

  const root = laid(pinned(on.pin));
  const none = await run({ ...on, home: scratch('home') }, root, bootstrap, { RT_GCP_PROJECT: 'example-project' });
  assert.deepEqual([none.status, none.calls], [1, []]);
  assert.match(none.out, /^!! rt, .* is not in ~\/\.local\/bin: install it with sh rational-trains\/bin\/install\.sh\n$/);

  put(root, { [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' });
  const malformed = await packed(on, root);
  assert.deepEqual([malformed.status, malformed.to], [1, null]);
  assert.match(malformed.out, /^!! rational-trains\.pin, line 1: RT_PIN_RELEASE is not v<x\.y\.z>/m);
});

// protects: a product with a committed copy, or this repository, tested on another set of files than before the pin (process)
test("[2753-6ef192] a committed copy's bundle, and the system's own, are git's files and the launcher's, in that order", async () => {
  const copy = copied(on);
  put(copy, { 'notes.md': 'not tracked\n', 'rational-trains.env': 'RT_GCP_PROJECT=none\n' });
  const bundle = await packed(on, copy, { [FLAGS]: '{}' });
  assert.deepEqual([bundle.status, bundle.out], [0, '']);
  const files = listed(copy);
  assert.ok(files.includes('notes.md') && files.includes(RUNNER) && !files.includes('rational-trains.env'));
  assert.deepEqual([...bundle.names].sort(), [...files, FLAGS].sort());
  assert.equal(bundle.names.at(-1), FLAGS);

  const system = copySystem(path.join(scratch('system'), 'system'), { tests: false });
  // A pin left at the system's own root names nothing: that checkout runs its own tree.
  put(system, { [PIN_FILE]: pinText(on.pin) });
  execFileSync('git', ['init', '-q', system]);
  execFileSync('git', ['-C', system, 'add', '-A']);
  const own = await packed(on, system, {}, system);
  assert.deepEqual([own.status, own.out], [0, '']);
  assert.deepEqual([...own.names].sort(), listed(system).sort());
});

// protects: a runner image built again for every product that moves to a pin, or one image for two sets of inputs (process)
test("[2753-4ebfaf] the runner's tag is one for the committed copy and the pin of one release", () => {
  const tagOf = (/** @type {string} */ root) => {
    const r = spawnSync(process.execPath, [`${SYSTEM_FOLDER}/ci/runner-tag.mjs`], { cwd: root, env: { ...process.env, HOME: on.home, RT_TEST_REAL_HOME: on.home }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const tag = tagOf(copied(on));
  assert.match(tag, /^\S+$/);
  assert.equal(tagOf(laid(pinned(on.pin))), tag);
  const more = laid(pinned(on.pin));
  put(more, { 'package.json': '{ "name": "blank-product", "dependencies": { "left-pad": "1.3.0" } }\n' });
  assert.notEqual(tagOf(more), tag);
});

// protects: a call with a missing option taken for a checkout with nothing to add (process)
test('pack-release.mjs without its options is a usage error', () => {
  const r = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/pack-release.mjs'), '--root', on.home], { encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout, r.stderr], [2, '', 'usage: node ci/pack-release.mjs --root <dir> --list <file>\n']);
});

// protects: this release's packer listing a folder nobody checked, or adding files to a product that is on no pin (process)
test("pack-release.mjs lists a pinned product's checked release and its manifest, nothing for a copy, and stops where the release cannot be laid", () => {
  const list = path.join(scratch('list'), 'release');
  const pack = (/** @type {string} */ root) => {
    fs.rmSync(list, { force: true });
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/pack-release.mjs'), '--root', root, '--list', list], { env: { ...process.env, HOME: on.home, RT_TEST_REAL_HOME: on.home }, encoding: 'utf8' });
    return { status: r.status, err: r.stderr, files: fs.existsSync(list) ? fs.readFileSync(list, 'utf8').split('\0').filter(Boolean) : null };
  };
  const all = [LAID_MANIFEST, ...Object.keys(on.files)];
  const root = laid(pinned(on.pin));
  assert.deepEqual(pack(root), { status: 0, err: '', files: all });
  fs.appendFileSync(path.join(root, RUNNER), 'exit 0\n');
  const again = pack(root);
  assert.deepEqual([again.status, again.files], [0, all]);
  assert.match(again.err, new RegExp(`^ {3}changed ${RUNNER}$`, 'm'));
  assert.deepEqual(sums(root, [RUNNER]), { [RUNNER]: on.files[RUNNER] });

  assert.deepEqual(pack(copied(on)), { status: 0, err: '', files: [] });

  put(root, { [PIN_FILE]: pinText({ ...on.pin, manifest: 'f'.repeat(64) }) });
  const refused = pack(root);
  assert.deepEqual([refused.status, refused.files], [1, null]);
  assert.match(refused.err, /^!! release 0\.9\.1, which rational-trains\.pin names, is not packed: the installed release 0\.9\.1 is not the one [^\n]+\n$/);
});
