// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fakeHost } from '../../lib/code-host/fake.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { checkRedChecks } from '../../train/queue-red-checks.mjs';
import { releaseHoldOf } from '../../train/queue-release-review.mjs';

const PR = 10;
const TRAIN = 2149;
const HEAD = 'a'.repeat(40);
const AT = HEAD.slice(0, 12);
const RULE = "Only the owner's `**Allowed red:** <check name>: <why>` line on train #2149 lets one through (#2155)";
const holdOf = (/** @type {string} */ what) => `the checks on the merge candidate ${AT} hold its merge into main: ${what}. ${RULE}`;
function clock() {
  let t = 0;
  return { now: () => t, pollMs: 30_000, sleep: async (/** @type {number} */ ms) => (t += ms) };
}
const WORKFLOWS = { 'ci.yml': 'name: ci\non: pull_request\njobs: {}\n', 'lint.yml': 'name: lint\non: pull_request\njobs: {}\n' };

/** A workflow run at HEAD. @param {string} name @param {number} suite @param {string} conclusion @param {number} [attempt] */
const flow = (name, suite, conclusion, attempt = 1) => ({ id: suite, workflow_id: suite, name, path: `.github/workflows/${name}.yml`, status: 'completed', conclusion, check_suite_id: suite, run_attempt: attempt });
/** A check run of one suite. @param {string} name @param {number} id @param {string} conclusion @param {number} suite */
const job = (name, id, conclusion, suite) => ({ id, name, head_sha: HEAD, status: 'completed', conclusion, html_url: `https://github.com/o/r/actions/runs/${suite}/job/${id}`, check_suite: { id: suite } });

/** The GitHub host over simulated `gh` answers: the PR, its workflow files, their runs, the check runs and each rerun's jobs. @param {{ runs: any[], checkRuns: any[], jobs?: any[] }} o */
function github({ runs, checkRuns, jobs = [] }) {
  const page = (/** @type {string} */ key, /** @type {any[]} */ items, extra = {}) => JSON.stringify({ ...extra, total_count: items.length, [key]: items });
  const tree = { data: { repository: { object: { entries: Object.entries(WORKFLOWS).map(([name, text]) => ({ name, path: `.github/workflows/${name}`, type: 'blob', object: { text } })) } } } };
  const answer = (/** @type {string[]} */ args) => {
    if (args[0] === 'pr') return JSON.stringify({ headRefOid: HEAD, headRefName: 'train/0.8.4', baseRefName: 'main' });
    if (args[1] === 'graphql') return JSON.stringify(tree);
    if (args[1] === '--paginate') return 'lib/a.mjs\n';
    const at = String(args[1]);
    if (/actions\/workflows\?/.test(at)) return page('workflows', Object.keys(WORKFLOWS).map((f, i) => ({ id: i, name: f.replace('.yml', ''), path: `.github/workflows/${f}`, state: 'active' })));
    if (/actions\/runs\?head_sha=/.test(at)) return page('workflow_runs', runs);
    if (/actions\/runs\/\d+\/jobs\?/.test(at)) return page('jobs', jobs);
    if (/\/status\?/.test(at)) return page('statuses', [], { sha: HEAD });
    if (/check-runs\?/.test(at)) return page('check_runs', checkRuns);
    throw new Error(`unexpected: gh ${args.join(' ')}`);
  };
  return githubHost({ sh: (_cmd, args) => answer(args) });
}

/** @param {any} host @param {string} [body] */
async function gate(host, body = '') {
  const log = /** @type {string[]} */ ([]);
  const out = await checkRedChecks({ pr: PR, train: TRAIN, head: HEAD, host, readBody: () => body, log: (l) => log.push(l), minutes: 1, clock: clock() }).catch((/** @type {any} */ e) => e);
  return { out, log };
}

const GREEN_CI = { runs: [flow('ci', 50, 'success')], checkRuns: [job('build', 1, 'success', 50)] };

// protects: [2359-37c260] a run's conclusion or attempt dropped between the code host and the gate, so a failed run reads as a quiet one
test('[2359-37c260] the producer of a run carries its attempt and conclusion through the GitHub adapter and the fake', () => {
  const host = github({ runs: [flow('ci', 50, 'success'), flow('lint', 60, 'startup_failure', 2), { ...flow('docs', 70, ''), status: 'in_progress', conclusion: null }], checkRuns: [] });
  const r = host.registration(PR, HEAD);
  assert.ok(r.ok);
  assert.deepEqual(r.value.producers, [
    { name: 'ci', run: 50, attempt: 1, done: true, conclusion: 'success' },
    { name: 'lint', run: 60, attempt: 2, done: true, conclusion: 'startup_failure' },
    { name: 'docs', run: 70, attempt: 1, done: false, conclusion: '' },
  ]);
  const producers = [{ name: 'lint', run: 60, attempt: 2, done: true, conclusion: 'startup_failure' }];
  const fake = fakeHost({ prs: [{ number: PR, head: HEAD, state: 'OPEN', title: 'x', branch: 'train/0.8.4' }], registrations: { [HEAD]: { state: 'complete', producers, reason: '' } } });
  assert.deepEqual(fake.registration(PR, HEAD).ok && fake.registration(PR, HEAD).value.producers, producers);
});

