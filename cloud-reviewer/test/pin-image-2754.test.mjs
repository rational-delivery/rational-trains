// @ts-check
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { hashes } from '../../ci/copy-integrity.mjs';
import { sha256 } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { TEST_CHECKOUT } from '../../lib/settings.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { cleanRelease, inputsOf, versionLabel } from '../job-sync.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-image-2754-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const LIMIT_MS = 120_000;
const scratch = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
/** @param {string} root @param {string} rel @param {string} text @param {number} [mode] */
function put(root, rel, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text, { mode });
}
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** @param {string} root */
function committed(root) {
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'as it is');
  return root;
}
/** @param {string} factory @param {string} to its tree as `git archive` ships it, under rational-trains/ */
const shipped = (factory, to) => (execFileSync('tar', ['-x', '-C', to], { input: execFileSync('git', ['-C', factory, 'archive', '--format=tar', `--prefix=${SYSTEM_FOLDER}/`, 'HEAD'], { maxBuffer: 1 << 28 }) }), to);

/** A product's checkout that holds `factory`'s release by its pin, laid. @param {string} factory @returns {string} */
function pinned(factory) {
  const version = fs.readFileSync(path.join(factory, 'VERSION'), 'utf8').trim();
  const home = scratch('home');
  const at = path.join(releasesDir(home), version);
  fs.mkdirSync(at, { recursive: true });
  shipped(factory, at);
  const manifest = JSON.stringify({ name: SYSTEM_FOLDER, version, tag: `v${version}`, commit: git(factory, 'rev-parse', 'HEAD'), files: Object.fromEntries(hashes(at)) });
  put(at, 'manifest.json', manifest);
  const root = scratch('product');
  put(root, '.gitignore', `${IGNORE_LINE}\n`);
  put(root, PIN_FILE, pinText({ release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE }));
  committed(root);
  lay(root, undefined, { home });
  return root;
}
const systemOf = (/** @type {string} */ root) => path.join(root, SYSTEM_FOLDER);

/** @param {Record<string, string>} [over] a small system of its own */
function small(over = {}) {
  const factory = scratch('factory');
  const files = { '.gitattributes': '**/test export-ignore\n', VERSION: '0.9.1\n', 'cloud-reviewer/review.mjs': 'export {};\n', 'cloud-reviewer/test/a.test.mjs': 'export {};\n', 'lib/system-root.mjs': 'export {};\n', 'lib/ünd.mjs': 'export const b = 1;\n', 'README.md': 'one\n', ...over };
  for (const [rel, text] of Object.entries(files)) put(factory, rel, text);
  put(factory, 'cloud-reviewer/deploy.sh', over['cloud-reviewer/deploy.sh'] ?? 'image_paths=("$rt/cloud-reviewer" "$rt/lib" "$rt/VERSION")\n', 0o755);
  return committed(factory);
}

// protects: the shared job deployed over and over by a pinned and a committed product of one release, each reading the other's as changed (integration)
test('[2754-0ca0e3] one release gives one inputs hash in the system, in a committed copy and in a pinned product', () => {
  const factory = small();
  const copy = committed(shipped(factory, scratch('copy')));
  const root = pinned(factory);
  assert.equal(git(root, 'ls-files', '--others', '--exclude-standard'), '', 'git lists none of the laid folder');
  assert.deepEqual([inputsOf(systemOf(copy)), inputsOf(systemOf(root))], [inputsOf(factory), inputsOf(factory)]);
  assert.match(git(factory, 'ls-tree', '-r', 'HEAD', 'cloud-reviewer/deploy.sh'), /^100755 /, 'an executable among them');
});

// protects: a changed reviewer read as unchanged, so the shared job never follows it (integration)
test('[2754-9243dc] two releases whose reviewers differ give two hashes in a pinned product', () => {
  const before = inputsOf(systemOf(pinned(small())));
  assert.notEqual(inputsOf(systemOf(pinned(small({ 'cloud-reviewer/review.mjs': 'export const changed = 1;\n' })))), before);
  assert.equal(inputsOf(systemOf(pinned(small({ 'README.md': 'two\n' })))), before, 'a file the image does not hold');
});

