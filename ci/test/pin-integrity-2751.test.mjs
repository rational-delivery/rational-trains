// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { check, COPY_FILE, formatRecord, hashes, integrityLines, LAUNCHER_FILES } from '../copy-integrity.mjs';
import { refresh, Refused } from '../copy-refresh.mjs';
import { summarise, summaryLines } from '../report.mjs';
import { CHECKS } from '../system-smoke.mjs';
import { LAID_MANIFEST, sha256 } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';
import { options, product, side, summaryEnv, tmp } from './run-side.mjs';

const LIMIT_MS = 120_000;
const COMMIT = 'c0ffee1234567';
const FILES = Object.freeze({ VERSION: '0.9.1\n', 'bin/rt': '#!/bin/sh\n', 'lib/a.mjs': 'export const a = 1;\n', 'lib/deep/b.mjs': 'export const b = 1;\n' });

/** @param {string} root @param {string} rel @param {string} [text] */
function put(root, rel, text = 'mine\n') {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** @param {string} version @param {Record<string, string>} files */
const manifestText = (version, files) => `${JSON.stringify({ name: SYSTEM_FOLDER, version, tag: `v${version}`, commit: COMMIT, files }, null, 2)}\n`;
/** @param {string} version @param {string} manifest */
const pinOf = (version, manifest) => ({ release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE });

/** A checkout whose pin names a release installed under `home`, its folder ignored by git and not laid yet. */
function checkout() {
  const home = tmp('rt-2751-home-');
  const at = path.join(releasesDir(home), '0.9.1');
  for (const [rel, text] of Object.entries(FILES)) put(at, `${SYSTEM_FOLDER}/${rel}`, text);
  const manifest = manifestText('0.9.1', Object.fromEntries(Object.entries(FILES).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, sha256(text)])));
  put(at, 'manifest.json', manifest);
  const pin = pinOf('0.9.1', manifest);
  const root = tmp('rt-2751-product-');
  put(root, '.gitignore', `${IGNORE_LINE}\n`);
  put(root, PIN_FILE, pinText(pin));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'the pin');
  return { root, pin, home };
}
/** It, laid. */
function laid() {
  const made = checkout();
  lay(made.root, made.pin, { home: made.home });
  return made;
}

/** A tool of ci/ as a command. @param {string} tool @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
function command(tool, args, env = process.env) {
  const r = spawnSync(process.execPath, [path.join(systemRoot(), 'ci', tool), ...args], { env, encoding: 'utf8', timeout: LIMIT_MS });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
/** Every file outside .git with its bytes. @param {string} root */
const tree = (root) => /** @type {string[]} */ (fs.readdirSync(root, { recursive: true })).filter((f) => !f.startsWith('.git/') && fs.statSync(path.join(root, f)).isFile()).sort().map((f) => `${f} ${sha256(fs.readFileSync(path.join(root, f)))}`);

const OF = `4 files of 0.9.1 from ${PUBLIC_SOURCE}, as rational-trains.pin names`;
const PINNED = Object.freeze({ pinned: true, release: '0.9.1', source: PUBLIC_SOURCE });

