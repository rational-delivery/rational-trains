// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { messagesOf } from '../../train/notify-decisions.mjs';
import { activationStop } from '../../train/ops/core/components.mjs';
import { triageItems } from '../../train/ops/core/triage.mjs';
import { signal } from '../../train/signal.mjs';
import { commentBody } from '../../train/signal-post.mjs';
import { build } from '../../train/snapshot.mjs';
import { healthOf, journalUnread, snapshotReads, upgradeReader, upgradeWindowOf } from '../../train/status/health-view.mjs';

const AT = '2026-12-12T10:00:00.000Z';
const NOW = new Date('2026-12-12T10:05:00.000Z');
const RUNNING = 40;
const READY = 41;
const versions = ({ behind = 3, train = /** @type {any} */ (null), sha = 'aaaaaaaa' } = {}) => ({ rt: '0.8.5', main: { version: '0.8.5', sha: 'bbbbbbbb' }, dispatcher: { installed: true, version: '0.8.4', behind, sha, movedAt: '2026-12-12T08:00:00.000Z', endedAt: null, minutes: [6, 26, 46] }, train });
const runningOn = { number: RUNNING, version: '0.9.1', mark: '🚆' };
const failed = activationStop({ version: '0.8.4', sha: 'a'.repeat(40), at: AT, caller: 'tick', failed: { version: '0.8.5', sha: 'b'.repeat(40), step: 'check', why: '❌ the deployment check: run it', at: AT } });

/** The builder's snapshot: these trains, the go of the ready one half ticked, these versions and this activation record. */
function snapshotOf({ trains = /** @type {[number, string, string?][]} */ ([]), v = versions(), activation = /** @type {any} */ (null), more = /** @type {any[]} */ ([]), paused = /** @type {any} */ (null) } = {}) {
  const rows = { trains: trains.map(([n, state, kind = 'standard']) => ({ train_issue: String(n), state, state_at: AT, kind, short_name: 'Doors', version: `0.9.${n - 39}`, arrived_at: null })) };
  const inputs = [...trains.filter(([, s]) => s !== 'running').map(([n]) => ({ train_issue: String(n), input: 'go', value: 'x-', said_at: AT })), ...more];
  const status = { rows: { ...rows, cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], roles: [], events: [], inputs }, error: null };
  const state = { by: /** @type {const} */ ('reader'), at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: v, closeoutReviewers: null, inputs: null, inputsAt: AT, inputsReadAt: AT, status, inbox: { rows: [], at: AT, error: null }, productLabel: null, systemName: 'Shop', telemetry: null, activation, paused, previous: null, question: null };
  return build(rows, /** @type {any} */ (state));
}

const QUIET = { now: NOW, clock: null, health: { from: '/s/health.json', value: null }, beats: { from: '/s', value: [] }, log: { from: '/l/dispatcher.log', value: '' }, paused: { from: '/s/p.json', value: null }, journal: { from: 'the SQLite journal' }, pull: { from: '/s', value: { record: null } }, schedule: { from: 'the crontab', value: { scripts: [], primary: '/p' } }, ...journalUnread('not read in this test') };
const healthFrom = (/** @type {any} */ snap) => healthOf({ ...QUIET, ...snapshotReads(snap, '/s/snapshot.json', null) });
const windowFinding = (/** @type {any} */ snap) => healthFrom(snap).findings.filter((/** @type {any} */ f) => f.signal === 'upgrade_window');