// protects: the hash of nothing, the same for every release (integration)
test("[2754-57c2bb] an empty list of inputs fails with the folder's name, committed, ignored by git or laid", () => {
  const nothing = { 'cloud-reviewer/deploy.sh': 'image_paths=("$rt/gone")\n' };
  const own = small(nothing);
  const ignored = scratch('ignored');
  put(ignored, '.gitignore', `${IGNORE_LINE}\n`);
  committed(shipped(small(), ignored));
  for (const rt of [own, systemOf(ignored), systemOf(pinned(small(nothing)))]) assert.throws(() => inputsOf(rt), { message: `none of the image's inputs is in ${rt}: there is nothing to hash` });
});

// protects: an uncommitted edit, or another tree under a release's VERSION, published as that release (integration)
test('the inputs are a release by its tag in the system and in a committed copy, and by the pin in a pinned product', () => {
  const factory = small();
  const copy = committed(shipped(factory, scratch('copy')));
  for (const [rt, top, tag] of [[factory, factory, 'v0.9.1'], [systemOf(copy), copy, 'rt-v0.9.1']]) {
    assert.deepEqual(cleanRelease(rt), { tag, release: null }, 'no such tag');
    git(top, 'tag', tag);
    assert.deepEqual(cleanRelease(rt), { tag, release: 'v0.9.1' });
    fs.appendFileSync(path.join(rt, 'cloud-reviewer/review.mjs'), '// mine\n');
    assert.throws(() => cleanRelease(rt), /uncommitted changes there in .*: commit them first/);
    git(top, 'commit', '-qam', 'mine');
    assert.deepEqual(cleanRelease(rt), { tag, release: null }, 'inputs other than the tag has');
  }
  const root = pinned(factory);
  assert.deepEqual(cleanRelease(systemOf(root)), { tag: 'v0.9.1', release: 'v0.9.1' });
  fs.appendFileSync(path.join(root, PIN_FILE), '# mine\n');
  assert.throws(() => cleanRelease(systemOf(root)), /^Error: rational-trains\.pin: uncommitted changes there in /, "the image's tag names a commit with another pin");
});

