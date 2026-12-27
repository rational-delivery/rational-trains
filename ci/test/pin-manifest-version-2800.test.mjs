import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { laidCheck, sha256 } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-2800-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const root = path.join(dir, 'product');
  fs.mkdirSync(root);
  const bytes = '0.8.11\n';
  const manifest = JSON.stringify({ version: '0.8.11', commit: 'fixture', files: { [`${SYSTEM_FOLDER}/VERSION`]: sha256(bytes) } });
  const pin = { release: '0.8.12', manifest: sha256(manifest), source: PUBLIC_SOURCE };
  const installed = path.join(releasesDir(home), pin.release);
  fs.mkdirSync(path.join(installed, SYSTEM_FOLDER), { recursive: true });
  fs.writeFileSync(path.join(installed, SYSTEM_FOLDER, 'VERSION'), bytes);
  fs.writeFileSync(path.join(installed, 'manifest.json'), manifest);
  fs.writeFileSync(path.join(root, PIN_FILE), pinText(pin));
  fs.writeFileSync(path.join(root, '.gitignore'), `${IGNORE_LINE}\n`);
  execFileSync('git', ['init', '-q', root], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  return { root, pin, home, installed, manifest };
}

// protects: [2800-0f0ad7] a matching digest vouching for a manifest of another release (integration)
test('[2800-0f0ad7] laidCheck reports differs when the manifest version disagrees with the pin release', (t) => {
  const w = world(t);
  fs.cpSync(path.join(w.installed, SYSTEM_FOLDER), path.join(w.root, SYSTEM_FOLDER), { recursive: true });
  fs.writeFileSync(path.join(w.root, SYSTEM_FOLDER, 'manifest.json'), w.manifest);
  assert.equal(laidCheck(w.root, { ...w.pin, release: '0.8.11' }).state, 'ok', 'the digest and every file agree');
  assert.equal(laidCheck(w.root, w.pin).state, 'differs', 'the version is part of the integrity check too');
});

test('[2800-0f0ad7] lay refuses the mismatched release before writing, with both versions in one line', (t) => {
  const w = world(t);
  assert.throws(() => lay(w.root, w.pin, { home: w.home, fetch: false }), (error) => {
    assert.match(error.message, /0\.8\.11/);
    assert.match(error.message, /0\.8\.12/);
    assert.equal(error.message.split('\n').length, 1);
    return true;
  });
  assert.equal(fs.existsSync(path.join(w.root, SYSTEM_FOLDER)), false);
});

test('[2800-0f0ad7] the lay command exits nonzero on the same mismatched pin and leaves the folder absent', (t) => {
  const w = world(t);
  const r = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/lay.mjs'), '--root', w.root, '--no-fetch'], {
    env: { ...process.env, HOME: w.home }, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(r.error, undefined);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /0\.8\.11/);
  assert.match(r.stderr, /0\.8\.12/);
  assert.equal(fs.existsSync(path.join(w.root, SYSTEM_FOLDER)), false);
});
