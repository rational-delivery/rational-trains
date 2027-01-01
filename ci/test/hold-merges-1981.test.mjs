// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { authorityOf } from '../../train/authority.mjs';
import { main as planMain } from '../../train/gate-plan.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { admit, carEndLeases, heartbeatLeases, leases, localStore } from '../../train/lease.mjs';
import { allBoxes, ownerWaitOf } from '../../train/ops/core/base.mjs';
import { lineView } from '../../train/ops/core/model.mjs';
import { checkGo } from '../../train/plan-digest.mjs';
import { authorityHold, heldComment, parkedCars } from '../../train/queue-authority.mjs';
import { releaseCar, startCheck } from '../../train/release-queue.mjs';
import { stepOf } from '../../train/render.mjs';
import { signal } from '../../train/signal.mjs';
import { build } from '../../train/snapshot.mjs';
import { STATE_LINE } from '../../train/status/state-line.mjs';
import { standIn } from '../../train/touches.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, trainCar, wn, WHATSNEW } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { oneSide } from './fixtures/product.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

const TRAIN = 7;
const CAR = 9;
const T0 = '2026-12-04T08:00:00Z';
const T1 = '2026-12-04T09:00:00Z';
const T2 = '2026-12-04T09:10:00Z';
const T3 = '2026-12-04T10:00:00Z';
const T4 = '2026-12-04T10:10:00Z';
const AT = '2026-12-04T11:00:00.000Z';
const ON = { RT_QUALITY_OFF: '' };
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  made.push(dir);
  return dir;
};

