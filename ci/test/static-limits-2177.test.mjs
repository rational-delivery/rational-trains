// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MARK, testEnv } from '../static/mutator.mjs';
import { surveyStatic } from '../survey.mjs';
import { LIMIT_MS, MAX_LIMIT_MS, MAX_SCALE, MAX_STAGE_MS, REFERENCE_CORES, STAGE_MS, limitOf, runStage, scaleOf, stageLimits } from '../static/run.mjs';
import { MISSING_FAILS, NO_RESULT_AT_RELEASE, brief, logLines, oneLine, verdict } from '../static/ratchet.mjs';
import { summarise, summaryLines } from '../report.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STANDIN = path.join(here, 'fixtures/static-standin.mjs');
const read = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const FOUND = { version: '1.0.0', findings: [{ rule: 'complexity', file: 'src/a.js', line: 1 }] };

/** @param {Record<string, { mode?: string, behaviour?: object, limit?: number }>} tools */
function stage(tools) {
  const dir = scratch('rt-2220-');
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(dir, 'baseline');
  const reportDir = path.join(dir, 'report');
  for (const d of [staticDir, baselineDir, reportDir]) fs.mkdirSync(d);
  for (const [tool, { mode = 'enforce', behaviour = FOUND, limit }] of Object.entries(tools)) {
    fs.writeFileSync(path.join(staticDir, `${tool}.mjs`), `${fs.readFileSync(STANDIN, 'utf8')}${limit ? `\nexport const LIMIT_MS = ${limit};\n` : ''}`);
    fs.writeFileSync(path.join(staticDir, `${tool}.behaviour.json`), JSON.stringify(behaviour));
    fs.writeFileSync(path.join(baselineDir, `${tool}.json`), JSON.stringify({ tool, mode, rules: { complexity: 1 } }));
  }
  return {
    dir,
    reportDir,
    run: (options = {}) => runStage({ root: dir, staticDir, baselineDir, reportDir, log: () => {}, changed: null, gates: null, adapters: null, ...options }),
    judge: (options = {}) => verdict({ reportDir, baselineDir, noBaselines: false, gates: null, adapters: { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] }, ...options }),
    summary: (env = {}) => summarise(reportDir, { ...green(reportDir), ...env }, { gates: null, baselineDir: [baselineDir], changed: null, release: false, adapters: { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] } }),
  };
}

/** @param {string} dir */
function green(dir) {
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, startTime: 1, testResults: [] }));
  for (const lane of ['reviewer', 'ci']) fs.writeFileSync(path.join(dir, `${lane}.txt`), 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', VITEST_STATUS: '0', PRODUCT_LANES: '' };
}

/** @template T @param {Record<string, string | undefined>} vars @param {() => T} fn @returns {T} */
function withEnv(vars, fn) {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (values) => Object.entries(values).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  put(vars);
  let out;
  try {
    out = fn();
  } catch (error) {
    put(was);
    throw error;
  }
  if (out instanceof Promise) return /** @type {T} */ (out.finally(() => put(was)));
  put(was);
  return out;
}

/** The worker's reading with no local or product file: the system's defaults, and the environment the build gives it. */
const worker = (env = {}) => {
  const box = scratch('rt-2220-settings-');
  return loadSettings({ env: { HOME: box, ...env }, root: box, repoRoot: box, localDir: box });
};

const recorded = () => {
  const limits = [];
  return { limits, timers: { setTimeout: (/** @type {() => void} */ _fn, /** @type {number} */ ms) => limits.push(ms), clearTimeout: () => {} } };
};

/** A stage whose enforced `hanger` ran out of time, `crasher` ended with no result and `ghost`'s result was lost after it. */
async function notRun() {
  const s = stage({
    hanger: { behaviour: { hang: path.join(scratch('rt-2220-pid-'), 'pid') } },
    crasher: { behaviour: { exit: 3 } },
    ghost: {},
    reported: { mode: 'report', behaviour: { hang: path.join(scratch('rt-2220-pid-'), 'pid') } },
    plain: {},
  });
  await s.run({ limitMs: 1500 });
  fs.rmSync(path.join(s.reportDir, 'static', 'ghost.json'));
  return s;
}

