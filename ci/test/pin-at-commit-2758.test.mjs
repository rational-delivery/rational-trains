// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatRecord } from '../copy-integrity.mjs';
import { sha256 } from '../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { systemAt } from '../../lib/system-at.mjs';
import { COPY_FILE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { copyAt, verifyCopyUpdate } from '../../quality/prod-verify.mjs';
import { briefText } from '../../train/brief-check.mjs';
import { catchUp, NOT_ON_MAIN } from '../../train/catch-up.mjs';
import { WATCHDOG_FILES, watchdogPlaces } from '../../train/machine.mjs';
import { upgradeRuns } from '../../train/ops/node/posts.mjs';
import { tagRelease } from '../../train/release-tag.mjs';
import { update } from '../../train/update.mjs';
import { readComponents, readVersions } from '../../train/watch/rt-version.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-at-commit-2758-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));

const SOURCE = 'example-owner/example-system';
const PRODUCT_URL = 'https://github.com/example-owner/example-product.git';
const PREFIX = `${SYSTEM_FOLDER}/`;
const COMMIT = 'c0ffee1234567';

/** @param {string} root @param {Record<string, string>} files */
function put(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A release installed under `home`, this process's made-up one unless named. @param {string} version @param {Record<string, string>} [files] @param {string} [home] */
function installed(version, files = {}, home = os.homedir()) {
  const all = Object.entries({ VERSION: `${version}\n`, ...files }).map(([rel, text]) => /** @type {[string, string]} */ ([`${PREFIX}${rel}`, text]));
  const manifest = `${JSON.stringify({ version, commit: COMMIT, files: Object.fromEntries(all.map(([rel, text]) => [rel, sha256(text)])) })}\n`;
  const at = path.join(releasesDir(home), version);
  put(at, { 'manifest.json': manifest, ...Object.fromEntries(all) });
  return { at, pin: { release: version, manifest: sha256(manifest), source: SOURCE } };
}
const pinned = (/** @type {import('../../lib/pin.mjs').Pin} */ pin) => ({ [PIN_FILE]: pinText(pin), '.gitignore': `${IGNORE_LINE}\n` });
const copied = (/** @type {string} */ version) => ({ [`${PREFIX}VERSION`]: `${version}\n`, [COPY_FILE]: formatRecord({ source: SOURCE, commit: COMMIT, files: new Map([[`${PREFIX}VERSION`, sha256(`${version}\n`)]]) }) });

/** A repository holding each tree as a commit of `main`, over an origin with the last of them. @param {Record<string, string>[]} trees */
function repo(...trees) {
  const root = tmp('repo');
  const origin = tmp('origin');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'remote', 'add', 'origin', origin);
  const shas = trees.map((files) => {
    for (const f of fs.readdirSync(root)) if (f !== '.git') fs.rmSync(path.join(root, f), { recursive: true });
    put(root, files);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'a tree');
    return git(root, 'rev-parse', 'HEAD');
  });
  git(root, 'push', '-q', '-u', 'origin', 'main');
  return { root, origin, shas };
}

