// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { notOwner, ownersLine, ownersOf } from '../../lib/code-host/github/owners.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE, valuesOf } from '../../train/ingest.mjs';
import { checkGo, coveredOf, digestOf, goVerdict, OWNERS_UNSET, ownersNow } from '../../train/plan-digest.mjs';
import { stopComment } from '../../train/queue-stop.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { signal, tick } from '../../train/signal.mjs';
import { build } from '../../train/snapshot.mjs';
import { stopOf } from '../../train/status/go-wait.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

const TRAIN = 9979;
const CAR = 9980;
const T0 = '2026-12-03T08:00:00Z';
const T1 = '2026-12-03T09:00:00Z';
const T2 = '2026-12-03T09:10:00Z';
const AT = '2026-12-03T10:00:00.000Z';
const OWNERS = ['owner'];
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });

/** @param {{ ticked?: boolean, state?: string }} [o] */
const trainBody = ({ ticked = true, state = 'ready' } = {}) =>
  ['**Kind:** standard', '**Version:** 0.9.97.', `**State:** ${state}.`, '', "## Before the start: the owner's go", '', `- [${ticked ? 'x' : ' '}] **Models** as below.`, '- [x] **Lanes: 2**, two at once.', '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: The car | — | \`train/a.mjs\` |`].join('\n');

/** A revision of the train's body, its editor `null` where GitHub names none (a deleted account). @param {string} id @param {string} at @param {string | null} by @param {boolean} [ticked] */
const edit = (id, at, by, ticked = true) => ({ id, at, by, body: trainBody({ ticked }) });
const R0 = edit('UCE_0', T0, 'owner', false);

/** GitHub with the train, its one car and the body's edits, newest first. @param {ReturnType<typeof edit>[]} edits */
function github(edits) {
  const body = edits[0].body;
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ [`i${CAR}`]: { createdAt: T0, lastEditedAt: null, body: '**Developer effort:** xhigh', userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) {
      const nodes = edits.map((e) => ({ id: e.id, editedAt: e.at, editor: e.by == null ? null : { login: e.by }, diff: e.body }));
      return repository({ issue: { createdAt: T0, author: { login: 'owner' }, body, userContentEdits: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
    }
    if (carsAsked(q)) return carsSaid([{ number: CAR, state: 'OPEN', body: '**Developer effort:** xhigh' }]);
    // #2216: readAll over REST.
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  return { gh, issue: { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] } };
}

/** The station's ticks over one state folder, RT_OWNERS `owners`; each returns the journal's rows so far. @param {string[] | null} owners */
function station(owners) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-owner-1979-'));
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  return async (/** @type {ReturnType<typeof edit>[]} */ edits, /** @type {string} */ at) => {
    const g = github(edits);
    const read = (/** @type {any} */ kept) => readRoad({ gh: onceEach(g.gh), board: 'PVT_test', kept, go: { configFile, nowMs: Date.parse(at), recorded: latest, owners }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
    await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at) });
    return new Map(journal.map((r) => [r.input, r.value]));
  };
}

const PLAN = { 'plan:cars': String(CAR), [`plan:${CAR}:touches`]: 'train/a.mjs', lanes: '2' };
/** A grant as an older station recorded it, valid whoever ticked it. @param {string} by */
const legacy = (by) => {
  const plan = coveredOf(new Map(Object.entries(PLAN)));
  return new Map([...Object.entries(PLAN), ['go_edit', 'E'], ['go_grant:E', `digest ${digestOf(plan)} at ${T1} by ${by}`], ['go_plan:E', JSON.stringify(Object.fromEntries(plan))]]);
};
const readyTrain = { number: TRAIN, title: 'Autopilot train: Doors 0.9.97', body: trainBody(), state: 'ready', version: '0.9.97', kind: 'standard', cars: [], shortName: 'Doors' };
/** G as the signal reads it. @param {((n: number) => Map<string, string> | null) | undefined} grant @param {string[] | null} owners */
const g = (grant, owners) => signal({ trains: [readyTrain], grant, owners }).conditions.find((c) => c.id === 'G');
/** The queue's go check over `rows`. @param {Map<string, string>} rows @param {string[] | null} owners @param {string[]} log */
const queueGo = (rows, owners, log = []) => checkGo({ train: TRAIN, refresh: () => {}, read: async () => rows, log: (l) => log.push(l), off: false, owners });

/** The snapshot built from `go` rows for the train in `state`, RT_OWNERS as the station's settings say `owners`. @param {string} state @param {Map<string, string>} go @param {string | null} owners @param {any[]} [comments] */
function snapshotOf(state, go, owners, comments = []) {
  const trains = [{ train_issue: String(TRAIN), state, state_at: '1764751200', kind: 'standard', short_name: 'Doors', version: '0.9.97' }];
  const stop = valuesOf(/** @type {any} */ ([{ train: TRAIN, stop: stopOf(comments) }]));
  const inputs = [...stop, ...[...go].map(([input, value]) => ({ train: TRAIN, input, value })), { train: TRAIN, input: 'go', value: 'xx' }].map((v) => ({ train_issue: String(v.train), input: v.input, value: v.value, said_at: AT }));
  const rows = { cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], roles: [], events: [], inputs, trains };
  const before = process.env.RT_OWNERS;
  if (owners == null) delete process.env.RT_OWNERS;
  else process.env.RT_OWNERS = owners;
  try {
    return build({ trains }, /** @type {any} */ ({ by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status: { rows, error: null }, previous: null, question: null }));
  } finally {
    if (before == null) delete process.env.RT_OWNERS;
    else process.env.RT_OWNERS = before;
  }
}

