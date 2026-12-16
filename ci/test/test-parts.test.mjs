// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { summarise } from '../report.mjs';
import { filterGroups, gatesWithoutTools, parsePart, plan, split } from '../run-parts.mjs';
import { MISSING_FAILS, oneLine } from '../static/ratchet.mjs';
import { copySystem } from './fixtures/product.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** The same numbers on every run, a long tail of slow files among many fast ones. @param {number} n */
function unequal(n) {
  let x = 2224;
  return Array.from({ length: n }, () => {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    return Math.round((0.1 + (x / 2 ** 31) ** 4 * 120) * 10) / 10;
  });
}
/** @template T @param {T[]} list @param {number} seed */
const shuffled = (list, seed) => list.map((v, i) => [((i + 1) * 7919 * seed) % 104729, v]).sort((a, b) => Number(a[0]) - Number(b[0])).map(([, v]) => /** @type {T} */ (v));

const SECONDS = unequal(240);
const FILES = SECONDS.map((_, i) => ({ lane: ['reviewer', 'ci', 'vitest'][i % 3], path: i % 3 === 2 ? `src/f${i}.test.js` : `${i % 3 ? 'ci' : 'cloud-reviewer'}/test/f${i}.test.mjs` }));
const DURATIONS = { files: Object.fromEntries(FILES.filter((_, i) => i % 11).map((f, i) => [f.path, SECONDS[i]])), units: { suite: 95, 'lane-jvm': 40 } };
const UNITS = [{ key: 'static', seconds: 330 }, { key: 'lane-jvm' }];

test('[2224-ccc0bd] for the same inputs every part computes the same split, whatever order it read them in, and every file and unit falls in exactly one part', () => {
  const parts = [1, 2, 3].map((seed) => plan({ count: 3, durations: DURATIONS, files: shuffled(FILES, seed), units: shuffled(UNITS, seed) }));
  assert.deepEqual(new Set(parts.map((p) => p.inputs)).size, 1, 'each part says it worked from the same inputs');
  for (const p of parts.slice(1)) assert.deepEqual([...p.at].sort(), [...parts[0].at].sort());
  const held = [1, 2, 3].flatMap((k) => parts[k - 1].items.filter((i) => parts[k - 1].at.get(i.key) === k).flatMap((i) => i.files ?? [{ lane: 'unit', path: i.key }]));
  assert.deepEqual(held.map((f) => `${f.lane}:${f.path}`).sort(), [...FILES.map((f) => `${f.lane}:${f.path}`), 'unit:lane-jvm', 'unit:static'].sort());
  assert.ok([1, 2, 3].every((k) => [...parts[0].at.values()].includes(k)), 'no part is left idle');
});

test('[2224-e39125] on strongly unequal recorded seconds the longest part is within 15 % of the ideal, the largest indivisible item its floor', () => {
  const files = SECONDS.map((_, i) => ({ lane: 'ci', path: `ci/test/u${i}.test.mjs` }));
  const durations = { files: Object.fromEntries(files.map((f, i) => [f.path, SECONDS[i]])) };
  for (const [count, stage] of [[2, 330], [3, 330], [4, 330], [3, 1320], [6, 1320]]) {
    const { items, loads } = plan({ count, durations, files, units: [{ key: 'static', seconds: stage }] });
    const total = items.reduce((n, i) => n + i.seconds, 0);
    const ideal = Math.max(total / count, ...items.map((i) => i.seconds));
    assert.ok(Math.max(...loads) <= ideal * 1.15, `${count} parts, a static stage of ${stage} s: ${Math.max(...loads).toFixed(1)} s against an ideal ${ideal.toFixed(1)} s`);
  }
  assert.ok(Math.max(...SECONDS) > 50 * Math.min(...SECONDS), 'the fixture is strongly unequal');
});

test('[2224-12cd77] only one part runs the static stage, every part naming the same one, at any number of parts', () => {
  for (const count of [1, 2, 3, 5, 8]) {
    const owners = Array.from({ length: count }, (_, k) => plan({ count, durations: DURATIONS, files: shuffled(FILES, k + 1), units: shuffled(UNITS, k + 1) }).at.get('static'));
    assert.equal(new Set(owners).size, 1, `${count} parts: ${owners}`);
    assert.ok(Number(owners[0]) >= 1 && Number(owners[0]) <= count);
  }
});