// protects: [2758-731e7b] a pinned commit read as holding no system, or a release that is not here read as a file it lacks (unit)
test('systemAt gives the release and a file of a pin, a copy and the own tree, null for none, and throws for a release not installed', () => {
  const home = tmp('home');
  const { at, pin } = installed('0.8.11', { 'train/watchdog.sh': 'the pinned one\n' }, home);
  /** @type {Record<string, Record<string, string>>} */
  const trees = {
    pin: { VERSION: '1.0.0.0\n', ...pinned(pin), ...copied('0.8.9') },
    copy: { VERSION: '1.0.0.0\n', ...copied('0.8.10'), [`${PREFIX}train/watchdog.sh`]: 'the copied one\n' },
    own: { VERSION: '0.8.12\n', 'lib/system-root.mjs': '', 'train/watchdog.sh': 'its own\n' },
    none: { VERSION: '1.0.0.0\n', 'train/watchdog.sh': "the product's\n" },
    absent: pinned({ ...pin, release: '0.8.13' }),
    another: pinned({ ...pin, manifest: 'b'.repeat(64) }),
    malformed: { [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' },
  };
  const read = (/** @type {string} */ rev) => systemAt((r, file) => trees[r][file] ?? null, rev, { home });
  const seen = (/** @type {string} */ rev) => [read(rev)?.kind, read(rev)?.release, read(rev)?.text('train/watchdog.sh'), read(rev)?.text('train/none.sh')];
  assert.deepEqual(seen('pin'), ['pin', '0.8.11', 'the pinned one\n', null], 'the pin wins over a copy beside it');
  assert.deepEqual(seen('copy'), ['copy', '0.8.10', 'the copied one\n', null]);
  assert.deepEqual(seen('own'), ['own', '0.8.12', 'its own\n', null]);
  assert.equal(read('none'), null, "a product's own VERSION is never the system's");

  assert.equal(read('absent')?.release, '0.8.13', 'the release needs no installed one');
  assert.throws(() => read('absent')?.text('VERSION'), { message: `release 0.8.13 is not installed on this machine: RT_VERSION=0.8.13 sh ${path.join(systemRoot(), 'bin/install.sh')} --release-only installs it` });
  assert.throws(() => read('another')?.text('VERSION'), /the installed release 0\.8\.11 is not the one rational-trains\.pin names/);
  assert.throws(() => read('malformed'), /RT_PIN_RELEASE is not v<x\.y\.z>/);
  fs.appendFileSync(path.join(at, PREFIX, 'train/watchdog.sh'), 'edited\n');
  assert.throws(() => read('pin')?.text('train/watchdog.sh'), /watchdog\.sh is not as its release has it/);
  fs.rmSync(path.join(at, PREFIX, 'train/watchdog.sh'));
  assert.throws(() => read('pin')?.text('train/watchdog.sh'), /watchdog\.sh is not there, so the installed release is damaged/);
});

// protects: [2758-9df433] a pinned main read as no release by the catch-up and the page (integration)
test('the catch-up and the page read the release a pinned origin/main names', async () => {
  const { root } = repo({ VERSION: '1.0.0.0\n', 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n', ...pinned(installed('0.8.11').pin) });
  const env = { PATH: process.env.PATH, HOME: tmp('home') };
  const none = { start: () => assert.fail('nothing moves'), refresh: () => undefined, hub: async () => null, post: async () => assert.fail('nothing is asked') };
  const r = await catchUp({ env, cwd: root, dryRun: true, to: '0.8.12', ...none });
  assert.equal(r.code, NOT_ON_MAIN, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /origin\/main holds 0\.8\.11, not 0\.8\.12/);

  const state = tmp('state');
  const page = upgradeRuns({ product: root, stateDir: () => state, hub: null, log: () => {}, home: env.HOME, run: async () => ({ code: 1, out: '', err: 'no hop here' }) });
  assert.match(String((await page.view(false)).commands.plugin), /--refresh .*--to 0\.8\.11$/);
});

// protects: [2758-9df433] Train Watch with no release of a pinned main, or its watchdog unread for good (integration)
test('Train Watch reads the release and the watchdog of a pinned origin/main, and says which release is not installed', async () => {
  const files = Object.fromEntries(WATCHDOG_FILES.map((f) => [`train/${f.name}`, `${f.name} of 0.8.11\n`]));
  const { root } = repo({ VERSION: '1.0.0.0\n', ...pinned(installed('0.8.11', files).pin) });
  const home = tmp('home');
  put(watchdogPlaces({ home, deployment: null }).dir, Object.fromEntries(WATCHDOG_FILES.map((f) => [f.name, `${f.name} of 0.8.11\n`])));
  const system = { root, prefix: PREFIX };
  const watchdog = async () => {
    const { rt } = readVersions({ root, system, versionFile: 'VERSION', crontabText: '', deployment: null, reading: null });
    return { rt, read: (await readComponents({ rt, system, wt: null, dir: null, home, deployment: null, hub: async () => null })).find((c) => c.name === 'watchdog') };
  };
  assert.deepEqual(await watchdog(), { rt: '0.8.11', read: { name: 'watchdog', label: 'the watchdog', version: '0.8.11', applies: true } });
  fs.appendFileSync(path.join(watchdogPlaces({ home, deployment: null }).dir, WATCHDOG_FILES[0].name), 'edited\n');
  assert.equal((await watchdog()).read?.differs, true);

  put(root, pinned({ release: '0.8.14', manifest: 'c'.repeat(64), source: SOURCE }));
  git(root, 'commit', '-qam', 'a release this machine lacks');
  git(root, 'push', '-q', 'origin', 'main');
  const lacking = await watchdog();
  assert.deepEqual([lacking.rt, lacking.read?.version], ['0.8.14', null]);
  assert.match(String(lacking.read?.why), /^the release on main not read: release 0\.8\.14 is not installed/);
});

// protects: [2758-9df433] Train Watch started from an installed release, as rt starts it, with no release of the product it is given (process)
test('an installed release reads the product it is given, never a repository around the home', { timeout: 120_000 }, () => {
  const { root } = repo({ VERSION: '1.0.0.0\n', 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n', ...pinned(installed('0.8.11').pin) });
  const home = tmp('home');
  git(home, 'init', '-q', '-b', 'main');
  const tree = path.join(releasesDir(home), '0.8.11', SYSTEM_FOLDER);
  copySystem(tree, { tests: false });
  const crontab = path.join(home, 'crontab.txt');
  put(home, { 'crontab.txt': '' });
  const r = spawnSync(process.execPath, [path.join(tree, 'train/watch/rt-version.mjs'), '--json', '--crontab', crontab, '--root', root], { cwd: root, env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).rt, '0.8.11');
});

const BIN = tmp('bin');
for (const name of ['systemctl', 'crontab']) fs.writeFileSync(path.join(BIN, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

/** @param {string[]} args */
function releases(args) {
  const url = args.find((a) => a.startsWith('repos/'));
  if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return 'refs/tags/v0.8.10\nrefs/tags/v0.8.11\n';
  if (url === `repos/${SOURCE}/contents/CHANGELOG.md?ref=v0.8.11`) return '# Changelog\n\n## 0.8.11 — 2026-12-26\n\n- **A** (#4).\n';
  throw new Error(`gh: unexpected ${args.join(' ')}`);
}

// protects: [2758-9df433] an update that is merged on a pinned main made again, or its trial refused in place of an answer (integration)
test('the updater says "already on" a pinned origin/main that holds the target, from an older pin and from a copy, and changes nothing', async () => {
  const pins = ['0.8.10', '0.8.11'].map((v) => pinned(installed(v).pin));
  for (const [what, before] of /** @type {[string, Record<string, string>][]} */ ([['pin', pins[0]], ['copy', copied('0.8.10')]])) {
    const { root, origin, shas } = repo({ VERSION: '1.0.0.0\n', ...before }, { VERSION: '1.0.0.0\n', ...pins[1] });
    git(root, 'reset', '-q', '--hard', shas[0]);
    git(root, 'remote', 'set-url', 'origin', PRODUCT_URL);
    git(root, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
    const home = tmp('home');
    const env = { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, HOME: home, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
    /** @type {string[]} */
    const said = [];
    const code = await update({ root, gh: releases, home, env, deployment: null, yes: true, log: (l) => said.push(l), tests: () => assert.fail('no trial to test'), queue: () => assert.fail('nothing to merge') });
    assert.equal(code, 0, said.join('\n'));
    assert.ok(said.includes('already on 0.8.11 on origin/main: pull main'), said.join('\n'));
    assert.match(said.join('\n'), new RegExp(`the trial: already on 0\\.8\\.11 on origin/main: pull main; none was made, nothing was changed[\\s\\S]*this checkout's ${what} reads 0\\.8\\.10`));
    assert.deepEqual([git(root, 'branch', '--format=%(refname:short)'), git(root, 'worktree', 'list').split('\n').length, git(root, 'status', '--porcelain')], ['main', 1, '']);
  }
});

/** @param {ReturnType<typeof copyAt>} held @param {string} sha */
async function verified(held, sha) {
  /** @type {string[]} */
  const lines = [];
  const code = await verifyCopyUpdate({ version: '0.8.11', sha, timeoutMs: 1 }, { copy: () => held, target: null, log: (l) => lines.push(l) });
  return { code, first: lines[0] };
}

// protects: [2758-03c9dd] a pinned merge that fails for want of a folder in git, or passes on a pin no release has (integration)
test('copyAt verifies a pinned merge by the installed manifest, and fails on a digest no release has and on one not installed', async () => {
  const { pin } = installed('0.8.11', { 'lib/a.mjs': 'export {};\n' });
  const { root, shas } = repo(pinned(pin), pinned({ ...pin, manifest: 'd'.repeat(64) }), pinned({ ...pin, release: '0.8.15' }), { [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' }, pinned(installed('0.8.10').pin));
  const [good, wrong, absent, malformed, older] = shas.map((sha) => copyAt(sha, { root }));
  assert.deepEqual(good, { version: '0.8.11', integrity: { state: 'ok', pinned: true, release: '0.8.11', source: SOURCE, commit: COMMIT, files: 2 } });
  assert.deepEqual(await verified(good, shas[0]), { code: 0, first: `PIN 0.8.11 at ${shas[0].slice(0, 8)}: 2 files from ${SOURCE} at ${COMMIT}, as the installed release's manifest says` });
  for (const [held, sha, why] of /** @type {const} */ ([[wrong, shas[1], /the installed release 0\.8\.11 is not the one rational-trains\.pin names/], [absent, shas[2], /release 0\.8\.15 is not installed/], [malformed, shas[3], /RT_PIN_RELEASE is not/], [older, shas[4], /rational-trains\.pin reads 0\.8\.10, not 0\.8\.11$/]])) {
    const r = await verified(held, sha);
    assert.equal(r.code, 1);
    assert.match(r.first, /^PIN NOT VERIFIED at /);
    assert.match(r.first, why);
  }
});

// protects: [2758-76d9a0] a tag made or named for a pin that moved, or its move unsaid (integration)
test("the queue's note of a pin that moved names the pin and no tag, and a merge that leaves it says nothing", () => {
  const [old, now] = ['0.8.10', '0.8.11'].map((v) => pinned(installed(v).pin));
  const { root, shas } = repo(copied('0.8.10'), old, now, { ...now, 'app.mjs': 'export {};\n' });
  const said = (/** @type {string} */ sha) => {
    /** @type {string[]} */
    const lines = [];
    assert.equal(tagRelease({ sh: (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), sha, prefix: PREFIX, copy: true, log: (l) => lines.push(l), git: () => assert.fail('no tag') }), null);
    return lines;
  };
  assert.deepEqual(said(shas[2]), ["== rational-trains.pin moves to 0.8.11 here, the release the product runs: no tag, the system's releases are tagged in its own repository"]);
  assert.deepEqual([said(shas[1]), said(shas[3])], [[], []], 'the move of the same release, and a merge beside the pin');
});

// protects: [2758-76d9a0] a lane's brief from the conductor's stale copy where the train's branch pins its release (integration)
test("the brief takes the template of the release the train branch's pin names, and stops where that release is not installed", () => {
  const { pin } = installed('0.8.11', { 'prompts/lane/brief.txt': `The template of 0.8.11.\n${fs.readFileSync(path.join(systemRoot(), 'prompts/lane/brief.txt'), 'utf8')}` });
  const { root, origin } = repo(pinned(pin));
  const branch = (/** @type {string} */ version) => git(origin, 'branch', `train/${version}`, 'main');
  branch('1.0.1');
  put(root, pinned({ ...pin, release: '0.8.16' }));
  git(root, 'commit', '-qam', 'a release this machine lacks');
  git(root, 'push', '-q', 'origin', 'main');
  branch('1.0.2');
  const brief = (/** @type {string} */ version) => briefText({ car: '7', title: 'T', branch: 'feat/7-x', version, body: 'B', primary: '/srv/work/x', appDir: '.', installCommand: 'none', manager: 'npm', work: '/srv/lanes/work', sh: (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) });
  assert.match(brief('1.0.1'), /^The template of 0\.8\.11\.\n/);
  assert.throws(() => brief('1.0.2'), /origin\/train\/1\.0\.2 cannot be fetched and read \(release 0\.8\.16 is not installed/);
});
