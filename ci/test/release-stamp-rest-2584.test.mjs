import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ghJson } from '../../lib/code-host/github/gh/run.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';
import { BRANCH, CAR, MERGE, PR, RELEASE_PR, T0, TRAIN, walkState } from './fixtures/rest-walk/state.mjs';

const CARRIED = [7102, 7103];
const RELEASE = {
  number: RELEASE_PR,
  title: `v0.9.98.0 train: Walk (#${TRAIN})`,
  state: 'MERGED',
  headRefName: BRANCH,
  baseRefName: 'main',
  createdAt: T0,
  mergedAt: '2026-12-09T10:00:00Z',
  mergeCommit: { oid: MERGE },
  closingIssuesReferences: { nodes: [] },
  namedIssue: { number: TRAIN },
};

// Continue #2297's release walk past its PR list, through the real default plan reader.
async function stamp(transport) {
  const state = walkState();
  state.issues[TRAIN].body = state.issues[TRAIN].body.replace('The car |', `The car (with #${CARRIED[0]}, #${CARRIED[1]}) |`);
  state.issues[CAR].closed = true;
  for (const n of CARRIED) state.issues[n] = { title: `Carried issue ${n}`, body: '', created_at: T0, subs: [], edits: [] };
  Object.assign(state.pulls[0], { state: 'closed', merged_at: RELEASE.mergedAt, closed_at: RELEASE.mergedAt });
  const calls = [];
  const base = `repos/${state.repo}`;
  const restIssue = (n) => {
    const i = state.issues[n];
    return { number: n, title: i.title, body: i.body, state: i.closed ? 'closed' : 'open', created_at: i.created_at, html_url: `https://github.com/${state.repo}/issues/${n}`, repository_url: `https://api.github.com/${base}` };
  };
  // Like #2297's fake GitHub, refuse every GraphQL request and answer REST from its walk state.
  const run = (_cmd, args) => {
    if (args[0] !== 'api' || args[1] === 'graphql') {
      calls.push({ args, graphql: true, refused: true });
      throw Object.assign(new Error('GraphQL refused'), { stderr: 'GraphQL: You have exceeded a secondary rate limit.' });
    }
    const endpoint = args.find((a) => a.startsWith(`${base}/`));
    const at = endpoint?.split('?')[0];
    let value;
    if (at === `${base}/commits/${MERGE}/check-runs`) value = { check_runs: state.checks };
    else if (at === `${base}/pulls`) value = state.pulls;
    else if (at === `${base}/issues/${TRAIN}/sub_issues`) value = state.issues[TRAIN].subs.map(restIssue);
    else {
      const n = Number(at?.split('/').at(-1));
      if (at === `${base}/issues/${n}` && state.issues[n]) value = restIssue(n);
    }
    calls.push({ args, graphql: false, path: at, answered: value !== undefined });
    assert.notEqual(value, undefined, `unexpected REST request: ${args.join(' ')}`);
    const json = JSON.stringify(value);
    return args.includes('--include') ? `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${json}` : json;
  };
  const waited = [];
  const closed = [];
  const logs = [];
  const gh = (args, input, opts = {}) => ghJson(args, input, {
    ...opts,
    env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport },
    run,
    // Record a bounded retry without sleeping if the plan loses its REST form.
    waits: [1],
    sleep: (ms) => waited.push(ms),
    probe: false,
    limitDir: null,
    onLimit: () => null,
  });
  const out = await stampTrainCars(RELEASE_PR, {
    post: true,
    gh,
    fetchImpl: () => ({ node: RELEASE }),
    subsImpl: () => ({ issues: [{ number: CAR, state: 'CLOSED' }] }),
    recordImpl: async () => ({ ok: true }),
    fieldsImpl: async () => ({ ok: true, values: {} }),
    summaryImpl: null,
    sessionsImpl: async () => new Map(),
    statusImpl: async () => {},
    closeImpl: (args) => (closed.push(args), ''),
    token: 'fixture-token',
    sleep: (ms) => waited.push(ms),
    log: (line) => logs.push(line),
  });
  assert.equal(out.ok, true, out.error);
  assert.deepEqual(out.cars.map((c) => [c.issue, c.pr, c.ok]), [[CAR, PR, true]], 'the release reached its car stamp');
  return { out, calls, waited, closed, logs, repo: state.repo };
}

// protects: [2584-a43e19] under rest the release reads the carried-issue plan over REST, with no GraphQL call and no wait
test('[2584-a43e19] rest carries the release stamp through its plan read without GraphQL or a limit wait', async () => {
  const r = await stamp('rest');
  assert.deepEqual(r.calls.filter((c) => c.graphql), [], 'the plan reader has a REST form too');
  assert.deepEqual(r.waited, [], 'no limit wait');
  assert.ok(r.calls.some((c) => c.path === `repos/${r.repo}/issues/${TRAIN}` && c.answered), 'the train plan was read over REST');
  assert.ok(r.calls.some((c) => c.path === `repos/${r.repo}/issues/${TRAIN}/sub_issues` && c.answered), 'the plan reader read its sub-issues over REST');
  assert.deepEqual(r.out.carried, CARRIED);
  assert.doesNotMatch(r.logs.join('\n'), /plan could not be read/);
});

// protects: [2584-b9d617] under total GraphQL refusal the carried issues named by the released car's plan row are closed
test('[2584-b9d617] graphql-then-rest closes the plan\'s carried issues when every GraphQL request is refused', async () => {
  const r = await stamp('graphql-then-rest');
  assert.deepEqual(r.out.carried, CARRIED, r.logs.join('\n'));
  assert.deepEqual(r.closed, CARRIED.map((n) => [
    'issue', 'close', String(n), '--repo', r.repo, '--reason', 'completed', '--comment',
    `Closed by prod-verify: carried by car #${CAR}, whose train #${TRAIN} is released (PR #${RELEASE_PR}).`,
  ]));
  const planReads = r.calls.filter((c) => c.graphql && c.args.some((a) => a.includes(`issue(number: ${TRAIN})`) && a.includes('subIssues')));
  assert.equal(planReads.length, 1, 'one refused plan read before its REST fallback');
  assert.ok(r.calls.filter((c) => c.graphql).every((c) => c.refused), 'GraphQL answered nothing');
  assert.ok(r.calls.some((c) => c.path === `repos/${r.repo}/issues/${TRAIN}` && c.answered), 'REST answered the refused plan read');
  assert.deepEqual(r.waited, [], 'REST fallback precedes any limit wait');
  assert.doesNotMatch(r.logs.join('\n'), /plan could not be read/);
});