/** One tick of the signal over GitHub with the ready train, the journal off as every test's is. @param {string[] | null} owners */
function signalTick(owners) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-owner-tick-'));
  try {
    return tick({ gh: github([edit('UCE_1', T1, 'mallory'), R0]).gh, gate: () => ({ go: true, text: 'GO' }), ledger: () => ({ ok: true, envs: { dev: { missing: [] }, prod: { missing: [] } } }), account: () => null, dir, now: new Date(AT), owners });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// protects: [1979-b6b11f] anyone with write access ticking the go boxes and so starting a train, or releasing it into main
test('[1979-b6b11f] a go ticked by a login RT_OWNERS does not list holds the train at the ingest, the signal and the queue, naming the login', async () => {
  const tick = station(OWNERS);
  const refused = await tick([edit('UCE_1', T1, 'Mallory'), R0], T2);
  assert.equal(refused.get('go_edit'), 'UCE_1');
  assert.equal(refused.get('go_grant:UCE_1'), `unestablished at ${T1} by Mallory: ticked by @mallory, not one of RT_OWNERS (owner)`);
  assert.equal(refused.has('go_plan:UCE_1'), false, 'no plan approved by it');
  const words = `train #${TRAIN}'s go was ticked by @mallory, not one of RT_OWNERS (owner): a fresh go from one of them, a box unticked and ticked again`;
  assert.deepEqual(goVerdict(refused, { train: TRAIN, owners: OWNERS }), { ok: false, text: words });

  for (const rows of [refused, legacy('mallory')]) {
    const red = signal({ trains: [readyTrain], grant: () => rows, owners: OWNERS });
    assert.equal(red.outcome, 'red');
    assert.deepEqual(red.conditions.find((c) => c.id === 'G'), { id: 'G', name: "the owner's go", ok: false, text: `the owner's go is ticked (2 boxes), but ${words}` });
    await assert.rejects(queueGo(rows, OWNERS), { message: words });
  }
  const head = 'a'.repeat(40);
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    if (args.includes('MERGE_HEAD')) throw new Error('no merge');
    if (cmd === 'gh') return JSON.stringify({ headRefOid: head, headRefName: 'train/0.9.97', title: 'Release 0.9.97' });
    return args[0] === 'rev-parse' && args[1] === 'HEAD' ? head : '';
  };
  const release = releaseCar({ pr: 1, target: 'main', train: TRAIN, dryRun: true, sh, go: () => queueGo(legacy('mallory'), OWNERS), log: () => {}, mainStartImpl: () => ({ copyUpdate: null, carVersion: null }) });
  await assert.rejects(release, { message: `the go: ${words}` });

  const fresh = await tick([edit('UCE_2', '2026-12-03T09:20:00Z', 'Owner'), edit('UCE_1b', '2026-12-03T09:15:00Z', 'owner', false), edit('UCE_1', T1, 'Mallory'), R0], '2026-12-03T09:30:00Z');
  assert.match(String(fresh.get('go_grant:UCE_2')), /^digest [0-9a-f]{16} at 2026-12-03T09:20:00Z by Owner$/, 'a listed owner, in any case');
  assert.match(String(g(() => fresh, OWNERS)?.text), /ticked \(2 boxes\), given by @Owner at 2026-12-03T09:20:00Z/);
  const log = [];
  await queueGo(fresh, OWNERS, log);
  assert.deepEqual(log.length, 1);
  assert.match(log[0], /^== the go: given by @Owner/);
});