test('a missing file weighs the median of those recorded, ties go to the lower part, and a part is i/n from 1', () => {
  // protects: an unrecorded file weighed as nothing piling into one part, and a part number outside its count accepted
  const { items } = plan({ count: 2, durations: { files: { 'a.test.mjs': 1, 'b.test.mjs': 3, 'c.test.mjs': 10 } }, files: ['a', 'b', 'c', 'new'].map((n) => ({ lane: 'ci', path: `${n}.test.mjs` })), units: [] });
  assert.equal(items.find((i) => i.key === 'ci:new.test.mjs')?.seconds, 3);
  assert.deepEqual([...split([{ key: 'b', seconds: 1 }, { key: 'a', seconds: 1 }], 2).at], [['a', 1], ['b', 2]]);
  assert.deepEqual(parsePart('2/3'), { index: 2, count: 3 });
  for (const bad of ['0/3', '4/3', '3', 'a/b', '1/0']) assert.throws(() => parsePart(bad), /--part takes i\/n/, bad);
});

test("Vitest's files whose paths hold another's stay in that file's part, so no filter runs a file twice", () => {
  // protects: `vitest run src/a.test.ts` in one part also running src/a.test.tsx and lib/src/a.test.ts of another
  assert.deepEqual(filterGroups(['src/b.test.ts', 'lib/SRC/a.test.ts', 'src/a.test.tsx', 'src/a.test.ts', 'src/b.test.ts']), [['src/a.test.ts', 'src/a.test.tsx', 'lib/SRC/a.test.ts'], ['src/b.test.ts']]);
});

const CLI = path.join(systemRoot(), 'ci/run-parts.mjs');
test('the command writes the part its files, its plan, and prints what it skips, RT_TEST_LANES narrowed to its lanes and RT_GATES to its tools', () => {
  // protects: a part running another's lane, every lane read again from the product's file when it owns none, a part judging the static tools it never ran (R1 C2), a lane with no folder passing as empty (R1 C1)
  const dir = tmp('rt-2224-cli-');
  for (const n of ['a', 'b', 'c', 'd']) write(path.join(dir, `ci/test/${n}.test.mjs`), '');
  write(path.join(dir, 'lanes.json'), JSON.stringify([{ name: 'one', command: 'true' }, { name: 'two', command: 'true' }]));
  write(path.join(dir, 'durations.json'), JSON.stringify({ files: { 'ci/test/a.test.mjs': 50 }, units: { 'lane-one': 400, 'lane-two': 300, suite: 200 } }));
  const run = (/** @type {string} */ part, /** @type {string} */ lanes) => {
    fs.rmSync(path.join(dir, 'picks'), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'picks'));
    const r = spawnSync(process.execPath, [CLI, '--part', part, '--out', 'part.json', '--picks', 'picks', '--durations', 'durations.json', '--static', '500', '--suite', 'whole', '--lanes', lanes, '--gates', 'tests lint eslint rt-tsc', '--lane', 'ci=ci/test', '--lane', 'reviewer=cloud-reviewer/test'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const narrowed = path.join(dir, 'report/rt-part-lanes.json');
    const lanesFile = fs.existsSync(narrowed) ? JSON.parse(fs.readFileSync(narrowed, 'utf8')) : null;
    fs.rmSync(narrowed, { force: true });
    assert.equal(fs.existsSync(path.join(dir, 'picks/reviewer')), false, 'a lane with no folder gets no picks, so run-tests.sh fails it');
    return { said: r.stdout.split('\n').slice(0, 4), lanesFile, picks: fs.readFileSync(path.join(dir, 'picks/ci'), 'utf8').split('\0').filter(Boolean), plan: JSON.parse(fs.readFileSync(path.join(dir, 'part.json'), 'utf8')) };
  };
  const [one, two, three] = ['1/3', '2/3', '3/3'].map((p) => run(p, 'lanes.json'));
  assert.deepEqual(one.plan.owners, { static: 1, suite: 3, 'lane-one': 2, 'lane-two': 3 });
  assert.deepEqual([one.said, one.lanesFile], [['', 'the suite runs in part 3/3', '', 'tests lint eslint rt-tsc'], null]);
  assert.deepEqual([two.said, two.lanesFile], [['the static stage runs in part 1/3', 'the suite runs in part 3/3', 'report/rt-part-lanes.json', 'tests lint'], [{ name: 'one', command: 'true' }]]);
  assert.deepEqual([three.said, three.lanesFile], [['the static stage runs in part 1/3', '', 'report/rt-part-lanes.json', 'tests lint'], [{ name: 'two', command: 'true' }]]);
  assert.deepEqual([...one.picks, ...two.picks, ...three.picks].sort(), ['a', 'b', 'c', 'd'].map((n) => `ci/test/${n}.test.mjs`));
  assert.deepEqual(one.plan.files.ci.reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0), 4);
  assert.deepEqual(run('2/3', 'one=test:one two=test:two').said[2], 'one=test:one', 'pairs are narrowed in place');
  assert.deepEqual(['', 'none', 'eslint semgrep', 'lanes tests knip'].map(gatesWithoutTools), ['tests lint format typecheck typing lanes', 'none', 'none', 'lanes tests']);
  const bad = spawnSync(process.execPath, [CLI, '--part', '4/3', '--out', 'x', '--picks', 'picks'], { cwd: dir, encoding: 'utf8' });
  assert.deepEqual([bad.status, bad.stderr.trim()], [2, 'run-parts: --part takes i/n, a part of n from 1: not 4/3']);
});