// protects: a pinned product's gate green over a folder that is edited, added to, short or not there (process)
test('[2751-e819ca] a pinned checkout is ok when laid, and fails by the name of an edited, an added or a missing file, and when not laid', () => {
  const { root, pin, home } = checkout();
  assert.deepEqual(check(root), { state: 'failed', ...PINNED, reason: 'rational-trains/ is not laid: rt lay' });
  assert.deepEqual(command('copy-integrity.mjs', ['--check', '--root', root]), { code: 1, out: 'copy integrity: FAILED, rational-trains/ is not laid: rt lay\n', err: '' });

  lay(root, pin, { home });
  assert.equal(git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '--', SYSTEM_FOLDER), '', 'git lists none of it');
  assert.deepEqual(check(root), { state: 'ok', ...PINNED, commit: COMMIT, files: 4, changed: [], added: [], missing: [] });
  assert.deepEqual(command('copy-integrity.mjs', ['--check', '--root', root]), { code: 0, out: `copy integrity: ok, ${OF}\n`, err: '' });

  const file = path.join(root, SYSTEM_FOLDER, 'lib/a.mjs');
  /** @param {string} counts @param {string} line */
  const fails = (counts, line) => assert.deepEqual(command('copy-integrity.mjs', ['--check', '--root', root]), { code: 1, out: `copy integrity: FAILED, rational-trains/ differs from its pin (${OF}): ${counts}\n   ${line}\n   to put them right: rt lay\n`, err: '' });
  fs.appendFileSync(file, '// mine\n');
  fails('1 changed, 0 added, 0 missing', 'changed rational-trains/lib/a.mjs');
  fs.rmSync(file);
  fails('0 changed, 0 added, 1 missing', 'missing rational-trains/lib/a.mjs');
  put(root, `${SYSTEM_FOLDER}/lib/a.mjs`, FILES['lib/a.mjs']);
  put(root, `${SYSTEM_FOLDER}/notes/keep.md`);
  fails('0 changed, 1 added, 0 missing', 'added rational-trains/notes/keep.md');

  for (let i = 10; i < 31; i++) put(root, `${SYSTEM_FOLDER}/notes/${i}.md`);
  const lines = integrityLines(check(root));
  assert.deepEqual([lines.length, ...lines.slice(-2)], [23, '   … and 2 more added', '   to put them right: rt lay']);
});

// protects: a pin that does not read taken for no pin, which is `absent` and passes (integration)
test('a malformed pin fails with its line, and a product with neither file, or the system itself, is absent', () => {
  const { root, pin } = laid();
  put(root, PIN_FILE, pinText(pin).replace('v0.9.1', 'latest'));
  assert.deepEqual(integrityLines(check(root)), ['copy integrity: FAILED, rational-trains.pin, line 1: RT_PIN_RELEASE is not v<x.y.z> or v<x.y.z.w>: put it right, then rt lay']);
  fs.rmSync(path.join(root, PIN_FILE));
  assert.deepEqual(check(root), { state: 'absent' });
  assert.deepEqual(check(systemRoot()), { state: 'absent' });
});

// protects: a cloud run that needs git or an installed release to check the folder, or that passes a file a branch added (process)
test("[2751-c20f2e] with no .git, no git and no installed release, the launcher's own files beside it are ok, and one more file fails", () => {
  const { root } = laid();
  fs.rmSync(path.join(root, '.git'), { recursive: true });
  for (const rel of LAUNCHER_FILES) put(root, rel, '{}');
  put(root, `${SYSTEM_FOLDER}/ci/static-adapters.json`, JSON.stringify({ files: ['ours.mjs'] }));
  put(root, `${SYSTEM_FOLDER}/ci/static-adapters/ours.mjs`);
  put(root, `${SYSTEM_FOLDER}/node_modules/x/index.js`);
  const bare = tmp('rt-2751-bare-');
  const run = () => command('copy-integrity.mjs', ['--check', '--root', root], { PATH: bare, HOME: bare });
  assert.deepEqual(run(), { code: 0, out: `copy integrity: ok, ${OF}\n`, err: '' });

  for (const rel of ['ci/static-adapters/theirs.mjs', 'ci/more.json']) {
    put(root, `${SYSTEM_FOLDER}/${rel}`);
    const { code, out } = run();
    assert.deepEqual([code, out.split('\n').slice(1, -1)], [1, [`   added ${SYSTEM_FOLDER}/${rel}`, '   to put them right: rt lay']]);
    fs.rmSync(path.join(root, SYSTEM_FOLDER, rel));
  }
  assert.equal(run().code, 0);
});

// protects: a record left from before the pin deciding for the pin, either way (integration)
test('[2751-7f98a6] with a rational-trains.copy left beside the pin, the pin decides', () => {
  const { root, pin } = laid();
  const there = new Map(Object.keys(FILES).map((rel) => [`${SYSTEM_FOLDER}/${rel}`, sha256('as it was\n')]));
  put(root, COPY_FILE, formatRecord({ source: 'example-owner/example-repo', commit: 'abcdef1', files: there }));
  assert.deepEqual([check(root).state, check(root).source, check(root).commit], ['ok', PUBLIC_SOURCE, COMMIT], "the record's files are another release's");

  fs.appendFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'mine\n');
  const now = new Map([...Object.keys(FILES).map((rel) => `${SYSTEM_FOLDER}/${rel}`), LAID_MANIFEST].map((rel) => [rel, sha256(fs.readFileSync(path.join(root, rel)))]));
  put(root, COPY_FILE, formatRecord({ source: 'example-owner/example-repo', commit: 'abcdef1', files: now }));
  assert.deepEqual([check(root).state, check(root).changed], ['failed', ['rational-trains/VERSION']], 'the record vouches for the edit');
  put(root, PIN_FILE, `${pinText(pin)}mine\n`);
  assert.match(check(root).reason ?? '', /^rational-trains\.pin, line 4: not a KEY=value line/, 'a malformed pin never falls back to it');
});

