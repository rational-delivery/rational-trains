// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalise } from '../ci-status.mjs';
import { main as preflight } from '../needs-preflight.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { checkRedChecks } from '../../train/queue-red-checks.mjs';

const HEAD = 'd'.repeat(40);
const AT = HEAD.slice(0, 12);
const RUN = 4242;
const SUITE = 50;
const NEEDS = '{"platform": "darwin", "tools": ["tmux"], "session": "gui"}';
const url = (/** @type {number} */ job) => `https://github.com/o/r/actions/runs/${RUN}/job/${job}`;
const WHY = 'refused: this self-hosted runner lacks tmux (not installed, and a check installs nothing on a self-hosted runner)';

/** The preflight's own line on a self-hosted Mac with no tmux, as GitHub keeps it: an annotation of the job's check run. @param {{ sha?: string, run?: number, attempt?: number }} [o] */
function refusalAnnotation({ sha = HEAD, run = RUN, attempt = 1 } = {}) {
  const out = /** @type {string[]} */ ([]);
  const machine = { platform: () => 'darwin', arch: 'arm64', has: () => false, run: () => assert.fail('a self-hosted runner gets no install'), guiSession: () => true };
  const code = preflight(['--needs', NEEDS, '--runner', 'self-hosted', '--sha', sha, '--run', String(run), '--attempt', String(attempt)], { machine, print: (s) => out.push(s), warn: () => {} });
  assert.equal(code, 3);
  const m = /^::error title=([^:]*)::(.*)$/.exec(out[0]);
  assert.ok(m, out[0]);
  return { path: '.github', start_line: 1, annotation_level: 'failure', title: m[1], message: decodeURIComponent(m[2]) };
}
const testFailure = { path: 'ci/test/launchd-macos.test.mjs', start_line: 9, annotation_level: 'failure', title: 'a throwaway agent loads', message: 'launchctl bootout exited 125' };

/** A check run of the macos-smoke run, failed unless said. @param {number} id @param {string} name @param {Record<string, any>} [o] */
const checkRun = (id, name, o = {}) => ({ id, name, head_sha: HEAD, status: 'completed', conclusion: 'failure', html_url: url(id), check_suite: { id: SUITE }, output: { annotations_count: 1 }, ...o });

/** GitHub as gh answers the code-host adapter: one commit's run of macos-smoke, its jobs, check runs and their annotations. @param {{ attempt?: number, checkRuns: any[], jobs?: any[], annotations?: Record<number, any[]> }} o */
function simulated({ attempt = 1, checkRuns, jobs = [], annotations = {} }) {
  const asked = /** @type {string[]} */ ([]);
  const page = (/** @type {string} */ key, /** @type {any[]} */ items, extra = {}) => JSON.stringify({ ...extra, total_count: items.length, [key]: items });
  const sh = (/** @type {string} */ _cmd, /** @type {string[]} */ args) => {
    const at = String(args[1]);
    asked.push(at);
    if (/\/status\?/.test(at)) return page('statuses', [], { sha: HEAD });
    if (/actions\/runs\?head_sha=/.test(at)) return page('workflow_runs', [{ id: RUN, workflow_id: 100, name: 'macos-smoke', check_suite_id: SUITE, run_attempt: attempt, status: 'completed', conclusion: 'failure' }]);
    if (/actions\/runs\/\d+\/jobs\?/.test(at)) return page('jobs', jobs);
    if (/check-runs\?/.test(at)) return page('check_runs', checkRuns);
    const notes = /check-runs\/(\d+)\/annotations/.exec(at);
    if (notes && annotations[Number(notes[1])]) return JSON.stringify(annotations[Number(notes[1])]);
    throw new Error(`unexpected: gh ${args.join(' ')}`);
  };
  const host = githubHost({ sh });
  const registered = { state: /** @type {const} */ ('complete'), producers: [{ name: 'macos-smoke', run: SUITE, attempt, done: true, conclusion: 'failure' }], reason: '' };
  return { asked, host: { ...host, registration: () => ({ ok: /** @type {const} */ (true), value: registered }) } };
}

/** The release gate over that GitHub. @param {ReturnType<typeof simulated>['host']} host @param {string} [body] */
async function gate(host, body = '') {
  const log = /** @type {string[]} */ ([]);
  const out = await checkRedChecks({ pr: 10, train: 2235, head: HEAD, host, readBody: () => body, log: (l) => log.push(l), minutes: 1, clock: { now: () => 0, sleep: async () => {} } }).catch((/** @type {Error} */ e) => e);
  return { out, log };
}
const holdOf = (/** @type {string} */ what) => `the checks on the merge candidate ${AT} hold its merge into main: ${what}. Only the owner's \`**Allowed red:** <check name>: <why>\` line on train #2235 lets one through (#2155)`;