test('[2475-cf8a95] a part that defers the after-tests tools passes its own verdict under RT_STATIC_MISSING=fail, and reports them as deferred, not missing', () => {
  // protects: the static stage's part failing on crapper's missing result, which only the merge has, so the merged run read FAILED
  const report = tmp('rt-2475-report-');
  const baselines = tmp('rt-2475-baselines-');
  const picks = tmp('rt-2475-picks-');
  for (const [tool, rules] of [['crapper', { 'crap-over-30': 0 }], ['eslint', { complexity: 0 }]]) write(path.join(baselines, `${tool}.json`), JSON.stringify({ tool, mode: 'enforce', rules }));
  write(path.join(report, 'static/eslint.json'), JSON.stringify({ status: 'ok', rules: {} }));
  const planned = (/** @type {string} */ part) => {
    const r = spawnSync(process.execPath, [CLI, '--part', part, '--out', path.join(report, 'part.json'), '--picks', picks, '--static', '500'], { cwd: systemRoot(), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(fs.readFileSync(path.join(report, 'part.json'), 'utf8'));
  };
  assert.deepEqual(planned('2/2').deferred, undefined, 'a part without the static stage judges no tool, by its RT_GATES');
  assert.deepEqual(planned('1/2').deferred, ['crapper', 'mutator'], "the static stage's part names the tools that wait for the tests");
  const judged = () => summarise(report, { RT_STATIC_MISSING: 'fail' }, { baselineDir: baselines, changed: null, release: false }).staticAnalysis;
  const part = judged();
  assert.deepEqual([part.verdict, oneLine(part)], ['PASSED', '1 deferred to the merge of the parts, 1 ran']);
  assert.deepEqual(part.tools.map((/** @type {any} */ t) => [t.tool, t.state, t.failed]), [['crapper', 'deferred', false], ['eslint', 'ok', false]]);
  fs.rmSync(path.join(report, 'part.json'));
  const whole = judged();
  assert.deepEqual([whole.verdict, whole.tools[0].state, whole.tools[0].reason], ['FAILED', 'did not run', `the stage left no result for it, and ${MISSING_FAILS}`], 'a run in one piece still fails on a missing result');
});

test('the durations file holds each file\'s recorded median and the last full run\'s seconds of the suite and each extra lane, and an empty one where no journal is', () => {
  // protects: the parts splitting by count while the journal holds the seconds, and a launcher with no journal yet failing the run
  const home = tmp('rt-2224-home-');
  const out = path.join(home, 'durations.json');
  const env = { ...process.env, RT_GCP_PROJECT: 'none', HOME: home, XDG_STATE_HOME: path.join(home, 'state') };
  const empty = spawnSync(process.execPath, [CLI, '--record', out], { cwd: systemRoot(), encoding: 'utf8', env });
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { version: 1, files: {}, units: {} });
  const RUN = `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}Z_feat-2224-run-in-parts_abc1234_2224`;
  const report = tmp('rt-2224-report-');
  write(path.join(report, 'summary.json'), JSON.stringify({ run: RUN, commit: 'abc1234', branch: 'feat/2224-run-in-parts', verdict: 'PASSED', seconds: 60, vitest: { seconds: 42 } }));
  write(path.join(report, 'ci-files.jsonl'), '{"path":"ci/test/c.test.mjs","passed":true,"ms":15320,"counts":{"tests":2}}\n');
  write(path.join(report, 'reviewer-files.jsonl'), '{"path":"cloud-reviewer/test/r.test.mjs","passed":true,"ms":2000,"counts":{"tests":1}}\n');
  const child = `import { writeTestRun } from './quality/write-test-run.mjs';
const w = await writeTestRun({ report: ${JSON.stringify(report)}, run: ${JSON.stringify(RUN)}, recordedAt: new Date().toISOString() }, { token: 'sqlite' });
if (!w.ok) throw new Error(JSON.stringify(w));`;
  const wrote = spawnSync(process.execPath, ['--input-type=module', '-e', child], { cwd: systemRoot(), encoding: 'utf8', env });
  assert.equal(wrote.status, 0, wrote.stderr);
  const r = spawnSync(process.execPath, [CLI, '--record', out], { cwd: systemRoot(), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual(got.files, { 'ci/test/c.test.mjs': 15.3, 'cloud-reviewer/test/r.test.mjs': 2 });
  assert.deepEqual(Object.keys(got.units).filter((k) => k !== 'suite'), [], 'the system lanes are split by their files, never weighed whole');
});

/** @param {string} text @param {string} open the block's first line @param {string} close the first line after it that ends it */
function block(text, open, close) {
  const lines = text.split('\n');
  const from = lines.indexOf(open);
  const to = lines.findIndex((l, i) => i > from && l === close);
  assert.ok(from >= 0 && to > from, open);
  return lines.slice(from, to + 1).join('\n');
}

test('[2224-ccc0bd] plain Vitest takes the same split by explicit files: each part runs its own, a file holding another\'s path beside it, a part with none runs no suite', () => {
  const runTests = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
  const parts = block(runTests, 'if [ -n "$part" ]; then', 'fi');
  const suite = block(runTests, 'if [ -z "$suite_command" ] && [ -z "$suite_report" ]; then', 'fi');
  const listed = ['src/a.test.ts', 'src/a.test.tsx', 'src/b.test.ts', 'src/c.test.ts', 'src/d.test.ts', 'src/e.test.ts'];
  const runPart = (/** @type {string} */ part, /** @type {Record<string, string>} */ env = {}) => {
    const dir = tmp('rt-2224-vitest-');
    const bin = path.join(dir, 'bin');
    for (const d of [bin, path.join(dir, 'app'), path.join(dir, 'report'), path.join(dir, 'picks')]) fs.mkdirSync(d);
    write(path.join(bin, 'pnpm'), `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(path.join(dir, 'calls.txt'))}\nfor a; do case $a in --json=*) printf '%s' "$LISTED" > "\${a#--json=}" ;; esac; done\n`);
    fs.chmodSync(path.join(bin, 'pnpm'), 0o755);
    const body = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=${JSON.stringify(systemRoot())}\napp=${JSON.stringify(path.join(dir, 'app'))}\npicks=${JSON.stringify(path.join(dir, 'picks'))}\npart=${part}\npm=pnpm\nlimit=()\nvitest_bin=(pnpm exec vitest)\nvitest_mode=(run)\nvitest_args=(--maxWorkers=2)\nsuite_command=\nsuite_report=\nsystem_lanes=skip\nproduct_lanes=\nlane_list=$src/lanes\nstatic_seconds=30\n${parts}\n${suite}\n`;
    const out = spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, LISTED: JSON.stringify(listed.map((f) => ({ file: path.join(dir, 'app', f) }))), ...env } });
    if (env.VITEST_COVERAGE) return { out, dir };
    assert.equal(out.status, 0, out.stderr);
    const calls = fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').trim().split('\n');
    return { calls, files: calls.find((c) => c.startsWith('exec vitest run'))?.split(' ').filter((w) => w.startsWith('src/')) ?? [], said: fs.readFileSync(path.join(dir, 'report/vitest.txt'), 'utf8').trim() };
  };
  const runs = ['1/3', '2/3', '3/3'].map((part) => /** @type {{ calls: string[], files: string[], said: string }} */ (runPart(part)));
  assert.deepEqual(runs.flatMap((r) => r.files).sort(), listed, 'every listed file runs once, in one part');
  assert.ok(runs.some((r) => r.files.includes('src/a.test.ts') && r.files.includes('src/a.test.tsx')));
  for (const [k, r] of runs.entries()) {
    assert.match(r.calls[0], /^exec vitest list --filesOnly --json=\S+vitest-files\.json$/);
    if (r.files.length) assert.deepEqual(r.calls.slice(1), ['run pretest', `exec vitest run ${r.files.join(' ')} --maxWorkers=2`]);
    else assert.deepEqual([r.calls.length, r.said], [1, `no tests ran: part ${k + 1}/3 holds none of the suite's files`]);
  }
  // protects: a coverage build in parts refused, now that the merge runs its pass after the tests on the whole run's LCOV (#2225)
  const covered = /** @type {{ out: import('node:child_process').SpawnSyncReturns<string>, dir: string }} */ (runPart('1/3', { VITEST_COVERAGE: '1' }));
  assert.equal(covered.out.status, 0, covered.out.stderr);
});

/** A product with an opaque command suite, a JUnit extra lane and the system lanes' files, each appending to PROBE as it runs. */
function product() {
  const src = path.join(tmp('rt-2224-src-'), 'product');
  copySystem(path.join(src, 'rational-trains'), { tests: false, skip: (rel) => rel === 'quality/write-test-run.mjs' });
  fs.cpSync(path.join(import.meta.dirname, 'fixtures/blank-product'), src, { recursive: true });
  const ran = (/** @type {string} */ name) => `import { test } from 'node:test';\nimport fs from 'node:fs';\ntest('${name}', () => fs.appendFileSync(process.env.PROBE + '/ran.txt', '${name}\\n'));\n`;
  for (const n of [1, 2, 3, 4]) write(path.join(src, `rational-trains/cloud-reviewer/test/r${n}.test.mjs`), ran(`reviewer ${n}`));
  for (const n of [1, 2, 3, 4, 5]) write(path.join(src, `rational-trains/ci/test/c${n}.test.mjs`), ran(`ci ${n}`));
  write(path.join(src, 'suite.mjs'), "import fs from 'node:fs';\nfs.appendFileSync(process.env.PROBE + '/ran.txt', 'suite 1\\nsuite 2\\n');\nconsole.log('ℹ tests 2\\nℹ pass 2\\nℹ fail 0');\n");
  const cases = [1, 2, 3].map((n) => `<testcase classname="jvm" name="t${n}" file="jvm/t.test.js"/>`).join('');
  write(path.join(src, 'lane.mjs'), `import fs from 'node:fs';\nfs.appendFileSync(process.env.PROBE + '/ran.txt', 'jvm 1\\njvm 2\\njvm 3\\n');\nfs.mkdirSync('out', { recursive: true });\nfs.writeFileSync('out/junit.xml', '<testsuites><testsuite name="jvm" file="jvm/t.test.js">${cases}</testsuite></testsuites>');\n`);
  write(path.join(src, 'lanes.json'), JSON.stringify([{ name: 'jvm', command: 'node lane.mjs', report: { format: 'junit-xml', dialect: 'jest-junit', path: 'out/*.xml' } }]));
  write(path.join(src, 'rational-trains/ci/test-durations.json'), JSON.stringify({ files: { 'rational-trains/ci/test/c1.test.mjs': 90 }, units: { suite: 120, 'lane-jvm': 100 } }));
  return src;
}

/** @param {string} src @param {string} part @param {Record<string, string>} env */
function runPart(src, part, env) {
  const ws = tmp('rt-2224-ws-');
  const child = spawn('bash', ['rational-trains/ci/run-tests.sh', '--workspace', ws, '--part', part], { cwd: src, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => process.kill(-Number(child.pid), 'SIGKILL'), 240_000);
  return new Promise((resolve) => child.on('close', (status) => (clearTimeout(limit), resolve({ status, out }))));
}

test('[2224-ccc0bd] [2224-12cd77] in three parts of a real run an opaque command suite, a JUnit extra lane and every lane file execute and count once, and one part runs the static stage', async () => {
  const src = product();
  const probe = tmp('rt-2224-probe-');
  const reports = tmp('rt-2224-reports-');
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|REPORTS_BUCKET$|BUILD_ID$|RT_GITHUB_ALERTS_TOKEN$|RT_PRODUCT_ROOT$)/.test(k)));
  const env = { ...rest, HOME: tmp('rt-2224-home-'), TMPDIR: tmp('rt-2224-tmp-'), PROBE: probe, REPORTS_BUCKET: `folder:${reports}`, RUN_APP_ENV_SECRET: 'none', RUN_SYSTEM_LANES: 'run', RUN_GATES: 'tests lanes', RUN_TEST_COMMAND: 'cmd:node suite.mjs', RUN_TEST_REPORT: 'none', RUN_TEST_LANES: 'lanes.json' };
  const parts = [];
  for (const k of [1, 2, 3]) {
    const { status, out } = await runPart(src, `${k}/3`, { ...env, RUN_DIR: `run-2224-${k}` });
    const at = (/** @type {string} */ f) => fs.readFileSync(path.join(src, 'report', f), 'utf8');
    parts.push({ k, status, out, summary: JSON.parse(at('summary.json')), plan: JSON.parse(at('part.json')), static: at('static.txt'), vitest: at('vitest.txt') });
    fs.renameSync(path.join(src, 'report'), path.join(src, `report-${k}`));
  }
  const ran = fs.readFileSync(path.join(probe, 'ran.txt'), 'utf8').trim().split('\n').sort();
  assert.deepEqual(ran, ['ci 1', 'ci 2', 'ci 3', 'ci 4', 'ci 5', 'jvm 1', 'jvm 2', 'jvm 3', 'reviewer 1', 'reviewer 2', 'reviewer 3', 'reviewer 4', 'suite 1', 'suite 2'], parts.map((p) => p.out).join('\n'));
  for (const p of parts) assert.equal(p.status, 0, `part ${p.k}: ${p.summary.failedGates}\n${p.out}`);
  const sum = (/** @type {(p: any) => number} */ f) => parts.reduce((n, p) => n + f(p), 0);
  assert.deepEqual([sum((p) => p.summary.reviewer.pass), sum((p) => p.summary.ci.pass)], [4, 5], 'each lane file counted once');
  assert.deepEqual(parts.flatMap((p) => (p.summary.productLanes ?? []).map((/** @type {any} */ l) => [p.k, l.name, l.pass, l.junit.state])), [[parts[0].plan.owners['lane-jvm'], 'jvm', 3, 'read']]);
  const suite = parts.filter((p) => p.summary.tests.from === 'suite');
  assert.deepEqual(suite.map((p) => [p.k, p.summary.tests.total]), [[parts[0].plan.owners.suite, 2]]);
  for (const p of parts.filter((x) => x.k !== parts[0].plan.owners.suite)) assert.equal(p.vitest.trim(), `no tests ran: the suite runs in part ${parts[0].plan.owners.suite}/3`);
  assert.equal(new Set(parts.map((p) => p.plan.inputs)).size, 1);
  const stage = parts.filter((p) => /the stage's exit status/.test(p.static));
  assert.deepEqual(stage.map((p) => p.k), [parts[0].plan.owners.static], 'one part ran the static stage');
  for (const p of parts.filter((x) => x.k !== parts[0].plan.owners.static)) assert.equal(p.static.trim(), `the static stage runs in part ${parts[0].plan.owners.static}/3`);
});
