// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main, testStep } from '../car-evidence.mjs';
import { readJson } from '../../lib/files.mjs';
import { promptText } from '../../lib/prompts.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { rowsFor } from '../../quality/write-test-run.mjs';
import { carLastRun, skipIfPassed } from '../../train/queue-skip.mjs';
import { reviewsRefusal } from '../../train/queue-reviews.mjs';
import { postedData, readyToDeploy, renderCar } from '../../cloud-reviewer/car-report.mjs';
import { briefText } from '../../train/brief-check.mjs';
import { copySystem } from './fixtures/product.mjs';
import { BRIEF_BODY, trainRepo } from './fixtures/train-repo.mjs';

const X = 'abc1234'.padEnd(40, '0');
const Y = 'def5678'.padEnd(40, '0');
const BRANCH = 'feat/1198-test-source';
const DECLARED = Object.freeze({ kind: 'ci', checks: Object.freeze(['test', 'build']), timeoutMinutes: 30, host: 'github' });
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-car-evidence-1198-'));
  made.push(dir);
  return dir;
};
const seen = (name, state, sha = X) => ({ name, sha, state, conclusion: { passed: 'success', failed: 'failure' }[state], url: `https://ci.example/${name}` });
const GIT = { 'branch --show-current': BRANCH, 'rev-parse HEAD': X };

/** A car's worktree at X with its PR open at `prHead`, a stand-in host, and every write caught; the cloud run refused. */
function car({ found, prHead = X, pr = 1198 }) {
  const file = path.join(tmp(), 'cloud-test', 'feat-1198-test-source.json');
  const said = [];
  const runs = [];
  const io = {
    source: () => DECLARED,
    cloud: () => assert.fail('the factory test runner ran'),
    git: (args) => GIT[args.join(' ')],
    prOf: (branch) => (branch === BRANCH && prHead ? { number: pr, head: prHead } : null),
    host: () => found,
    clock: { now: () => 0, sleep: async () => assert.fail('a settled reading never waits') },
    cacheOf: () => file,
    writeRun: async (o) => (runs.push(o), { ok: true, runId: 'r' }),
    say: (s) => said.push(s),
    warn: (s) => said.push(s),
  };
  return { file, said, runs, io };
}

// protects: the brief and the car report name the step the source runs, and the cloud source keeps cloud-test.sh
test('#1198 the test step by RT_TEST_SOURCE: the cloud run unless ci: names a declaration', () => {
  for (const value of [undefined, null, '', 'cloud']) assert.equal(testStep(value, 'rational-trains/'), 'rational-trains/ci/cloud-test.sh', String(value));
  assert.equal(testStep('ci:ci/checks.json', 'rational-trains/'), 'node rational-trains/ci/car-evidence.mjs');
  assert.equal(testStep(null, ''), 'ci/cloud-test.sh');
  const line = (o) => renderCar({ pr: 1198, head: X, rows: [], version: null, ...o }).split('\n').find((l) => l.startsWith('**Tests'));
  assert.equal(line({ tests: null, testSource: 'ci:ci/checks.json' }), `**Tests in CI:** no run found for this branch (\`node ${systemPrefix()}ci/car-evidence.mjs\`).`);
  assert.equal(line({ tests: null }), `**Tests in the cloud:** no run found for this branch (\`${systemPrefix()}ci/cloud-test.sh\`).`);
  assert.match(line({ tests: { source: 'ci', commit: Y, run: 'r', verdict: 'PASSED' }, testSource: 'ci:ci/checks.json' }), /^\*\*Tests in CI:\*\* stale, run on def5678\w*; [^\n]+ Run `node \S*ci\/car-evidence\.mjs` on it\.$/);
});

// protects: with the cloud source the entry point is exactly the cloud run, its arguments and exit passed through
test('#1198 the cloud source runs cloud-test.sh as the brief ran it', async () => {
  const calls = [];
  assert.equal(await main(['--full', 'car-1198'], { source: () => ({ kind: 'cloud' }), cloud: (argv) => (calls.push(argv), 3) }), 3);
  assert.deepEqual(calls, [['--full', 'car-1198']]);
  const said = [];
  assert.equal(await main([], { source: () => { throw new Error('ci/checks.json (RT_TEST_SOURCE) breaks the tests seam'); }, warn: (s) => said.push(s) }), 2);
  assert.deepEqual(said, ['car-evidence: ci/checks.json (RT_TEST_SOURCE) breaks the tests seam']);
});

