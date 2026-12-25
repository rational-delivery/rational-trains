// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cacheRecord, ciChecks, github, main, normalise, patient, testSource } from '../ci-status.mjs';
import { ConfigError, ENV_FILE, loadSettings, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { tableProblems } from '../../lib/seams/validate.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { carLastRun, passedOnHead } from '../../train/queue-skip.mjs';
import { postedData, renderCar, staleness } from '../../cloud-reviewer/car-report.mjs';
import { productSettings } from './fixtures/product.mjs';
import { startedAt } from '../../quality/testRuns.mjs';

const X = 'abc1234'.padEnd(40, '0');
const Y = 'def5678'.padEnd(40, '0');
const CONCLUSION = { passed: 'success', failed: 'failure', pending: 'in_progress' };
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };

/** A fixture product: its product file and its CI declaration, read as a run reads them. */
function product(declaration, line = 'RT_TEST_SOURCE=ci:ci/checks.json') {
  const dir = tmp('rt-ci-1193-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.mkdirSync(path.join(dir, 'ci'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), `${line}\n`);
  fs.writeFileSync(path.join(dir, ENV_FILE), '');
  if (declaration !== undefined) fs.writeFileSync(path.join(dir, 'ci', 'checks.json'), typeof declaration === 'string' ? declaration : JSON.stringify(declaration));
  const settings = loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES });
  return { dir, source: () => testSource(settings.get('testSource'), dir) };
}

const seen = (name, state, sha = X) => ({ name, sha, state, conclusion: CONCLUSION[state], url: `https://ci.example/${name}` });
const DECLARED = Object.freeze({ kind: 'ci', checks: Object.freeze(['test']), timeoutMinutes: 30, host: 'github' });
const readWith = (found, source = DECLARED) => ciChecks(source, () => found).read(X);

// protects: a product with no CI declaration keeps the cloud run, and a declaration is held to the tests seam's ci table
test('#1193 the source: unset or cloud is the cloud run; ci: names a declaration held to its table', () => {
  for (const value of [undefined, null, '', 'cloud']) assert.deepEqual(testSource(value), { kind: 'cloud' }, String(value));
  assert.equal(productSettings().get('testSource'), null, "the fixture product's file names none");
  assert.deepEqual(product({ checks: ['test', 'build'] }).source(), { kind: 'ci', checks: ['test', 'build'], timeoutMinutes: 30, host: 'github' });
  assert.equal(product({ checks: ['test'], timeoutMinutes: 5 }).source().timeoutMinutes, 5);
  assert.deepEqual(product(undefined, 'RT_TEST_SOURCE=cloud').source(), { kind: 'cloud' });
  const refused = (declaration, words) => assert.throws(() => product(declaration).source(), (e) => e instanceof ConfigError && words.test(e.message), String(words));
  refused({ checks: [] }, /ci table:\n\$\.checks: fewer than 1 items/);
  refused({}, /\$\.checks: missing/);
  refused({ checks: ['test', 'test'] }, /\$\.checks: test is named twice/);
  refused({ checks: ['test'], timeoutMinutes: 0 }, /timeoutMinutes: 0 is below 1/);
  refused({ checks: ['test'], host: 'gitea' }, /\$\.host: "gitea", not one of "github"/);
  refused({ checks: ['test'], required: ['x'] }, /\$\.required: not in the contract/);
  refused(undefined, /RT_TEST_SOURCE names ci\/checks\.json, which does not exist/);
  refused('{ not json', /which is not JSON/);
  assert.deepEqual(tableProblems({ command: 'pytest -q', report: { format: 'none' }, ci: { checks: ['test'] } }, 'tests.schema.json', 'declaration'), []);
});

