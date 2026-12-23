// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isTestLanes, REGISTRY } from '../../lib/settings.mjs';
import { lanesOf } from '../../lib/seams/lanes.mjs';
import { productLanesOf, renderReport, summarise, summaryLines } from '../report.mjs';
import { runScope, scopeText } from '../run-scope.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
const LANES = path.join(systemRoot(), 'lib/seams/lanes.mjs');
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
function block(open, close) {
  const lines = RUN_TESTS.split('\n');
  const from = lines.indexOf(open);
  const to = lines.findIndex((l, i) => i > from && l === close);
  assert.ok(from >= 0 && to > from, `run-tests.sh has ${open} … ${close}`);
  return lines.slice(from, to + 1).join('\n');
}
const SELECT = block('vitest_mode=(run)', '[ "${#related[@]}" -gt 0 ] && vitest_mode=(related ${related[@]+"${related[@]}"} --run)').replace('node $rt/ci/run-scope.mjs', `node ${JSON.stringify(path.join(systemRoot(), 'ci/run-scope.mjs'))}`);
const SUITE = block('if [ -z "$suite_command" ] && [ -z "$suite_report" ]; then', 'fi');
const LOOP = block("  while IFS= read -r -d '' name && IFS= read -r -d '' run; do", '  done < "$lane_list"');
const AFFECTED = { version: 1, scope: 'affected', reason: 'RT_TEST_SCOPE=affected in the environment', base: null, changed: ['svc/app.py'], always: ['svc/tests/test_smoke.py'], testFiles: 4 };

/** A stand-in pytest and pnpm, each call recorded with its folder, arguments, RT_SCOPE and RT_CHANGED_FILE's lines. */
function sh(code, { vars = {}, env = {}, selection } = {}) {
  const dir = tmp('rt-458-');
  for (const d of ['bin', 'app', 'report', 'rational-trains/ci']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app/package.json'), '{"scripts":{}}');
  if (selection) fs.writeFileSync(path.join(dir, 'rational-trains/ci/test-selection.json'), JSON.stringify(selection));
  const calls = path.join(dir, 'calls.txt');
  const record = `echo "$(basename "$0") $(basename "$PWD") [$*] \${RT_SCOPE:-} $(tr '\\n' ' ' < "\${RT_CHANGED_FILE:-/dev/null}")" >> ${JSON.stringify(calls)}\n`;
  fs.writeFileSync(path.join(dir, 'bin/pytest'), `#!/usr/bin/env bash\n${record}exit "\${STUB_EXIT:-0}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin/pnpm'), `#!/usr/bin/env bash\n${record}`, { mode: 0o755 });
  const assign = Object.entries({ suite_command: '', suite_report: '', ...vars }).map(([k, v]) => `${k}=${JSON.stringify(v)}`);
  const body = ['set -uo pipefail', `src=${JSON.stringify(dir)}`, 'rt=rational-trains', `app=${JSON.stringify(path.join(dir, 'app'))}`, 'pm=pnpm', 'limit=()', 'vitest_bin=(pnpm exec vitest)', 'vitest_args=(--reporter=json)', ...assign, code, 'echo "VITEST=${vitest:-}"'].join('\n');
  const out = spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, ...env } });
  const said = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [];
  return { dir, status: out.status, stdout: out.stdout, stderr: out.stderr, calls: said.map((c) => c.replaceAll(dir, 'ROOT').trimEnd()) };
}

// protects: RT_TEST_COMMAND=cmd:… and a lanes file accepted, a script's name and name=script pairs as before
test('#458 the settings: a cmd: command and a lanes file are values, a bare or multi-line command is not', () => {
  const entry = REGISTRY.find((e) => e.variable === 'RT_TEST_COMMAND');
  const valid = (v) => (typeof entry.valid === 'function' ? entry.valid(v) : entry.valid.test(v));
  for (const v of ['test', 'test:unit', 'none', 'cmd:pytest -q', 'cmd:uv run pytest -q -k "not slow"']) assert.ok(valid(v), v);
  for (const v of ['cmd:', 'cmd: ', 'cmd:pytest\n-q', 'cmd:a~b', `cmd:${'x'.repeat(401)}`, 'pytest -q']) assert.ok(!valid(v), JSON.stringify(v));
  for (const v of ['.rational/lanes.json', 'qa=test:qa', 'qa=test:qa e2e=test:e2e']) assert.ok(isTestLanes(v), v);
  for (const v of ['lanes.txt', '../lanes.json', '/abs/lanes.json', 'qa=test:qa qa=test:x']) assert.ok(!isTestLanes(v), v);
});

