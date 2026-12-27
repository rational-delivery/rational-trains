import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../lib');

function layout(scratch, name, folder, { git = true } = {}) {
  const checkout = path.join(scratch, name);
  fs.mkdirSync(path.join(checkout, folder, 'lib'), { recursive: true });
  for (const f of ['system-root.mjs', 'pin.mjs', 'release.mjs']) fs.copyFileSync(path.join(LIB, f), path.join(checkout, folder, 'lib', f));
  if (git) assert.equal(spawnSync('git', ['init', '-q', checkout]).status, 0);
  return { checkout, file: path.join(checkout, folder, 'lib', 'system-root.mjs') };
}

function ask(scratch, file, env = {}) {
  const code = `const m = await import(${JSON.stringify(pathToFileURL(file).href)});
let prefix; try { prefix = m.systemPrefix(); } catch (e) { prefix = { error: e.message }; }
console.log(JSON.stringify({ system: m.systemRoot(), product: m.productRoot(), prefix }));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_CEILING_DIRECTORIES: scratch, ...env } });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const scratchDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'system-root-2153-')));

test('#2153 a product\'s rational-trains/ folder and the repository\'s root each give their own root and prefix', () => {
  const scratch = scratchDir();
  try {
    const folder = layout(scratch, 'product', 'rational-trains/');
    const want = { system: path.join(folder.checkout, 'rational-trains'), product: folder.checkout, prefix: 'rational-trains/' };
    assert.deepEqual(ask(scratch, folder.file), want);
    const other = layout(scratch, 'other', '');
    assert.deepEqual(ask(scratch, folder.file, { GIT_DIR: path.join(other.checkout, '.git') }), want, "a hook's GIT_DIR names no checkout");
    const root = layout(scratch, 'system', '');
    assert.deepEqual(ask(scratch, root.file), { system: root.checkout, product: root.checkout, prefix: '' });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('#2153 with no git, a rational-trains/ folder\'s product is the folder above it, and any other system is its own', () => {
  const scratch = scratchDir();
  try {
    const folder = layout(scratch, 'tree', 'rational-trains/', { git: false });
    const want = { system: path.join(folder.checkout, 'rational-trains'), product: folder.checkout, prefix: 'rational-trains/' };
    assert.deepEqual(ask(scratch, folder.file), want);
    const bin = path.join(scratch, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'git'), '#!/usr/bin/env bash\necho abc1234\n', { mode: 0o755 });
    assert.deepEqual(ask(scratch, folder.file, { PATH: `${bin}:${process.env.PATH}` }), want);
    const root = layout(scratch, 'app', '', { git: false });
    assert.deepEqual(ask(scratch, root.file), { system: root.checkout, product: root.checkout, prefix: '' });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('#2153 RT_PRODUCT_ROOT wins over git, and a product root that does not hold the system is refused', () => {
  const scratch = scratchDir();
  try {
    const folder = layout(scratch, 'product', 'tools/rational-trains/');
    assert.equal(ask(scratch, folder.file).prefix, 'tools/rational-trains/');
    assert.deepEqual(ask(scratch, folder.file, { RT_PRODUCT_ROOT: path.join(folder.checkout, 'tools') }), { system: path.join(folder.checkout, 'tools', 'rational-trains'), product: path.join(folder.checkout, 'tools'), prefix: 'rational-trains/' });
    const elsewhere = ask(scratch, folder.file, { RT_PRODUCT_ROOT: path.join(scratch, 'other') });
    assert.match(elsewhere.prefix.error, /is not inside the product's root .*RT_PRODUCT_ROOT/);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('#2153 this checkout\'s product root and prefix lead back to the system\'s root', () => {
  assert.equal(path.resolve(productRoot(), systemPrefix()), systemRoot());
  assert.ok(fs.existsSync(path.join(systemRoot(), 'lib', 'system-root.mjs')));
});
