// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sha256 } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { HUB_UNIT, hubPlaces, hubRecord } from '../../train/machine.mjs';
import { BRANCH, hubSide, main as uninstall } from '../../train/uninstall.mjs';

/** @typedef {import('../../lib/pin.mjs').Pin} Pin */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uninstall-pin-2756-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SOURCE = 'example-owner/example-system';
const VERSION = '0.9.1';
const UNIT = `train/systemd/${HUB_UNIT}`;
/** @type {Record<string, string>} */
const FILES = { VERSION: `${VERSION}\n`, 'lib/a.mjs': 'export const a = 1;\n', 'train/ops/hub.mjs': '', [UNIT]: fs.readFileSync(path.join(systemRoot(), UNIT), 'utf8') };
/** The product's own lines, one of them no UTF-8. */
const OWN = ['/caf\xe9/', '# the product own', `${IGNORE_LINE}extra`, `x${IGNORE_LINE}`];

/** @param {string} file @param {string | Buffer} text */
function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const there = (/** @type {string} */ root, /** @type {string} */ rel) => fs.existsSync(path.join(root, rel));
/** @param {string} at */
const files = (at) => /** @type {string[]} */ (fs.readdirSync(at, { recursive: true })).sort();

/** A release as the installer lays it under `home`, and the pin that names it. @param {string} home @returns {Pin} */
function release(home) {
  const at = path.join(releasesDir(home), VERSION);
  for (const [rel, text] of Object.entries(FILES)) put(path.join(at, SYSTEM_FOLDER, rel), text);
  const manifest = JSON.stringify({ version: VERSION, files: Object.fromEntries(Object.entries(FILES).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, sha256(text)])) });
  put(path.join(at, 'manifest.json'), manifest);
  return { release: VERSION, manifest: sha256(manifest), source: SOURCE };
}

/** A pinned product with its release laid, and the uninstall over it under a temporary HOME. @param {string} [eol] .gitignore's */
function world(eol = '\n') {
  const top = fs.mkdtempSync(path.join(dir, 'w-'));
  const [home, root] = [path.join(top, 'home'), path.join(top, 'product')];
  const pin = release(home);
  const ignores = (/** @type {string[]} */ lines) => Buffer.from(lines.map((l) => `${l}${eol}`).join(''), 'latin1');
  put(path.join(root, 'app.js'), 'product\n');
  put(path.join(root, PIN_FILE), pinText(pin));
  put(path.join(root, '.gitignore'), ignores([...OWN.slice(0, 2), IGNORE_LINE, ...OWN.slice(2)]));
  git(top, 'init', '-q', '-b', 'main', root);
  for (const [key, value] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(root, 'config', key, value);
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'the pin');
  lay(root, pin, { home, fetch: false });
  const system = path.join(root, SYSTEM_FOLDER);
  const go = (/** @type {string[]} */ ...args) => {
    /** @type {string[]} */
    const said = [];
    const code = uninstall(['--root', root, ...args], { env: { PATH: process.env.PATH, HOME: home }, home, say: (l) => said.push(l), system, list: () => /** @type {any} */ ({ status: 0, stdout: '[]' }) });
    return { code, said: said.join('\n') };
  };
  return { home, root, system, go, own: ignores(OWN), lock: path.join(root, '.git/rt-lay.lock') };
}
const ignoreOf = (/** @type {string} */ root) => fs.readFileSync(path.join(root, '.gitignore'));

// protects: [2756-7b1f5a] a removal that leaves the pin, the laid folder, its lock or its ignore line, touches another line, or removes an installed release (integration)
test('a removal takes the pin, the laid folder, its lock and the ignore line, and nothing else', () => {
  for (const eol of ['\n', '\r\n']) {
    const w = world(eol);
    const versions = files(releasesDir(w.home));
    put(path.join(w.system, 'node_modules/x/index.js'), '');
    assert.equal(fs.existsSync(w.lock), true, 'the lay left its lock');

    const r = w.go();
    assert.equal(r.code, 0, r.said);
    assert.deepEqual([PIN_FILE, SYSTEM_FOLDER, 'app.js'].map((f) => there(w.root, f)), [false, false, true]);
    assert.equal(fs.existsSync(w.lock), false);
    assert.deepEqual(ignoreOf(w.root), w.own);
    assert.deepEqual(files(releasesDir(w.home)), versions);
    assert.equal(git(w.root, 'status', '--porcelain'), '');
    assert.equal(git(w.root, 'branch', '--show-current'), BRANCH);
    assert.deepEqual(git(w.root, 'show', '--format=', '--name-status', 'HEAD').split('\n'), ['M\t.gitignore', `D\t${PIN_FILE}`]);
    assert.ok(r.said.includes(`git clone https://github.com/${SOURCE}.git `), `the reinstall names the pin's source:\n${r.said}`);
  }
});