test('[2220-e29ead] on a machine with half the cores, the stage\'s and each tool\'s limit grow by the measured factor', async () => {
  assert.deepEqual([scaleOf(REFERENCE_CORES), scaleOf(REFERENCE_CORES / 2), scaleOf(REFERENCE_CORES * 2), scaleOf(1)], [1, 2, 1, MAX_SCALE]);
  assert.deepEqual(stageLimits({ settings: worker(), cores: REFERENCE_CORES }), { scale: 1, explicit: false, limitMs: LIMIT_MS, stageSeconds: STAGE_MS / 1000 });
  assert.deepEqual(stageLimits({ settings: worker(), cores: REFERENCE_CORES / 2 }), { scale: 2, explicit: false, limitMs: 2 * LIMIT_MS, stageSeconds: (2 * STAGE_MS) / 1000 });
  assert.equal(stageLimits({ settings: worker(), cores: 8 }).stageSeconds, MAX_STAGE_MS / 1000);

  const s = stage({ plain: { mode: 'report' }, slow: { mode: 'report', limit: 200_000 } });
  const half = stageLimits({ settings: worker(), cores: REFERENCE_CORES / 2 });
  const { limits, timers } = recorded();
  const results = await s.run({ limitMs: half.limitMs, scale: half.scale, timers });
  assert.deepEqual(results.map((r) => [r.tool, r.status]), [['plain', 'ok'], ['slow', 'ok']]);
  assert.deepEqual(limits.sort((a, b) => a - b), [2 * LIMIT_MS, 400_000]);
});

test('[2220-e29ead] run-tests.sh works out the stage\'s seconds as stageLimits() does, from the same cores', () => {
  // protects: the stage's timeout and its tools' limits scaled by one figure, with no run of run.mjs before the stage
  const runner = read('ci/run-tests.sh').split('\n');
  const from = runner.findIndex((l) => l.startsWith('static_seconds=$(('));
  const lines = runner.slice(from, from + 3);
  const seconds = (cores) => Number(spawnSync('bash', ['-c', `cores=${cores}\n${lines.join('\n')}\necho "$static_seconds"`], { encoding: 'utf8' }).stdout.trim());
  for (const cores of [1, 3, 8, 12, 16, 31, 32, 64]) assert.equal(seconds(cores), stageLimits({ settings: worker(), cores }).stageSeconds, `${cores} cores`);
});

test('[2810-b32e6d] [2220-e29ead] at the most stretch the first pass fits the build, and the pass after the tests gets what is left, its report kept', () => {
  // protects: R1 S1 and C1, two scaled passes in a row outliving cloudbuild-tests.yaml's timeout and losing the run's report; R2 S1, a local run cut by it
  const build = Number(/^timeout: (\d+)s$/m.exec(read('ci/cloudbuild-tests.yaml'))?.[1]);
  const runner = read('ci/run-tests.sh').split('\n');
  const from = runner.indexOf('after_seconds=$static_seconds');
  const lines = runner.slice(from, runner.indexOf('fi', from) + 1);
  assert.deepEqual([build, lines.length, lines[2].trim()], [3000, 7, 'after_seconds=$((3000 - 240 - SECONDS))']);
  const request = read('ci/nightly-train-build.json');
  const nightly = Number(JSON.parse(request).timeout.slice(0, -1));
  const labels = [request, read('ci/coverage-daily-build.json')].map((text) => /RUN_LABEL=[\w-]+/.exec(text)?.[0]);
  assert.deepEqual(labels, ['RUN_LABEL=nightly-train', 'RUN_LABEL=coverage-daily']);
  const most = MAX_STAGE_MS / 1000;
  assert.ok(most + 240 <= nightly, 'the first pass at its most, and the report, inside the shortest build');
  const left = (elapsed, localRun = 0, given = 'RUN_LABEL=car-1') => Number(spawnSync('bash', ['-c', `${given}\nlocal_run=${localRun}\nstatic_seconds=${most}\nSECONDS=${elapsed}\n${lines.join('\n')}\necho "$after_seconds"`], { encoding: 'utf8' }).stdout.trim());
  assert.deepEqual([left(100), left(1000), left(1700), left(2300), left(2800)], [most, most, 1060, 460, 30]);
  for (const elapsed of [100, 600, 1500, 2100, 2700]) assert.ok(elapsed + left(elapsed) <= build - 240, `${elapsed} s in`);
  for (const label of labels) assert.deepEqual([left(1000, 0, label), left(1700, 0, label)], [nightly - 240 - 1000, 30], `#2628: ${label}: a scheduled build keeps its shorter budget`);
  assert.deepEqual([left(1000, 1), left(1700, 1)], [most, most], 'R2 S1: a local run has no build limit, and its pass keeps the whole budget');
});

test('[2220-e29ead] a survey\'s static stage takes the machine\'s limits too', async () => {
  // protects: R1 C2, the survey's branch returning before stageLimits and its collectors keeping the unscaled limits
  const s = stage({ hanger: { mode: 'report', limit: 1000, behaviour: { hang: path.join(scratch('rt-2220-pid-'), 'pid') } } });
  const none = { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] };
  const results = await surveyStatic({ reportDir: s.reportDir, root: s.dir, staticDir: path.join(s.dir, 'static'), appDir: '.', has: () => true, adapters: none, limitMs: 1000, scale: 2 });
  const hanger = results.find((r) => r.tool === 'hanger');
  assert.deepEqual([hanger?.status, hanger?.reason], ['did not run', 'timed out after 2 s']);
  assert.match(read('ci/static/run.mjs'), /surveyStatic\(\{ [^}]*limitMs: limits\.limitMs, scale: limits\.scale \}\)/);
});