// protects: [2213-f7b2c1] a running train's upgrade warning that leaves out the release it runs on, the target or the gap it waits for
test("[2213-f7b2c1] behind a running train, health's info finding names the release it runs on, the waiting target and the gap", () => {
  const snap = snapshotOf({ trains: [[RUNNING, 'running']], v: versions({ train: runningOn }) });
  assert.deepEqual(validateSnapshot(snap), []);
  assert.deepEqual(snap.status.deployment.upgrade, { kind: 'held', from: '0.8.4', to: '0.8.5', running: RUNNING, ready: null, text: snap.status.deployment.upgrade.text });
  const [finding, ...more] = windowFinding(snap);
  assert.equal(more.length, 0);
  assert.equal(finding.severity, 'info');
  assert.match(finding.what, /^the upgrade to 0\.8\.5: train #40 runs on 0\.8\.4 and keeps it until it ends; 0\.8\.5 waits for the gap after it: the first tick after #40 ends tries 0\.8\.5 before it dispatches the next train, so plan the upgrade for that gap/);
  assert.equal(healthFrom(snap).checked.find((/** @type {any} */ c) => c.signal === 'upgrade_window').ok, true, 'an info is no failure');
  const same = upgradeWindowOf({ ...versions({ train: runningOn }), main: { version: '0.8.4', sha: 'bbbbbbbb' } });
  assert.match(same?.text ?? '', /^train #40 runs on 0\.8\.4 @aaaaaaaa .* 0\.8\.4 @bbbbbbbb waits/, 'one version on both sides is told apart by its commit');
});

// protects: [2213-e0cd8c] pending-go advice that promises a release before its train starts, or misses a running predecessor or a failed activation
test('[2213-e0cd8c] the pending go: a ready train alone, behind a running train and after a failed activation, never a promised release', () => {
  const alone = upgradeWindowOf(versions(), { ready: READY });
  assert.equal(alone?.kind, 'next_tick');
  assert.equal(alone?.text, 'no train runs: the next tick tries to activate 0.8.5 before it dispatches #41, which rides 0.8.5 only if that activation succeeds, else 0.8.4');
  const behind = upgradeWindowOf(versions({ train: runningOn }), { ready: READY });
  assert.equal(behind?.kind, 'held');
  assert.match(behind?.text ?? '', /before it dispatches #41, so plan the upgrade for that gap; #41's release is fixed only when it starts$/);
  const broken = upgradeWindowOf(versions(), { ready: READY, activation: failed });
  assert.equal(broken?.text, "the activation of 0.8.5 failed at its step check: each tick tries again before it dispatches #41, and while it fails the dispatcher stays on 0.8.4; #41's release is fixed only when it starts");
  assert.equal(upgradeWindowOf(versions({ sha: 'bbbbbbbb' }), { ready: READY, activation: failed })?.kind, 'next_tick', 'a failure of the commit the dispatcher runs is stale');
  for (const w of [alone, behind, broken]) assert.doesNotMatch(w?.text ?? '', /\bwill\b/, 'no release promised');

  // The snapshot's go wait carries it, schema-valid; the go card and the go's push say it whole.
  const snap = snapshotOf({ trains: [[RUNNING, 'running'], [READY, 'ready']], v: versions({ train: runningOn }) });
  assert.deepEqual(validateSnapshot(snap), []);
  const go = snap.status.waiting.find((/** @type {any} */ w) => w.kind === 'go');
  assert.equal(go.upgrade, behind?.text);
  assert.equal(snap.status.deployment.upgrade.ready, READY);
  const raw = { calls: { status: { ok: true, data: { status: snap.status } } } };
  const cards = triageItems(raw).filter((/** @type {any} */ i) => i.train === READY && (i.wait === 'go' || i.id.startsWith('go:')));
  assert.ok(cards.length >= 1);
  for (const c of cards) assert.equal(c.resolve.how, `tick the go boxes on the train issue; before you do, the upgrade: ${behind?.text}`);
  const [push] = messagesOf([go], [], [go]);
  assert.equal(push.text.split('\n')[2], `  the upgrade: ${behind?.text}`, 'its own line, never cut to the short line');
  assert.ok(behind && behind.text.length > 80);

  // The signal says it on the ready train's comment, from the reader the tick passes.
  const asked = /** @type {any[]} */ ([]);
  const said = signal({ trains: [{ number: READY, title: 'Autopilot train: Doors 0.9.2', body: '', state: 'ready', version: '0.9.2', kind: 'standard', cars: [], shortName: 'Doors' }], upgrade: (/** @type {any} */ o) => (asked.push(o), alone?.text ?? null) });
  assert.deepEqual([said.outcome, said.upgrade, asked], ['red', alone?.text, [{ running: null, ready: READY, starting: false }]]);
  assert.match(commentBody(said), /\*\*The upgrade \(#2213\):\*\* no train runs: the next tick tries to activate 0\.8\.5/);
  assert.equal(signal({ trains: [{ number: READY, title: 'Autopilot train: Doors 0.9.2', body: '', state: 'ready', version: '0.9.2', kind: 'standard', cars: [], shortName: 'Doors' }] }).upgrade, undefined, 'no reader, no words');

  assert.match(upgradeReader({ read: () => { throw new Error('git is gone'); } })({ running: null, ready: READY }) ?? '', /^the upgrade window could not be read \(/, "the tick's reader says a failed read, never a silent nothing");
});

// protects: [2213-e0cd8c] the review's cases: a train behind the next dispatch, an Ambulance, a starting train, a pause and a State line newer than the journal
test('[2213-e0cd8c] the pending go names the right next dispatch, a starting train, a pause and the state the snapshot shows', () => {
  // Review round 1 (S1, S2, C1): a train behind the next dispatch, a train this tick starts, and a State line newer than the journal.
  const line = snapshotOf({ trains: [[RUNNING, 'running'], [READY, 'ready'], [42, 'draft']], v: versions({ train: runningOn }) });
  const second = line.status.waiting.find((/** @type {any} */ w) => w.kind === 'go' && w.train === 42);
  assert.match(second.upgrade, /before it dispatches #41, so plan the upgrade for that gap; #41's release is fixed only when it starts; #42 starts only after #41, its release fixed only when it starts$/);
  assert.equal(upgradeWindowOf(versions(), { ready: READY, starting: true })?.text, "#41 starts on the release the dispatcher runs when it starts: 0.8.4 now, where this tick's activation left it; 0.8.5 then waits for the gap after #41 ends");
  const green = /** @type {any[]} */ ([]);
  const ambulance = { number: READY, title: 'Autopilot train: Doors 0.9.2', body: "## Before the start: the owner's go\n\n- [x] **Go**\n", state: 'ready', version: '0.9.2', kind: 'ambulance', cars: [{ number: 50, open: true }], shortName: 'Doors' };
  const started = signal({ trains: [ambulance], grant: () => null, upgrade: (/** @type {any} */ o) => (green.push(o), 'words') });
  assert.deepEqual([started.outcome, started.upgrade, green], ['ambulance', 'words', [{ running: null, ready: READY, starting: true }]], 'a train this tick starts is told so');
  const passing = snapshotOf({ trains: [[READY, 'ready'], [50, 'ready', 'ambulance']], v: versions() });
  const urgent = passing.status.waiting.find((/** @type {any} */ w) => w.kind === 'go' && w.train === 50);
  assert.equal(urgent.upgrade, 'no train runs: the next tick tries to activate 0.8.5 before it dispatches #50, which rides 0.8.5 only if that activation succeeds, else 0.8.4', 'an Ambulance may pass a red first train: never told it waits behind it (round 2, S1)');
  assert.equal(passing.status.deployment.upgrade.ready, null, 'the next dispatch is not known while an Ambulance may pass');
  const held = snapshotOf({ trains: [[READY, 'ready']], v: versions(), paused: 'owner' });
  assert.match(held.status.waiting.find((/** @type {any} */ w) => w.kind === 'go').upgrade, /^the dispatcher is paused by its owner: no tick tries 0\.8\.5 or starts a train until dispatch\.sh --resume; after that, no train runs: the next tick tries/, "an owner's pause is said first (round 2, S2)");
  assert.match(held.status.deployment.upgrade.text, /^the dispatcher is paused by its owner/);
  const live = healthOf({ ...QUIET, ...snapshotReads(snapshotOf({ trains: [[READY, 'ready']], v: versions() }), '/s/snapshot.json', null), paused: { from: '/s/p.json', value: { json: { owner: 'health' }, at: AT } } });
  assert.match(live.findings.find((/** @type {any} */ f) => f.signal === 'upgrade_window')?.what ?? '', /^the upgrade to 0\.8\.5: the health check holds the dispatcher: its ticks still try 0\.8\.5, but no train starts until a check passes/, 'health reads the pause now');
  const moved = snapshotOf({ trains: [[RUNNING, 'ready']], v: versions(), more: [{ train_issue: String(RUNNING), input: 'state_line', value: 'running', said_at: '2026-12-12T10:01:00.000Z' }] });
  assert.equal(moved.status.trains[0].state, 'running');
  assert.deepEqual([moved.status.deployment.upgrade.kind, moved.status.deployment.upgrade.running], ['held', RUNNING], 'the state the snapshot shows, never the journal alone');
});

// protects: [2213-4660d4] an upgrade-window finding with no train to plan around, or a failed activation hidden once it is told
test('[2213-4660d4] no train running or ready: no upgrade-window finding, and a failed activation stays in the version finding', () => {
  const idle = snapshotOf({ activation: failed });
  assert.deepEqual(windowFinding(idle), []);
  assert.match(healthFrom(idle).findings.find((/** @type {any} */ f) => f.signal === 'version')?.what ?? '', /its activation of 0\.8\.5 failed at its step check/);
  assert.equal(idle.status.deployment.upgrade?.kind, 'failed', 'the deployment still says it');
  assert.deepEqual(windowFinding(snapshotOf({ trains: [[RUNNING, 'running']], v: versions({ behind: 0, train: runningOn }) })), [], 'nothing waits on main');
  assert.equal(snapshotOf({ v: versions({ behind: 0 }) }).status.deployment.upgrade, undefined);
  assert.equal(healthOf({ ...QUIET, versions: { from: 'snapshot', why: 'no snapshot here yet' } }).checked.find((/** @type {any} */ c) => c.signal === 'upgrade_window').ok, null, 'unread is never a pass');
  const told = snapshotOf({ trains: [[RUNNING, 'running']], v: versions({ train: runningOn }) });
  const lost = { ...told, status: { ...told.status, deployment: { ...told.status.deployment, versions: null, upgrade: undefined } } };
  assert.equal(healthFrom(lost).checked.find((/** @type {any} */ c) => c.signal === 'upgrade_window').ok, null, 'versions not written is no clearance (C2)');
});