// protects: [1979-b6b11f] an owner hold the status never shows, or one that stays after a fresh go until the queue runs again
test('[1979-b6b11f] the waiting status names who ticked a refused go and asks a listed owner for a fresh one, and clears on the fresh grant with no queue run', () => {
  const ready = snapshotOf('ready', legacy('mallory'), 'owner,second');
  assert.deepEqual(validateSnapshot(ready), []);
  const action = 'a fresh go from one of RT_OWNERS (owner, second): untick a box under Before the start and tick it again';
  assert.deepEqual(ready.status.waiting, [{ kind: 'release_go', train: TRAIN, car: null, what: 'waits for your go: @mallory ticked it, not one of RT_OWNERS', since: null, link: null, action }]);
  assert.equal(ready.status.trains[0].go_check?.ok, false);
  assert.deepEqual(snapshotOf('ready', legacy('second'), 'owner,second').status.waiting, [], 'a listed owner: no wait');
  assert.deepEqual(snapshotOf('ready', legacy('mallory'), null).status.waiting, [], 'RT_OWNERS unset: no owner hold');

  const why = `the go: ${goVerdict(legacy('mallory'), { train: TRAIN, owners: ['owner', 'second'] }).text}`;
  const stopped = { body: stopComment(1874, why, 'The car stays at Ready for Deployment; nothing was merged.'), url: `https://github.com/${REPO}/issues/${TRAIN}#issuecomment-1`, createdAt: '2026-12-03T09:40:00Z' };
  const running = snapshotOf('running', legacy('mallory'), 'owner,second', [stopped]);
  assert.deepEqual(validateSnapshot(running), []);
  assert.deepEqual(running.status.waiting, [{ kind: 'release_go', train: TRAIN, car: null, what: 'waits for your go: @mallory ticked it, not one of RT_OWNERS', since: stopped.createdAt, link: stopped.url, action }]);

  const plan = coveredOf(new Map(Object.entries(PLAN)));
  const fresh = new Map([...legacy('mallory'), ['go_edit', 'F'], ['go_grant:F', `digest ${digestOf(plan)} at ${T2} by second`], ['go_plan:F', JSON.stringify(Object.fromEntries(plan))]]);
  for (const state of ['ready', 'running']) {
    const cleared = snapshotOf(state, fresh, 'owner,second', [stopped]);
    assert.deepEqual([cleared.status.trains[0].go_check?.ok, cleared.status.waiting], [true, []], `${state}: the fresh grant clears it, the stop still standing`);
  }
});