test('[2220-1cff17] semgrep\'s own limit and the cap grow by the measured factor, and stop 30 s before the stage\'s most', async () => {
  const semgrep = await limitOf('semgrep');
  assert.deepEqual([await limitOf('semgrep', { scale: 2 }), await limitOf('semgrep', { scale: MAX_SCALE })], [2 * semgrep, MAX_STAGE_MS - 30_000]);
  assert.ok(MAX_STAGE_MS - 30_000 > MAX_LIMIT_MS, 'scaled past the unscaled cap, and not refused');
  const dir = scratch('rt-2220-cap-');
  fs.writeFileSync(path.join(dir, 'capped.mjs'), `export const LIMIT_MS = ${MAX_LIMIT_MS};\nexport async function run() { return { findings: [] }; }\n`);
  fs.writeFileSync(path.join(dir, 'over.mjs'), `export const LIMIT_MS = ${MAX_LIMIT_MS + 1};\nexport async function run() { return { findings: [] }; }\n`);
  assert.equal(await limitOf('capped', { staticDir: dir, scale: 2 }), 2 * MAX_LIMIT_MS);
  await assert.rejects(limitOf('over', { staticDir: dir, scale: 2 }), /sets LIMIT_MS/);
});

test('[2220-a3bed2] an enforced tool that did not run shows on the report\'s first line of a car\'s run', async () => {
  const s = await notRun();
  const v = s.judge({ missing: 'warn' });
  assert.equal(oneLine(v), '4 did not run (enforced: crasher, ghost, hanger), 1 ran');
  const summary = withEnv({ RT_STATIC_MISSING: 'warn' }, () => s.summary());
  const [first] = summaryLines({ ...summary, staticAnalysis: brief(summary.staticAnalysis) }).map((l) => l.trim()).filter(Boolean);
  assert.match(first, /^== PASSED: .*; static analysis PASSED \(4 did not run \(enforced: crasher, ghost, hanger\), 1 ran\);/);
});

test('[2220-68be3a] RT_STATIC_MISSING: warn names an enforced tool that timed out or left no result and fails nothing; fail fails the run; a release fails it either way', async () => {
  const s = await notRun();
  const row = (v, tool) => v.tools.find((t) => t.tool === tool);
  const warned = s.judge({ missing: 'warn' });
  assert.deepEqual([warned.verdict, ...['hanger', 'crasher', 'ghost', 'reported'].map((t) => [row(warned, t).cause, row(warned, t).failed])], ['PASSED', ['timed out', false], ['no result', false], ['no result', false], ['timed out', false]]);
  assert.ok(logLines(warned).some((l) => /^ {3}hanger +enforce +DID NOT RUN \([\d.]+ s\) timed out after 2 s \(fails nothing\)$/.test(l)), logLines(warned).join('\n'));

  const failed = s.judge({ missing: 'fail' });
  assert.equal(failed.verdict, 'FAILED');
  for (const tool of ['hanger', 'crasher', 'ghost']) assert.deepEqual([row(failed, tool).failed, row(failed, tool).reason.endsWith(`, and ${MISSING_FAILS}`)], [true, true], tool);
  assert.deepEqual([row(failed, 'reported').failed, row(failed, 'plain').failed], [false, false], 'a report-mode tool and one that ran fail nothing');
  assert.match(oneLine(failed), /^4 did not run \(enforced: crasher, ghost, hanger\)/);

  for (const missing of ['warn', 'fail']) {
    const release = s.judge({ missing, release: true });
    assert.equal(release.verdict, 'FAILED', missing);
    for (const tool of ['hanger', 'crasher', 'ghost']) assert.ok(row(release, tool).reason.endsWith(NO_RESULT_AT_RELEASE), `${missing} ${tool}`);
  }
});

