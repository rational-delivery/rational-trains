import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { githubCi } from '../../lib/code-host/github/ci.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { writeValues } from '../../lib/code-host/github/board.mjs';
import { itemState } from '../../quality/board.mjs';
import { ghText } from '../../lib/code-host/github/gh/run.mjs';
import { append, trainStateRow } from '../../quality/journal.mjs';
import { closeCarried, stampTrainCars } from '../../quality/prod-verify.mjs';
import { trainBoard } from '../../quality/train-board.mjs';
import { ensureTrainOptionNamed } from '../../quality/train-options.mjs';
import { TICK_WAITS } from '../../train/gh-bounded.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { authorityHold } from '../../train/queue-authority.mjs';
import { liveSh, mergeOrRead } from '../../train/release-queue.mjs';
import { trainAndCars } from '../../train/settings.mjs';
import { postUnposted } from '../../train/signal-post.mjs';
import { signal } from '../../train/signal.mjs';
import { BASE, BRANCH, CAR, HEAD, MERGE, PR, PROJECT, RELEASE_PR, T0, TRAIN, trainBody, walkState } from './fixtures/rest-walk/state.mjs';

process.env.RT_GCP_PROJECT = 'none';
const BIN = fileURLToPath(new URL('./fixtures/rest-walk/bin', import.meta.url));
const AT = '2026-12-09T09:30:00Z';
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => (made.push(fs.mkdtempSync(path.join(os.tmpdir(), 'rest-walk-2297-'))), made.at(-1));
await append('trains', [trainStateRow({ train: TRAIN, state: 'ready', kind: 'standard', version: '0.9.98', source: 'signal', recordedAt: T0 })], { token: 'sqlite' });

// The fake gh is first on the PATH of the gh processes alone; a tick's one bounded wait is recorded, never slept.
function walk({ history = false, lose = '' } = {}) {
  const dir = tmp();
  const [state, log] = [path.join(dir, 'github.json'), path.join(dir, 'gh.log')];
  fs.writeFileSync(state, JSON.stringify(walkState()));
  fs.writeFileSync(log, '');
  const env = { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, REST_WALK_STATE: state, REST_WALK_LOG: log, REST_WALK_HISTORY: history ? '1' : '', REST_WALK_LOSE: lose };
  /** @type {number[]} */
  const waited = [];
  const run = (cmd, argv, opts) => execFileSync(cmd, argv, { ...opts, env });
  const gh = (args, input, opts = {}) => ghText(args, input, { waits: [...TICK_WAITS], ...opts, run, sleep: (ms) => waited.push(ms), onLimit: () => null, limitDir: null });
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const sh = liveSh({ exec: run, sleep: (ms) => waited.push(ms), log: () => {} });
  const host = () => githubHost({ sh });
  return { gh, host, ci: () => githubCi({ sh }), waited, calls, state: () => JSON.parse(fs.readFileSync(state, 'utf8')) };
}

/** @param {ReturnType<typeof walk>} w */
const graphqlBesides = (w) => w.calls().filter((c) => c.graphql && !c.args.some((a) => a.includes('userContentEdits')));

/** @template T @param {string} transport @param {() => T} work */
async function over(transport, work) {
  const [was, write] = [process.env.RT_CODE_HOST_TRANSPORT, process.stderr.write];
  /** @type {string[]} */
  const said = [];
  process.env.RT_CODE_HOST_TRANSPORT = transport;
  process.stderr.write = (line) => (said.push(String(line)), true);
  try {
    return { out: await work(), said: said.join('') };
  } finally {
    process.stderr.write = write;
    process.env.RT_CODE_HOST_TRANSPORT = was;
  }
}

// This deployment's station: no board, the journal on.
function station() {
  const dir = tmp();
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  return async (/** @type {ReturnType<typeof walk>} */ w) => {
    const read = (kept) => readRoad({ gh: onceEach(w.gh), board: null, kept, go: { configFile, nowMs: Date.parse(AT), recorded: latest, owners: null }, token: () => 't', closeOutsImpl: () => new Map(), inheritedImpl: () => INHERITED });
    await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (rows) => void journal.push(...rows), latest, now: () => new Date(AT) });
    return new Map(journal.map((r) => [r.input, r.value]));
  };
}

