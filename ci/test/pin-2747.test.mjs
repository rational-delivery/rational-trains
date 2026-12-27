import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { problems } from '../public-paths.mjs';
import { isCopy } from '../static/ratchet.mjs';
import { IGNORE_LINE, parsePin, PIN_FILE, pinText, readPin } from '../../lib/pin.mjs';
import { applyHook, COPIED, copyDir, hookPlan } from '../../lib/session-hook-install.mjs';
import { COPY_FILE, copyPrefix, inCopy, installationOf, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

const PIN = Object.freeze({ release: '0.8.11', manifest: '0123456789abcdef'.repeat(4), source: 'example-owner/example-repo' });
const RELEASE = 'RT_PIN_RELEASE=v0.8.11';
const MANIFEST = `RT_PIN_MANIFEST=sha256:${PIN.manifest}`;
const SOURCE = 'RT_PIN_SOURCE=example-owner/example-repo';
const TEXT = `${RELEASE}\n${MANIFEST}\n${SOURCE}\n`;
const FOLDER = `${SYSTEM_FOLDER}/`;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [files] */
function tree(t, files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-2747-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
  return dir;
}
/** @param {string} dir @param {string} rel @param {string} text */
function put(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}
const systemText = (/** @type {string} */ rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');

// protects: a pin that names no one release read as one, and a refusal that leaves its reader without the key (unit)
test('[2747-01cecc] parsePin reads the three keys, and refuses any other pin by its key, never showing the value', () => {
  assert.deepEqual(parsePin(`# the release this product runs\n\n${TEXT}`), PIN);
  assert.deepEqual(parsePin(`${SOURCE}\n${MANIFEST}\nRT_PIN_RELEASE=v0.8.11.2`), { ...PIN, release: '0.8.11.2' });
  /** @type {[string, string, RegExp][]} */
  const refused = [
    ['no release', `${MANIFEST}\n${SOURCE}\n`, /RT_PIN_RELEASE is missing/],
    ['no manifest', `${RELEASE}\n${SOURCE}\n`, /RT_PIN_MANIFEST is missing/],
    ['no source', `${RELEASE}\n${MANIFEST}\n`, /RT_PIN_SOURCE is missing/],
    ['an empty file', '', /RT_PIN_RELEASE is missing/],
    ['a repeated key', `${TEXT}${SOURCE}\n`, /line 4: RT_PIN_SOURCE is there twice/],
    ['an unknown key', `${TEXT}RT_PIN_CHANNEL=s3cret\n`, /line 4: RT_PIN_CHANNEL is not one of its keys/],
    ['no release but a word', TEXT.replace('v0.8.11', 'latest'), /RT_PIN_RELEASE is not v<x\.y\.z>/],
    ['a release without its v', TEXT.replace('v0.8.11', '0.8.11'), /RT_PIN_RELEASE is not v<x\.y\.z>/],
    ['a short digest', TEXT.replace(PIN.manifest, PIN.manifest.slice(1)), /RT_PIN_MANIFEST is not sha256:<64/],
    ['a digest without its kind', TEXT.replace('sha256:', ''), /RT_PIN_MANIFEST is not sha256:<64/],
    ['a source with no owner', TEXT.replace('example-owner/', ''), /RT_PIN_SOURCE is not owner\/name/],
    ['a source that climbs', TEXT.replace('example-repo', '..'), /RT_PIN_SOURCE is not owner\/name/],
    ['a note after a value', TEXT.replace('example-repo', 'example-repo # s3cret'), /RT_PIN_SOURCE is not owner\/name/],
    ['a line of no key', `${TEXT}s3cret\n`, /line 4: not a KEY=value line/],
  ];
  for (const [why, text, message] of refused) {
    assert.throws(() => parsePin(text), (/** @type {any} */ e) => e.message.startsWith(PIN_FILE) && message.test(e.message) && !/s3cret|latest|0123456789/.test(e.message), why);
  }
});

// protects: a writer whose pin its own reader refuses, or whose keys move about in an update's diff (unit)
test('pinText writes the keys in one order, parsePin reads them back, and a pin it would refuse is never written', () => {
  assert.equal(pinText(PIN), TEXT);
  assert.deepEqual(parsePin(pinText({ ...PIN, release: '1.2.3.4' })), { ...PIN, release: '1.2.3.4' });
  assert.throws(() => pinText({ ...PIN, release: 'v0.8.11' }), /RT_PIN_RELEASE is not/);
  assert.throws(() => pinText({ ...PIN, source: `a/b\n${RELEASE}` }), /RT_PIN_RELEASE is there twice/);
  assert.equal(IGNORE_LINE, '/rational-trains/');
});

// protects: a commit git cannot read taken for one with no pin, and a hook's GIT_DIR answering for another repository (integration)
test("[2747-2a76b9] readPin reads the checkout's pin and a commit's, null only where the file is not there, and throws where it is unread", (t) => {
  const dir = tree(t);
  const git = (/** @type {string[]} */ ...args) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'no pin');
  const before = git('rev-parse', 'HEAD');
  assert.equal(readPin(dir), null);
  put(dir, PIN_FILE, TEXT);
  assert.deepEqual(readPin(dir), PIN);
  assert.equal(readPin(dir, { ref: 'HEAD' }), null, 'not in the commit yet');
  git('add', PIN_FILE);
  git('commit', '-q', '-m', 'a pin');
  put(dir, PIN_FILE, TEXT.replace('v0.8.11', 'v0.8.12'));
  assert.deepEqual([readPin(dir)?.release, readPin(dir, { ref: 'HEAD' })?.release, readPin(dir, { ref: before })], ['0.8.12', '0.8.11', null]);

  assert.throws(() => readPin(dir, { ref: 'no-such-ref' }), /rational-trains\.pin at no-such-ref cannot be read: fatal: .*no-such-ref/);
  assert.throws(() => readPin(dir, { ref: '--name-only' }), /cannot be read/, 'a ref that reads as an option');
  assert.throws(() => readPin(tree(t), { ref: 'HEAD' }), /cannot be read: fatal: not a git repository/);
  put(dir, PIN_FILE, 'RT_PIN_RELEASE=latest\n');
  assert.throws(() => readPin(dir), /RT_PIN_RELEASE is not/);
  fs.rmSync(path.join(dir, PIN_FILE));
  fs.mkdirSync(path.join(dir, PIN_FILE));
  assert.throws(() => readPin(dir), /EISDIR/);

  const { GIT_DIR } = process.env;
  t.after(() => (GIT_DIR === undefined ? delete process.env.GIT_DIR : (process.env.GIT_DIR = GIT_DIR)));
  process.env.GIT_DIR = path.join(tree(t), '.git');
  assert.equal(readPin(dir, { ref: 'HEAD' })?.release, '0.8.11');
});

// protects: a pinned product taken for a copy, or for none before its folder is laid (integration)
test("[2747-18f256] installationOf tells the system's tree, a copy, a pin laid or not or beside an old record, and none", (t) => {
  const mark = { 'lib/system-root.mjs': '' };
  const laid = { 'rational-trains/lib/system-root.mjs': '', 'rational-trains/VERSION': '0.8.10\n' };
  const record = { [COPY_FILE]: 'source o/r\ncommit abc1234\n' };
  const pinned = { kind: 'pin', release: '0.8.11', pin: PIN };
  /** @type {[string, Record<string, string>, unknown][]} */
  const cases = [
    ["the system's own tree", { ...mark, VERSION: '0.8.11\n' }, { kind: 'own', release: '0.8.11' }],
    ['its VERSION unread', { ...mark, VERSION: 'soon\n' }, { kind: 'own', release: null }],
    ['a copy', { ...laid, ...record, VERSION: '3.1.0\n' }, { kind: 'copy', release: '0.8.10' }],
    ['a record whose folder is gone', record, { kind: 'copy', release: null }],
    ['a pin laid', { ...laid, [PIN_FILE]: TEXT }, pinned],
    ['a pin not laid', { [PIN_FILE]: TEXT, VERSION: '3.1.0\n' }, pinned],
    ['a pin beside an old record', { ...laid, ...record, [PIN_FILE]: TEXT }, pinned],
    ['neither', { VERSION: '3.1.0\n' }, null],
  ];
  for (const [why, files, want] of cases) assert.deepEqual(installationOf(tree(t, files)), want, why);
  assert.throws(() => installationOf(tree(t, { ...laid, ...record, [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' })), /RT_PIN_RELEASE is not/, 'never the copy instead');
  assert.equal(installationOf(systemRoot())?.kind, 'own');
});

// protects: a pinned product measuring the laid system as its own code, and every tool stopped at load by a malformed pin (integration)
test('[2747-6439e0] with a pin and no record rational-trains/ is the copy, by the presence of the file alone', (t) => {
  const dir = tree(t, { [PIN_FILE]: TEXT });
  assert.equal(copyPrefix({ root: dir, prefix: FOLDER }), FOLDER);
  assert.equal(isCopy({ root: dir, systemDir: SYSTEM_FOLDER }), true);
  assert.equal(inCopy('rational-trains/lib/a.mjs', copyPrefix({ root: dir, prefix: FOLDER })), true);
  assert.equal(copyPrefix({ root: dir, prefix: '' }), null, 'the system at the root is never a copy');
  put(dir, PIN_FILE, 'not a pin\n');
  assert.equal(copyPrefix({ root: dir, prefix: FOLDER }), FOLDER, 'a malformed pin stops no module that loads');
  fs.rmSync(path.join(dir, PIN_FILE));
  assert.deepEqual([copyPrefix({ root: dir, prefix: FOLDER }), isCopy({ root: dir, systemDir: SYSTEM_FOLDER })], [null, false]);
});

// protects: every session's hook stopped by a module its installed copy does not carry (process)
test("[2747-43b257] the session hook's installed copy starts with COPIED's files alone, and one without lib/pin.mjs is written again", (t) => {
  const home = tree(t);
  const plan = () => hookPlan({ env: { HOME: home }, home, schedule: '', repo: { checkout: home, follows: true } });
  applyHook(plan());
  const dir = copyDir(home);
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
  assert.deepEqual(files.toSorted(), [...COPIED].toSorted());
  assert.equal(plan().copy, 'keep');
  const start = () => spawnSync(process.execPath, [path.join(dir, 'lib/session-hook.mjs'), '--session-start'], { cwd: home, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home }, input: '{}' });
  const ran = start();
  assert.deepEqual([ran.status, ran.stderr], [0, '']);
  fs.rmSync(path.join(dir, 'lib/pin.mjs'));
  assert.match(start().stderr, /ERR_MODULE_NOT_FOUND/, 'the check would see a missing module');
  assert.equal(plan().copy, 'write');
});

/** @param {string} start @returns {string[]} the modules `start` imports statically, itself first */
function closure(start) {
  const seen = new Set([start]);
  for (const rel of seen) for (const [, spec] of systemText(rel).matchAll(/^(?:import|export)\b[^;]*? from '(\.[^']+)'/gm)) seen.add(path.posix.join(path.posix.dirname(rel), spec));
  return [...seen];
}

// protects: a product's own type check failing on a module of the system it compiles (process)
test("[2747-14c27f] system-root.mjs's import closure passes the public-paths check and a product's type check, which has no Node types", (t) => {
  assert.deepEqual(closure('lib/system-root.mjs').toSorted(), ['lib/pin.mjs', 'lib/release.mjs', 'lib/system-root.mjs']);
  assert.deepEqual(problems(), []);

  const compiled = closure('ci/flag-context.mjs');
  const dir = tree(t, Object.fromEntries(compiled.map((rel) => [FOLDER + rel, systemText(rel)])));
  put(dir, 'tsconfig.json', JSON.stringify({ compilerOptions: { allowJs: true, checkJs: false, strict: true, noEmit: true, target: 'es2023', module: 'esnext', moduleResolution: 'bundler', types: [] }, include: ['src'] }));
  put(dir, 'src/flags.test.js', "// @ts-check\nimport { deploymentRepo } from '../rational-trains/ci/flag-context.mjs';\nimport { systemPrefix } from '../rational-trains/lib/system-root.mjs';\n\nexport const seen = [deploymentRepo, systemPrefix];\n");
  const check = () => spawnSync(process.execPath, [path.join(systemRoot(), 'node_modules/typescript/bin/tsc'), '-p', dir, '--pretty', 'false', '--listFiles'], { cwd: dir, encoding: 'utf8' });
  const passed = check();
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  for (const rel of compiled) assert.ok(passed.stdout.includes(`/${FOLDER}${rel}\n`), `tsc read ${rel}`);
  put(dir, `${FOLDER}lib/pin.mjs`, `// @ts-check\n${systemText('lib/pin.mjs')}`);
  assert.match(check().stdout, /lib\/pin\.mjs\(\d+,\d+\): error TS/, 'the fixture sees a module that is checked');
});
