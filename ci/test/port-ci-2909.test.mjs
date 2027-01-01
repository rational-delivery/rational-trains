import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeCi } from '../../lib/code-host/fake.mjs';
import { githubActions } from '../../lib/code-host/github/ci-policy.mjs';
import { githubCi } from '../../lib/code-host/github/ci.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';
import { workflowsRead } from '../../lib/code-host/github/gh/twins/pr.mjs';
import { portsOf, productRepo, sourceRepo } from '../../lib/code-host/hosts.mjs';
import { CI_OPS, ciRisks, riskText } from '../../lib/code-host/port.mjs';
import { checkRedChecks } from '../../train/queue-red-checks.mjs';
import { ciChecks } from '../ci-status.mjs';

const SHA = 'a'.repeat(40);
const PR = 7;
const pr = { number: PR, head: SHA, state: 'OPEN', title: 'Seven', branch: 'train/1' };
const value = (r) => (assert.equal(r.ok, true, r.reason), r.value);

/** The release's hold on one host's CI: what it let through, or the words it holds with; `onSleep` changes the world between two reads. */
async function hold(ci, { onSleep = () => {}, minutes = 1, body = '' } = {}) {
  let t = 0;
  const clock = { now: () => t, pollMs: 30_000, sleep: async (ms) => { t += ms; onSleep(); } };
  const out = await checkRedChecks({ pr: PR, train: 1, head: SHA, ci, readBody: () => body, log: () => {}, minutes, clock }).catch((e) => e);
  return out instanceof Error ? /hold its merge into main: (.*)\. Only the owner's/.exec(out.message)?.[1] : out;
}

const RUN = { id: 1, workflow_id: 11, name: 'ci', check_suite_id: 101, run_attempt: 1, status: 'completed', conclusion: 'success', path: '.github/workflows/ci.yml' };
const JOB = { id: 1, name: 'build', head_sha: SHA, status: 'completed', conclusion: 'success', html_url: 'u1', check_suite: { id: 101 }, app: { slug: 'github-actions' } };

/** GitHub as `gh` answers for one commit; `sent` is every call. */
function github({ runs = [RUN], jobs = [JOB], statuses = [], files = { 'ci.yml': 'on: pull_request\n' }, annotations = [] } = {}) {
  const sent = [];
  let page = 1;
  const list = (key, rows, more) => ({ total_count: rows.length, [key]: rows.slice((page - 1) * 100, page * 100), ...more });
  const entries = Object.entries(files).map(([name, text]) => ({ name, path: `.github/workflows/${name}`, type: 'blob', object: { text } }));
  const ROUTES = [
    [/annotations/, () => [annotations]],
    [/\/commits\/\w+\/status\?/, () => list('statuses', statuses, { sha: SHA })],
    [/check-runs\?/, () => list('check_runs', jobs)],
    [/actions\/runs\?/, () => list('workflow_runs', runs)],
    [/actions\/workflows\?/, () => list('workflows', Object.keys(files).map((name) => ({ name: name.replace('.yml', ''), path: `.github/workflows/${name}`, state: 'active' })))],
    [/actions\/runners\?/, () => list('runners', [{ name: 'mini', status: 'offline', labels: [{ name: 'self-hosted' }, { name: 'macOS' }] }])],
    [/actions\/jobs\//, () => ({ labels: ['self-hosted', 'macOS'] })],
    [/^repos\/[^/]+\/[^/]+$/, () => ({ owner: { type: 'User' } })],
  ];
  const answer = (args) => {
    if (args[0] === 'pr') return { headRefOid: SHA, headRefName: 'train/1', baseRefName: 'main' };
    if (args[1] === 'graphql') return { data: { repository: { object: { entries } } } };
    const url = args.find((a) => a.startsWith('repos/'));
    page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1);
    const route = ROUTES.find(([re]) => re.test(url));
    return route ? route[1]() : assert.fail(`the simulated gh does not know: ${args.join(' ')}`);
  };
  const sh = (cmd, args) => {
    assert.equal(cmd, 'gh');
    sent.push(args);
    return args.includes('--jq') ? 'lib/a.mjs\n' : JSON.stringify(answer(args));
  };
  return { sent, sh };
}

