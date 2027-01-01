import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { planRoster } from '../../quality/project-fields.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { checkGo, digestOf, goVerdict } from '../../train/plan-digest.mjs';
import { goCheckOf, goWaitOf } from '../../train/status/go-wait.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

const TRAIN = 92196;
const DONE = 92197;
const OPEN = 92198;
const T0 = '2026-12-08T08:00:00Z';
const T1 = '2026-12-08T09:00:00Z';
const T2 = '2026-12-08T10:00:00Z';
const T3 = '2026-12-08T11:00:00Z';
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const carBody = (marked) => `**Developer effort:** high\n${marked ? '**Tripwire:** expected\n' : ''}`;
const bodies = (done = true, open = true) => new Map([[DONE, carBody(done)], [OPEN, carBody(open)]]);

const trainBody = ({ ticked = true, digest, depends = false, touches = 'train/live.mjs' } = {}) => [
  '**Kind:** standard', '**Version:** 0.9.96.', '**State:** ready.', '',
  "## Before the start: the owner's go", '',
  `- [${ticked ? 'x' : ' '}] **Models** as below.`, '- [x] **Lanes: 2**.',
  ...(digest ? [`- [x] Plan digest: \`${digest}\``] : []), '', '## The train', '',
  '| # | car | depends on | touches |', '|---|---|---|---|',
  `| 1 | #${DONE}: Finished car | — | \`train/done.mjs\` |`,
  `| 2 | #${OPEN}: Live car | ${depends ? `#${DONE}` : '—'} | \`${touches}\` |`,
].join('\n');

const revision = (id, at, body) => ({ id, at, by: 'owner', body });
const unticked = revision('E0', T0, trainBody({ ticked: false }));
const check = (rows) => goCheckOf(new Map([...rows].map(([key, value]) => [key, { value }])), TRAIN, ['owner']);
const verdict = (rows) => goVerdict(rows, { train: TRAIN, owners: ['owner'] });

function station(t, initial = new Map()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-digest-2196-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, STATE_FILE);
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  const rows = new Map(initial);
  const latest = async () => [...rows].map(([input, value]) => ({ train_issue: TRAIN, input, value }));
  const ingest = async (read, at = T3) => {
    const result = await ingestInputs({ read, file, latest, now: () => new Date(at), write: async (written) => {
      for (const row of written) rows.set(row.input, row.value);
    } });
    assert.equal(result.unsaved, null);
    return { rows: new Map(rows), written: result.written };
  };
  const tick = async (edits, { current = bodies(), historical = current, at = T3 } = {}) => {
    const body = edits[0].body;
    const subs = [DONE, OPEN].map((number) => ({ number, state: number === DONE ? 'CLOSED' : 'OPEN', body: current.get(number) }));
    const rest = restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, state: 'OPEN', body, subIssues: { nodes: subs } }] });
    const gh = onceEach((args) => {
      const q = args.find((arg) => arg.startsWith('query=')) ?? '';
      const repository = (value) => JSON.stringify({ data: { repository: value } });
      if (/\bi\d+: issue\(/.test(q)) return repository(Object.fromEntries([...historical].map(([number, text]) => [`i${number}`, { createdAt: T0, lastEditedAt: null, body: text, userContentEdits: { nodes: [] } }])));
      if (q.includes('userContentEdits')) return repository({ issue: {
        createdAt: T0, author: { login: 'owner' }, body,
        userContentEdits: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: edits.map((e) => ({ id: e.id, editedAt: e.at, editor: { login: e.by }, diff: e.body })) },
      } });
      if (carsAsked(q)) return carsSaid(subs);
      const answer = rest(args);
      assert.notEqual(answer, null, `unexpected GitHub read: ${args.join(' ')}`);
      return answer;
    });
    return ingest((kept) => readRoad({
      gh, kept, board: 'PVT_test', token: () => 'test-token', inheritedImpl: () => INHERITED,
      trainImpl: () => ({ body, roster: planRoster(body), cars: [DONE, OPEN], subIssues: subs.map((s) => ({ number: s.number, title: null, open: s.state === 'OPEN' })) }),
      closeOutsImpl: () => new Map(), commentsImpl: () => [], mainImpl: () => '', prsImpl: () => new Map(),
      go: { configFile, recorded: latest, nowMs: Date.parse(at), owners: ['owner'] },
    }), at);
  };
  return { tick, ingest };
}

