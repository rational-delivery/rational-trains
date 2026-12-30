// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { COPY_FILE, LICENCE } from '../copy-integrity.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { pinned, putAll, unlayable } from './fixtures/laid-release.mjs';
import { tmp } from './run-side.mjs';

const TOOL = path.join(systemRoot(), 'ci/copy-integrity.mjs');
const NO_EXIT = `--import=data:text/javascript,${encodeURIComponent("process.exit = () => { throw new Error('process.exit was called'); };")}`;
const WRITE = ['--write', '--source', 'example-owner/example-repo', '--commit', 'abcdef1234567'];
const FROM = '2 files from example-owner/example-repo at abcdef1234567';

/** @param {...string} args */
function command(...args) {
  const r = spawnSync(process.execPath, [NO_EXIT, TOOL, ...args], { encoding: 'utf8', timeout: 120_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
/** @param {Record<string, string>} files */
function product(files) {
  const root = tmp('rt-2879-');
  putAll(root, files);
  return root;
}

// protects: every way out of --check, and of wrong usage, keeping its exit code and whole output without process.exit (process)
test('[2879-62b405] with no process.exit, a copy as recorded gives 0, one that differs 1, and wrong usage 2', () => {
  const root = product({ 'rational-trains/a.mjs': 'a\n', 'rational-trains/b.mjs': 'b\n' });
  assert.deepEqual(command('--check', '--root', root), { code: 0, out: `copy integrity: absent (no ${COPY_FILE}: the system is not a copy here)\n`, err: '' });
  assert.deepEqual(command(...WRITE, '--root', root), { code: 0, out: `${COPY_FILE}: ${FROM}\n`, err: '' });
  assert.deepEqual(command('--check', '--root', root), { code: 0, out: `copy integrity: ok, ${FROM}\n`, err: '' });

  putAll(root, { 'rational-trains/a.mjs': 'edited\n', 'rational-trains/c.mjs': 'c\n' });
  fs.rmSync(path.join(root, 'rational-trains/b.mjs'));
  const out = path.join(root, 'integrity.json');
  assert.deepEqual(command('--check', '--root', root, '--out', out), {
    code: 1,
    out: `copy integrity: FAILED, rational-trains/ differs from its record (${FROM}): 1 changed, 1 added, 1 missing\n   changed rational-trains/a.mjs\n   added rational-trains/c.mjs\n   missing rational-trains/b.mjs\n`,
    err: '',
  });
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).state, 'failed');

  for (const wrong of [[], ['--check', '--write'], ['--write', '--root', root], ['--check', '--unknown']]) {
    const r = command(...wrong);
    assert.deepEqual([r.code, r.out], [2, ''], wrong.join(' '));
    assert.match(r.err, /^node rational-trains\/ci\/copy-integrity\.mjs --write .* \| --check \[--root DIR\] \[--out <file>\]\n$/);
  }
});

// protects: a refused --write going on to write its record once process.exit no longer stops it (process)
test('[2879-17c75e] with no process.exit, --write beside a pin or with an ignored licence gives 1 and writes no record', () => {
  const beside = product({ ...pinned(unlayable('0.9.1')), 'rational-trains/a.mjs': 'a\n' });
  const refused = command(...WRITE, '--root', beside);
  assert.deepEqual([refused.code, refused.out], [1, '']);
  assert.match(refused.err, /^rational-trains\.pin is this product's record, so no rational-trains\.copy is written: .*\n$/);
  assert.equal(fs.existsSync(path.join(beside, COPY_FILE)), false);

  const ignoring = product({ '.gitignore': 'LICENSE\n', [`rational-trains/${LICENCE}`]: 'terms\n' });
  assert.equal(spawnSync('git', ['init', '-q', ignoring]).status, 0);
  const lacking = command(...WRITE, '--root', ignoring);
  assert.deepEqual([lacking.code, lacking.out], [1, '']);
  assert.match(lacking.err, /^rational-trains\/LICENSE: the product's git ignores it, .*; no record written\n$/);
  assert.equal(fs.existsSync(path.join(ignoring, COPY_FILE)), false);
});
