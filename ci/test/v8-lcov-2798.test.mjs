import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const converter = fileURLToPath(new URL('../v8-lcov.mjs', import.meta.url));
const runner = fs.readFileSync(new URL('../run-tests.sh', import.meta.url), 'utf8');
const expected = 'TN:\nSF:lib/value.mjs\nDA:1,5\nend_of_record\n';

function fixture(t, whole = true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-v8-2798-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['ci/test', 'lib', 'report/v8-ci']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.copyFileSync(converter, path.join(root, 'ci/v8-lcov.mjs'));
  const raw = path.join(root, 'report/v8-ci');
  const source = 'export const value = 1;\n';
  fs.writeFileSync(path.join(root, 'lib/value.mjs'), source);
  if (whole) {
    for (const count of [2, 3]) {
      const result = [{ url: pathToFileURL(path.join(root, 'lib/value.mjs')).href, functions: [{ functionName: '', isBlockCoverage: false, ranges: [{ startOffset: 0, endOffset: source.length, count }] }] }];
      fs.writeFileSync(path.join(raw, `coverage-${process.pid}-${count}-0.json`), JSON.stringify({ result }));
    }
  }
  return { root, raw, out: path.join(root, 'report/system-ci.lcov') };
}

function shortFile(f, index = 10, empty = false) {
  const scripts = ['node_modules/dependency/index.mjs', 'ci/test/interrupted.test.mjs', 'train/ops/snapshot.mjs', 'lib/tool with space.mjs', 'lib/fourth.mjs'];
  const whole = JSON.stringify({ result: scripts.map((file) => ({ url: pathToFileURL(path.join(f.root, file)).href, functions: [] })) });
  const text = whole.slice(0, empty ? 0 : -2);
  const name = `coverage-${process.pid}-${index}-0.json`;
  fs.writeFileSync(path.join(f.raw, name), text);
  return { name, bytes: Buffer.byteLength(text) };
}

function runCommand(f, command, args, env = {}) {
  const log = path.join(f.root, 'command.txt');
  const fd = fs.openSync(log, 'w');
  let run;
  try {
    run = spawnSync(command, args, {
      cwd: f.root, timeout: 60_000, stdio: ['ignore', fd, fd],
      env: { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: f.root, ...env },
    });
  } finally {
    fs.closeSync(fd);
  }
  assert.ifError(run.error);
  const said = fs.readFileSync(log, 'utf8');
  assert.equal(run.signal, null, said);
  return { status: run.status, said };
}

const convert = (f) => runCommand(f, process.execPath, ['ci/v8-lcov.mjs', f.raw, f.out]);

const diagnostics = (text) => text.split(/\r?\n/).filter((line) => line.startsWith('v8-lcov: '));

function named(text, short) {
  const lines = diagnostics(text).filter((line) => line.includes(short.name));
  assert.equal(lines.length, 1, `one diagnostic for ${short.name}:\n${text}`);
  assert.match(lines[0].replace(short.name, ''), new RegExp(`\\b${short.bytes}\\b`), 'the raw file size in bytes');
  assert.match(lines[0], /\b(alive|running|live)\b/i, 'the PID belongs to this still-running test process');
  assert.doesNotMatch(lines[0], /\b(dead|exited)\b|not (?:alive|running)/i);
  return lines[0];
}

// protects: a cut raw coverage file losing the whole lane instead of only its own hits (integration)
test('[2798-dfad99] a short raw file keeps exactly the whole files’ LCOV and identifies the interrupted scripts', (t) => {
  const f = fixture(t);
  const short = shortFile(f);
  const run = convert(f);
  assert.equal(run.status, 0, run.said);
  assert.equal(fs.readFileSync(f.out, 'utf8'), expected);
  const line = named(run.said, short);
  const scripts = ['ci/test/interrupted.test.mjs', 'train/ops/snapshot.mjs', 'lib/tool with space.mjs'];
  for (const script of scripts) assert.ok(line.includes(script), line);
  assert.ok(line.indexOf(scripts[0]) < line.indexOf(scripts[1]) && line.indexOf(scripts[1]) < line.indexOf(scripts[2]), line);
  assert.doesNotMatch(line, /node_modules|fourth\.mjs|file:\/\//);
  assert.ok(!line.includes(f.root), 'script names are relative to the working folder');
  assert.equal(diagnostics(run.said).at(-1), 'v8-lcov: 1 of 3 raw files left out');
  assert.equal(diagnostics(run.said).length, 2);
});

test('[2798-547e22] an empty raw file is named with zero bytes and leaves the whole files’ LCOV intact', (t) => {
  const f = fixture(t);
  const short = shortFile(f, 10, true);
  const run = convert(f);
  assert.equal(run.status, 0, run.said);
  assert.equal(fs.readFileSync(f.out, 'utf8'), expected);
  named(run.said, short);
  assert.deepEqual(diagnostics(run.said).slice(1), ['v8-lcov: 1 of 3 raw files left out']);
});

test('[2798-dfad99] five short files beside whole files remain within the bound, each named once', (t) => {
  const f = fixture(t);
  const shorts = Array.from({ length: 5 }, (_, i) => shortFile(f, 10 + i));
  const run = convert(f);
  assert.equal(run.status, 0, run.said);
  assert.equal(fs.readFileSync(f.out, 'utf8'), expected);
  for (const short of shorts) named(run.said, short);
  assert.equal(diagnostics(run.said).length, 6);
  assert.equal(diagnostics(run.said).at(-1), 'v8-lcov: 5 of 7 raw files left out');
});

for (const [description, whole, count, total] of [['all raw files short', false, 1, 1], ['six short files beside whole ones', true, 6, 8]]) {
  test(`[2798-2aaa8c] ${description} fails with every skipped name and writes no LCOV`, (t) => {
    const f = fixture(t, whole);
    const shorts = Array.from({ length: count }, (_, i) => shortFile(f, 10 + i));
    const run = convert(f);
    assert.equal(run.status, 1, run.said);
    assert.equal(fs.existsSync(f.out), false, 'a failed conversion must not publish partial coverage');
    for (const short of shorts) named(run.said, short);
    assert.ok(diagnostics(run.said).includes(`v8-lcov: ${count} of ${total} raw files left out`), run.said);
  });
}

test('[2798-78de08] whole files retain today’s LCOV bytes and print nothing', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.raw, 'unrelated.json'), '{');
  const run = convert(f);
  assert.equal(run.status, 0, run.said);
  assert.equal(run.said, '');
  assert.equal(fs.readFileSync(f.out, 'utf8'), expected);
});