test('[2220-fae895] the lanes never see the scaled limit, nor the policy, in their environment', async () => {
  const runner = read('ci/run-tests.sh').split('\n');
  const setting = (name) => runner.filter((l) => l.includes(`${name}=`));
  assert.ok(setting('RT_STATIC_LIMIT_MS').length === 2 && setting('RT_STATIC_LIMIT_MS').every((l) => /RT_STATIC_LIMIT_MS=\$\{RUN_STATIC_LIMIT_MS:-\} .*node \$rt\/ci\/static\/run\.mjs --report/.test(l)), setting('RT_STATIC_LIMIT_MS').join('\n'));
  assert.ok(setting('RT_STATIC_MISSING').length === 2 && setting('RT_STATIC_MISSING').every((l) => /RT_STATIC_MISSING=\$\{RUN_STATIC_MISSING:-\} /.test(l) && /ratchet\.mjs --report|VITEST_STATUS/.test(l)), setting('RT_STATIC_MISSING').join('\n'));
  assert.ok(!runner.some((l) => /export RT_STATIC|^\s*RT_STATIC_\w+=\S*$/.test(l)), 'never exported, never set for the lanes');
  assert.match(read('ci/cloud-test.sh'), / env -u RT_STATIC_MISSING -u RT_STATIC_LIMIT_MS node \$rt\/lib\/test-executor\/select\.mjs --launch /, '#2221: the local-run.sh the executor launches inherits neither');

  const s = stage({ seer: { mode: 'report', behaviour: { exec: [process.execPath, ['-e', 'console.log(JSON.stringify(process.env))']] } } });
  const half = stageLimits({ settings: worker(), cores: REFERENCE_CORES / 2 });
  const [seen] = await withEnv({ RT_STATIC_LIMIT_MS: undefined, RT_STATIC_MISSING: undefined }, () => s.run({ limitMs: half.limitMs, scale: half.scale }));
  const env = JSON.parse(seen.version);
  assert.deepEqual([seen.status, Object.keys(env).filter((k) => k.startsWith('RT_STATIC_')), Object.values(env).filter((v) => v === String(half.limitMs))], ['ok', [], []]);

  const tests = testEnv({ PATH: '/bin', RT_STATIC_LIMIT_MS: '300000', RT_STATIC_MISSING: 'fail', NODE_TEST_CONTEXT: 'child' }, { own: false, token: 't' });
  assert.deepEqual(tests, { PATH: '/bin', [MARK]: 't' });
});

test('[2220-f770b4] a remote launch carries RT_STATIC_MISSING and an explicit RT_STATIC_LIMIT_MS to the worker, which scales the rest itself', () => {
  const launcher = read('ci/cloud-test.sh');
  assert.match(launcher, /^static_missing=\$\(node \$rt\/lib\/settings\.mjs RT_STATIC_MISSING\) \|\| exit 1$/m);
  assert.match(launcher, /^static_limit=\$\(node \$rt\/ci\/static\/run\.mjs --explicit-limit\) \|\| exit 1$/m);
  assert.match(launcher, /~_STATIC_MISSING=\$static_missing~_STATIC_LIMIT_MS=\$static_limit~/);
  assert.match(launcher, / RUN_STATIC_MISSING=\$static_missing RUN_STATIC_LIMIT_MS=\$static_limit /);
  const build = read('ci/cloudbuild-tests.yaml');
  for (const name of ['STATIC_MISSING', 'STATIC_LIMIT_MS']) {
    assert.match(build, new RegExp(`^ {6}- 'RUN_${name}=\\$\\{_${name}\\}'$`, 'm'));
    assert.match(build, new RegExp(`^ {2}_${name}: ''$`, 'm'));
  }

  const explicit = (env) => spawnSync(process.execPath, [path.join(systemRoot(), 'ci/static/run.mjs'), '--explicit-limit'], { encoding: 'utf8', env: { ...process.env, RT_STATIC_LIMIT_MS: '', ...env } }).stdout;
  assert.deepEqual([explicit({ RT_STATIC_LIMIT_MS: String(LIMIT_MS) }), explicit({})], [`${LIMIT_MS}\n`, '\n'], 'set at the default\'s value it is still explicit; unset it is empty');

  const half = REFERENCE_CORES / 2;
  assert.deepEqual(stageLimits({ settings: worker({ RT_STATIC_LIMIT_MS: String(LIMIT_MS) }), cores: half }), { scale: 2, explicit: true, limitMs: LIMIT_MS, stageSeconds: (2 * STAGE_MS) / 1000 });
  assert.deepEqual(stageLimits({ settings: worker({ RT_STATIC_LIMIT_MS: '' }), cores: half }).limitMs, 2 * LIMIT_MS);
});

test('[2220-f770b4] the worker reads RT_STATIC_MISSING as the build hands it: warn and fail on a timeout', async () => {
  const s = stage({ hanger: { behaviour: { hang: path.join(scratch('rt-2220-pid-'), 'pid') } } });
  await s.run({ limitMs: 1500 });
  const [warned, failed] = ['warn', 'fail'].map((value) => withEnv({ RT_STATIC_MISSING: value }, () => s.judge()));
  assert.deepEqual([warned.verdict, warned.tools[0].failed, failed.verdict, failed.tools[0].failed], ['NOT MEASURED', false, 'FAILED', true]);
  const [warnedRun, failedRun] = ['warn', 'fail'].map((value) => withEnv({ RT_STATIC_MISSING: value }, () => s.summary()));
  assert.deepEqual([warnedRun.verdict, failedRun.verdict, failedRun.failedGates], ['PASSED', 'FAILED', ['static']]);
});