// protects: a release held, or let through, by a reading of GitHub that the move behind the port changed (unit)
test('[2909-5c3275] on GitHub the port gives the readings of today, a missing runner and a failed start included', async () => {
  const world = {
    runs: [RUN, { ...RUN, id: 2, workflow_id: 12, name: 'mac', check_suite_id: 102, status: 'queued', conclusion: null, path: '.github/workflows/mac.yml@refs/heads/train/1' }, { ...RUN, id: 3, workflow_id: 13, name: 'broken', check_suite_id: 103, conclusion: 'startup_failure', path: '.github/workflows/broken.yml' }],
    jobs: [JOB, { ...JOB, id: 2, name: 'lint', conclusion: 'cancelled', html_url: 'u2' }, { ...JOB, id: 3, name: 'macos (24)', status: 'queued', conclusion: null, html_url: 'u3', check_suite: { id: 102 } }],
    statuses: [{ context: 'size', state: 'error', target_url: 'u4' }],
    files: { 'ci.yml': 'on: pull_request\n', 'mac.yml': 'on: push\n', 'broken.yml': 'on: pull_request\n' },
  };
  const noRunner = 'queued, and no online runner carries self-hosted, macOS; the runners: mini offline (self-hosted, macOS)';
  const checks = [
    { name: 'size', sha: SHA, state: 'failed', conclusion: 'error', url: 'u4', workflow: 'status' },
    { name: 'build', sha: SHA, state: 'passed', conclusion: 'success', url: 'u1', workflow: 'workflow:11', run: 101, attempt: 1, job: 1 },
    { name: 'lint', sha: SHA, state: 'not run', conclusion: 'cancelled', url: 'u2', workflow: 'workflow:11', run: 101, attempt: 1, job: 2 },
    { name: 'macos (24)', sha: SHA, state: 'pending', conclusion: 'queued', url: 'u3', workflow: 'workflow:12', run: 102, attempt: 1, job: 3, noRunner },
  ];
  const producers = [
    { name: 'ci', run: 101, attempt: 1, done: true, conclusion: 'success' },
    { name: 'mac', run: 102, attempt: 1, done: false, conclusion: '' },
    { name: 'broken', run: 103, attempt: 1, done: true, conclusion: 'startup_failure' },
  ];
  for (const repo of [undefined, 'o/r']) {
    const mine = github(world);
    const ci = githubCi({ sh: mine.sh, repo });
    assert.deepEqual(value(ci.checks(SHA)), checks);
    assert.deepEqual(value(ci.registration(PR, SHA)), { state: 'complete', producers, reason: '' });
    const asked = mine.sent.flat().filter((a) => /^repos\/|^owner=|^name=/.test(a));
    assert.ok(asked.every((a) => (repo ? /^repos\/o\/r(\/|$)|^owner=o$|^name=r$/ : /^repos\/\{owner\}\/\{repo\}(\/|$)|^owner=\{owner\}$|^name=\{repo\}$/).test(a)), asked.join('\n'));
    assert.deepEqual(mine.sent.find((a) => a[0] === 'pr').slice(5), repo ? ['--repo', repo] : []);
    assert.equal(await hold(ci, { minutes: 0 }), `size failed: error (u4); lint not run: cancelled (u2); broken failed with no job: startup_failure; macos (24) not run: ${noRunner} (u3)`);
  }
  const late = github({ runs: [] });
  assert.deepEqual(value(githubCi({ sh: late.sh }).registration(PR, SHA)), { state: 'incomplete', producers: [], reason: 'not registered yet: ci' });
});

// protects: a deployment's run read from one host otherwise than from the other, or asked of GitHub another way than today (unit)
test("an app's runs on a commit read the same from GitHub and from the fake", () => {
  const run = { id: '1', app: 'pages', name: 'Pages: a', done: true, conclusion: 'success', url: 'u', startedAt: 's', completedAt: 'c' };
  const mine = github({ jobs: [{ id: 1, app: { slug: 'pages' }, name: 'Pages: a', status: 'completed', conclusion: 'success', details_url: 'u', started_at: 's', completed_at: 'c' }, { id: 2, name: 'late', status: 'queued', conclusion: null }] });
  const late = { id: '2', app: '', name: 'late', done: false, conclusion: null, url: null, startedAt: null, completedAt: null };
  for (const ci of [githubCi({ sh: mine.sh, repo: 'o/r' }), fakeCi({ apps: { [SHA]: [run, late] } })]) assert.deepEqual(value(ci.appRuns(SHA)), [run, late]);
  assert.deepEqual(mine.sent, [['api', `repos/o/r/commits/${SHA}/check-runs?per_page=100&filter=all`]]);
});