/** @param {Map<string, string>} rows */
const go = (rows) => signal({ trains: [{ number: TRAIN, title: 'Autopilot train: Walk 0.9.98', body: trainBody(), state: 'ready', version: '0.9.98', kind: 'standard', cars: [], shortName: 'Walk' }], grant: () => rows, owners: null }).conditions.find((c) => c.id === 'G');

/** Null lets the merge go on. @param {Map<string, string>} rows */
const park = (rows) =>
  authorityHold({ train: TRAIN, env: { RT_QUALITY_OFF: '' }, owners: null, inputs: async () => rows, refresh: () => null, steps: async () => [], write: async () => ({ ok: true }), leases: async () => [], now: () => AT, onIssue: () => assert.fail('the journal is on: its rows decide') })
    .park({ pr: PR, target: BRANCH, head: HEAD, testedTarget: BASE, prHead: { branch: `feat/${CAR}-car`, title: 'feat: the car', local: `feat/${CAR}-car` }, run: /** @type {any} */ ({ pushing: true, candidate: { sha: HEAD, ref: 'car' } }), sh: () => assert.fail('nothing is published'), log: () => {} });

const RELEASE = { number: RELEASE_PR, title: 'v0.9.98.0 train: Walk (#7100)', state: 'MERGED', headRefName: BRANCH, baseRefName: 'main', createdAt: AT, mergedAt: AT, mergeCommit: { oid: MERGE }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: TRAIN } };

/** @param {ReturnType<typeof walk>} w */
function paths(w) {
  const settings = trainAndCars(TRAIN, { gh: w.gh, on: false, statuses: (ns) => new Map(ns.map((n) => [n, { status: 'Todo' }])) });
  const { id } = itemState(CAR, { gh: w.gh, on: true });
  writeValues({ projectId: PROJECT, itemId: id, writes: [{ key: 'c', fieldId: 'PVTF_car', type: 'number', value: 3 }] }, { gh: w.gh });
  const host = w.host();
  const view = host.view(PR);
  const registration = w.ci().registration(PR, HEAD);
  mergeOrRead({ host, pr: PR, head: HEAD, version: null });
  return { cars: settings.cars, item: id, values: w.state().board.items[0].fields, view, registration, merged: w.state().pulls[0].merged_at != null };
}

const WALKED = {
  cars: [{ number: CAR, body: '**Developer effort:** high', status: 'Todo' }],
  item: `PVTI_${CAR}`,
  values: [{ id: 31, value: 3 }],
  view: { ok: true, value: { head: HEAD, branch: `feat/${CAR}-car`, title: `feat: the car (#${CAR})` } },
  registration: { ok: true, value: { state: 'complete', producers: [{ name: 'ci', run: 9, attempt: 1, done: true, conclusion: 'success' }], reason: '' } },
  merged: true,
};

/** The release's pull-request list, every other read of the stamp a stand-in. @param {string} transport @param {ReturnType<typeof walk>} w */
async function releaseList(transport, w) {
  const from = w.calls().length;
  const stamp = {
    ...{ gh: (args, input, opts) => JSON.parse(w.gh(args, input, opts)), fetchImpl: () => ({ node: RELEASE }), subsImpl: () => ({ issues: [{ number: CAR, state: 'CLOSED' }] }), recordImpl: async () => ({ ok: true }) },
    ...{ readCarImpl: async (n) => ({ car: { pr: n }, events: [], reviews: [], tests: [] }), fieldsImpl: async () => ({ ok: true, values: {} }), summaryImpl: null, sessionsImpl: async () => new Map(), statusImpl: async () => {} },
    ...{ closeImpl: () => assert.fail('nothing to close'), token: 't', sleep: () => {}, log: () => {} },
  };
  const { out } = await over(transport, () => stampTrainCars(RELEASE_PR, stamp));
  const calls = w.calls().slice(from);
  return { stamped: out.cars.map((c) => [c.issue, c.pr]), graphql: calls.filter((c) => c.graphql && c.args.some((a) => a.includes('pullRequests('))).length, pages: calls.filter((c) => c.path === `repos/${walkState().repo}/pulls` && c.args.includes('--include') && c.answered).length };
}