// protects: RT_TEST_SOURCE takes only the cloud run or a plain path to a .json declaration
test('#1193 the setting: cloud, or ci: and a plain .json path, at the project level', () => {
  const entry = REGISTRY.find((e) => e.variable === 'RT_TEST_SOURCE');
  assert.deepEqual(entry?.levels, ['project']);
  assert.ok(!entry.productFact, 'a new source, off by default: no fact of the old path');
  const valid = (v) => (typeof entry.valid === 'function' ? entry.valid(v) : entry.valid.test(v));
  for (const v of ['cloud', 'ci:ci-checks.json', 'ci:.rational/ci.json']) assert.ok(valid(v), v);
  for (const v of ['ci', 'ci:', 'ci:/etc/x.json', 'ci:../x.json', 'ci:checks.yaml', 'github', 'ci:a b.json']) assert.ok(!valid(v), v);
});

// protects: only completed success on the very commit asked about is a pass (the issue's fixture product)
test('#1193 a stand-in host: green on X passes X, red fails with its name and URL, green on another commit is no evidence', async () => {
  const { source } = product({ checks: ['test', 'build'] });
  const host = (found) => ciChecks(source(), () => found);
  const green = await host([seen('test', 'passed'), seen('build', 'passed')]).read(X);
  assert.deepEqual([green.state, green.sha, green.reason], ['passed', X, '']);
  const red = await host([seen('test', 'failed'), seen('build', 'passed')]).read(X);
  assert.equal(red.state, 'failed');
  assert.deepEqual(red.checks[0], { name: 'test', required: true, state: 'failed', conclusion: 'failure', url: 'https://ci.example/test' });
  assert.equal(red.reason, 'on abc1234: test failure');
  const elsewhere = await host([seen('test', 'passed', Y), seen('build', 'passed', Y)]).read(X);
  assert.deepEqual([elsewhere.state, elsewhere.checks.map((c) => c.state)], ['missing', ['missing', 'missing']]);
  assert.equal(elsewhere.reason, 'on abc1234: test not reported, build not reported');
  const mixed = await host([seen('test', 'passed'), seen('build', 'passed', Y)]).read(X);
  assert.equal(mixed.state, 'missing', 'one required check green only on another commit');
});

// protects: an unrelated green status never stands in for a required check that is missing, pending or failed (the grill's G1)
test('#1193 an informational green size status beside each state of the required check', async () => {
  const size = seen('size', 'passed');
  assert.equal((await readWith([size])).state, 'missing');
  assert.equal((await readWith([size, seen('test', 'pending')])).state, 'pending');
  assert.equal((await readWith([size, seen('test', 'failed')])).state, 'failed');
  const passed = await readWith([seen('size', 'failed'), seen('test', 'passed')]);
  assert.equal(passed.state, 'passed', 'a check not required never decides');
  assert.deepEqual(passed.checks.map((c) => [c.name, c.required, c.state]), [['test', true, 'passed'], ['size', false, 'failed']]);
  assert.equal((await readWith([seen('test', 'passed'), { ...seen('test', 'failed'), conclusion: 'cancelled' }])).state, 'failed', 'two of one name count the worse');
  assert.equal(normalise([seen('test', 'passed')], X, []).state, 'missing', 'no required check is never a pass');
});

// protects: a pending or unreported check waited past the declared timeout reads missing, never passed
test('#1193 waiting: pending past the timeout is missing; a check that settles ends the wait', async () => {
  const clock = () => {
    let t = 0;
    const slept = [];
    return { slept, now: () => t, sleep: async (ms) => slept.push((t += ms)) };
  };
  const reads = (...answers) => {
    let i = 0;
    return { read: async (sha) => normalise(answers[Math.min(i++, answers.length - 1)], sha, ['test']) };
  };
  const late = clock();
  const stuck = await patient(reads([seen('test', 'pending')]), 2, { ...late, pollMs: 50_000 }).read(X);
  assert.deepEqual([stuck.state, stuck.reason], ['missing', 'not settled after 2 min, on abc1234: test in_progress']);
  assert.deepEqual(late.slept, [50_000, 100_000, 120_000], 'it polls, then stops at the declared minutes');
  const never = await patient(reads([]), 1, { ...clock(), pollMs: 30_000 }).read(X);
  assert.deepEqual([never.state, never.reason], ['missing', 'not settled after 1 min, on abc1234: test not reported']);
  const settles = clock();
  const green = await patient(reads([], [seen('test', 'pending')], [seen('test', 'passed')]), 30, { ...settles, pollMs: 1000 }).read(X);
  assert.deepEqual([green.state, settles.slept.length], ['passed', 2]);
  const red = clock();
  assert.equal((await patient(reads([seen('test', 'failed')]), 30, red).read(X)).state, 'failed');
  assert.equal(red.slept.length, 0, 'a failure ends the wait at once');
});