// protects: a caller of the chooser told that GitHub has no annotations, folders or policy, or given another repository's (unit)
test('[2909-5c3275] the chooser gives the CI port whole, each call to the repository it was asked for', () => {
  const job = { name: 'build', sha: SHA, state: 'failed', conclusion: 'failure', url: 'u1', job: 9 };
  for (const [ref, named] of [[productRepo(), '{owner}/{repo}'], [sourceRepo('example-system/trains'), 'example-system/trains']]) {
    for (const runner of ['gh', 'sh']) {
      const { sent, sh } = github({ annotations: [{ annotation_level: 'failure', title: 'T', message: 'M' }] });
      const { ci } = portsOf(ref, runner === 'sh' ? { sh } : { gh: (args) => sh('gh', args) });
      assert.deepEqual(Object.keys(ci).sort(), [...CI_OPS].sort());
      assert.deepEqual(value(ci.annotations(job)), [{ level: 'failure', title: 'T', message: 'M' }]);
      assert.deepEqual(value(ci.workflowFolders()), ['.github/workflows']);
      assert.equal(value(ci.policy()), githubActions);
      assert.deepEqual([value(ci.checks(SHA)).map((c) => c.name), value(ci.registration(PR, SHA)).state], [['build'], 'complete']);
      const asked = sent.flat().filter((a) => a.startsWith('repos/'));
      assert.ok(asked.length > 3 && asked.every((a) => a.startsWith(`repos/${named}`)), asked.join('\n'));
      assert.ok(asked.some((a) => a.startsWith(`repos/${named}/check-runs/9/annotations`)), asked.join('\n'));
    }
  }
});

// protects: a red check past the last page GitHub is asked for left out of a list that reads as whole (unit)
test('[2909-5c3275] a list longer than the pages read is refused and holds, and one that just fits is whole', async () => {
  const jobs = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => ({ ...JOB, id: i + 1, name: `job ${i}`, conclusion: i === 1000 ? 'failure' : 'success' }));
  const cut = githubCi({ sh: github({ jobs: jobs(1001) }).sh });
  const why = 'GitHub lists more than 1000 check runs, and a list that is cut is no evidence';
  assert.deepEqual([cut.checks(SHA).ok, cut.checks(SHA).reason], [false, why]);
  assert.equal(await hold(cut), `the checks could not be read in 1 min (${why})`);
  assert.equal(value(githubCi({ sh: github({ jobs: jobs(1000) }).sh }).checks(SHA)).length, 1000);
});