// protects: [2297-3d6c60] a start or a merge let through on the body REST reads now, or on a grant row recorded before GraphQL was refused
test('[2297-3d6c60] with GraphQL refused whole, the go and Authority hold at the station, the signal and the queue, a grant recorded before included', async () => {
  for (const transport of ['graphql-then-rest', 'rest']) {
    const tick = station();
    const fresh = await over(transport, () => tick(walk()));
    const before = station();
    const granted = await over('graphql-then-rest', () => before(walk({ history: true })));
    assert.deepEqual([granted.out.get('go_edit'), granted.out.get('authority_edit')], ['UCE_1', 'UCE_1'], `${transport}: the grant recorded while the history read`);
    const stale = await over(transport, () => before(walk()));
    for (const [name, rows] of Object.entries({ fresh: fresh.out, stale: stale.out })) {
      const at = `${transport}, ${name}`;
      assert.deepEqual(['Authority', 'Models', 'Lanes: 1'].map((box) => rows.get(`go:${box}`)), ['ticked', 'ticked', 'ticked'], `${at}: the body, read over REST, has every box ticked`);
      assert.deepEqual([rows.get('go_edit'), rows.get('authority_edit')], ['unread', 'unread'], at);
      assert.equal(go(rows)?.ok, false, `${at}: the signal starts nothing`);
      assert.match(String(go(rows)?.text), /could not be read/, at);
      assert.deepEqual(await park(rows), { step: `${TRAIN}:m1`, candidate: HEAD, target: BRANCH, tested: BASE, ref: 'car', why: "Authority's edits could not be read at the station's last tick" }, `${at}: the queue merges nothing`);
    }
    assert.equal(stale.out.get('go_grant:UCE_1')?.startsWith('digest '), true, `${transport}: the old grant row is still there, and passes nothing`);
  }
});

// protects: [2297-3d6c60] a REST-capable path that waits out the limit, or still needs GraphQL, once the approval history reads
test('[2297-3d6c60] with the approval history answered and GraphQL refused otherwise, the tick, the gate, the board write, the queue and the release finish over REST with no wait', async () => {
  const w = walk({ history: true });
  const { out: rows, said } = await over('graphql-then-rest', () => station()(w));
  assert.deepEqual([rows.get('go_edit'), rows.get('authority_edit'), rows.get('authority_grant:UCE_1')], ['UCE_1', 'UCE_1', 'at 2026-12-09T09:00:00Z by owner']);
  assert.equal(go(rows)?.ok, true, go(rows)?.text);
  assert.equal(await park(rows), null, 'Authority given: the merge goes on');
  assert.deepEqual((await over('graphql-then-rest', () => paths(w))).out, WALKED);
  assert.deepEqual(w.waited, [], 'no limit wait');
  assert.doesNotMatch(said, /waiting/);
  const refused = w.calls().filter((c) => c.graphql);
  assert.ok(refused.length > 6 && refused.every((c) => c.refused !== c.args.some((a) => a.includes('userContentEdits'))), 'the history alone answered over GraphQL');
  assert.ok(w.calls().every((c) => c.graphql || c.answered), 'every REST request answered');
  assert.deepEqual(await releaseList('graphql-then-rest', w), { stamped: [[CAR, PR]], graphql: 1, pages: 1 }, 'the list refused, then read over REST');
});

