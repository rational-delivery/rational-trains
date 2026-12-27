import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readActivation } from '../../train/activate.mjs';
import { activationStop, stripOf } from '../../train/ops/core/components.mjs';
import { build } from '../../train/snapshot.mjs';
import { healthOf, journalUnread, snapshotReads } from '../../train/status/health-view.mjs';
import { ledgerFile, readLedger } from '../../lib/update-migrations.mjs';
import { deployed, go, layout, NOW, V1 } from './fixtures/activation-world.mjs';

const WHY = 'fixture machine installation did not finish';
const REFUSED = { status: 128, stdout: '', stderr: 'fixture rollback checkout refused\n' };
const json = (value, status = 0) => ({ status, stdout: `${JSON.stringify(value)}\n`, stderr: '' });
let product;
const machine = () => deployed(product ??= layout('unfinished-2800', 'rational-trains'));

function interrupted(m) {
  const first = go(m, { intercept: (cmd, args) => {
    if (cmd === 'git' && args.includes('checkout') && args.includes(m.c0)) return REFUSED;
    if (args.includes('--machine')) return json({ ok: false, why: WHY }, 1);
    return null;
  } });
  assert.deepEqual([first.code, first.state, first.step, m.head()], [1, 'failed', 'install', m.c1], first.text);
  assert.match(first.text, /worktree is NOT back/);
  const stop = activationStop(readActivation(m.home, m.name));
  assert.deepEqual([stop?.sha, stop?.step, stop?.why], [m.c1, 'install', WHY], first.text);
  return first;
}

function notCurrent(m, r, ran) {
  assert.notEqual(r.state, 'current', r.text);
  if (r.code === 0) {
    assert.equal(r.state, 'activated', r.text);
    assert.ok(ran.includes('machine'), 'a completed retry ran the unfinished machine step');
    assert.equal(activationStop(readActivation(m.home, m.name)), null);
  } else {
    assert.equal(r.code, 1, r.text);
    const stop = activationStop(readActivation(m.home, m.name));
    if (stop) {
      assert.equal(stop.sha, m.c1, 'a refusal keeps the unfinished target');
      assert.ok(stop.commands.length > 0, 'a refusal retains the recovery commands');
    } else {
      assert.equal(m.head(), m.c0, 'clearing without completion requires recovery to the old commit');
      assert.equal(readLedger(ledgerFile(m.home, m.name)).migrated, '0.9.0');
    }
  }
}

// protects: [2800-d29460] HEAD at the target being mistaken for completion after install and rollback both failed (integration)
for (const caller of ['tick', 'check', 'install']) {
  test(`[2800-d29460] ${caller} at the failed target retries the unfinished steps or fails with recovery commands`, () => {
    const m = machine();
    interrupted(m);
    const ran = [];
    const next = go(m, { caller, inTick: caller === 'tick', intercept: (_cmd, args) => {
      if (!args.includes('--machine')) return null;
      ran.push('machine');
      return json({ ok: true, did: [], left: [] });
    } });
    notCurrent(m, next, ran);
  });
}

test('[2800-73856b] failed install then failed rollback then failed fetch preserves the target, step and original failure', () => {
  const m = machine();
  interrupted(m);
  const before = activationStop(readActivation(m.home, m.name));
  const fetched = go(m, { intercept: (cmd, args) => cmd === 'git' && args.includes('fetch') ? { status: 128, stdout: '', stderr: 'fixture fetch offline\n' } : null });
  assert.deepEqual([fetched.code, fetched.state, m.head()], [1, 'failed', m.c1], fetched.text);
  assert.match(fetched.text, /fixture fetch offline/);
  const after = activationStop(readActivation(m.home, m.name));
  const ran = [];
  const retry = go(m, { intercept: (_cmd, args) => {
    if (!args.includes('--machine')) return null;
    ran.push('machine');
    return json({ ok: true, did: [], left: [] });
  } });
  assert.deepEqual([after?.sha, after?.step, after?.why], [before.sha, before.step, before.why], 'a fetch with no target cannot erase an unfinished installation');
  assert.deepEqual(after.commands, before.commands, 'the way back survives the failed fetch');
  notCurrent(m, retry, ran);
});

function versions(m, behind) {
  return { rt: V1, main: { version: V1, sha: m.c1.slice(0, 8) }, dispatcher: {
    installed: true, version: V1, sha: m.c1.slice(0, 8), behind, movedAt: NOW().toISOString(), endedAt: null, minutes: [6, 26, 46],
  }, train: null };
}