// protects: [1979-4c9441] a go with no author read, or none recorded, or the journal off, passing where RT_OWNERS names who may give it
test('[1979-4c9441] a go whose author was not read is refused, never a pass, at the ingest, the signal, the queue and the status', async () => {
  const tick = station(OWNERS);
  const ghost = await tick([edit('UCE_1', T1, null), R0], T2);
  assert.equal(ghost.get('go_grant:UCE_1'), `unestablished at ${T1} by unknown: ticked by unknown (its author was not read), not one of RT_OWNERS (owner)`);
  const words = `train #${TRAIN}'s go was ticked by unknown (its author was not read), not one of RT_OWNERS (owner): a fresh go from one of them, a box unticked and ticked again`;
  for (const rows of [ghost, legacy('unknown')]) {
    assert.deepEqual(g(() => rows, OWNERS), { id: 'G', name: "the owner's go", ok: false, text: `the owner's go is ticked (2 boxes), but ${words}` });
    await assert.rejects(queueGo(rows, OWNERS), { message: words });
  }
  assert.equal(notOwner('unknown', ['unknown', 'owner']), 'unknown', 'unknown is no login, even listed');
  assert.deepEqual(snapshotOf('ready', legacy('unknown'), 'owner').status.waiting.map((w) => [w.what, w.action]), [['waits for your go: its author was not read (unknown)', 'a fresh go from one of RT_OWNERS (owner): untick a box under Before the start and tick it again']]);

  const off = `train #${TRAIN}'s go has no author to check: no grant is read here (the journal is off, RT_QUALITY_OFF=1), and RT_OWNERS names who may give it (owner)`;
  assert.deepEqual(g(undefined, OWNERS), { id: 'G', name: "the owner's go", ok: false, text: `the owner's go is ticked (2 boxes), but ${off}` });
  const held = signalTick(OWNERS);
  assert.deepEqual([held.outcome, held.conditions.filter((c) => !c.ok).map((c) => c.id), held.warnings.includes(OWNERS_UNSET)], ['red', ['G'], false], held.line);
  const never = () => assert.fail('neither read nor refreshed');
  await assert.rejects(checkGo({ train: TRAIN, refresh: never, read: never, log: never, off: true, owners: OWNERS }), { message: `train #${TRAIN}'s go has no author to check: the journal is off here (RT_QUALITY_OFF=1), and RT_OWNERS names who may give it (owner)` });
  await assert.rejects(checkGo({ train: TRAIN, refresh: never, read: async () => new Map(Object.entries(PLAN)), log: never, off: false, owners: OWNERS }), { message: `train #${TRAIN}'s go has no author to check: no go is recorded for it (a go given before #1592), and RT_OWNERS names who may give it (owner)` });
});

// protects: [1979-b7fe24] an update that leaves RT_OWNERS unset stopping every train, or letting any go pass unsaid
test('[1979-b7fe24] with RT_OWNERS unset a train starts as before and the tick says once that it is missing', async () => {
  const green = signalTick(null);
  assert.equal(green.outcome, 'green', green.line);
  assert.deepEqual(green.warnings.filter((w) => /RT_OWNERS/.test(w)), [OWNERS_UNSET]);
  assert.match(OWNERS_UNSET, /^RT_OWNERS is unset, so a go passes whoever ticked it, as before, for this release only \(#1979\)/);
  const tick = station(null);
  const rows = await tick([edit('UCE_1', T1, null), R0], T2);
  assert.match(String(rows.get('go_grant:UCE_1')), /^digest [0-9a-f]{16} at \S+ by unknown$/, 'recorded as before');
  for (const by of ['mallory', 'unknown']) assert.equal(g(() => legacy(by), null)?.ok, true, by);
  assert.equal(g(undefined, null)?.ok, true, 'the journal off: the boxes decide, as before');
  const log = [];
  await queueGo(legacy('unknown'), null, log);
  assert.deepEqual([log.length, log[0]], [2, `== the go: ${OWNERS_UNSET}`]);
  await checkGo({ train: TRAIN, refresh: () => assert.fail('no refresh'), read: async () => new Map(), log: (l) => log.push(l), off: false, owners: null });
  assert.match(String(log.at(-1)), /not checked: no go recorded/);
  assert.equal(ownersNow(() => null), null);
  assert.deepEqual([ownersNow(() => 'Owner, second'), ownersOf('a,b'), ownersLine('@Owner, second ,owner'), ownersLine('first.last@example.com')], [['owner', 'second'], ['a', 'b'], 'owner,second', 'first.last@example.com']);
});
