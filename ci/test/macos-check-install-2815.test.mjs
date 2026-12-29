import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { copySystem } from './fixtures/product.mjs';

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// protects: an install stage that is red on every machine, since what the wizard wrote is never on origin/main (integration)
test("[2815-08bb1e] the install stage passes with the real bootstrap, wizard and deployment check, and main holds the wizard's files", async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2815-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [root, home, tmp] = ['system', 'home', 'tmp'].map((n) => path.join(dir, n));
  for (const d of [home, tmp]) fs.mkdirSync(d);
  // The stage clones the repository its own script is in, and a cloud run's tree is none.
  copySystem(root, { tests: false });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the system');
  const { contextOf, STAGES } = await import(pathToFileURL(path.join(root, 'ci/macos-check.mjs')).href);

  const ctx = contextOf({ env: { ...process.env, HOME: home }, home, pid: process.pid, tmp });
  const r = await STAGES.find((/** @type {{ name: string }} */ s) => s.name === 'install').run(ctx);
  assert.equal(r.mark, 'PASS', r.text);

  const product = path.join(ctx.scratch, 'product');
  assert.equal(git(product, 'status', '--porcelain'), '');
  assert.equal(git(product, 'rev-parse', 'main'), git(product, 'rev-parse', 'origin/main'));
  assert.deepEqual(fs.readdirSync(home), [], "the person's home holds nothing of it");
});