function snapshot(m, behind, record = readActivation(m.home, m.name)) {
  const rows = { trains: [], cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], inputs: [] };
  return build(rows, { by: 'reader', at: NOW().toISOString(), repo: 'example-owner/example-product', deployment: 'fixture', rowsAt: NOW().toISOString(),
    journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: versions(m, behind), closeoutReviewers: null, inputs: null, inputsAt: null,
    status: { rows, error: null }, inbox: { rows: [], at: NOW().toISOString(), error: null }, productLabel: null, systemName: 'Example Trains',
    telemetry: null, activation: activationStop(record), previous: null });
}

const QUIET = { now: NOW(), clock: null, health: { from: '/s/health.json', value: null }, beats: { from: '/s', value: [] }, log: { from: '/l/dispatcher.log', value: '' },
  paused: { from: '/s/p.json', value: null }, journal: { from: 'the SQLite journal' }, pull: { from: '/s', value: { record: null } },
  schedule: { from: 'the crontab', value: { scripts: [], primary: '/p' } }, ...journalUnread('not read in this test') };

test('[2800-7e1e5b] the persisted stop carries recovery commands even when the machine failure names none', () => {
  const m = machine();
  interrupted(m);
  const stop = activationStop(readActivation(m.home, m.name));
  assert.equal(stop.why, WHY);
  assert.ok(stop.commands.some((c) => c.includes(m.wt) && c.includes('checkout') && c.includes(m.c0)), JSON.stringify(stop));
});

for (const behind of [4, 0]) {
  // protects: [2800-7e1e5b] a matching dispatcher SHA or zero lag hiding a machine step that never completed (integration)
  test(`[2800-7e1e5b] snapshot and Factory Center retain the unresolved failure at its target SHA with lag ${behind}`, () => {
    const m = machine();
    interrupted(m);
    const snap = snapshot(m, behind);
    const stop = snap.status.deployment.activation;
    assert.ok(stop, 'matching HEAD and lag do not verify installation');
    assert.deepEqual([stop.sha, stop.step, stop.why], [m.c1, 'install', WHY]);
    assert.ok(stop.commands.length > 0);
    const strip = stripOf({ gap: null, since: null, now: NOW().getTime(), hub: true, list: [], reference: V1, seen: () => true, activation: stop, dir: m.primary });
    assert.ok(strip.lines.some((line) => line.includes(WHY)));
    assert.ok(strip.commands.some((line) => line.includes('checkout') && line.includes(m.c0)));
    const findings = healthOf({ ...QUIET, ...snapshotReads(snap, '/s/snapshot.json', null) }).findings;
    assert.ok(findings.some((f) => f.what.includes(WHY)), JSON.stringify(findings));
  });
}

test('[2800-7e1e5b] health alone reports the unresolved activation at zero lag with its recovery commands', () => {
  const m = machine();
  interrupted(m);
  const stop = activationStop(readActivation(m.home, m.name));
  const findings = healthOf({ ...QUIET, versions: { from: '/s/snapshot.json', value: versions(m, 0) }, activation: stop }).findings;
  const failure = findings.find((f) => f.what.includes(WHY));
  assert.ok(failure, JSON.stringify(findings));
  for (const command of stop.commands) assert.ok(failure.what.includes(command));
});

for (const caller of ['tick', 'update']) {
  test(`[2800-7e1e5b] verified completion by ${caller} clears the stop and still reads as current`, () => {
    const m = machine();
    const completed = go(m, { caller, inTick: caller === 'tick', intercept: (_cmd, args) => args.includes('--machine') ? json({ ok: true, did: [], left: [] }) : null });
    assert.equal(completed.state, 'activated', completed.text);
    assert.equal(activationStop(readActivation(m.home, m.name)), null);
    assert.equal(snapshot(m, 0).status.deployment.activation, undefined);
    const findings = healthOf({ ...QUIET, ...snapshotReads(snapshot(m, 0), '/s/snapshot.json', null) }).findings;
    assert.equal(findings.some((f) => f.what.includes(WHY)), false);
    const current = go(m, { caller });
    assert.deepEqual([current.code, current.state], [0, 'current'], current.text);
    assert.equal(readActivation(m.home, m.name)?.failed, undefined);
  });
}