// protects: a host that cannot be read, or a commit named by anything but its full id, is never evidence
test('#1193 a host that cannot be read is missing; a short id or a branch is refused', async () => {
  const down = await ciChecks(DECLARED, () => {
    throw new Error('HTTP 422: No commit found for SHA');
  }).read(X);
  assert.deepEqual([down.state, down.reason], ['missing', 'the host could not be read: HTTP 422: No commit found for SHA']);
  for (const sha of ['abc1234', 'main', X.toUpperCase()]) await assert.rejects(ciChecks(DECLARED, () => [seen('test', 'passed', sha)]).read(sha), ConfigError, sha);
});

// protects: GitHub's combined status and its check runs reach the result through the one host function, every page read
test("#1193 the GitHub host: the commit's combined status and check runs, by its SHA, through gh", () => {
  const asked = [];
  const answers = {
    [`repos/o/r/commits/${X}/status?per_page=100&page=1`]: { sha: X, total_count: 4, statuses: [
      { context: 'ci/build', state: 'success', target_url: 'https://ci.example/b' },
      { context: 'lint', state: 'failure', target_url: 'https://ci.example/l' },
      { context: 'deploy', state: 'pending', target_url: null },
      { context: 'e', state: 'error', target_url: 'https://ci.example/e' },
    ] },
    [`repos/o/r/actions/runs?head_sha=${X}&per_page=100&page=1`]: { total_count: 1, workflow_runs: [{ id: 7, run_attempt: 1, check_suite_id: 70, workflow_id: 700 }] },
    [`repos/o/r/commits/${X}/check-runs?filter=all&per_page=100&page=1`]: { total_count: 101, check_runs: [
      ...Array.from({ length: 99 }, (_, i) => ({ id: i + 1, name: `n${i}`, head_sha: X, status: 'completed', conclusion: 'success', html_url: `https://gh.example/${i}`, check_suite: { id: 70 } })),
      { id: 100, name: 'slow', head_sha: X, status: 'in_progress', conclusion: null, html_url: 'https://gh.example/slow', check_suite: { id: 70 } },
    ] },
    [`repos/o/r/commits/${X}/check-runs?filter=all&per_page=100&page=2`]: { total_count: 101, check_runs: [{ id: 101, name: 'opt', head_sha: X, status: 'completed', conclusion: 'skipped', html_url: null, details_url: 'https://ci.example/opt', check_suite: { id: 80 }, app: { slug: 'pages' } }] },
  };
  const gh = (args) => {
    asked.push(args);
    return answers[args[1]];
  };
  const found = github(X, { gh, repo: 'o/r' });
  assert.deepEqual(asked.map((a) => a.join(' ')), Object.keys(answers).map((url) => `api ${url}`));
  const byName = Object.fromEntries(found.map((c) => [c.name, c]));
  assert.deepEqual(byName['ci/build'], { name: 'ci/build', sha: X, state: 'passed', conclusion: 'success', url: 'https://ci.example/b', workflow: 'status' });
  assert.deepEqual([byName.lint.state, byName.e.state, byName.deploy.state, byName.deploy.url], ['failed', 'failed', 'pending', '']);
  assert.deepEqual(byName.slow, { name: 'slow', sha: X, state: 'pending', conclusion: 'in_progress', url: 'https://gh.example/slow', workflow: 'workflow:700', run: 70, attempt: 1, job: 100 });
  assert.deepEqual(byName.opt, { name: 'opt', sha: X, state: 'failed', conclusion: 'skipped', url: 'https://ci.example/opt', workflow: 'app:pages', run: 80, attempt: null, job: 101 }, 'skipped is not completed success');
  assert.equal(found.length, 4 + 101);
});