// protects: [2359-80064d] an invalid workflow file, whose run fails before any job, letting a train's release into main
test('[2359-80064d] a finished run with no check of its attempt holds as red, a cancelled one as not run; an exact workflow-name line lets it through, said and summed', async () => {
  const startup = github({ runs: [...GREEN_CI.runs, flow('lint', 60, 'startup_failure')], checkRuns: GREEN_CI.checkRuns });
  assert.equal((await gate(startup)).out.message, holdOf('lint failed with no job: startup_failure'));
  assert.equal((await gate(startup, '**Allowed red:** Lint: another case')).out.message, holdOf('lint failed with no job: startup_failure'), 'the name exactly as the host gives it');
  const cancelled = github({ runs: [...GREEN_CI.runs, flow('lint', 60, 'cancelled')], checkRuns: GREEN_CI.checkRuns });
  assert.equal((await gate(cancelled)).out.message, holdOf('lint not run with no job: cancelled'));

  const why = 'the workflow file is mended in the next train';
  const allowed = await gate(startup, `**Allowed red:** lint: ${why}`);
  assert.deepEqual(allowed.out, ['lint red']);
  assert.deepEqual(allowed.log, [`== Allowed red: the workflow lint is red with no job (startup_failure) on ${AT}, and the owner's line lets it through: ${why}`, `== the checks on ${AT}: none failed, unrun or unsettled but those the owner let through`]);
  assert.deepEqual((await gate(cancelled, `**Allowed red:** lint: ${why}`)).out, ['lint not run']);

  const hold = releaseHoldOf({ today: true, branch: 'train/0.8.4', train: TRAIN, pr: PR, red: checkRedChecks, host: startup, body: () => `**Allowed red:** lint: ${why}`, clock: clock(), log: () => {} });
  await hold.candidate({ head: HEAD, carHead: HEAD, run: { carHead: HEAD, made: null, pushing: false }, dryRun: false, publish: () => assert.fail('the head is published') });
  assert.equal(hold.letThrough(), " The owner's **Allowed red:** lines let through lint red (#2155).");
});

// protects: [2359-80064d] an earlier attempt's green checks standing for a later attempt that failed before any job
test('[2359-80064d] a rerun attempt that failed with no job after a green attempt holds; an attempt that reported its own check is judged by it', async () => {
  const lintRun = (/** @type {string} */ conclusion) => [...GREEN_CI.runs, flow('lint', 60, conclusion, 2)];
  const checkRuns = [...GREEN_CI.checkRuns, job('lint', 3, 'success', 60)];
  const rerun = github({ runs: lintRun('failure'), checkRuns, jobs: [{ id: 3, run_attempt: 1 }] });
  assert.equal((await gate(rerun)).out.message, holdOf('lint failed with no job: failure'));
  assert.deepEqual((await gate(rerun, '**Allowed red:** lint: the rerun is the runner, not the code')).out, ['lint red']);

  const reported = github({ runs: lintRun('failure'), checkRuns: [...GREEN_CI.checkRuns, job('lint', 3, 'success', 60), job('lint', 4, 'failure', 60)], jobs: [{ id: 3, run_attempt: 1 }, { id: 4, run_attempt: 2 }] });
  assert.equal((await gate(reported)).out.message, holdOf('lint failed: failure (https://github.com/o/r/actions/runs/60/job/4)'), "its own job's hold, never a second one for the run");
  assert.deepEqual((await gate(github({ runs: lintRun('success'), checkRuns, jobs: [{ id: 3, run_attempt: 1 }] }))).out, [], 'a green attempt holds nothing');
});

// protects: [2359-80064d] a workflow-name line letting the workflow's reported red jobs through
test("[2359-80064d] a workflow's name lets through only its run with no job: a reported job of it still needs its own exact line; checks that cannot be read say nothing of runs", async () => {
  const red = github({ runs: [flow('ci', 50, 'failure'), flow('lint', 60, 'success')], checkRuns: [job('build', 1, 'failure', 50), job('lint', 2, 'success', 60)] });
  const held = await gate(red, '**Allowed red:** ci: the workflow, not its job');
  assert.equal(held.out.message, holdOf('build failed: failure (https://github.com/o/r/actions/runs/50/job/1)'));
  assert.deepEqual((await gate(red, '**Allowed red:** build: the job itself')).out, ['build red']);

  const producers = [{ name: 'lint', run: 60, attempt: 1, done: true, conclusion: 'startup_failure' }];
  const world = { prs: [{ number: PR, head: HEAD, state: 'OPEN', title: 'x', branch: 'train/0.8.4' }], registrations: { [HEAD]: { state: 'complete', producers, reason: '' } } };
  assert.equal((await gate(fakeHost(world))).out.message, holdOf('lint failed with no job: startup_failure'), 'the fake holds as GitHub does');
  assert.equal((await gate(fakeHost({ ...world, fail: { checks: 'error' } }))).out.message, holdOf('the checks could not be read in 1 min (checks failed)'));
});