// protects: [2169-92e582] a self-hosted runner's refusal read by the gate as a red test, or a red test read as not run
test('[2169-92e582] a preflight refusal reaches the release gate through the GitHub adapter as not run, with the need named; a test failure stays red', async () => {
  const refused = simulated({ checkRuns: [checkRun(1, 'macos (24)'), checkRun(2, 'macos (26)')], annotations: { 1: [refusalAnnotation()], 2: [testFailure] } });
  const found = refused.host.checks(HEAD);
  assert.ok(found.ok);
  assert.deepEqual(found.value.map((c) => [c.name, c.state, c.refused ?? null]), [['macos (24)', 'not run', ['tmux']], ['macos (26)', 'failed', null]]);
  const held = await gate(refused.host);
  assert.equal(/** @type {Error} */ (held.out).message, holdOf(`macos (24) not run: ${WHY} (${url(1)}); macos (26) failed: failure (${url(2)})`));
  const through = await gate(refused.host, '**Allowed red:** macos (24): the lab Mac lacks tmux\n**Allowed red:** macos (26): flaky');
  assert.deepEqual(through.out, ['macos (24) not run', 'macos (26) red']);
  assert.equal(normalise(found.value, HEAD, ['macos (24)']).state, 'not run', 'the shared CI reader says not run too');

  const quiet = simulated({ checkRuns: [checkRun(1, 'macos (24)', { output: { annotations_count: 0 } }), checkRun(2, 'macos (24)', { output: undefined }), checkRun(3, 'macos (26)', { conclusion: 'success' })], annotations: { 1: [refusalAnnotation()], 2: [refusalAnnotation()] } });
  assert.deepEqual(quiet.host.checks(HEAD).value.map((c) => c.state), ['failed', 'failed', 'passed']);
  assert.ok(!quiet.asked.some((a) => a.includes('annotations')), 'a failed job that counts no annotation, or none at all, and a passing one, read none');
  const unreadable = simulated({ checkRuns: [checkRun(9, 'macos (24)')] });
  assert.equal(unreadable.host.checks(HEAD).value[0].state, 'failed', 'annotations that cannot be read leave it red');
});

// protects: [2169-92e582] an earlier attempt's, another commit's or another run's refusal turning a later red attempt into not run
test("[2169-92e582] a refusal classifies only its own commit, workflow run and attempt: a rerun's red stays red", async () => {
  const rerun = simulated({
    attempt: 2,
    checkRuns: [checkRun(1, 'macos (24)'), checkRun(5, 'macos (24)')],
    jobs: [{ id: 1, run_attempt: 1 }, { id: 5, run_attempt: 2 }],
    annotations: { 1: [refusalAnnotation({ attempt: 1 })], 5: [testFailure, refusalAnnotation({ attempt: 1 })] },
  });
  const all = rerun.host.checks(HEAD).value;
  assert.deepEqual(all.map((c) => [c.job, c.attempt, c.state]), [[1, 1, 'not run'], [5, 2, 'failed']], "attempt 2's job carries attempt 1's marker and stays red");
  const held = await gate(rerun.host);
  assert.equal(/** @type {Error} */ (held.out).message, holdOf(`macos (24) failed: failure (${url(5)})`), 'the gate reads the current attempt alone');

  for (const other of [{ sha: 'e'.repeat(40) }, { run: RUN + 1 }]) {
    const s = simulated({ checkRuns: [checkRun(1, 'macos (24)')], annotations: { 1: [refusalAnnotation(other)] } });
    assert.equal(s.host.checks(HEAD).value[0].state, 'failed', JSON.stringify(other));
  }
  const refusedAgain = simulated({ attempt: 2, checkRuns: [checkRun(1, 'macos (24)'), checkRun(5, 'macos (24)')], jobs: [{ id: 1, run_attempt: 1 }, { id: 5, run_attempt: 2 }], annotations: { 1: [testFailure], 5: [refusalAnnotation({ attempt: 2 })] } });
  assert.equal(/** @type {Error} */ ((await gate(refusedAgain.host)).out).message, holdOf(`macos (24) not run: ${WHY} (${url(5)})`), "a rerun's own refusal is not run");
});
