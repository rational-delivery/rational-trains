// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { LAUNCHER_FILES, SYSTEM_DIR } from '../copy-integrity.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-copy-launcher-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const LAUNCHER = LAUNCHER_FILES.map((f) => f.slice(`${SYSTEM_DIR}/`.length));

// The removal is staged on a scratch copy of the system, so no launcher file is laid in or taken from the system's own tree.
const system = copySystem(path.join(dir, 'product', systemPrefix()));
for (const rel of LAUNCHER) fs.writeFileSync(path.join(system, rel), '{}');

const PROBE = `
import fs from 'node:fs';
import path from 'node:path';
const [fixture, to, launcher] = process.argv.slice(1);
const { copySystem } = await import(fixture);
const { systemRoot } = await import(new URL('../../../lib/system-root.mjs', fixture));
const held = new Set(JSON.parse(launcher));
const removed = [];
copySystem(to, { tests: false, skip: (rel) => {
  if (held.has(rel)) { fs.rmSync(path.join(systemRoot(), rel)); removed.push(rel); }
  return false;
} });
process.stdout.write(JSON.stringify({ removed, copied: [...held].filter((rel) => fs.existsSync(path.join(to, rel))) }));
`;

// protects: [2425-4a4a31] a nightly lane crashing on ENOENT when a launcher file goes between the copy's directory read and its lstat
test('[2425-4a4a31] copySystem copies no launcher file, and succeeds while each is removed at its own step of the copy', () => {
  const fixture = pathToFileURL(path.join(system, 'ci/test/fixtures/product.mjs')).href;
  const to = path.join(dir, 'copy');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE, fixture, to, JSON.stringify(LAUNCHER)], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_ROOT: path.join(dir, 'product') } });
  assert.equal(run.status, 0, run.stderr);
  const { removed, copied } = JSON.parse(run.stdout);
  assert.deepEqual(removed.sort(), [...LAUNCHER].sort(), 'each launcher file was reached by the filter and removed there');
  assert.deepEqual(copied, []);
  assert.ok(fs.existsSync(path.join(to, 'lib/system-root.mjs')), 'the rest of the system is copied');
});

// protects: [2425-20c9a1] a caller keeping its own launcher-file skip, which copySystem's default makes dead
test('[2425-20c9a1] product-adapter.test.mjs passes no launcher-file skip of its own', () => {
  const source = fs.readFileSync(path.join(systemRoot(), 'ci/test/product-adapter.test.mjs'), 'utf8');
  assert.doesNotMatch(source, /LAUNCHER_FILES/);
  assert.doesNotMatch(source, /copySystem\([^)]*skip:/);
});