// protects: a matrix entry read as its re-run, or a failure a passing re-run superseded still counted (the grill's G7)
test('[1823-3d495c] the GitHub host gives each check run its run, attempt and job; a re-run attempt stands, same-named entries each count', () => {
  const run = (id, conclusion, extra = {}) => ({ id, name: 'test', head_sha: X, status: 'completed', conclusion, check_suite: { id: 50 }, ...extra });
  const answers = {
    [`repos/o/r/commits/${X}/status?per_page=100&page=1`]: { sha: X, total_count: 0, statuses: [] },
    [`repos/o/r/actions/runs?head_sha=${X}&per_page=100&page=1`]: { total_count: 1, workflow_runs: [{ id: 5, run_attempt: 2, check_suite_id: 50, workflow_id: 500 }] },
    'repos/o/r/actions/runs/5/jobs?filter=all&per_page=100&page=1': { total_count: 4, jobs: [{ id: 11, run_attempt: 1 }, { id: 12, run_attempt: 1 }, { id: 21, run_attempt: 2 }, { id: 22, run_attempt: 2 }] },
    [`repos/o/r/commits/${X}/check-runs?filter=all&per_page=100&page=1`]: { total_count: 4, check_runs: [run(11, 'failure'), run(12, 'success'), run(21, 'success'), run(22, 'success')] },
  };
  const found = github(X, { gh: (args) => answers[args[1]], repo: 'o/r' });
  assert.deepEqual(found.map((c) => [c.job, c.attempt]), [[11, 1], [12, 1], [21, 2], [22, 2]]);
  assert.equal(normalise(found, X, ['test']).state, 'passed', 'the passing re-run, and the job it carried, stand');
  assert.equal(normalise(found.slice(0, 2), X, ['test']).state, 'failed', 'before the re-run: the failed entry beside the passing one');
  const carried = found.map((c) => (c.job === 22 ? { ...c, state: 'failed', conclusion: 'failure' } : c));
  assert.equal(normalise(carried, X, ['test']).state, 'failed', 'a failed entry it did not re-run still fails');
  const newer = { ...found[0], run: 60, attempt: 1, job: 31, state: 'passed', conclusion: 'success' };
  assert.equal(normalise([...carried, newer], X, ['test']).state, 'passed', 'a newer run of the workflow stands for the older');
  assert.equal(normalise([...carried, { ...newer, workflow: 'workflow:900' }], X, ['test']).state, 'failed', "another workflow's run is no re-run");
});

// protects: the queue's skip and the car report read a CI reading exactly as they read a cloud run's record
test('#1193 queue-skip and car-report read a ci record as a cloud run of the same commit', async () => {
  const at = new Date('2026-11-18T10:00:00Z');
  const report = 'https://ci.example/test';
  const result = await readWith([seen('test', 'passed')]);
  const ci = cacheRecord(result, 'feat/1193-ci-status', { at, suffix: 'a1b2c3' });
  assert.deepEqual([ci.run, ci.commit, ci.verdict, ci.exit, ci.report], ['2026-11-18T10-00-00-000Z_feat-1193-ci-status_abc1234_ci_a1b2c3', X, 'PASSED', 0, report]);
  const cloud = { commit: X.slice(0, 7), branch: 'feat/1193-ci-status', coverageBuild: false, run: '2026-11-18T09-00-00Z_feat-1193-ci-status_abc1234_ff', verdict: 'PASSED', exit: 0, report, staticAnalysis: { tools: [] } };
  const last = (record) => carLastRun('feat/1193-ci-status', { queryImpl: async () => [], token: () => 't', readCache: () => record });
  const [fromCi, fromCloud] = [await last(ci), await last(cloud)];
  assert.deepEqual({ ...fromCi, run: '', commit: '' }, { ...fromCloud, run: '', commit: '' });
  assert.deepEqual([passedOnHead(fromCi, X), passedOnHead(fromCloud, X), passedOnHead(fromCi, Y)], [true, true, false]);
  for (const found of [[seen('test', 'failed')], [seen('test', 'pending')], []]) {
    const record = cacheRecord(await readWith(found), 'feat/1193-ci-status', { at });
    assert.equal(passedOnHead(await last(record), X), false, record.verdict);
  }
  const data = (tests) => postedData(renderCar({ pr: 1193, head: X, tests, rows: [], version: null })).tests;
  assert.deepEqual(data(ci), data(cloud));
  assert.equal(data(ci).verdict, 'PASSED');
  const line = renderCar({ pr: 1193, head: X, tests: ci, rows: [], version: null }).split('\n').find((l) => l.startsWith('**Tests in CI:**'));
  assert.equal(line, `**Tests in CI:** PASSED · test success · [report](${report})`);
  assert.equal(staleness({ ...ci, kind: 'tests' }, X), null);
  assert.match(staleness({ ...ci, kind: 'tests' }, Y), /run on abc1234/);
  const missing = cacheRecord(await readWith([]), 'feat/1193-ci-status', { at });
  assert.deepEqual([missing.verdict, missing.exit, missing.report, data(missing).verdict], ['MISSING', null, null, 'MISSING']);
});