// protects: an edit that vouches for itself in the folder's own manifest (integration)
test("[2751-ba8890] a manifest edited together with a file fails on the pin's digest", () => {
  const { root } = laid();
  fs.appendFileSync(path.join(root, SYSTEM_FOLDER, 'lib/a.mjs'), '// mine\n');
  const manifest = path.join(root, LAID_MANIFEST);
  const edited = fs.readFileSync(manifest, 'utf8').replace(sha256(FILES['lib/a.mjs']), sha256(`${FILES['lib/a.mjs']}// mine\n`));
  assert.notEqual(edited, fs.readFileSync(manifest, 'utf8'));
  fs.writeFileSync(manifest, edited);
  const failed = ['copy integrity: FAILED, rational-trains/manifest.json is not the one rational-trains.pin names, or is not there: rt lay'];
  assert.deepEqual([check(root).state, integrityLines(check(root))], ['failed', failed]);
  fs.rmSync(manifest);
  assert.deepEqual(integrityLines(check(root)), failed);
});

// protects: a tracked record or a copy written over a laid folder, by which two files say which release runs (process)
test('[2751-ba7a24] --write and a refresh are refused in a pinned product, laid, not laid or malformed, with nothing written or fetched', () => {
  const malformed = laid();
  put(malformed.root, PIN_FILE, 'mine\n');
  for (const [name, { root }] of Object.entries({ laid: laid(), 'not laid': checkout(), malformed })) {
    const before = tree(root);
    const written = command('copy-integrity.mjs', ['--write', '--source', PUBLIC_SOURCE, '--commit', COMMIT, '--root', root]);
    assert.deepEqual([written.code, written.out], [1, ''], name);
    assert.match(written.err, /^rational-trains\.pin is this product's record, so no rational-trains\.copy is written: .*rt upgrade/, name);

    /** @type {string[][]} */
    const asked = [];
    const gh = (/** @type {string[]} */ args) => (asked.push(args), '');
    const refused = (/** @type {any} */ e) => e instanceof Refused && /^this product is pinned \(rational-trains\.pin\) and holds no copy to refresh, .*nothing is fetched or written: rt upgrade takes it to a newer release, and rt upgrade --unpin back to a committed copy$/.test(e.message);
    assert.throws(() => refresh({ root, tag: 'v0.9.2', source: PUBLIC_SOURCE, gh, log: () => {} }), refused, name);
    assert.deepEqual([asked, tree(root)], [[], before], name);
  }
  const { root } = laid();
  assert.equal(command('copy-refresh.mjs', ['--to', 'v0.9.2', '--root', root, '--from', path.join(root, 'nowhere')]).code, 2);
});

/** A cloud run's tree, no .git in it, whose rational-trains/ is this system, laid as release 0.9.9. */
function whole() {
  const root = product({ recorded: false, tests: false });
  const manifest = manifestText('0.9.9', Object.fromEntries(hashes(root)));
  put(root, LAID_MANIFEST, manifest);
  put(root, PIN_FILE, pinText(pinOf('0.9.9', manifest)));
  return root;
}

// protects: the smoke green over a made-up copy where the pinned release was never laid (process)
test('[2751-bb41ca] the smoke of a pinned product with nothing laid fails, and laid, it runs that folder', () => {
  const root = whole();
  const out = path.join(tmp('rt-2751-out-'), 'smoke.json');
  const env = { PATH: process.env.PATH, HOME: tmp('rt-2751-home-') };
  const run = () => command('system-smoke.mjs', ['--root', root, '--out', out], env);
  const ok = run();
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { checks: CHECKS.length, failed: [] });
  fs.appendFileSync(path.join(root, SYSTEM_FOLDER, 'train/dispatch.mjs'), "import './no-such-module-2751.mjs';\n");
  const broken = run();
  assert.equal(broken.code, 1);
  assert.match(broken.out, /^FAILED {2}imports rational-trains\/train\/dispatch\.mjs [\s\S]*no-such-module-2751/m, "the laid folder's own module");

  fs.rmSync(path.join(root, SYSTEM_FOLDER), { recursive: true });
  for (const pin of [fs.readFileSync(path.join(root, PIN_FILE), 'utf8'), 'mine\n']) {
    put(root, PIN_FILE, pin);
    assert.deepEqual(run(), { code: 1, out: 'FAILED  the pinned release is laid (rational-trains/ is not laid: rt lay)\nsystem smoke: FAILED, 1 of 1 checks\n', err: '' });
    assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { checks: 1, failed: ['the pinned release is laid'] });
  }
});

