import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { hint, HINT, LAY_HINT } from '../../hooks/rt-setup-hint.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { main } from '../../train/setup/bootstrap.mjs';

const ROOT = '/work/shop';

/** @param {string[]} files @param {Map<string, unknown>} [store] */
async function said(files, store = new Map()) {
  const there = new Set(['.git', ...files].map((f) => `${ROOT}/${f}`));
  const logged = [];
  const $ = {
    process: { run: async () => ({ exitCode: 0, stdout: `${ROOT}/.git\n`, stderr: '' }) },
    fs: { exists: async (p) => there.has(p) },
    store: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) },
    ui: { log: (text) => logged.push(text) },
  };
  await hint($, { cwd: `${ROOT}/src`, isInteractive: true });
  return logged;
}

// protects: a fresh clone of a pinned product told to install what it has, or told nothing (unit)
test('[2827-1775aa] in a pinned clone with nothing laid the hint says rt lay once and never offers an install; with the folder laid it is silent', async () => {
  assert.match(LAY_HINT, /`rt lay`/);
  assert.match(LAY_HINT, /set up Rational Trains here/);
  assert.doesNotMatch(LAY_HINT, /install/i);
  for (const env of [[], ['rational-trains.env']]) {
    // A repository told to install before it was pinned still hears of the lay.
    const store = new Map([[`rt-setup-hint:${ROOT}/.git`, true]]);
    assert.deepEqual(await said([PIN_FILE, ...env], store), [LAY_HINT]);
    assert.deepEqual(await said([PIN_FILE, ...env], store), []);
    assert.deepEqual(await said([PIN_FILE, 'rational-trains', ...env]), []);
  }
  assert.deepEqual(await said([]), [HINT]);
  assert.deepEqual(await said(['rational-trains.env']), []);
});

// protects: a second installation cut over a pinned product, or a branch and files left by its refusal (integration)
test('[2827-d45f7a] the bootstrap refuses a pinned checkout, laid or not, with exit 2, names rt setup, and leaves the tree and the refs as they were', async (t) => {
  for (const laid of [false, true]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-clone-2827-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', ['-C', root, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.com');
    git('remote', 'add', 'origin', 'https://github.com/example-owner/example-product.git');
    fs.writeFileSync(path.join(root, PIN_FILE), pinText({ release: '0.9.1', manifest: 'a'.repeat(64), source: 'example-owner/example-system' }));
    fs.writeFileSync(path.join(root, '.gitignore'), '/rational-trains/\n');
    git('add', '-A');
    git('commit', '-qm', 'a pinned product');
    if (laid) {
      fs.mkdirSync(path.join(root, 'rational-trains/train'), { recursive: true });
      fs.writeFileSync(path.join(root, 'rational-trains/train/update.mjs'), '');
    }
    const state = () => [fs.readdirSync(root, { recursive: true }).filter((f) => !String(f).startsWith('.git/')).sort(), git('for-each-ref'), git('rev-parse', '--symbolic-full-name', 'HEAD'), git('status', '--porcelain', '--ignored')];
    const before = state();
    const lines = [];
    const never = () => assert.fail('the refusal comes before any read of GitHub');
    const code = await main(['--root', root, '--to', 'v0.9.1', '--from', path.join(root, 'nowhere')], { io: { say: (line) => lines.push(line), gh: never, run: never, ask: never, tty: false } });
    assert.equal(code, 2, lines.join('\n'));
    assert.match(lines.join('\n'), /refused, nothing written: installed, as rational-trains\.pin says: rt setup lays .*rt upgrade/);
    assert.deepEqual(state(), before);
  }
});