/** @param {{ go?: boolean, authority?: boolean, state?: string }} [o] */
const trainBody = ({ go = true, authority = false, state = 'ready' } = {}) =>
  ['**Kind:** standard', '**Version:** 0.9.98.', `**State:** ${state}.`, '', "## Before the start: the owner's go", '', `- [${authority ? 'x' : ' '}] **Authority** as below.`, `- [${go ? 'x' : ' '}] **Models** as below.`, `- [${go ? 'x' : ' '}] **Lanes: 1**, one at a time.`, '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: The car | — | \`train/a.mjs\` |`].join('\n');

/** @param {string} id @param {string} at @param {{ go?: boolean, authority?: boolean }} [o] */
const edit = (id, at, o = {}) => ({ id, at, by: 'owner', body: trainBody(o) });
const R0 = edit('UCE_0', T0, { go: false });
const GO = edit('UCE_1', T1);
const GRANT = edit('UCE_2', T3, { authority: true });

/** GitHub with the train, its one car and the body's edits, newest first. @param {ReturnType<typeof edit>[]} edits */
function github(edits) {
  const body = edits[0].body;
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ [`i${CAR}`]: { createdAt: T0, lastEditedAt: null, body: '**Developer effort:** xhigh', userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) {
      const nodes = edits.map((e) => ({ id: e.id, editedAt: e.at, editor: { login: e.by }, diff: e.body }));
      return repository({ issue: { createdAt: T0, author: { login: 'owner' }, body, userContentEdits: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
    }
    if (carsAsked(q)) return carsSaid([{ number: CAR, state: 'OPEN', body: '**Developer effort:** xhigh' }]);
    // #2216: readAll over REST.
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  return { gh, issue: { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] } };
}

/** The station's ticks over one state folder, RT_OWNERS unset; each returns the journal's rows so far. */
function station() {
  const dir = tmp('hold-merges-1981-');
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  return async (/** @type {ReturnType<typeof edit>[]} */ edits, /** @type {string} */ at) => {
    const g = github(edits);
    const read = (/** @type {any} */ kept) => readRoad({ gh: onceEach(g.gh), board: 'PVT_test', kept, go: { configFile, nowMs: Date.parse(at), recorded: latest, owners: null }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
    await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at) });
    return { rows: new Map(journal.map((r) => [r.input, r.value])), written: journal.map((r) => r.input) };
  };
}

/** The journal's manual steps, newest row per step, as the queue and the snapshot read them. */
function steps() {
  /** @type {Map<string, Record<string, any>>} */
  const latest = new Map();
  const write = async (/** @type {Record<string, any>[]} */ rows) => {
    for (const r of rows) latest.set(r.step_id, r);
    return { ok: true };
  };
  const read = async () => [...latest.values()].map((r) => stepOf(r, new Set([TRAIN]))).filter((s) => s != null);
  return { latest, write, read };
}

/**
 * The queue's Authority over the station's rows, given the count of the queue's ingestions so far; the go's check counted.
 * @param {ReturnType<typeof steps>} j @param {(refreshed: number) => Map<string, string>} rows
 */
function hold(j, rows) {
  const calls = { leases: /** @type {any[]} */ ([]), go: 0, refresh: 0 };
  const authority = authorityHold({
    train: TRAIN, env: ON, owners: null, inputs: async () => rows(calls.refresh), steps: j.read, write: j.write, now: () => AT,
    refresh: () => (calls.refresh++, null),
    leases: async (o) => (calls.leases.push(o), [`lane 1: released ${o.reason}`]),
    go: async ({ log }) => (calls.go++, checkGo({ train: TRAIN, refresh: () => {}, read: async () => rows(calls.refresh), log, off: false, owners: null })),
    onIssue: () => assert.fail('the journal is on: the rows decide'),
  });
  return { authority, calls };
}

/** @typedef {(cmd: string, args: string[], opts?: object) => string} Sh */

/** @param {string} work @param {number} pr @param {any} authority @param {string | undefined} target */
const queue = (work, pr, authority, target) => queueRun({ work, pr, authority, target });

/** The queue's run, `wrap` standing between it and the fixture's commands. @param {{ work: string, pr: number, authority: any, target: string | undefined, wrap?: (sh: Sh) => Sh }} o */
async function queueRun({ work, pr, authority, target, wrap = (sh) => sh }) {
  const { sh, calls } = shIn(work);
  /** @type {string[]} */
  const lines = [];
  const out = await inDir(work, () => releaseCar({ pr, releaseDate: () => '2026-10-08', target, train: TRAIN, sh: wrap(sh), authority, recordImpl: async () => ({ ok: true }), log: (l) => lines.push(l) }));
  return { out: /** @type {any} */ (out), calls, lines, merged: calls.find((c) => c[0] === 'gh' && c[2] === 'merge'), tested: calls.some((c) => String(c[0]).endsWith('ci/cloud-test.sh')) };
}

/** A car into train/0.5.x, its note of the root's layout. */
function car() {
  const c = trainCar();
  made.push(c.dir);
  if (oneSide()) {
    c.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
    c.g('add', '-A');
    c.g('commit', '-qm', "the car's kind");
  }
  return c;
}

/** The train's release into main, as train-release.mjs leaves it. */
function release() {
  const r = repo();
  made.push(r.dir);
  r.g('checkout', '-qb', 'train/0.9.98');
  r.w('src/car.js', 'export const car = 1;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'the release');
  return r;
}

const readyTrain = (/** @type {string} */ body) => ({ number: TRAIN, title: 'Autopilot train: Doors 0.9.98', body, state: 'ready', version: '0.9.98', kind: 'standard', cars: [], shortName: 'Doors' });

// protects: [1981-47d2bb] an unticked Authority holding the start, or a train started with it unticked merging on its own
test('[1981-47d2bb] with every go box ticked but Authority, the train starts, and the queue holds each car and the release before its merge with the reason named', async () => {
  const tick = station();
  const { rows, written } = await tick([GO, R0], T2);
  assert.equal(rows.get('go_edit'), 'UCE_1', 'the go, Authority aside');
  assert.match(String(rows.get('go_grant:UCE_1')), /^digest [0-9a-f]{16} at 2026-12-04T09:00:00Z by owner$/);
  assert.deepEqual([rows.get('authority_edit'), written.filter((i) => i.startsWith('authority_grant:'))], ['none', []]);
  assert.deepEqual(authorityOf(rows, { owners: null }), { ok: false, text: 'Authority is unticked' });
  const G = signal({ trains: [readyTrain(GO.body)], grant: () => rows, owners: null }).conditions.find((c) => c.id === 'G');
  assert.equal(G?.ok, true, G?.text);
  assert.match(String(G?.text), /^the owner's go is ticked \(2 of 3 boxes; Authority is unticked, so every merge waits for the owner, #1981\)/);
  const none = signal({ trains: [readyTrain(trainBody({ go: false }).replace(/^- \[ \] \*\*(Models|Lanes)[^\n]*\n/gm, ''))], grant: () => rows, owners: null }).conditions.find((c) => c.id === 'G');
  assert.match(String(none?.text), /has no box but Authority, which decides the merges alone \(#1981\)$/, 'Authority alone is no go');

  const j = steps();
  const c = car();
  const first = hold(j, () => rows);
  const parked = await queue(c.work, CAR, first.authority, 'train/0.5.x');
  const candidate = c.g('rev-parse', 'HEAD').trim();
  const target = c.g('rev-parse', 'origin/train/0.5.x').trim();
  assert.equal(parked.merged, undefined, 'nothing merged');
  assert.ok(parked.tested, 'every check ran before the hold');
  assert.deepEqual(parked.out.held, { step: '7:m1', candidate, target: 'train/0.5.x', tested: target, ref: 'car', why: 'Authority is unticked' });
  assert.ok(parked.calls.some((x) => x[0] === 'git' && x[1] === 'push' && x[3] === 'HEAD:refs/heads/car'), 'the tested candidate is the PR head');
  assert.equal(first.calls.refresh, 1, 'read from GitHub once more before it holds');
  assert.deepEqual(first.calls.leases, [{ train: TRAIN, car: CAR, reason: "as car #9 waits for the owner's merge" }]);
  assert.ok(parked.lines.includes(`== held for the owner's merge (exit 3): Authority is unticked; the candidate ${candidate.slice(0, 12)}, tested on train/0.5.x at ${target.slice(0, 8)}, is PR #9's head, journalled as step 7:m1; tick Authority under Before the start and run the queue again, or merge it by hand and run \`node train/manual-step.mjs --train 7 --done 7:m1\`. Nothing was merged`), parked.lines.join('\n'));
  const step = j.latest.get('7:m1');
  assert.deepEqual([step?.status, step?.title, step?.why, step?.kind, step?.source], ['open', "Merge PR #9 of #9: waits for the owner's merge", `candidate ${candidate} tested on train/0.5.x at ${target}`, 'decision', 'authority']);
  assert.equal(heldComment(parked.out.pr, parked.out.held),`**Held for the owner's merge (#1981):** PR #9, its candidate \`${candidate.slice(0, 12)}\` tested on train/0.5.x at \`${target.slice(0, 8)}\` and published on the PR: Authority is unticked. Its step 7:m1 waits for the owner: tick Authority under Before the start, and the queue merges it when run again; or merge it by hand and mark the step done.`);

  const again = await queue(c.work, CAR, hold(j, () => rows).authority, 'train/0.5.x');
  assert.deepEqual([again.out.held?.step, again.tested, again.merged, j.latest.size], ['7:m1', false, undefined, 1], 'held again from its candidate: no second step, no second test run');
  assert.equal(j.latest.get('7:m1'), step, 'the same candidate writes nothing');

  const r = release();
  const main = await queue(r.work, 10, hold(j, () => rows).authority, undefined);
  assert.deepEqual([main.out.held?.step, main.out.held?.why, main.merged], ['7:m2', 'Authority is unticked', undefined]);
  assert.equal(j.latest.get('7:m2')?.title, "Merge PR #10, the release of #7: waits for the owner's merge");
});

// protects: [1981-21591b] a held car merged on a stale go or an untested tree once Authority is ticked, or never merged at all
test('[1981-21591b] ticking Authority later lets the queue merge the held cars in order, after reading the go\'s digest again; a moved target is tested again first', async () => {
  const tick = station();
  let { rows } = await tick([GO, R0], T2);
  const j = steps();
  const c = car();
  const r = release();
  await queue(c.work, CAR, hold(j, () => rows).authority, 'train/0.5.x');
  await queue(r.work, 10, hold(j, () => rows).authority, undefined);
  const candidate = c.g('rev-parse', 'HEAD').trim();

  ({ rows } = await tick([GRANT, GO, R0], T4));
  assert.deepEqual([rows.get('go_edit'), rows.get('authority_edit'), rows.get('authority_grant:UCE_2')], ['UCE_1', 'UCE_2', `at ${T3} by owner`], 'the go as it was; Authority its own grant');
  assert.deepEqual(authorityOf(rows, { owners: null }), { ok: true, text: `given by @owner at ${T3} (RT_OWNERS is unset, so it passes whoever ticked it, #1979)` });
  assert.deepEqual(authorityOf(rows, { owners: ['someone'] }), { ok: false, text: 'Authority was ticked by @owner, not one of RT_OWNERS (someone): one of them ticks it again' });

  const carRun = hold(j, () => rows);
  const merged = await queue(c.work, CAR, carRun.authority, 'train/0.5.x');
  assert.deepEqual([merged.out.held, merged.tested, merged.merged?.slice(3)], [undefined, false, [String(CAR), '--merge', '--match-head-commit', candidate]], 'the held candidate, its tests not run again');
  assert.equal(carRun.calls.go, 1, "the go's digest read again");
  assert.ok(merged.lines.some((l) => l.startsWith('== tests: skipped, the parked candidate')), merged.lines.join('\n'));
  assert.deepEqual([j.latest.get('7:m1')?.status, j.latest.get('7:m1')?.why], ['done', `Authority given by @owner at ${T3} (RT_OWNERS is unset, so it passes whoever ticked it, #1979): the queue merged it`]);

  const mainRun = hold(j, () => rows);
  const released = await queue(r.work, 10, mainRun.authority, undefined);
  assert.ok(released.merged, 'the release after it, in order');
  assert.deepEqual([j.latest.get('7:m2')?.status, mainRun.calls.go], ['done', 0], "a release into main reads the go at its start");

  const moved = car();
  const k = steps();
  const held = await queue(moved.work, CAR, hold(k, () => new Map([['authority_edit', 'none']])).authority, 'train/0.5.x');
  const was = held.out.held.candidate;
  moved.g('checkout', '-q', 'train/0.5.x');
  moved.w('src/other.js', 'export const other = 1;\n');
  moved.g('add', '-A');
  moved.g('commit', '-qm', 'another car');
  moved.g('push', '-q', 'origin', 'train/0.5.x');
  moved.g('checkout', '-q', 'feat/9-car');
  const retested = await queue(moved.work, CAR, hold(k, () => rows).authority, 'train/0.5.x');
  assert.ok(retested.tested, 'the target moved: tested again');
  assert.notEqual(retested.merged?.at(-1), was, 'a new candidate, built on the moved target');
  assert.equal(k.latest.get('7:m1')?.status, 'done');
});

// protects: [1981-5af7fd] a train given Authority with its go held, journalled or read again at each merge
test('[1981-5af7fd] with Authority ticked in the go the train behaves as before: the queue merges each car, no step, no wait, no lane freed', async () => {
  const tick = station();
  const { rows } = await tick([edit('UCE_1', T1, { authority: true }), R0], T2);
  assert.deepEqual([rows.get('go_edit'), rows.get('authority_edit'), rows.get('authority_grant:UCE_1')], ['UCE_1', 'UCE_1', `at ${T1} by owner`]);
  const G = signal({ trains: [readyTrain(trainBody({ authority: true }))], grant: () => rows, owners: null }).conditions.find((c) => c.id === 'G');
  assert.match(String(G?.text), /^the owner's go is ticked \(3 boxes\)/);
  const j = steps();
  const run = hold(j, () => rows);
  const merged = await queue(car().work, CAR, run.authority, 'train/0.5.x');
  assert.ok(merged.merged && merged.tested);
  assert.deepEqual([merged.out.held, j.latest.size, run.calls], [undefined, 0, { leases: [], go: 0, refresh: 1 }], 'Authority read from GitHub once before the merge, nothing else');
  assert.deepEqual(snapshotOf('running', rows, []).status.waiting, []);
});

// protects: [1981-47d2bb] a merge let through by a grant the owner withdrew before the station's next tick, or a go wait counting Authority among the go's boxes
test('[1981-47d2bb] Authority unticked on the issue since its grant was recorded holds the merge, and the go wait counts the go\'s boxes alone', async () => {
  const tick = station();
  const { rows } = await tick([GRANT, GO, R0], T4);
  assert.equal(authorityOf(rows, { owners: null }).ok, true, 'the rows say given until the station reads the issue again');
  const { rows: now } = await tick([edit('UCE_3', AT, { authority: false }), GRANT, GO, R0], AT);
  const j = steps();
  const c = car();
  const withdrawn = hold(j, (refreshed) => (refreshed ? now : rows));
  const held = await queue(c.work, CAR, withdrawn.authority, 'train/0.5.x');
  assert.deepEqual([held.merged, held.out.held?.step, held.out.held?.why, j.latest.get('7:m1')?.status], [undefined, '7:m1', 'Authority is unticked', 'open']);
  assert.equal(withdrawn.calls.refresh, 1, 'read from GitHub again before the merge, though the rows said given');

  const models = { id: 'UCE_3', at: T1, by: 'owner', body: trainBody().replace('- [x] **Models**', '- [ ] **Models**') };
  const half = await tick([models, R0], T2);
  assert.deepEqual(snapshotOf('ready', half.rows, []).status.waiting.map((w) => [w.kind, w.what]), [['go', '1 of 2 go boxes unticked']]);
});

// protects: [1981-21591b] a resumed car whose merge failed merged later on a withdrawn go, its step done though nothing merged; or a train older than the go's grant refused at its release for Authority's row
test('[1981-21591b] a resumed merge that fails keeps its step open, so the next run reads the go again; an Authority grant alone is no recorded go', async () => {
  const tick = station();
  let { rows } = await tick([GO, R0], T2);
  const j = steps();
  const c = car();
  await queue(c.work, CAR, hold(j, () => rows).authority, 'train/0.5.x');
  ({ rows } = await tick([GRANT, GO, R0], T4));

  const failing = hold(j, () => rows);
  const refuse = (/** @type {Sh} */ sh) => (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => {
    if (cmd === 'gh' && args[1] === 'merge') throw new Error('GitHub refused the merge');
    return cmd === 'gh' && args.includes('state') ? 'OPEN\n' : sh(cmd, args, o);
  };
  await assert.rejects(queueRun({ work: c.work, pr: CAR, authority: failing.authority, target: 'train/0.5.x', wrap: refuse }), /GitHub refused the merge/);
  assert.deepEqual([failing.calls.go, j.latest.get('7:m1')?.status], [1, 'open'], 'nothing merged: the step stays open');
  const retry = hold(j, () => rows);
  const merged = await queue(c.work, CAR, retry.authority, 'train/0.5.x');
  assert.deepEqual([Boolean(merged.merged), retry.calls.go, j.latest.get('7:m1')?.status], [true, 1, 'done'], 'the go read again before the merge that lands');

  /** @type {string[]} */
  const said = [];
  const legacy = new Map([['authority_edit', 'UCE_1'], ['authority_grant:UCE_1', `at ${T1} by owner`]]);
  await checkGo({ train: TRAIN, refresh: () => assert.fail('no go to refresh'), read: async () => legacy, log: (l) => said.push(l), off: false, owners: null });
  assert.deepEqual(said, [`== the go: not checked: no go recorded for train #${TRAIN} (a go given before #1592), so its inputs were not ingested again`]);
});

/**
 * The status built from the station's `rows` and the journal's `steps`, as the Factory Center reads it; the train's
 * State line is left out, so `state` is the journal's.
 * @param {string} state @param {Map<string, string>} rows @param {Record<string, any>[]} stepRows
 */
function snapshotOf(state, rows, stepRows) {
  const trains = [{ train_issue: String(TRAIN), state, state_at: '1764751200', kind: 'standard', short_name: 'Doors', version: '0.9.98' }];
  const inputs = [...rows].filter(([input]) => input !== STATE_LINE).map(([input, value]) => ({ train_issue: String(TRAIN), input, value, said_at: AT }));
  const status = { rows: { cars: [], reviews: [], tests: [], costs: [], steps: stepRows, gates: [], handbacks: [], roles: [], events: [], inputs, trains }, error: null };
  return build({ trains }, /** @type {any} */ ({ by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status, previous: null, question: null }));
}

// protects: [1981-47d2bb] a held PR the owner never sees waiting, seen twice for two holds, or still waiting once Authority is given or the PR merged; a ready train shown held for Authority alone
test('[1981-47d2bb] the status the Factory Center reads: a held PR waits once as merge, however often it is held, and leaves on the grant or the merge with no queue run', async () => {
  const tick = station();
  const { rows } = await tick([GO, R0], T2);
  const ready = snapshotOf('ready', rows, []);
  assert.deepEqual([validateSnapshot(ready), ready.status.waiting], [[], []], 'an unticked Authority is no wait for the go');
  assert.equal(allBoxes(ready.status.trains[0].go, ready.status.trains[0].go_boxes), true, 'the go given, Authority aside');
  const card = lineView(/** @type {any} */ ({ fetched_at: AT, calls: { status: { ok: true, data: { status: ready.status } } } })).next.find((t) => t.n === TRAIN);
  assert.deepEqual([card?.go_all, card?.held, `${card?.go_ticked}/${card?.go_of}`, card?.go_open], [true, false, '2/2', []], "the Factory Center's card: never held for Authority alone");

  const j = steps();
  const c = car();
  await queue(c.work, CAR, hold(j, () => rows).authority, 'train/0.5.x');
  await queue(c.work, CAR, hold(j, () => rows).authority, 'train/0.5.x');
  const wait = { kind: 'merge', train: TRAIN, car: CAR, what: "PR #9 of #9 waits for the owner's merge", since: AT, step_id: '7:m1', step_kind: 'decision', title: "Merge PR #9 of #9: waits for the owner's merge", action: 'tick Authority under Before the start, and the queue merges it when run again; or merge it by hand and mark step 7:m1 done' };
  const running = snapshotOf('running', rows, [...j.latest.values()]);
  assert.deepEqual([validateSnapshot(running), running.status.waiting], [[], [wait]]);
  assert.deepEqual(ownerWaitOf(running.status.trains[0], running.status.waiting), { kind: 'merge', md: "waits: PR #9 of #9 waits for the owner's merge", link: null, action: wait.action });
  assert.deepEqual(await parkedCars(TRAIN, { steps: j.read }), new Map([[CAR, AT]]));

  const granted = new Map([...rows, ['authority_edit', 'UCE_2'], [`authority_grant:UCE_2`, `at ${T3} by owner`]]);
  assert.deepEqual(snapshotOf('running', granted, [...j.latest.values()]).status.waiting, [], 'the grant clears it');
  const merged = new Map([...rows, ['diff:9', `MERGED ${T1} ${T3} whole 1`], ['diff:9:lines', 'code 1 0']]);
  assert.deepEqual(snapshotOf('running', merged, [...j.latest.values()]).status.waiting, [], 'the merge clears it');
});

const at = (/** @type {number} */ min) => () => Date.parse(T0) + min * 60_000;
const ask = (/** @type {Record<string, any>[]} */ moves) => async (/** @type {any} */ sql) => (typeof sql === 'object' ? [['roster', '9 10 11 12'], ['plan:11:depends', '9'], ['lanes', '1']].map(([input, value]) => ({ train_issue: TRAIN, input, value })) : moves);
const MOVES = [{ detail: '#9', stage: 'status_ready', ts: T2 }];
/** The gate's plan for `car` in lane 2, lane 1 being the first car's. @param {import('../../train/lease.mjs').Store} store @param {number} car @param {number} min */
async function gate(store, car, min) {
  /** @type {string[]} */
  const out = [];
  const code = await planMain(['--train', String(TRAIN), '--car', String(car), '--lane', '2'], { ask: ask(MOVES), store, now: at(min), out: (l) => out.push(l) });
  return { code, last: out.at(-1) };
}
const owned = async (/** @type {import('../../train/lease.mjs').Store} */ store) => (await leases({ store })).filter((l) => l.lease).map((l) => [l.lane, l.lease?.car]);

// protects: [1981-47d2bb] a held car keeping its lane, so Lanes: 1 stops the train; or a heartbeat bringing it back; or a dependent or overlapping car started beside it
test('[1981-47d2bb] with Lanes: 1 an independent second car starts once the first is held, after another heartbeat too, while a dependent or an overlapping car still waits', async () => {
  const store = localStore({ file: path.join(tmp('hold-merges-lanes-'), 'leases.db') });
  const beat = (/** @type {number} */ min, /** @type {Map<number, string | null>} */ parked) => heartbeatLeases({ train: TRAIN, statuses: { 9: 'Ready for Deployment', 10: 'In Progress' }, store, write: async () => ({ ok: true }), now: at(min), cap: async () => 1, parked: async () => parked });
  assert.equal((await admit({ store, lane: '1', train: TRAIN, car: 9, cap: 1, now: at(0), ttlMs: 3_600_000, holder: 'test' })).outcome, 'taken');
  assert.deepEqual(await gate(store, 10, 1), { code: 2, last: `WAIT: lanes: train #${TRAIN}'s cap of 1 lane is full (lane 1: car #9); run the gate again once one is free` });

  assert.deepEqual(await beat(2, new Map([[9, T0]])), ["lane 1: released (car #9 waits for the owner's merge)"], 'a lease the queue left behind');
  assert.deepEqual(await carEndLeases({ train: TRAIN, car: 9, store, write: async () => ({ ok: true }), reason: "as car #9 waits for the owner's merge" }), [], 'nothing left to release');
  assert.deepEqual(await gate(store, 10, 3), { code: 0, last: 'cap: 1' });
  assert.equal((await admit({ store, lane: '2', train: TRAIN, car: 10, cap: 1, now: at(3), ttlMs: 3_600_000, holder: 'test' })).outcome, 'taken');
  await beat(4, new Map([[9, T0]]));
  assert.deepEqual(await owned(store), [['2', 10]], 'the next beat renews the second car and never brings the first back');
  assert.match(String((await gate(store, 11, 5)).last), /^WAIT: depends on: car #11 waits for #9 \(Ready for Deployment\)/);

  const body = ['| # | car | depends on | touches |', '|---|---|---|---|', '| 1 | #9: held | — | `train/lease.mjs` |', '| 2 | #12: beside it | — | `train/lease.mjs` |', '| 3 | #10: elsewhere | — | `train/heartbeat.mjs` |'].join('\n');
  const t = standIn({ body: `**Version:** 0.9.98\n\n${body}`, cars: [9, 12, 10], statuses: { 9: 'Ready for Deployment', 12: 'Todo', 10: 'Todo' }, prs: [{ number: 9, title: 'feat: held (#9)', headRefName: 'feat/9-held' }], prFiles: { 9: ['train/lease.mjs'] }, branches: ['main', 'train/0.9.98'] });
  assert.deepEqual(startCheck({ train: TRAIN, car: 12, ...t }).held.map((m) => [m.car, m.status]), [[9, 'Ready for Deployment']], 'its files still hold an overlapping car');
  assert.deepEqual(startCheck({ train: TRAIN, car: 10, ...t }).held, []);

  const fix = localStore({ file: path.join(tmp('hold-merges-fix-'), 'leases.db') });
  assert.equal((await admit({ store: fix, lane: '2', train: TRAIN, car: 9, cap: 1, now: at(6), ttlMs: 3_600_000, holder: 'test' })).outcome, 'taken');
  await heartbeatLeases({ train: TRAIN, statuses: { 9: 'In Progress' }, store: fix, write: async () => ({ ok: true }), now: at(7), cap: async () => 1, parked: async () => new Map([[9, T0]]) });
  assert.deepEqual(await owned(fix), [['2', 9]], 'a lane taken for it after it was held is renewed');

  const race = localStore({ file: path.join(tmp('hold-merges-race-'), 'leases.db') });
  assert.equal((await admit({ store: race, lane: '1', train: TRAIN, car: 9, cap: 1, now: at(0), ttlMs: 3_600_000, holder: 'test' })).outcome, 'taken');
  const parkedMeanwhile = async () => {
    await carEndLeases({ train: TRAIN, car: 9, store: race, write: async () => ({ ok: true }), reason: "as car #9 waits for the owner's merge" });
    await admit({ store: race, lane: '1', train: TRAIN, car: 9, cap: 1, now: at(2), ttlMs: 3_600_000, holder: 'test' });
    return new Map([[9, new Date(at(1)()).toISOString()]]);
  };
  await heartbeatLeases({ train: TRAIN, statuses: { 9: 'In Progress' }, store: race, write: async () => ({ ok: true }), now: at(3), cap: async () => 1, parked: parkedMeanwhile });
  assert.deepEqual(await owned(race), [['1', 9]], 'the beat judged the lease it read: the fix took the lane again meanwhile, and keeps it');
});