// protects: [1833-2f0eed] two CI readings of one commit in one second sharing a run id, so a PASSED row beats a FAILED cache
test('#1833 two readings of one commit in the same second are two runs, each with its milliseconds', async () => {
  const result = await readWith([seen('test', 'passed')]);
  const [a, b] = [cacheRecord(result, 'feat/x', { at: new Date('2026-11-18T10:00:00.120Z') }), cacheRecord(result, 'feat/x', { at: new Date('2026-11-18T10:00:00.120Z') })];
  assert.notEqual(a.run, b.run);
  assert.match(a.run, /^2026-11-18T10-00-00-120Z_feat-x_abc1234_ci_[0-9a-f]{6}$/);
  assert.equal(startedAt(a.run), '2026-11-18T10:00:00.120Z');
  assert.equal(startedAt('2026-11-18T10-00-00Z_feat-x_abc1234_ff'), '2026-11-18T10:00:00Z');
});

// protects: the CLI prints one commit's reading, writes it where the queue and the report read a run, and refuses what it cannot read
test('#1193 the CLI: one JSON line, its exit, and the branch record', async () => {
  const lines = [];
  const io = (more = {}) => ({ print: (s) => lines.push(['out', s]), warn: (s) => lines.push(['err', s]), ...more });
  assert.equal(await main([], io()), 64);
  assert.equal(await main(['--sha', 'abc1234'], io()), 64);
  assert.equal(await main(['--sha', X, '--nope'], io()), 64);
  assert.equal(await main(['--sha', X], io({ source: () => testSource(undefined) })), 2);
  assert.match(lines.at(-1)[1], /RT_TEST_SOURCE names no CI declaration/);
  assert.equal(await main(['--sha', X], io({ source: product({ checks: [] }).source })), 2);
  assert.match(lines.at(-1)[1], /^ci-status: ci\/checks\.json \(RT_TEST_SOURCE\) breaks/);
  const { source } = product({ checks: ['test'] });
  const file = path.join(tmp('rt-ci-cache-'), 'cache', 'feat-1193.json');
  assert.equal(await main(['--sha', X, '--branch', 'feat/1193', '--wait'], io({ source, host: () => [seen('test', 'passed')], cacheOf: async () => file })), 0);
  assert.equal(JSON.parse(lines.at(-1)[1]).state, 'passed');
  const run = await carLastRun('feat/1193', { cacheFile: file, queryImpl: async () => [], token: () => 't' });
  assert.deepEqual([run.verdict, run.exit, run.commit, passedOnHead(run, X)], ['PASSED', 0, X, true]);
  assert.equal(await main(['--sha', X], io({ source, host: () => [seen('test', 'failed')] })), 1);
  const spawned = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/ci-status.mjs')], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(spawned.status, 64, spawned.stderr);
  assert.match(spawned.stderr, /^usage: node rational-trains\/ci\/ci-status\.mjs --sha/);
});
