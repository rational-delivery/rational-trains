// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { brief, runScope, scopeText } from '../run-scope.mjs';
import { main as selectMain } from '../select-tests.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { renderCar } from '../../cloud-reviewer/car-report.mjs';
import { wrapperRow } from '../../quality/testRuns.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
const CLOUD_TEST = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8');
const TEST_SCOPE = path.join(systemRoot(), 'ci/run-scope.mjs');
const AFFECTED = { version: 1, scope: 'affected', reason: 'RT_TEST_SCOPE=affected in the environment', base: { commit: 'abc12345', ref: 'origin/train/9.9', from: 'PR #1' }, changed: ['apps/web/src/a.js'], always: ['apps/web/src/test/doctrine/words.test.js', 'apps/web/src/a.js', 'rational-trains/lib/x.mjs'], testFiles: 558 };
const FULL = { version: 1, scope: 'full', reason: 'RT_TEST_SCOPE=full in rational-trains/settings.defaults.conf', base: null, changed: [], always: [] };
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

function block(text, open, close) {
  const lines = text.split('\n');
  const from = lines.findIndex((l) => l === open);
  assert.ok(from >= 0, `has ${open}`);
  const to = lines.findIndex((l, i) => i > from && l === close);
  assert.ok(to > from, `and closes it with ${close}`);
  return lines.slice(from, to + 1).join('\n');
}

const SELECT_BLOCK = block(RUN_TESTS, 'vitest_mode=(run)', '[ "${#related[@]}" -gt 0 ] && vitest_mode=(related ${related[@]+"${related[@]}"} --run)');
const SUITE_BLOCK = block(RUN_TESTS, 'if [ -z "$suite_command" ] && [ -z "$suite_report" ]; then', 'fi');