/** Artifact Registry as a folder of tag files that hold digests; EDIT is a file edited at the first call, and committed there with COMMIT. */
const GCLOUD = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const { REG, EDIT, COMMIT } = process.env;
const at = (tag) => REG + '/tag-' + tag;
const flag = (name) => args[args.indexOf(name) + 1];
const fail = (line) => (console.error('ERROR: ' + line), process.exit(1));
if (EDIT && !fs.existsSync(REG + '/calls')) {
  fs.appendFileSync(EDIT, '// mine\\n');
  if (COMMIT) require('node:child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'meanwhile']);
}
fs.appendFileSync(REG + '/calls', args.join(' ') + '\\n');
const call = args.slice(0, 3).join(' ');
if (args[0] === 'builds') fs.writeFileSync(at(flag('--substitutions').split(':').pop()), 'sha256:' + 'b'.repeat(64));
else if (call === 'artifacts tags create') fs.writeFileSync(at(args[3]), flag('--version'), { flag: 'wx' });
else if (call === 'artifacts docker images') {
  const tag = at(args[4].split(':').pop());
  fs.existsSync(tag) ? process.stdout.write(fs.readFileSync(tag, 'utf8')) : fail('NOT_FOUND');
} else if (call === 'run jobs deploy') fs.writeFileSync(REG + '/model', /REVIEW_MODEL=(.*)$/.exec(flag('--set-env-vars'))[1]);
else if (!fs.existsSync(REG + '/model')) fail('Cannot find job');
else console.log(JSON.stringify({ spec: { template: { spec: { template: { spec: { containers: [{ env: [{ name: 'REVIEW_MODEL', value: fs.readFileSync(REG + '/model', 'utf8') }] }] } } } } } }));
`;

/** The laid deploy.sh, from the product's root. @param {string} root @param {string} reg @param {Record<string, string>} [env] */
function deploy(root, reg, env = {}) {
  const home = scratch('deploy');
  put(home, 'bin/gcloud', GCLOUD, 0o755);
  fs.rmSync(path.join(reg, 'calls'), { force: true });
  const r = spawnSync('bash', [path.join(SYSTEM_FOLDER, 'cloud-reviewer/deploy.sh'), 'gemini'], { cwd: root, encoding: 'utf8', timeout: LIMIT_MS, env: { PATH: `${home}/bin:${process.env.PATH}`, HOME: home, TMPDIR: home, RT_QUALITY_OFF: '1', [TEST_CHECKOUT]: root, ...NAMES_ENV, REG: reg, ...env } });
  const calls = fs.existsSync(path.join(reg, 'calls')) ? fs.readFileSync(path.join(reg, 'calls'), 'utf8').trim().split('\n') : [];
  return { status: r.status, out: r.stdout + r.stderr, calls, named: (/** @type {string} */ start) => calls.filter((c) => c.startsWith(start)) };
}

/** @type {string | undefined} */
let system;
/** This system, committed once as its release. */
function wholeSystem() {
  if (!system) {
    system = copySystem(scratch('system'), { tests: false });
    fs.chmodSync(path.join(system, 'cloud-reviewer/deploy.sh'), 0o755);
    committed(system);
  }
  return system;
}

// protects: an edited file built into an image that carries a release's tag (process)
test('[2754-6279dd] an edited file in the laid folder stops the deploy with its path, before gcloud is called at all, and before the upload where the edit came later', () => {
  const root = pinned(wholeSystem());
  const file = path.join(systemOf(root), 'cloud-reviewer/review.mjs');
  const late = deploy(root, scratch('reg'), { EDIT: file });
  assert.equal(late.status, 1, late.out);
  assert.match(late.out, /changed rational-trains\/cloud-reviewer\/review\.mjs/);
  assert.deepEqual([late.named('builds'), late.named('run jobs deploy')], [[], []], 'nothing uploaded, nothing deployed');
  assert.notEqual(late.calls.length, 0);

  const early = deploy(root, scratch('reg'));
  assert.equal(early.status, 1, early.out);
  assert.match(early.out, /changed rational-trains\/cloud-reviewer\/review\.mjs; to put them right: rt lay/);
  assert.deepEqual(early.calls, []);
});

// protects: inputs committed while the job is read, built under the earlier commit's tag and hash (process)
test('a commit of other inputs after the deploy began stops it before the upload', () => {
  const root = committed(shipped(wholeSystem(), scratch('copy')));
  const r = deploy(root, scratch('reg'), { EDIT: path.join(systemOf(root), 'cloud-reviewer/review.mjs'), COMMIT: '1' });
  assert.equal(git(root, 'rev-list', '--count', 'HEAD'), '2', r.out);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /the image's inputs changed since this deploy began: nothing was built or deployed/);
  assert.deepEqual([r.named('builds'), r.named('run jobs deploy')], [[], []]);
});

// protects: a pinned product's image left without its version, so each product builds the release again (process)
test("[2754-2f0035] from a pinned product the image gets its version tag, and a published digest is deployed as it is", () => {
  const factory = wholeSystem();
  const root = pinned(factory);
  const version = fs.readFileSync(path.join(factory, 'VERSION'), 'utf8').trim();
  const reg = scratch('reg');
  const first = deploy(root, reg);
  assert.equal(first.status, 0, first.out);
  assert.match(first.named('builds')[0] ?? '', new RegExp(`^builds submit ${SYSTEM_FOLDER} .*gemini-reviewer:${git(root, 'rev-parse', '--short', 'HEAD')} `), "the laid folder, tagged by the product's commit");
  const digest = `sha256:${'b'.repeat(64)}`;
  assert.match(first.named('artifacts tags create').join('\n'), new RegExp(`^artifacts tags create v${version.replaceAll('.', '\\.')} .* --version ${digest} --quiet$`));
  assert.match(first.named('run jobs deploy')[0] ?? '', new RegExp(`--image \\S+@${digest} --labels rt-version=${versionLabel(version)},rt-inputs=${inputsOf(factory)} `));

  put(root, 'app.txt', 'another commit\n');
  git(root, 'add', 'app.txt');
  git(root, 'commit', '-qm', 'another');
  const again = deploy(root, reg);
  assert.equal(again.status, 0, again.out);
  assert.deepEqual([again.named('builds'), again.named('artifacts tags create')], [[], []], 'nothing built or tagged again');
  assert.match(again.named('run jobs deploy')[0] ?? '', new RegExp(`--image \\S+@${digest} `));
});