// protects: [2756-0bf9ea] an edit in the laid folder, which git has no copy of, deleted with no word (integration)
test('a laid folder that is not its release is deleted only with --drop-edits', () => {
  /** @type {[string, (w: ReturnType<typeof world>) => void, RegExp][]} */
  const cases = [
    ['edited, added and missing files', (w) => (put(path.join(w.system, 'lib/a.mjs'), 'mine\n'), put(path.join(w.system, 'notes.md'), 'mine\n'), fs.rmSync(path.join(w.system, 'VERSION'))), /differs from release 0\.9\.1: changed rational-trains\/lib\/a\.mjs, added rational-trains\/notes\.md, missing rational-trains\/VERSION\. /],
    ['more than ten', (w) => Array.from({ length: 12 }, (_, i) => put(path.join(w.system, `n${i}.md`), '')), / and 2 more\. /],
    ["another release's folder", (w) => put(path.join(w.system, 'manifest.json'), '{}'), /is not release 0\.9\.1, which rational-trains\.pin names: `rt lay`/],
    ['a malformed pin', (w) => (put(path.join(w.root, PIN_FILE), 'RT_PIN_RELEASE=latest\n'), git(w.root, 'commit', '-qam', 'x')), /cannot be compared, since rational-trains\.pin names no release/],
  ];
  for (const [why, change, words] of cases) {
    const w = world();
    change(w);
    const before = files(w.system);
    for (const args of [[], ['--dry-run']]) {
      const r = w.go(...args);
      assert.equal(r.code, 2, `${why}: ${r.said}`);
      assert.match(r.said, words, why);
      assert.match(r.said, /^uninstall: refused, nothing written: .* add --drop-edits/, why);
    }
    assert.deepEqual([files(w.system), there(w.root, PIN_FILE), git(w.root, 'branch', '--show-current')], [before, true, 'main'], why);

    const yes = w.go('--drop-edits');
    assert.equal(yes.code, 0, `${why}: ${yes.said}`);
    assert.deepEqual([there(w.root, SYSTEM_FOLDER), there(w.root, PIN_FILE)], [false, false], why);
  }
});

// protects: [2756-0bf9ea] the folder deleted under a running lay, or with an edit made after the first look (integration)
test('a folder a lay holds, or edited or made meanwhile, is kept with its command, and the run fails', () => {
  const held = world();
  const fd = tryHold(held.lock);
  assert.notEqual(fd, null);
  const r = held.go();
  fs.closeSync(/** @type {number} */ (fd));
  assert.equal(r.code, 1, r.said);
  assert.ok(r.said.includes(`FAILED: ${held.system} is kept, something lays it (its lock is ${held.lock}); once that is settled: rm -rf`), r.said);
  assert.equal(there(held.system, 'lib/a.mjs'), true);

  const meanwhile = (/** @type {ReturnType<typeof world>} */ w) => {
    put(path.join(w.root, '.git/hooks/post-commit'), `#!/bin/sh\nmkdir -p '${w.system}/lib' && echo mine > '${w.system}/lib/a.mjs'\n`);
    fs.chmodSync(path.join(w.root, '.git/hooks/post-commit'), 0o755);
  };
  const late = world();
  meanwhile(late);
  const edited = late.go();
  assert.equal(edited.code, 1, edited.said);
  assert.match(edited.said, /is kept, it differs from release 0\.9\.1: changed rational-trains\/lib\/a\.mjs; once that is settled/);
  assert.equal(fs.readFileSync(path.join(late.system, 'lib/a.mjs'), 'utf8'), 'mine\n');

  const unlaid = world();
  fs.rmSync(unlaid.system, { recursive: true });
  meanwhile(unlaid);
  const made = unlaid.go();
  assert.equal(made.code, 1, made.said);
  assert.match(made.said, /is kept, it is not release 0\.9\.1/);
  assert.equal(there(unlaid.system, 'lib/a.mjs'), true);
});