// protects: a lanes file held to the seam's table, every problem named, before any lane runs; [1832-85a91d] a whitespace command
test('#458 lanesOf: a file\'s lanes as cmd: commands, a broken file refused with its problems, pairs as before', () => {
  const dir = tmp('rt-458-lanes-');
  const write = (doc) => fs.writeFileSync(path.join(dir, 'lanes.json'), typeof doc === 'string' ? doc : JSON.stringify(doc));
  write([{ name: 'py', command: 'pytest -q "a b"' }, { name: 'e2e', command: 'npm run e2e', report: { format: 'none' } }]);
  assert.deepEqual(lanesOf('lanes.json', dir), [{ name: 'py', script: 'cmd:pytest -q "a b"' }, { name: 'e2e', script: 'cmd:npm run e2e', report: 'none' }]);
  assert.deepEqual(lanesOf('qa=test:qa', dir), [{ name: 'qa', script: 'test:qa' }]);
  assert.deepEqual(lanesOf(null, dir), []);
  for (const [doc, words] of [
    [[{ name: 'py' }, { name: 'Py', command: 'x', extra: 1 }], /\$\[0\]\.command: missing\n\$\[1\]\.name: "Py" does not match .*\n\$\[1\]\.extra: not in the contract/],
    [[{ name: 'py', command: 'a' }, { name: 'py', command: 'b' }], /the lane py is named twice/],
    [[{ name: 'py', command: 'a' }, { name: 'e2e', command: ' \t ' }], /lanes\.json \(RT_TEST_LANES\) breaks .*\n\$\[1\]\.command: the lane e2e's command is only whitespace, which runs nothing and passes$/],
    [[], /\$: fewer than 1 items/],
    ['{ not json', /lanes\.json, which cannot be read: /],
  ]) {
    write(doc);
    assert.throws(() => lanesOf('lanes.json', dir), words);
  }
  const cli = spawnSync(process.execPath, [LANES], { cwd: dir, encoding: 'utf8', env: { ...process.env, RT_TEST_LANES: 'lanes.json' } });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /^lanes: .*cannot be read/);
  const old = spawnSync(process.execPath, [LANES], { cwd: dir, encoding: 'utf8', env: { ...process.env, RT_TEST_LANES: 'qa=test:qa' } });
  assert.deepEqual([old.status, old.stdout], [0, 'qa\0test:qa\0']);
  assert.match(old.stderr, /name=script pairs, read until 0\.7\.32/);
});