// protects: [2297-0ab204] rest spending GraphQL where REST answers, an unread history passing for a grant, or a lost write made twice, or a schema write made in silence
test('[2297-0ab204] under rest the supported paths make no GraphQL call, the history is unread and holds, and a lost write or a schema write GraphQL alone has never passes in silence', async () => {
  const w = walk();
  const { out: rows, said } = await over('rest', () => station()(w));
  assert.deepEqual([rows.get('go_edit'), rows.get('authority_edit'), go(rows)?.ok, (await park(rows))?.why], ['unread', 'unread', false, "Authority's edits could not be read at the station's last tick"]);
  assert.match(said, /== gh: no REST twin for api graphql/, 'the history said to have no REST form');
  assert.deepEqual((await over('rest', () => paths(w))).out, WALKED);
  assert.deepEqual(graphqlBesides(w), [], 'no GraphQL call but the history');
  assert.deepEqual(await releaseList('rest', w), { stamped: [[CAR, PR]], graphql: 0, pages: 1 });

  const schema = walk();
  const fields = [{ id: 'PVTSSF_train', name: 'Train', options: [{ id: 'opt1', name: 'Earlier · v0.9.97 ·' }] }];
  const option = await over('rest', () => assert.throws(() => ensureTrainOptionNamed({ projectId: PROJECT, fields, train: TRAIN, label: 'Walk', gh: schema.gh }), /secondary rate limit/));
  assert.match(option.said, /== gh: a single select's options, which GitHub's REST cannot change: GraphQL only on GitHub/);
  assert.deepEqual(schema.calls().filter((c) => c.method && c.method !== 'GET'), [], "the train's option is not written, so no item takes it");

  const lose = `PUT repos/${walkState().repo}/pulls/${PR}/merge`;
  const merge = walk({ lose });
  const lost = await over('rest', () => merge.host().merge(PR, HEAD));
  assert.equal(/** @type {any} */ (lost.out).cause?.indeterminate, true, 'the merge whose answer was lost is indeterminate');
  const read = walk({ lose });
  await over('rest', () => mergeOrRead({ host: read.host(), pr: PR, head: HEAD, version: null }));
  for (const m of [merge, read]) assert.equal(m.calls().filter((c) => c.method === 'PUT').length, 1, 'the merge is made once, never again');
  assert.deepEqual(read.calls().at(-1)?.path, `repos/${walkState().repo}/pulls/${PR}`, 'the queue read the PR back, merged, before it went on');

  const board = walk({ lose: `PATCH users/${walkState().repo.split('/')[0]}/projectsV2/${walkState().board.number}/items/501` });
  await over('rest', () => assert.throws(() => writeValues({ projectId: PROJECT, itemId: `PVTI_${CAR}`, writes: [{ fieldId: 'PVTF_car', type: 'number', value: 4 }] }, { gh: board.gh }), (e) => e.indeterminate === true));
  assert.equal(board.calls().filter((c) => c.method === 'PATCH').length, 1, 'the lost board write is made once');
});

// protects: [2584-a43e19] the release's carried-issue close reading the train's plan over GraphQL alone, so it waits out the limit
test('[2584-a43e19] the release goes on to its stamp of carried issues: the plan read over REST, with no GraphQL call under rest and no wait under either', async () => {
  for (const [transport, refused] of [['rest', 0], ['graphql-then-rest', 1]]) {
    const w = walk();
    const said = [];
    const gh = (args, input, opts) => JSON.parse(w.gh(args, input, opts));
    await over(transport, () => closeCarried({ train: TRAIN, pr: RELEASE_PR, cars: [CAR], skip: new Set([CAR]), post: false, gh, closeImpl: () => assert.fail('nothing to close'), log: (l) => said.push(l) }));
    assert.deepEqual([graphqlBesides(w).length, w.waited, said], [refused, [], []], transport);
    assert.ok(w.calls().some((c) => c.path === `repos/${walkState().repo}/issues/${TRAIN}` && c.answered), `${transport}: the plan read over REST`);
  }
});

// protects: the train-board tick reading the train's plan over GraphQL alone, so it waits out the limit (PR #2586, S1)
test('the train-board tick reads the train plan over REST: no GraphQL call under rest and no wait under either', async () => {
  for (const [transport, refused] of [['rest', 0], ['graphql-then-rest', 1]]) {
    const w = walk();
    const { out } = await over(transport, () => trainBoard(TRAIN, { json: (args, input, opts) => JSON.parse(w.gh(args, input, opts)) }));
    assert.equal(out.ok, true, `${transport}: ${out.error}`);
    assert.deepEqual([graphqlBesides(w).length, w.waited], [refused, []], transport);
  }
});

// protects: the tick's train-board post dropping gh's options, so its plan read is GraphQL alone under rest (#2587)
test("the tick's train-board post reads the train's plan over REST: under rest, no GraphQL call before the board's field list, GraphQL only (#2300)", async () => {
  const w = walk();
  const was = process.env.RT_BOARD_NUMBER;
  process.env.RT_BOARD_NUMBER = String(walkState().board.number);
  try {
    await over('rest', () => postUnposted([{ number: TRAIN, version: '0.9.98', shortName: 'Walk' }], { gh: w.gh }));
  } finally {
    if (was === undefined) delete process.env.RT_BOARD_NUMBER;
    else process.env.RT_BOARD_NUMBER = was;
  }
  const repo = `repos/${walkState().repo}`;
  assert.deepEqual(w.calls().slice(0, 2).map((c) => [c.path, c.answered]), [[`${repo}/issues/${TRAIN}`, true], [`${repo}/issues/${TRAIN}/sub_issues`, true]], 'the plan and its cars read over REST');
  assert.deepEqual(graphqlBesides(w).filter((c) => !(c.args[0] === 'project' && c.args[1] === 'field-list')), [], 'no GraphQL call but the field list');
});