// protects: the run's report silent on what a pinned product's check found (process)
test("the cloud run's report passes a laid release, and prints the check's own lines where it differs", () => {
  const root = whole();
  const summary = () => {
    const run = side(root, { RUN_DEPLOYMENT: 'pilot' });
    return summarise(run.report, summaryEnv(run.statuses, { RUN_DEPLOYMENT: 'pilot', SYSTEM_LANES: run.systemLanes ?? '' }), options());
  };
  const ok = summary();
  assert.deepEqual([ok.verdict, ok.copyIntegrity.state], ['PASSED', 'ok'], ok.failedGates.join(', '));
  put(root, `${SYSTEM_FOLDER}/lib/more.mjs`);
  const failed = summary();
  assert.deepEqual([failed.verdict, failed.failedGates], ['FAILED', ['copy-integrity']]);
  const lines = summaryLines(failed).join('\n');
  assert.match(lines, /differs from its pin \(\d+ files of 0\.9\.9 from .*, as rational-trains\.pin names\): 0 changed, 1 added, 0 missing/);
  assert.match(lines, /added rational-trains\/lib\/more\.mjs[\s\S]*to put them right: rt lay/);
});

// protects: a product with a committed copy checked, recorded or refreshed otherwise than before the pin (process)
test("[2751-11ea0b] a committed copy's refresh, record and check are as before", () => {
  const system = copySystem(path.join(tmp('rt-2751-system-'), 'system'), { tests: false });
  put(system, 'VERSION', '0.1.0\n');
  git(system, 'init', '-q', '-b', 'main');
  git(system, 'add', '-A');
  git(system, 'commit', '-qm', '0.1.0');
  git(system, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');
  const commit = git(system, 'rev-parse', 'v0.1.0^{commit}');
  const source = 'example-owner/example-repo';
  const root = tmp('rt-2751-copy-');
  git(root, 'init', '-q', '-b', 'main');
  refresh({ root, tag: 'v0.1.0', source, from: system, log: () => {} });
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'a copy');

  const files = hashes(root);
  assert.equal(git(root, 'ls-files', '--', SYSTEM_FOLDER).split('\n').length, files.size);
  const record = fs.readFileSync(path.join(root, COPY_FILE), 'utf8');
  assert.equal(record, formatRecord({ source, commit, files }));
  const from = `${files.size} files from ${source} at ${commit}`;
  assert.deepEqual(command('copy-integrity.mjs', ['--write', '--source', source, '--commit', commit, '--root', root]), { code: 0, out: `${COPY_FILE}: ${from}\n`, err: '' });
  assert.equal(fs.readFileSync(path.join(root, COPY_FILE), 'utf8'), record);
  assert.deepEqual(check(root), { state: 'ok', source, commit, files: files.size, changed: [], added: [], missing: [] });
  assert.deepEqual(command('copy-integrity.mjs', ['--check', '--root', root]), { code: 0, out: `copy integrity: ok, ${from}\n`, err: '' });
  fs.appendFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'mine\n');
  assert.deepEqual(command('copy-integrity.mjs', ['--check', '--root', root]), { code: 1, out: `copy integrity: FAILED, rational-trains/ differs from its record (${from}): 1 changed, 0 added, 0 missing\n   changed rational-trains/VERSION\n`, err: '' });
});
