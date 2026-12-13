import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings } from '../../lib/settings.mjs';
import { addedSkips, checkTripwire, pathTrips, productPaths } from '../../train/tripwire.mjs';

function changed(t, file, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripwire-2060-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (cmd, args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const git = (...args) => sh('git', args).trim();
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  git('commit', '-qm', 'base', '--allow-empty');
  const base = git('rev-parse', 'HEAD');
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
  git('add', '--', file);
  git('commit', '-qm', 'changed file');
  const head = git('rev-parse', 'HEAD');
  const files = git('diff', '--name-only', base, head).split('\n');
  assert.deepEqual(files, [file], 'this change touches only the path under test');
  return { dir, base, head, files, sh };
}

async function held(change, kindOf, reason) {
  const rows = [];
  await assert.rejects(checkTripwire({
    ...change, kindOf, car: 2060, train: 7, pr: 9, env: { RT_QUALITY_OFF: '' }, owners: null, autopilot: 'soft',
    steps: async () => [], inputs: async () => new Map(),
    write: async (added) => { rows.push(...added); return { ok: true }; }, log: () => {},
  }), (error) => {
    assert.equal(error.step, 'start');
    assert.ok(error.message.includes(reason), error.message);
    return true;
  });
  assert.deepEqual(rows.map((r) => [r.status, r.source, r.kind]), [['open', 'tripwire', 'decision']]);
}

for (const [glob, file, outside] of [
  ['**/.env', '.deploy/.env', '.deploy/env'],
  ['infra/.config/**', 'infra/.config/.env', 'infra/config/.env'],
]) {
  test(`[2060-b4c0e4] changing ${file} trips ${glob} and opens the owner's step`, async (t) => {
    const change = changed(t, file, 'SETTING=fixture\n');
    const kindOf = pathTrips({ prefix: '', migrations: null, extra: [glob] });
    assert.equal(kindOf(outside), null, 'a literal dot in the glob remains significant');
    await held(change, kindOf, `the product's own paths (RT_TRIPWIRE_PATHS) (${file})`);
  });
}

for (const prefix of ['', 'rational-trains/']) {
  for (const relative of ['train/authority.mjs', 'lib/glob.mjs']) {
    const file = `${prefix}${relative}`;
    test(`[2060-fb3329] changing only ${file} trips policy in the ${prefix ? 'product-copy' : 'root'} layout`, async (t) => {
      const change = changed(t, file, 'export const changed = true;\n');
      const kindOf = pathTrips({ prefix, migrations: null, extra: [] });
      await held(change, kindOf, `the merge and review policy (${file})`);
    });
  }

  test(`[2060-fb3329] a product-root settings change disabling extra paths still trips policy in the ${prefix ? 'product-copy' : 'root'} layout`, async (t) => {
    const file = 'rational-trains.product.conf';
    const change = changed(t, file, 'RT_TRIPWIRE_PATHS=none\nRT_MIGRATIONS_DIR=none\n');
    const settings = loadSettings({ env: {}, root: null, localDir: null, repoRoot: change.dir });
    assert.equal(settings.get('tripwirePaths'), 'none');
    const extra = productPaths(settings.get('tripwirePaths'));
    assert.deepEqual(extra, []);
    const kindOf = pathTrips({ prefix, migrations: null, extra });
    await held(change, kindOf, `the merge and review policy (${file})`);
  });
}

for (const todo of ['true', "'waiting for the implementation'"]) {
  test(`[2060-54d10b] node:test's { todo: ${todo} } trips the skip wire while quoted and commented examples do not`, async (t) => {
    const file = 'test/pending.test.mjs';
    const content = [
      "import { test } from 'node:test';",
      'const example = "test(\'example\', { todo: true }, () => {});";',
      "// test('example', { todo: true }, () => {});",
      `test('pending', { todo: ${todo} }, () => {});`,
      '',
    ].join('\n');
    const change = changed(t, file, content);
    assert.deepEqual(addedSkips(change), [{ kind: 'skip', path: file, line: 4 }]);
    await held(change, pathTrips({ prefix: '', migrations: null, extra: [] }), `a skip marker added to a test (${file}:4)`);
  });
}