test('[2798-78de08] an empty coverage folder retains today’s empty LCOV and prints nothing', (t) => {
  const f = fixture(t, false);
  const run = convert(f);
  assert.equal(run.status, 0, run.said);
  assert.equal(run.said, '');
  assert.equal(fs.readFileSync(f.out, 'utf8'), 'TN:\n');
});

test('#2798 a raw-file read error still fails instead of being skipped as malformed JSON', (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.raw, `coverage-${process.pid}-10-0.json`));
  const run = convert(f);
  assert.equal(run.status, 1, run.said);
  assert.match(run.said, /EISDIR/);
  assert.equal(fs.existsSync(f.out), false);
});

function laneRun(f) {
  const from = runner.indexOf('system_lane() {');
  const to = runner.indexOf('\ncpu_mark tests start', from);
  const summaryFrom = runner.lastIndexOf('for l in reviewer ci;');
  const summaryTo = runner.indexOf('\nif [ "$system_lanes" = skip ]', summaryFrom);
  assert.ok(from >= 0 && to > from && summaryFrom > to && summaryTo > summaryFrom);
  const lane = runner.slice(from, to).replace('node --test --import ./$rt/lib/test-names.mjs', "printf 'ℹ pass 1\\nℹ fail 0\\n'");
  fs.writeFileSync(path.join(f.root, 'report/reviewer.txt'), 'ℹ pass 1\nℹ fail 0\n');
  fs.writeFileSync(path.join(f.root, 'report/reviewer.status'), '0\n');
  const script = `set -uo pipefail
src=$PWD
rt=.
${lane}
system_lane ci ci/test
${runner.slice(summaryFrom, summaryTo)}
`;
  const run = runCommand(f, 'bash', ['-c', script], { VITEST_COVERAGE: '1' });
  assert.equal(run.status, 0, run.said);
  assert.equal(fs.readFileSync(path.join(f.root, 'report/ci.status'), 'utf8').trim(), '0', 'the lane tests passed');
  return { log: run.said, report: fs.readFileSync(path.join(f.root, 'report/ci.txt'), 'utf8') };
}

for (const count of [1, 6]) {
  test(`[2798-2f0656] the build log repeats the lane’s skipped-file diagnostics${count === 6 ? ' and coverage failure' : ''}`, (t) => {
    const f = fixture(t);
    const shorts = Array.from({ length: count }, (_, i) => shortFile(f, 10 + i));
    const run = laneRun(f);
    const laneAt = run.log.indexOf('== ci lane:');
    assert.ok(laneAt >= 0, run.log);
    const lines = diagnostics(run.log);
    assert.ok(lines.length >= count + 1, `skipped coverage must appear in the build log:\n${run.log}`);
    assert.deepEqual(lines, diagnostics(run.report), 'the build log repeats every diagnostic retained in the lane report');
    for (const short of shorts) named(run.log, short);
    for (const line of lines) assert.ok(run.log.indexOf(line) > laneAt, run.log);
    assert.ok(lines.includes(`v8-lcov: ${count} of ${count + 2} raw files left out`), run.log);
    if (count === 6) {
      assert.match(run.log.slice(laneAt), /^!! ci: its coverage was not written$/m);
      assert.equal(fs.existsSync(f.out), false);
    } else {
      assert.doesNotMatch(run.log, /!! ci: its coverage was not written/);
      assert.equal(fs.readFileSync(f.out, 'utf8'), expected);
    }
  });
}
