// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PIN_FILE } from '../../lib/pin.mjs';
import { releasesDir } from '../../lib/system-root.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';

const HOST = '.claude/skills/factory';
const OWN = '.claude/skills/product-task/SKILL.md';
const SKILL = '---\nname: factory\ndescription: Inspect the trains.\n---\n\nRead GUIDE.md.\n';
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function world(t, installed) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'uninstall-pin-2802-')));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const root = path.join(top, 'product');
  const home = path.join(top, 'home');
  const pin = installRelease(home, '0.9.1', { 'skills/factory/SKILL.md': SKILL, 'skills/factory/GUIDE.md': 'The release guide.\n' });
  putAll(root, { ...pinned(pin), [`${HOST}/SKILL.md`]: SKILL, [`${HOST}/GUIDE.md`]: 'The release guide.\n', [OWN]: 'A product-owned skill.\n', 'app.mjs': 'export {};\n' });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'a fresh clone with a pin and tracked skills');
  if (!installed) fs.rmSync(releasesDir(home), { recursive: true });
  const go = (...args) => {
    const lines = [];
    const code = uninstall(['--root', root, ...args], { home, env: { PATH: process.env.PATH, HOME: home }, system: path.join(root, 'rational-trains'), say: (line) => lines.push(line), list: () => ({ status: 0, stdout: '[]', stderr: '' }) });
    return { code, text: lines.join('\n') };
  };
  return { root, home, go };
}

// protects: removing an unlaid pinned product silently leaving the system's tracked skill copies (integration)
test('[2802-aa1325] uninstall discovers tracked system skills from the installed release when nothing is laid', (t) => {
  const w = world(t, true);
  assert.equal(fs.existsSync(path.join(w.root, 'rational-trains')), false);
  const preview = w.go('--dry-run');
  assert.equal(preview.code, 0, preview.text);
  assert.ok(preview.text.includes(HOST), preview.text);
  assert.equal(fs.existsSync(path.join(w.root, HOST)), true);
  const result = w.go();
  assert.equal(result.code, 0, result.text);
  assert.equal(fs.existsSync(path.join(w.root, HOST)), false, result.text);
  assert.equal(fs.existsSync(path.join(w.root, PIN_FILE)), false);
  assert.equal(fs.readFileSync(path.join(w.root, OWN), 'utf8'), 'A product-owned skill.\n');
  assert.equal(git(w.root, 'status', '--porcelain'), '');
  assert.ok(fs.existsSync(path.join(releasesDir(w.home), '0.9.1/manifest.json')));
});

test('[2802-aa1325] uninstall without a laid folder or installed release refuses with rt lay before writing', (t) => {
  for (const args of [[], ['--dry-run']]) {
    const w = world(t, false);
    const before = git(w.root, 'rev-parse', 'HEAD');
    const result = w.go(...args);
    assert.equal(result.code, 2, result.text);
    assert.match(result.text, /rt lay/);
    assert.match(result.text, /refused, nothing written/);
    assert.equal(git(w.root, 'rev-parse', 'HEAD'), before);
    assert.equal(git(w.root, 'branch', '--show-current'), 'main');
    assert.equal(git(w.root, 'status', '--porcelain'), '');
    assert.equal(fs.readFileSync(path.join(w.root, HOST, 'SKILL.md'), 'utf8'), SKILL);
    assert.equal(fs.existsSync(path.join(w.root, PIN_FILE)), true);
  }
});