async function queueAccepts(rows) {
  const log = [];
  let refreshed = false;
  await checkGo({ train: TRAIN, owners: ['owner'], off: false, read: async () => rows, refresh: () => { refreshed = true; }, log: (line) => log.push(line) });
  assert.equal(refreshed, true);
  assert.match(log.at(-1), /plan digest [0-9a-f]{16}, unchanged since/);
}

test('[2196-ca7fba] a historical go and the queue agree when a closed car has had its tripwire mark struck', async (t) => {
  const s = station(t);
  const { rows } = await s.tick([revision('E1', T1, trainBody()), unticked], { historical: bodies(true), current: bodies(false) });
  assert.equal(rows.get('subs_closed'), String(DONE));
  const approved = JSON.parse(rows.get('go_plan:E1'));
  assert.equal(approved[`effective:${OPEN}:tripwire`], 'expected', 'the live car still needs its approved tripwire mark');
  assert.equal(verdict(rows).ok, true, verdict(rows).text);
  assert.equal(/digest (\w+)/.exec(rows.get('go_grant:E1'))?.[1], check(rows).digest);
  await queueAccepts(rows);
});

test('[2196-3194e6] keeping or striking a finished car tripwire line leaves the displayed digest unchanged', async (t) => {
  const s = station(t);
  const edits = [unticked];
  const kept = await s.tick(edits, { current: bodies(true), at: T1 });
  const struck = await s.tick(edits, { current: bodies(false), at: T2 });
  assert.equal(check(kept.rows).digest, check(struck.rows).digest, 'the finished car mark is outside the plan now');
  const activeStruck = await s.tick(edits, { current: bodies(false, false) });
  assert.notEqual(check(struck.rows).digest, check(activeStruck.rows).digest, 'an unfinished car mark remains covered');
});

test('[2196-faff2c] an explicit go approves the projected journal after a dependency and effective setting are removed in its tick', async (t) => {
  const before = revision('E0', T0, trainBody({ ticked: false, depends: true }));
  const observe = station(t);
  const initial = await observe.tick([before], { at: T1 });
  assert.equal(initial.rows.get(`plan:${OPEN}:depends`), String(DONE));
  assert.equal(initial.rows.get(`effective:${OPEN}:tripwire`), 'expected');
  const removedBody = trainBody({ ticked: false });
  const projected = await observe.tick([revision('E_removed', T2, removedBody), before], { current: bodies(true, false) });
  const digest = check(projected.rows).digest;
  const s = station(t, initial.rows);
  const given = await s.tick([revision('E_named', T2, trainBody({ digest })), before], { current: bodies(true, false) });
  for (const input of [`plan:${OPEN}:depends`, `effective:${OPEN}:tripwire`]) {
    assert.ok(given.written.some((row) => row.input === input && row.value === 'none'), `${input} deleted in the approving tick`);
    assert.equal(given.rows.get(input), 'none');
  }
  assert.match(given.rows.get('go_grant:E_named'), new RegExp(`^digest ${digest} at ${T2} by owner$`));
  assert.equal(verdict(given.rows).ok, true, verdict(given.rows).text);
  await queueAccepts(given.rows);
});

test('[2196-faff2c] explicit digest ingestion preserves the plan family that this tick did not read', async (t) => {
  const initial = new Map([
    ['plan:cars', String(OPEN)], ['lanes', '2'], ['plan:developer_model', 'claude-opus-5-5'],
    [`plan:${OPEN}:depends`, 'none'], [`plan:${OPEN}:touches`, 'train/live.mjs'], ['go_edit', 'none'],
  ]);
  const digest = check(initial).digest;
  const s = station(t, initial);
  const { rows, written } = await s.ingest(() => [{
    train: TRAIN, go: [{ name: 'Models', ticked: true }, { name: 'Lanes: 2', ticked: true }],
    grant: { edit: { id: 'E_partial', at: T2, by: 'owner' }, explicit: digest },
  }]);
  assert.ok(!written.some((row) => row.input.startsWith('plan:')), 'no roster marker: the unread plan rows stay in the journal');
  assert.equal(rows.get('plan:developer_model'), initial.get('plan:developer_model'));
  assert.match(rows.get('go_grant:E_partial'), new RegExp(`^digest ${digest} at ${T2} by owner$`));
  assert.equal(verdict(rows).ok, true, verdict(rows).text);
  await queueAccepts(rows);
});

