import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { coveringTests } from '../covering-tests.mjs';
import { copyTree, run } from '../static/mutator.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/static/mutator/', import.meta.url));

test('[2474-f285a6] an empty reach-map choice retries the unbounded tests without expanding to the whole lane', async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2474-reach-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'repo');
  fs.cpSync(path.join(FIXTURE, 'repo'), root, { recursive: true });
  const file = 'lib/unreached.mjs';
  const listing = 'ci/test/listing.test.mjs';
  fs.writeFileSync(path.join(root, file), 'export const untouched = 42;\n');
  fs.writeFileSync(path.join(root, listing), [
    "import fs from 'node:fs';",
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('lists the source folder', () => assert.ok(fs.readdirSync('lib').length));",
    '',
  ].join('\n'));
  const entry = { path: listing, suite: 'ci', component: null, target: null, files: [], dirs: [], exit: 0, bounded: true };
  const reach = { commit: 'a'.repeat(40), tests: new Map([[listing, entry]]), differ: [], added: new Set() };
  const files = copyTree(root, path.join(scratch, 'inspection'));
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const selection = { file, suite: 'system', files, read, prefix: '' };
  assert.deepEqual(coveringTests(selection).paths, [listing], 'without a map only the unbounded test covers this source');
  assert.deepEqual(coveringTests({ ...selection, reach }).paths, [], 'the map clears the last candidate');

  const bin = path.join(scratch, 'bin');
  const log = path.join(scratch, 'calls.jsonl');
  fs.mkdirSync(bin);
  // Like the product's stand-in, record the exact test command; no mutation engine is needed to exercise selection.
  const standIn = path.join(scratch, 'stand-in.cjs');
  fs.writeFileSync(standIn, [
    "const fs = require('node:fs');",
    "fs.appendFileSync(process.env.MUTATOR_STANDIN_LOG, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');",
    '',
  ].join('\n'));
  const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
  fs.writeFileSync(path.join(bin, 'mutator'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(standIn)} "$@"\n`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH, MUTATOR_STANDIN_LOG: process.env.MUTATOR_STANDIN_LOG };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
  process.env.MUTATOR_STANDIN_LOG = log;

  const result = await run({ root, tmp: path.join(scratch, 'run'), lcov: [path.join(FIXTURE, 'system-ci.lcov')] }, {
    systemDir: '.', appDir: '.', workers: 1, budgetMs: 30_000,
    tiers: { always: [], triggers: [] }, whole: { night: 0, of: 1, files: [file] }, reach,
  });
  assert.deepEqual(result.completed, [file], 'the stand-in mutator finished the file');
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(calls.length, 1);
  const args = calls[0].args;
  const command = args[args.indexOf('--test-command') + 1];
  assert.equal(command.split(' ./lib/test-names.mjs ')[1], `'${listing}'`,
    'retry without the map must retain the unbounded test alone, without unrelated calc, cli, shapes, slow or tools tests');
});