// protects: [2756-40ff45] a dry run that is silent on the pin, the folder or the ignore line, or that writes (integration)
test('the dry run names the pin, the laid folder and the ignore line, and changes nothing', () => {
  const w = world();
  const before = files(w.root);
  const r = w.go('--dry-run');
  assert.equal(r.code, 0, r.said);
  const lines = r.said.split('\n');
  for (const line of [`    - ${PIN_FILE}`, `    - ${SYSTEM_FOLDER} (the laid release, which git ignores), deleted from this checkout after the commit, with the lay's lock`, `    .gitignore: the line ${IGNORE_LINE} out, every other line kept`]) assert.ok(lines.includes(line), `${line}\n${r.said}`);
  assert.deepEqual([files(w.root), git(w.root, 'status', '--porcelain')], [before, '']);
});

// protects: an unlaid folder, or an ignore line that is not there, stopping a removal or said as removed (integration)
test('a pin with nothing laid and no ignore line is removed alone', () => {
  const w = world();
  fs.rmSync(w.system, { recursive: true });
  put(path.join(w.root, '.gitignore'), w.own);
  git(w.root, 'commit', '-qam', 'no line');
  const r = w.go();
  assert.equal(r.code, 0, r.said);
  assert.doesNotMatch(r.said, /the laid release|the line \/rational-trains\//);
  assert.equal(git(w.root, 'show', '--format=', '--name-status', 'HEAD'), `D\t${PIN_FILE}`);
});

/** A HOME whose hub the first deployment supplies, and a second whose pinned release is not laid yet. @param {{ installed: boolean }} o */
function hubWorld({ installed }) {
  const home = fs.mkdtempSync(path.join(dir, 'hub-'));
  const pin = release(home);
  if (!installed) fs.rmSync(path.join(releasesDir(home), VERSION), { recursive: true });
  const checkout = path.join(home, 'rt-dispatcher-second');
  put(path.join(checkout, '.gitignore'), `${IGNORE_LINE}\n`);
  put(path.join(checkout, PIN_FILE), pinText(pin));
  git(home, 'init', '-q', checkout);
  const p = hubPlaces(home);
  put(p.unit, '[Service]\n');
  put(p.record, JSON.stringify({ deployment: null, hub: '/first/train/ops/hub.mjs', port: 8799, products: ['/work/b'] }));
  const schedule = `4-59/20 * * * * ${home}/.local/bin/rt tick --checkout ${checkout} >> /l 2>&1  # #706 train dispatcher, deployment second\n`;
  const run = (/** @type {string} */ _cmd, /** @type {string[]} */ args) => ({ status: 0, stdout: args.includes('--served') ? '{"ok":true,"pid":7}\n' : args.includes('--running') ? 'null\n' : '', stderr: '', error: null });
  /** @type {string[]} */
  const said = [];
  const failed = hubSide({ deployment: null, home, schedule, run: /** @type {any} */ (run), dry: false, say: (l) => said.push(l), platform: 'linux' });
  return { failed, said: said.join('\n'), home, checkout, unit: p.unit };
}

// protects: the hub removed because the surviving deployment's pinned release waits for its next tick (integration)
test('the hub moves to a surviving pinned deployment, whose release is laid for it', () => {
  const w = hubWorld({ installed: true });
  assert.equal(w.failed, false, w.said);
  assert.ok(w.said.endsWith("moved the Factory Center hub to second's dispatcher worktree"), w.said);
  assert.equal(hubRecord(w.home)?.deployment, 'second');
  assert.ok(fs.readFileSync(w.unit, 'utf8').includes(path.join(w.checkout, SYSTEM_FOLDER, 'train/ops/hub.mjs')));

  const not = hubWorld({ installed: false });
  assert.equal(not.failed, true, not.said);
  assert.match(not.said, /rational-trains is not laid: release 0\.9\.1 is not installed on this machine[^\n]*\n[^]*FAILED: the Factory Center hub is not moved to second's/);
  assert.equal(fs.existsSync(not.unit), true, 'never removed for want of a laid folder');
});