// protects: ci-status reading another host than the one declared, or a host that does not answer taken for a pass (process)
test('[2909-5c3275] the declared host is read through its port, and one that does not answer is missing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-ci-2909-'));
  const was = process.env.PATH;
  t.after(() => {
    process.env.PATH = was;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const gh = (body) => fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${was}`;
  const { read } = ciChecks({ kind: 'ci', checks: ['size'], timeoutMinutes: 1, host: 'github' });
  gh(`echo '${JSON.stringify({ sha: SHA, total_count: 1, statuses: [{ context: 'size', state: 'success' }] })}'`);
  assert.equal((await read(SHA)).state, 'passed');
  gh('echo "HTTP 404: Not Found" >&2; exit 1');
  const lost = await read(SHA);
  assert.equal(lost.state, 'missing');
  assert.match(lost.reason, /^the host could not be read: /);
  const none = await ciChecks({ kind: 'ci', checks: ['size'], timeoutMinutes: 1, host: 'constructor' }).read(SHA);
  assert.deepEqual([none.state, none.reason], ['missing', 'the host could not be read: no CI adapter for the host constructor']);
});

const FILE = { path: '.forge/workflows/ci.yml', name: 'ci', jobs: ['build', 'test'] };
const status = (name, state, minute, more = {}) => ({ name, state, workflow: 'ci', at: `2026-12-31T10:0${minute}:00Z`, ...more });
const statusesAlone = (checks, more = {}) => ({ prs: [pr], runs: false, folders: ['.forge/workflows'], workflows: { [SHA]: [FILE] }, checks: { [SHA]: checks }, ...more });

// protects: a red commit merged on a host with statuses alone, since a job without a status, or an older status, was taken for the answer (unit)
test('[2909-63f39d] on a host with commit statuses alone a job still to come is incomplete, its latest status stands and a red one holds', async () => {
  const early = fakeCi(statusesAlone([status('build', 'passed', 1, { run: 5, attempt: 2, job: 9 })]));
  assert.deepEqual(Object.keys(value(early.checks(SHA))[0]).filter((k) => ['run', 'attempt', 'job'].includes(k)), []);
  assert.deepEqual(value(early.registration(PR, SHA)), { state: 'incomplete', producers: [{ name: 'ci / build', workflow: 'ci', job: 'build', done: true }], reason: 'not registered yet: ci / test' });
  assert.equal(await hold(early), 'after 1 min, not registered yet: ci / test');

  const green = [status('build', 'passed', 1), status('test', 'passed', 5), status('test', 'failed', 3), status('test', 'pending', 2)];
  const settled = fakeCi(statusesAlone(green));
  assert.equal(value(settled.registration(PR, SHA)).state, 'complete');
  assert.deepEqual(await hold(settled), [], 'the newest status of a job stands, wherever the list has it');
  assert.equal(await hold(fakeCi(statusesAlone([...green, status('test', 'failed', 7)]))), 'test failed: failure');
  for (const at of ['2026-12-31T10:05:00Z', undefined]) assert.match(await hold(fakeCi(statusesAlone([...green, status('test', 'failed', 5, { at })]))), /^test failed: failure/, 'two of one moment both stand, and one with no time');
  assert.equal(await hold(fakeCi(statusesAlone([...green, status('test', 'pending', 8)]))), 'test still in_progress after 1 min');

  const other = { ...FILE, path: '.forge/workflows/docs.yml', name: 'docs', jobs: ['test'] };
  const twins = fakeCi(statusesAlone(green, { workflows: { [SHA]: [FILE, other] } }));
  assert.equal(value(twins.registration(PR, SHA)).reason, 'not registered yet: docs / test', "one workflow's job never stands for another's of its name");
});

// protects: a job's own check on a host without runs taken for another's, so a failed producer is hidden or the owner's line is lost (unit)
test("[2909-63f39d] with no run to go by, a producer is matched with its own workflow's job alone", async () => {
  const body = '**Allowed red:** test: the runner is away';
  const stuck = fakeCi(statusesAlone([status('build', 'passed', 1), status('test', 'pending', 1)]));
  assert.deepEqual(await hold(stuck, { body }), ['test not settled', 'ci / test not finished'], "the owner's line lets the job through, whatever else ran");
  const lint = { name: 'ci / lint', workflow: 'ci', job: 'lint' };
  const given = (producer) => ({ prs: [pr], runs: false, checks: { [SHA]: [status('build', 'passed', 1), status('lint', 'passed', 1, { workflow: 'docs' })] }, registrations: { [SHA]: { state: 'complete', producers: [{ ...lint, ...producer }], reason: '' } } });
  assert.equal(await hold(fakeCi(given({ done: true, conclusion: 'failure' }))), 'ci / lint failed with no job: failure', 'a green check of another hides no failure');
  assert.equal(await hold(fakeCi(given({ done: false }))), 'ci / lint still starting its jobs after 1 min');
  const beside = given({ done: false });
  beside.checks[SHA][0].state = 'pending';
  assert.equal(await hold(fakeCi(beside)), 'build still in_progress after 1 min; ci / lint still starting its jobs after 1 min', 'another job still running does not stand for it');
  assert.equal(await hold(fakeCi(given({ done: false })), { body: '**Allowed red:** build: a\n**Allowed red:** lint: b' }), 'ci / lint still starting its jobs after 1 min', 'nor does a line for another let it through');
  assert.deepEqual(await hold(fakeCi(given({ workflow: 'docs', done: true, conclusion: 'failure' }))), [], 'its own check speaks for it');
});

// protects: a host that cannot say which workflows apply read as one with none, so a commit merges before its checks come (unit)
test('[2909-03ffe4] a host that cannot list its workflows is unknown and holds, never none', async () => {
  for (const checks of [[], [status('build', 'passed', 1)]]) {
    const host = fakeCi(statusesAlone(checks, { workflows: {} }));
    const { state, reason } = value(host.registration(PR, SHA));
    assert.deepEqual([state, reason], ['unknown', 'the host does not say which workflows apply']);
    assert.equal(await hold(host), 'after 1 min, the host does not say which workflows apply');
  }
  const unsure = fakeCi(statusesAlone([], { workflows: { [SHA]: [{ ...FILE, jobs: ['build'], applies: 'its filter is not read here' }] } }));
  assert.equal(await hold(unsure), 'after 1 min, it cannot be told whether the host starts ci / build (its filter is not read here)');
  const none = fakeCi(statusesAlone([], { workflows: { [SHA]: [{ ...FILE, applies: false }] } }));
  assert.equal(value(none.registration(PR, SHA)).state, 'none', 'none is said only of files that were read');
  assert.equal(await hold(fakeCi(statusesAlone([], { fail: { registration: 'the list is gone' } }))), 'their registration could not be read in 1 min (the list is gone)');
});

// protects: a missing annotation read as an empty one, or a hold that fails on a host without them (unit)
test('[2909-7f93e2] annotations are read where a job has them, said as not available elsewhere, and nothing else fails on it', async () => {
  const { sent, sh } = github({ annotations: [{ annotation_level: 'failure', title: null, message: 'why' }, { annotation_level: 'notice', title: 'T', message: 'm' }] });
  const ci = githubCi({ sh, repo: 'o/r' });
  const [build] = value(ci.checks(SHA));
  assert.deepEqual(value(ci.annotations(build)), [{ level: 'failure', title: '', message: 'why' }, { level: 'notice', title: 'T', message: 'm' }]);
  assert.deepEqual(sent.at(-1), ['api', '--paginate', '--slurp', 'repos/o/r/check-runs/1/annotations?per_page=100']);
  const refusal = ({ ok, op, reason, indeterminate }) => ({ ok, op, reason, indeterminate });
  const none = { ok: false, op: 'annotations', reason: 'unsupported', indeterminate: false };
  assert.deepEqual(refusal(ci.annotations({ ...build, job: undefined })), none, 'a commit status has no job');
  const world = statusesAlone([status('build', 'passed', 1), status('test', 'failed', 1)]);
  const poor = { ...world, lacks: ['annotations'] };
  assert.deepEqual(refusal(fakeCi(poor).annotations(value(fakeCi(poor).checks(SHA))[1])), none);
  assert.equal(await hold(fakeCi(poor)), await hold(fakeCi(world)));
});

// protects: a host with runs of its own names and folder waited for without end, or its red job let through (unit)
test("[2909-304e3f] a host with runs and jobs of its own names, its workflows in another folder, is complete, and its red job holds", async () => {
  const job = (name, state, more = {}) => ({ name, state, workflow: 'ci', run: 41, attempt: 1, ...more });
  const mirrored = { path: '.github/workflows/other.yml', name: 'other', jobs: ['x'] };
  const world = (checks) => ({ prs: [pr], folders: ['.forge/workflows', '.github/workflows'], workflows: { [SHA]: [mirrored, FILE] }, checks: { [SHA]: checks } });
  const green = fakeCi(world([job('build', 'passed'), job('test', 'failed'), job('test', 'passed', { attempt: 2 })]));
  assert.deepEqual(value(green.registration(PR, SHA)), { state: 'complete', producers: [{ name: 'ci', workflow: 'ci', run: 41, done: true }], reason: '' }, 'the second folder is not read while the first is there');
  assert.deepEqual(await hold(green), []);
  assert.equal(await hold(fakeCi(world([job('build', 'passed'), job('test', 'failed')]))), 'test failed: failure');
  const matrix = [job('test', 'failed', { at: '2026-12-31T10:01:00Z' }), job('test', 'passed', { at: '2026-12-31T10:02:00Z' })];
  assert.equal(await hold(fakeCi(world([job('build', 'passed'), ...matrix]))), 'test failed: failure', 'two entries of one attempt both stand, whenever each ended');
  assert.equal(await hold(fakeCi(world([job('build', 'passed')]))), 'ci still starting its jobs after 1 min', 'a run whose second job is not there yet');
  assert.equal(await hold(fakeCi(world([]))), 'after 1 min, not registered yet: ci');
  const second = { ...world([]), workflows: { [SHA]: [mirrored] } };
  assert.equal(value(fakeCi(second).registration(PR, SHA)).reason, 'not registered yet: other', 'the second folder where the first is not there');
  assert.deepEqual([value(fakeCi(second).workflowFolders()), value(githubCi({ sh: github().sh }).workflowFolders())], [['.forge/workflows', '.github/workflows'], ['.github/workflows']]);
});

// protects: the REST form of the workflow files' read answering for GitHub's own folder whatever folder was asked (unit)
test('[2909-304e3f] the workflow files are read over REST from the folder that was asked', () => {
  const trees = { [SHA]: [{ path: '.forge', type: 'tree', sha: 't1' }, { path: 'flows', type: 'blob', sha: 'b0' }], t1: [{ path: 'flows', type: 'tree', sha: 't2' }], t2: [{ path: 'ci.yml', type: 'blob', sha: 'b1', size: 5 }] };
  const call = (args) => {
    const [, kind, id] = /\/git\/(trees|blobs)\/(\w+)$/.exec(args[1]);
    return JSON.stringify(kind === 'trees' ? { truncated: false, tree: trees[id] } : { encoding: 'base64', content: Buffer.from('on: x').toString('base64') });
  };
  const read = (folder) => JSON.parse(restFallback(workflowsRead(SHA, 'o', 'r', folder)).compound(call)).data.repository.object;
  assert.deepEqual(read('.forge/flows'), { entries: [{ name: 'ci.yml', path: '.forge/flows/ci.yml', type: 'blob', object: { text: 'on: x' } }] });
  assert.deepEqual([read('.github/workflows'), read('flows'), read('flows/deep')], [null, {}, null], 'no folder, a file in its place, a file on the way');
});

// protects: a host's new word for a status read as a pass, or a word it knows read as a failure (unit)
test('[2909-2da539] a status with a word nobody knows does not pass, alone or beside a green one', async () => {
  const words = { ok: 'passed', running: 'pending' };
  const said = (...all) => statusesAlone(all.map(([name, word], i) => ({ name, word, workflow: 'ci', at: `2026-12-31T10:0${i}:00Z` })), { words });
  assert.deepEqual(await hold(fakeCi(said(['build', 'ok'], ['test', 'ok']))), []);
  assert.equal(await hold(fakeCi(said(['build', 'ok'], ['test', 'warning']))), 'test failed: warning');
  assert.equal(await hold(fakeCi(said(['test', 'ok'], ['build', 'ok'], ['test', 'constructor']))), 'test failed: constructor');
  const { sh } = github({ statuses: ['success', 'pending', 'warning'].map((state) => ({ context: state, state })), jobs: ['success', 'stale', 'neutral'].map((conclusion, i) => ({ ...JOB, id: i + 1, name: conclusion, conclusion })) });
  assert.deepEqual(value(githubCi({ sh }).checks(SHA)).map((c) => `${c.name} ${c.state}`), ['success passed', 'pending pending', 'warning failed', 'success passed', 'stale failed', 'neutral failed']);
  const source = { kind: 'ci', checks: ['test'], timeoutMinutes: 1, host: 'github' };
  const read = await ciChecks(source, (sha) => value(fakeCi(said(['test', 'warning'])).checks(sha))).read(SHA);
  assert.deepEqual([read.state, read.reason], ['failed', `on ${SHA.slice(0, 7)}: test warning`]);
});

// protects: GitHub's judgement of a changed workflow lost in the move, or a host without one read as no risk (unit)
test('[2909-739c6d] the policy is the one of today on GitHub, and a host that has none says so', () => {
  const policy = value(githubCi({ sh: () => assert.fail('a judgement asks nothing') }).policy());
  assert.equal(policy, githubActions);
  const workflow = '.github/workflows/ci.yml';
  assert.deepEqual([workflow, '.github/workflows/a.yaml', '.github/workflows/README.md', '.github/workflows/deep/ci.yml', '.forge/workflows/ci.yml', 'x/.github/workflows/ci.yml'].map(policy.owns), [true, true, false, false, false, false]);
  const text = (side) => `on: push\npermissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - run: x\n${side === 'base' ? '  b:\n    steps:\n      - run: y\n' : ''}`;
  assert.deepEqual(ciRisks({ policy, files: [workflow, 'lib/a.mjs'], read: text }).map(riskText), [`${workflow} removes a job (job b)`]);
  const { ok, reason } = fakeCi({ lacks: ['policy'] }).policy();
  assert.deepEqual([ok, reason], [false, 'unsupported']);
  const cut = { kind: 'job', path: FILE.path, detail: 'job test' };
  const own = value(fakeCi({ risks: { [FILE.path]: [cut] } }).policy());
  assert.deepEqual([own.owns(FILE.path), own.owns(workflow), own.risks({ path: FILE.path, before: 'a', after: 'b' })], [true, false, [cut]]);
});