// A stand-in pnpm records each call; `selection` is the uploaded file's text, or undefined for none.
function runSuite({ suite_command = '', suite_report = '', selection, script = 'vitest run', coverage = '0', stub = {} }) {
  const dir = tmp('rt-1827-sh-');
  const bin = path.join(dir, 'bin');
  for (const d of [bin, path.join(dir, 'app'), path.join(dir, 'report'), path.join(dir, 'rational-trains/ci')]) fs.mkdirSync(d, { recursive: true });
  if (selection !== undefined) fs.writeFileSync(path.join(dir, 'rational-trains/ci/test-selection.json'), selection);
  fs.writeFileSync(path.join(dir, 'app/package.json'), JSON.stringify({ scripts: { test: script, pretest: 'node gen.mjs' } }));
  const calls = path.join(dir, 'calls.txt');
  fs.writeFileSync(path.join(bin, 'pnpm'), `#!/usr/bin/env bash\necho "$(basename "$PWD") $*" >> ${JSON.stringify(calls)}\nkey="STUB_\${2//[^A-Za-z0-9]/_}"\nexit "\${!key:-\${STUB_EXIT:-0}}"\n`, { mode: 0o755 });
  const code = SELECT_BLOCK.replace('node $rt/ci/run-scope.mjs', `node ${JSON.stringify(TEST_SCOPE)}`);
  assert.notEqual(code, SELECT_BLOCK, 'the block calls run-scope.mjs');
  const body = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=rational-trains\napp=${JSON.stringify(path.join(dir, 'app'))}\npm=pnpm\nrun_sep=\nlimit=()\nvitest_bin=(pnpm exec vitest)\nvitest_args=(--maxWorkers=28 --reporter=json "--outputFile.json=$src/report/vitest.json")\nsuite_command=${JSON.stringify(suite_command)}\nsuite_report=${JSON.stringify(suite_report)}\n${code}\n${SUITE_BLOCK}\necho "VITEST=\${vitest:-}"\n`;
  const out = spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, VITEST_COVERAGE: coverage, ...stub } });
  assert.equal(out.status, 0, out.stderr);
  const kept = path.join(dir, 'report/test-selection.json');
  return {
    dir,
    stdout: out.stdout,
    calls: (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '').trim().split('\n').filter(Boolean).map((c) => c.replaceAll(dir, 'ROOT')),
    kept: fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')) : null,
  };
}

const TODAY = ['app run pretest', 'app exec vitest run --maxWorkers=28 --reporter=json --outputFile.json=ROOT/report/vitest.json'];
const TODAY_SCRIPT = ['app run test --maxWorkers=28 --reporter=json --outputFile.json=ROOT/report/vitest.json'];
const RELATED = 'exec vitest related ROOT/apps/web/src/a.js ROOT/apps/web/src/test/doctrine/words.test.js ROOT/rational-trains/lib/x.mjs --run --maxWorkers=28 --reporter=json --outputFile.json=ROOT/report/vitest.json';

test('#1827 run-tests.sh: a full selection runs today\'s suite, byte for byte', () => {
  for (const [vars, calls] of [
    [{}, TODAY],
    [{ suite_report: 'vitest-json' }, TODAY],
    [{ suite_command: 'test', suite_report: 'vitest-json' }, TODAY_SCRIPT],
  ]) {
    for (const [selection, coverage, reason] of [
      [JSON.stringify(FULL), '0', FULL.reason],
      [undefined, '0', 'no selection reached this run'],
      [undefined, '1', 'a coverage build runs every test'],
      ['{ not json', '0', /^the selection cannot be read: /],
      [JSON.stringify(AFFECTED), '1', 'a coverage build runs every test'],
    ]) {
      const r = runSuite({ ...vars, selection, coverage });
      assert.deepEqual(r.calls, calls, `${JSON.stringify(vars)} ${selection}`);
      assert.match(r.stdout, /^VITEST=0$/m);
      assert.equal(r.kept.scope, 'full');
      if (typeof reason === 'string') assert.equal(r.kept.reason, reason);
      else assert.match(r.kept.reason, reason);
    }
  }
});

test('#1827 run-tests.sh: an affected selection runs one vitest related with the changed and the always files', () => {
  const text = JSON.stringify(AFFECTED);
  const plain = runSuite({ selection: text, stub: { STUB_vitest: '3' } });
  assert.deepEqual(plain.calls, ['app run pretest', `app ${RELATED}`]);
  assert.match(plain.stdout, /^VITEST=3$/m);
  assert.deepEqual(plain.kept, AFFECTED);
  const first = runSuite({ suite_command: 'test', suite_report: 'vitest-json', selection: text });
  assert.deepEqual(first.calls, ['app run --if-present pretest', `app ${RELATED}`]);
  assert.deepEqual(runSuite({ suite_command: 'test', suite_report: 'vitest-json', selection: text, script: 'vitest' }).calls, first.calls);
  assert.deepEqual(runSuite({ suite_command: 'test', suite_report: 'vitest-json', selection: text, stub: { STUB___if_present: '1' } }).calls, ['app run --if-present pretest']);

  const own = runSuite({ suite_command: 'test', suite_report: 'vitest-json', selection: text, script: 'vitest run --project unit' });
  assert.deepEqual(own.calls, TODAY_SCRIPT);
  assert.equal(own.kept.reason, 'the `test` script runs `vitest run --project unit`, not `vitest run`: it cannot take a selection');
  const exitOnly = runSuite({ suite_command: 'test', suite_report: 'none', selection: text });
  assert.deepEqual(exitOnly.calls, ['app run test']);
  assert.equal(exitOnly.kept.reason, 'RT_TEST_REPORT=none: the suite cannot take a selection');
});

test('#1827 runScope: any doubt is full, with its reason', () => {
  const at = (s, extra = {}) => runScope({ text: s === null ? null : typeof s === 'string' ? s : JSON.stringify(s), root: '/app', ...extra });
  assert.deepEqual(at(FULL), { selection: FULL, related: [] });
  assert.deepEqual(at(FULL, { coverage: true }), { selection: FULL, related: [] }, 'the uploaded reason is the more precise');
  assert.deepEqual(at(AFFECTED).related, ['/app/apps/web/src/a.js', '/app/apps/web/src/test/doctrine/words.test.js', '/app/rational-trains/lib/x.mjs']);
  for (const [s, extra, reason] of [
    [{ ...AFFECTED, scope: 'some' }, {}, 'the selection\'s scope is "some"'],
    [{ ...AFFECTED, changed: [] }, {}, 'the selection names no changed file'],
    [{ ...AFFECTED, always: 'x' }, {}, 'the selection names no changed file'],
    [{ ...AFFECTED, changed: [''] }, {}, 'the selection names no changed file'],
    [AFFECTED, { command: 'none' }, 'RT_TEST_COMMAND=none: the suite cannot take a selection'],
    [AFFECTED, { command: 'test', script: null }, 'the `test` script runs `nothing`, not `vitest run`: it cannot take a selection'],
    [AFFECTED, { coverage: true }, 'a coverage build runs every test'],
    [null, { coverage: true }, 'a coverage build runs every test'],
    [null, {}, 'no selection reached this run'],
  ]) {
    const r = at(/** @type {any} */ (s), extra);
    assert.deepEqual([r.selection.scope, r.selection.reason, r.related], ['full', reason, []], JSON.stringify([s, extra]));
  }
  assert.equal(at(AFFECTED, { command: 'test', script: ' vitest  run ' }).selection.scope, 'affected');
});

test('#1827 cloud-test.sh: --release, --coverage, --survey and --full force full; a car\'s run selects', async () => {
  assert.match(CLOUD_TEST, /\n {4}--full\) full=1; shift ;;\n/);
  const code = block(CLOUD_TEST, 'forced=', '  echo "== WARNING: the test selection could not be made: the run tests everything"');
  const args = (flags) => {
    const dir = tmp('rt-1827-wrapper-');
    const vars = Object.entries({ full: 0, coverage: 0, survey: 0, release: 0, label: 'car-1827', ...flags }).map(([k, v]) => `${k}=${v}`).join('; ');
    const r = spawnSync('bash', ['-c', `set -euo pipefail\ntmp=${JSON.stringify(dir)}\nrt=rational-trains\n${vars}\nnode() { printf '%s\\n' "$@" > "$tmp/args"; }\n${code}\necho went-up`], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /went-up/);
    return fs.readFileSync(path.join(dir, 'args'), 'utf8').replaceAll(dir, 'TMP').trim().split('\n');
  };
  const out = ['--label', 'car-1827', '--out', 'TMP/extra/rational-trains/ci/test-selection.json'];
  assert.deepEqual(args({}), ['rational-trains/ci/select-tests.mjs', '--flag-context', 'TMP/extra/rational-trains/ci/flag-context.json', ...out]);
  assert.deepEqual(args({ release: 1 }), ['rational-trains/ci/select-tests.mjs', '--full', 'a release into main runs every test (--release)', ...out]);
  assert.deepEqual(args({ coverage: 1 }), ['rational-trains/ci/select-tests.mjs', '--full', 'a coverage build runs every test (--coverage)', ...out]);
  assert.deepEqual(args({ coverage: 1, survey: 1 }), ['rational-trains/ci/select-tests.mjs', '--full', 'a survey runs every test (--survey)', ...out]);
  assert.deepEqual(args({ full: 1 }), ['rational-trains/ci/select-tests.mjs', '--full', 'every test, as --full asks', ...out]);

  const dir = tmp('rt-1827-select-');
  const file = path.join(dir, 'test-selection.json');
  const said = [];
  const io = { cwd: root, env: { ...process.env, RT_TEST_SCOPE: 'affected' }, print: (s) => said.push(s), warn: (s) => said.push(s) };
  assert.equal(await selectMain(['--full', 'a release into main runs every test (--release)', '--out', file], io), 0);
  const release = 'a release into main runs every test (--release)';
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, scope: 'full', reason: release, base: null, changed: [], always: [], lanes: { scope: 'full', reason: release } });
  assert.deepEqual(said, ['tests: full (a release into main runs every test (--release))']);
  assert.equal(await selectMain(['--full', ' ', '--out', file], io), 2);
});

function cacheOf(summary, selection) {
  const start = CLOUD_TEST.indexOf(`printf '%s' "\${summary:-$empty}" | node -e '\n`);
  assert.ok(start >= 0, 'cloud-test.sh records the run');
  const from = CLOUD_TEST.indexOf('\n', start) + 1;
  const script = CLOUD_TEST.slice(from, CLOUD_TEST.indexOf(`\n' "$per_minute" "$tmp/extra/$rt/ci/test-selection.json" "$cache/$cache_name"`, from));
  const dir = tmp('rt-1827-cache-');
  const selectionFile = path.join(dir, 'test-selection.json');
  if (selection) fs.writeFileSync(selectionFile, JSON.stringify(selection));
  const cache = path.join(dir, 'cache.json');
  const args = ['0.080496', selectionFile, cache, 'run-1', '1', '0', '', 'abc1234', 'feat/1827-x', 'cloud-build', 'E2_HIGHCPU_8', '', '', '0', 'bucket', '', path.join(dir, 'local-static.json')];
  const r = spawnSync(process.execPath, ['-e', script, ...args], { input: summary ? JSON.stringify(summary) : '', encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(cache, 'utf8'));
}

test('#1827 the wrapper\'s record carries the selection, and the summary\'s wins', () => {
  const crashed = cacheOf(null, AFFECTED);
  assert.deepEqual([crashed.commit, crashed.branch, crashed.coverageBuild, crashed.run], ['abc1234', 'feat/1827-x', false, 'run-1']);
  assert.deepEqual(crashed.selection, { scope: 'affected', reason: AFFECTED.reason, testFiles: 558 });
  const row = wrapperRow(crashed);
  assert.deepEqual([row.scope, row.files_selected, row.verdict], ['affected', null, 'FAILED']);
  const summary = { verdict: 'PASSED', tests: { total: 8, passed: 8, failed: 0, skipped: 0 }, files: { total: 3, failed: 0 }, vitest: { status: 0, wroteReport: true } };
  assert.equal(cacheOf({ ...summary, selection: null }, AFFECTED).selection, null, 'the run kept none: it ran every test');
  const ran = cacheOf({ ...summary, selection: brief(AFFECTED) }, FULL);
  assert.deepEqual([wrapperRow(ran).scope, wrapperRow(ran).files_selected], ['affected', 3]);
  assert.equal(cacheOf(null, null).selection, null);
  const lanes = { scope: 'affected', reason: 'a module', total: 10, reviewer: ['cloud-reviewer/test/a.test.mjs'], ci: ['ci/test/a.test.mjs', 'ci/test/b.test.mjs'] };
  const narrowed = cacheOf(null, { ...FULL, lanes });
  assert.deepEqual(narrowed.selection, { scope: 'full', reason: FULL.reason, testFiles: null, lanes: { scope: 'affected', reason: 'a module', total: 10, reviewer: 1, ci: 2 } }, '#1229: the lanes as counts');
  assert.equal(wrapperRow(narrowed).scope, 'affected', '#1229: a crashed narrowed run is no full run');
});

test('#1827 the report and the car report name the scope', () => {
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: 'run-1' };
  const options = { baselineDir: tmp('rt-1827-baseline-'), changed: null, release: false, typingContext: null };
  const judged = (selection, vitest = true) => {
    const dir = tmp('rt-1827-report-');
    if (vitest) fs.copyFileSync(path.join(here, 'fixtures/vitest-small.json'), path.join(dir, 'vitest.json'));
    if (selection) fs.writeFileSync(path.join(dir, 'test-selection.json'), JSON.stringify(selection));
    return summarise(dir, env, options);
  };
  const affected = judged(AFFECTED);
  assert.deepEqual(affected.selection, { scope: 'affected', reason: AFFECTED.reason, testFiles: 558 });
  const words = `affected, 3 of 558 files (${AFFECTED.reason})`;
  assert.equal(scopeText(affected), words);
  assert.match(renderReport(affected), new RegExp(`</div>\\n<p><b>Tests: ${words.replace(/[()]/g, '\\$&')}</b></p>\\n<div class="tiles">`));
  assert.equal(summaryLines(affected)[1], `   TESTS ${words}`);
  assert.equal(scopeText(judged(AFFECTED, false)), `affected, ? of 558 files (${AFFECTED.reason})`, 'no report: no count');
  const full = judged(FULL);
  assert.match(renderReport(full), /<p><b>Tests: full \(RT_TEST_SCOPE=full in rational-trains\/settings\.defaults\.conf\)<\/b><\/p>/);
  assert.ok(summaryLines(full).includes(`   TESTS full (${FULL.reason})`));
  const none = judged(null);
  assert.equal(none.selection, null);
  assert.doesNotMatch(renderReport(none), /<p><b>Tests: /);
  assert.ok(!summaryLines(none).some((l) => /^ {3}TESTS /.test(l)));

  const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
  const tests = { commit: 'abc1234', run: '2026_x_abc1234_ff', verdict: 'PASSED', tests: { passed: 8, total: 8 }, files: { failed: 0, total: 3 }, lint: { errors: 0, warnings: 0 }, seconds: 40, wallSeconds: 90, costUsd: 0.1, report: 'https://example.com/report.html' };
  const line = (t) => renderCar({ pr: 1, head: HEAD, tests: t, gemini: null, rows: [], version: null }).split('\n').find((l) => l.startsWith('**Tests in the cloud:**'));
  assert.match(line({ ...tests, selection: affected.selection }), new RegExp(`^\\*\\*Tests in the cloud:\\*\\* PASSED · tests ${words.replace(/[()]/g, '\\$&')} · 8/8 tests · `));
  assert.match(line({ ...tests, selection: full.selection }), /^\*\*Tests in the cloud:\*\* PASSED · tests full \(RT_TEST_SCOPE=full in rational-trains\/settings\.defaults\.conf\) · 8\/8 tests/);
  assert.match(line(tests), /^\*\*Tests in the cloud:\*\* PASSED · 8\/8 tests/);
});