// protects: a ci product's car reaches Ready for Deployment and the queue's admission on its PR head's green checks, no factory run (the issue's done-when)
test('#1198 green required checks on the PR head: the record, the journal row, Ready for Deployment, the queue skips its run', async () => {
  const { file, said, runs, io } = car({ found: [seen('test', 'passed'), seen('build', 'passed'), seen('size', 'failed')] });
  assert.equal(await main([], io), 0);
  assert.deepEqual(runs, [{ cache: file, pr: 1198 }]);
  assert.equal(said.at(-1), 'car-evidence: PASSED on abc1234 (PR #1198) · https://ci.example/test');
  const record = readJson(file);
  assert.deepEqual([record.source, record.commit, record.branch, record.verdict, record.exit], ['ci', X, BRANCH, 'PASSED', 0]);
  const [row] = rowsFor({ cache: file, pr: 1198 }).runs;
  assert.deepEqual([row.source, row.verdict, row.exit_code, row.commit, row.branch, row.pr, row.report_url], ['ci', 'PASSED', 0, X, BRANCH, 1198, 'https://ci.example/test']);

  const body = renderCar({ pr: 1198, head: X, tests: record, rows: [], version: null, testSource: 'ci:ci/checks.json' });
  assert.ok(body.includes('**Tests in CI:** PASSED · test success, build success · [report](https://ci.example/test)'), body);
  const rounds = [{ head: X, sonnet: { ran: true, gate: 'PASS' }, findings: [] }];
  assert.equal(readyToDeploy({ rounds, testsPassed: postedData(body).tests.verdict === 'PASSED', head: X }), true);
  assert.equal(reviewsRefusal({ pr: 1198, head: X, read: () => rounds, lastRound: () => 2 }), null);
  const sh = (cmd, args) => ({ 'branch --show-current': BRANCH, [`rev-parse --verify --quiet ${X}^{commit}`]: X })[args.join(' ')];
  const lastRun = (branch) => carLastRun(branch, { cacheFile: file, queryImpl: async () => [], token: () => 't' });
  const skipped = await skipIfPassed({ sh, target: 'train/0.7.31', head: X, carHead: X, lastRun, pr: 1198, log: () => {}, recordImpl: async () => {} });
  assert.equal(skipped?.line, `tests: skipped, run ${record.run} already passed on abc12340`);
});

// protects: a red, unpushed or PR-less car never reads passed, and nothing is recorded for a head that is not the PR's
test('#1198 a failed check, a head not pushed, no PR: exit 1, never passed', async () => {
  const red = car({ found: [seen('test', 'failed'), seen('build', 'passed')] });
  assert.equal(await main([], red.io), 1);
  const record = readJson(red.file);
  assert.deepEqual([record.verdict, record.exit], ['FAILED', 1]);
  assert.equal(readyToDeploy({ rounds: [{ head: X, sonnet: { ran: true, gate: 'PASS' }, findings: [] }], testsPassed: postedData(renderCar({ pr: 1198, head: X, tests: record, rows: [], version: null })).tests.verdict === 'PASSED', head: X }), false);
  for (const [o, words] of [[{ prHead: Y }, "PR #1198's head is def5678 and this worktree is at abc1234: push first"], [{ prHead: null }, `no open PR for ${BRANCH}: push the branch and open its PR first`]]) {
    const c = car({ found: [seen('test', 'passed'), seen('build', 'passed')], ...o });
    assert.equal(await main(['--full'], c.io), 1);
    assert.ok(c.said.at(-1).includes(words), c.said.at(-1));
    assert.deepEqual([fs.existsSync(c.file), c.runs], [false, []]);
  }
});

// protects: the lane brief's test step names the source, and brief-check --write still writes and checks a clean brief for either
test('#1198 brief-check --write: a cloud product keeps the cloud-test.sh line, a ci product names car-evidence.mjs after the push', () => {
  const d = tmp();
  copySystem(path.join(d, 'rational-trains'), { tests: false });
  fs.writeFileSync(path.join(d, 'body.md'), BRIEF_BODY);
  trainRepo(d, '0.7.31');
  const write = (conf) => {
    fs.writeFileSync(path.join(d, 'rational-trains.product.conf'), `RT_APP_DIR=.\nRT_INSTALL_COMMAND=none\n${conf}`);
    const args = ['rational-trains/train/brief-check.mjs', '--write', path.join(d, 'brief.md'), '--body', path.join(d, 'body.md'), '--car', '1198', '--title', 'T', '--branch', 'feat/1198-x', '--version', '0.7.31'];
    const r = spawnSync(process.execPath, args, { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: d, ...NAMES_ENV } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^brief: clean \(\d+ lines\)$/m);
    return fs.readFileSync(path.join(d, 'brief.md'), 'utf8');
  };
  const cloud = write('');
  assert.match(cloud, /\n- the full suite as node (\/\S+-wt-1198)\/rational-trains\/train\/lane-run\.mjs --car 1198 --in \1 -- rational-trains\/ci\/cloud-test\.sh, in the car's worktree: [^\n]+\(#1108\);\n- the \.env copy/);
  assert.doesNotMatch(cloud, /car-evidence\.mjs|RT_TEST_SOURCE/);
  assert.equal(write('RT_TEST_SOURCE=cloud\n'), cloud);
  const ci = write('RT_TEST_SOURCE=ci:ci/checks.json\n');
  assert.match(ci, /\n- the full suite as node (\/\S+-wt-1198)\/rational-trains\/train\/lane-run\.mjs --car 1198 --in \1 -- node rational-trains\/ci\/car-evidence\.mjs, in the car's worktree: [^\n]+\(#1108\);\n- the tests are the product's own CI \(RT_TEST_SOURCE=ci:ci\/checks\.json, #1198\): push the branch and open its PR first, then run the step above, [^\n]+; never rational-trains\/ci\/cloud-test\.sh nor gcloud builds submit by hand;\n- the \.env copy/);
  assert.equal(ci.split('\n').length, cloud.split('\n').length + 1, 'one line more, every other line kept');

  const brief = (testSource) => briefText({ car: '1198', title: 'T', branch: 'feat/1198-x', version: '0.7.31', body: 'B', primary: '/srv/work/example-product', appDir: '.', installCommand: 'none', prepareCommand: null, prepareOutputs: null, testSource, work: '/srv/lanes/work', template: promptText('lane/brief') });
  assert.equal(brief(null), brief('cloud'));
  assert.ok(brief(null).includes(` -- ${systemPrefix()}ci/cloud-test.sh, in the car's worktree`));
});
