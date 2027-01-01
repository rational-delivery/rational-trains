import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function fixture(t, source) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-v8-2952-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const raw = path.join(root, 'raw');
  fs.mkdirSync(raw);
  fs.copyFileSync(new URL('../v8-lcov.mjs', import.meta.url), path.join(root, 'v8-lcov.mjs'));
  const file = path.join(root, 'subject.mjs');
  fs.writeFileSync(file, source);
  return { root, raw, url: pathToFileURL(file).href, out: path.join(root, 'out.lcov') };
}

function writeProcess(f, index, functions) {
  const name = path.join(f.raw, `coverage-${100000 + index}-1-0.json`);
  fs.writeFileSync(name, JSON.stringify({ result: [{ url: f.url, functions }] }));
  return name;
}

function convert(f) {
  const run = spawnSync(process.execPath, ['--max-old-space-size=64', 'v8-lcov.mjs', f.raw, f.out], {
    cwd: f.root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: f.root, PATH: process.env.PATH },
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, `the standalone merger must finish within its 64 MiB heap (signal ${run.signal}):\n${run.stderr}`);
  assert.equal(run.stderr, '');
  return fs.readFileSync(f.out, 'utf8');
}

const range = (startOffset, endOffset, count) => ({ startOffset, endOffset, count });
const fn = (ranges, isBlockCoverage = true) => ({ functionName: '', isBlockCoverage, ranges });

// protects: repeated process views exhausting the heap (process); a separate locked file is required by the test-author contract.
test('[2952-4e7125] three thousand processes with identical range shapes produce every LCOV byte within a 64 MiB heap', (t) => {
  let source = '';
  const functions = [];
  const branches = [];
  const lines = [];
  let line = 1;
  for (let n = 0; n < 8; n += 1) {
    const start = source.length;
    const firstLine = line;
    source += `export function choice${n}(value) {\n`;
    lines.push([line++, 2]);
    const inner = [];
    const ownBranches = [];
    for (let b = 0; b < 62; b += 1) {
      const from = source.length;
      source += `  if (value === ${b}) return ${b};\n`;
      inner.push(range(from, source.length, b % 3));
      ownBranches.push([line, from, source.length, b % 3]);
      lines.push([line++, b % 3]);
    }
    source += '}\n';
    lines.push([line++, 2]);
    const end = source.length;
    functions.unshift(fn([range(start, end, 2), ...inner]));
    branches.push([firstLine, start, end, start, end, 2], ...ownBranches.map(([at, from, to, count]) => [at, start, end, from, to, count]));
  }
  const f = fixture(t, source);
  const expected = (processes) => [
    'TN:', 'SF:subject.mjs',
    ...branches.map(([at, start, end, from, to, count]) => `BRDA:${at},${start}:${end},${from}:${to},${count * processes}`),
    ...lines.map(([at, count]) => `DA:${at},${count * processes}`),
    'end_of_record', '',
  ].join('\n');
  const first = writeProcess(f, 0, functions);
  assert.equal(convert(f), expected(1), 'the same heap fits one process and the complete output');
  for (let i = 1; i < 3000; i += 1) fs.linkSync(first, path.join(f.raw, `coverage-${100000 + i}-1-0.json`));
  assert.equal(convert(f), expected(3000));
});

// protects: combining unequal spans, range orders or coverage kinds changing branch and line counts (process).
test('[2952-1f2d44] different shapes retain the exact sum over processes, function order, BRDA order and DA bytes', (t) => {
  const f = fixture(t, 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n');
  const views = [
    fn([range(0, 16, 10), range(2, 8, 2), range(6, 12, 5)]),
    fn([range(0, 16, 20), range(2, 8, 3), range(6, 12, 7)]),
    fn([range(0, 16, 30), range(6, 12, 11), range(2, 8, 13)]),
    fn([range(0, 16, 40), range(4, 10, 17)]),
    fn([range(0, 16, 50)], false),
    fn([range(0, 16, 60)]),
  ];
  views.forEach((view, i) => writeProcess(f, i, i ? [view] : [fn([range(16, 24, 4), range(20, 22, 0)]), view]));
  assert.equal(convert(f), [
    'TN:', 'SF:subject.mjs',
    'BRDA:1,0:16,0:16,210',
    'BRDA:2,0:16,2:8,168',
    'BRDA:3,0:16,4:10,187',
    'BRDA:3,0:16,4:8,145',
    'BRDA:4,0:16,6:12,173',
    'BRDA:4,0:16,6:10,150',
    'BRDA:4,0:16,6:8,143',
    'BRDA:9,16:24,16:24,4',
    'BRDA:11,16:24,20:22,0',
    'DA:1,210', 'DA:2,168', 'DA:3,145', 'DA:4,150',
    'DA:5,150', 'DA:6,173', 'DA:7,210', 'DA:8,210',
    'DA:9,4', 'DA:10,4', 'DA:11,0', 'DA:12,4',
    'end_of_record', '',
  ].join('\n'));
});