// protects: the done-when: a cmd: suite runs in the app with no package manager and no argument added, its exit the verdict
test('#458 run-tests.sh: cmd:pytest -q runs as written, its exit the verdict, the scope handed in', () => {
  for (const [exit, verdict] of [['0', 'VITEST=0'], ['1', 'VITEST=1']]) {
    const r = sh(`${SELECT}\n${SUITE}`, { vars: { suite_command: 'cmd:pytest -q' }, env: { STUB_EXIT: exit } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^${verdict}$`, 'm'));
    assert.deepEqual(r.calls, ['pytest app [-q] full']);
  }
  const affected = sh(`${SELECT}\n${SUITE}`, { vars: { suite_command: 'cmd:pytest -q', suite_report: 'none' }, selection: AFFECTED });
  assert.deepEqual(affected.calls, ['pytest app [-q] affected ROOT/svc/app.py ROOT/svc/tests/test_smoke.py']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(affected.dir, 'report/test-selection.json'), 'utf8')).scope, 'affected');
  assert.deepEqual(runScope({ text: JSON.stringify(AFFECTED), root: '/app', command: 'cmd:pytest -q', report: 'none' }).related, ['/app/svc/app.py', '/app/svc/tests/test_smoke.py']);
  const refused = sh(block('if [ "${suite_command#cmd:}" != "$suite_command" ] && [ -n "$suite_report" ] && [ "$suite_report" != none ] && [ "${suite_report#junit-xml:}" = "$suite_report" ]; then', 'fi'), { vars: { suite_command: 'cmd:pytest -q', suite_report: 'vitest-json' } });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /RT_TEST_COMMAND=cmd:pytest -q is read by its exit alone: RT_TEST_REPORT=vitest-json has no report to read/);
});

// protects: the done-when: a lane whose command has quoted arguments runs intact, one reading stdin takes no later lane
test('#458 run-tests.sh: a lanes file\'s commands run intact from the root, a script lane by the manager', () => {
  const dir = tmp('rt-458-file-');
  fs.writeFileSync(path.join(dir, 'lanes.json'), JSON.stringify([{ name: 'args', command: `cat; printf '%s|' "a b" 'c  d' e; exit 4` }, { name: 'py', command: 'pytest -q tests/' }]));
  const listed = spawnSync(process.execPath, [LANES], { cwd: dir, encoding: 'utf8', env: { ...process.env, RT_TEST_LANES: 'lanes.json' } });
  assert.equal(listed.status, 0, listed.stderr);
  const list = path.join(dir, 'list');
  fs.writeFileSync(list, `${listed.stdout}qa\0test:qa\0`);
  const r = sh(`(\n${LOOP}\n)`, { vars: { lane_list: list } });
  assert.equal(r.status, 0, r.stderr);
  const read = (f) => fs.readFileSync(path.join(r.dir, 'report', f), 'utf8');
  assert.deepEqual([read('lane-args.txt'), read('lane-args.status'), read('lane-py.status'), read('lane-qa.status')], ['a b|c  d|e|', '4\n', '0\n', '0\n']);
  assert.deepEqual(r.calls.map((c) => c.replace(/^(\S+) \S+/, '$1 ROOT')), ['pytest ROOT [-q tests/]', 'pnpm ROOT [run test:qa]']);
});

// protects: the report reads a cmd: suite by its exit, never as a crashed Vitest, and a lane of format none counts nothing
test('#458 the report: a cmd: suite passes or fails on its exit, and names its command', () => {
  const green = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: 'run-1' };
  const options = { baselineDir: tmp('rt-458-baseline-'), changed: null, release: false, typingContext: null };
  const judged = (status, selection) => {
    const dir = tmp('rt-458-report-');
    for (const l of ['lint', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${l}.txt`), '');
    if (selection) fs.writeFileSync(path.join(dir, 'test-selection.json'), JSON.stringify(selection));
    return summarise(dir, { ...green, SUITE_COMMAND: 'cmd:pytest -q', VITEST_STATUS: status }, options);
  };
  const ok = judged('0');
  assert.deepEqual([ok.verdict, ok.suite], ['PASSED', { command: 'cmd:pytest -q', report: 'none', ran: true }]);
  assert.match(summaryLines(ok)[0], /tests: count unknown \(its exit is the verdict\): `cmd:pytest -q` exited 0/);
  const red = judged('1', AFFECTED);
  assert.deepEqual([red.verdict, red.failedGates], ['FAILED', ['tests']]);
  assert.match(renderReport(red), /<h2>The main suite failed<\/h2><p class="bad"><code>pytest -q<\/code> exited 1/);
  assert.equal(scopeText(red), `affected, handed to the command (${AFFECTED.reason})`);

  const dir = tmp('rt-458-lanes-');
  fs.writeFileSync(path.join(dir, 'lanes.json'), JSON.stringify([{ name: 'e2e', command: 'x', report: { format: 'none' } }, { name: 'unit', command: 'y' }]));
  for (const [name, n] of [['e2e', 100], ['unit', 3]]) {
    fs.writeFileSync(path.join(dir, `lane-${name}.txt`), `ℹ tests ${n}\nℹ pass ${n}\nℹ fail 0\n`);
    fs.writeFileSync(path.join(dir, `lane-${name}.status`), '0\n');
  }
  assert.deepEqual(productLanesOf(dir, 'lanes.json', dir), [
    { name: 'e2e', script: 'cmd:x', status: 0, pass: null, fail: null, counted: false },
    { name: 'unit', script: 'cmd:y', status: 0, pass: 3, fail: 0 },
  ]);
  fs.writeFileSync(path.join(dir, 'lint.txt'), '');
  const noSuite = { SUITE_COMMAND: 'none', VITEST_STATUS: 'none', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', SERVICES_STATUS: 'absent', PRODUCT_LANES: path.join(dir, 'lanes.json') };
  assert.deepEqual(summarise(dir, { ...green, ...noSuite }, options).tests, { total: 3, passed: 3, failed: 0, skipped: 0, from: 'lanes' }, 'the none lane stays out of the totals (#1291)');
});