test('[2196-6caa64] legacy grants either verify or explicitly request a fresh go, and ingestion never rewrites them', async (t) => {
  const legacyPlan = new Map([
    ['plan:cars', String(DONE)], ['lanes', '2'], [`plan:${DONE}:depends`, 'none'],
    [`plan:${DONE}:touches`, 'train/done.mjs'], [`effective:${DONE}:tripwire`, 'expected'],
  ]);
  const grant = `digest ${digestOf(legacyPlan)} at ${T1} by owner`;
  const approved = JSON.stringify(Object.fromEntries(legacyPlan));
  const initial = new Map([...legacyPlan, ['subs_closed', String(DONE)], ['go_edit', 'E_legacy'], ['go_grant:E_legacy', grant], ['go_plan:E_legacy', approved]]);
  const unchanged = verdict(initial);
  if (!unchanged.ok) assert.match(unchanged.text, /(?:fresh|new) go/i);
  const s = station(t, initial);
  const { rows, written } = await s.ingest(() => [{
    train: TRAIN, go: [{ name: 'Lanes: 2', ticked: true }], planned: [DONE],
    roster: [{ car: DONE, title: null, depends: [] }], planTouches: { [DONE]: ['train/done.mjs'] },
    subs: [DONE], closed: [DONE], cars: [{ issue: DONE, lines: {}, effective: {} }],
    grant: { edit: { id: 'E_legacy' }, known: true },
  }]);
  assert.equal(rows.get('go_grant:E_legacy'), grant);
  assert.equal(rows.get('go_plan:E_legacy'), approved);
  assert.ok(!written.some((row) => /^(go_grant:|go_plan:)/.test(row.input)));
  const v = verdict(rows);
  if (!v.ok) assert.match(v.text, /(?:fresh|new) go/i, v.text);
  const moved = new Map(rows).set(`plan:${DONE}:touches`, 'train/unapproved.mjs');
  assert.equal(verdict(moved).ok, false, 'legacy compatibility cannot approve a real touches change');
});

test('[2196-faff2c] copy the displayed retick digest with finished-car marks present, ingest it, and release through the queue', async (t) => {
  const s = station(t);
  const firstGo = revision('E1', T1, trainBody());
  await s.tick([firstGo, unticked], { at: T2 });
  const movedBody = trainBody({ touches: 'train/changed.mjs' });
  const movedEdit = revision('E_moved', T2, movedBody);
  const moved = await s.tick([movedEdit, firstGo, unticked]);
  assert.equal(moved.rows.get(`effective:${DONE}:tripwire`), 'expected');
  const displayed = check(moved.rows);
  const wait = goWaitOf({ train: TRAIN, state: 'running', go_check: displayed, queue_stop: { pr: 9001, at: T2, url: null, why: 'the go: the plan moved' } });
  assert.ok(wait, displayed.text);
  const digest = /Plan digest: ([0-9a-f]{16})/.exec(wait.action)?.[1];
  assert.equal(digest, displayed.digest);
  const retick = revision('E_retick', T3, trainBody({ touches: 'train/changed.mjs', digest }));
  const accepted = await s.tick([retick, movedEdit, firstGo, unticked]);
  assert.match(accepted.rows.get('go_grant:E_retick'), new RegExp(`^digest ${digest} at ${T3} by owner$`));
  await queueAccepts(accepted.rows);
  assert.equal(check(accepted.rows).ok, true);
  const withoutFinishedMark = new Map(accepted.rows).set(`effective:${DONE}:tripwire`, 'none');
  assert.equal(check(withoutFinishedMark).digest, digest, 'the retick action and the queue use the finished-mark-free plan');
  await queueAccepts(withoutFinishedMark);
});
