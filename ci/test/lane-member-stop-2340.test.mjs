import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { running, signalGroup, superviseGroup } from '../../lib/supervise.mjs';
import { EXIT, laneStop } from '../../train/lane-stop.mjs';

async function group(t, registered = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-stop-2340-'));
  const registry = path.join(dir, 'groups');
  const script = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore' });
    child.once('spawn', () => process.send({ member: child.pid }));
    setInterval(() => {}, 60000);
  `;
  const { child, pgid } = superviseGroup(process.execPath, ['-e', script], {
    cwd: dir, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    ...(registered ? { owner: 'car:2340', registry } : {}),
  });
  const closed = once(child, 'close');
  t.after(async () => {
    signalGroup(pgid, 'SIGKILL');
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const [{ member }] = await once(child, 'message', { signal: AbortSignal.timeout(60_000) });
  assert.notEqual(member, pgid);
  assert.equal(running(member), true);
  return { registry, leader: pgid, member, closed };
}

// protects: refusing a member pid of the car's registered group while its load continues (process)
test('[2340-1bbafc] lane-stop resolves a member pid to its registered group and stops the entire group', async (t) => {
  const g = await group(t);
  const notices = [];
  const result = await laneStop({ car: 2340, pid: g.member, registry: g.registry, graceMs: 1000, tell: (...args) => notices.push(args) });
  assert.equal(result.exit, EXIT.stopped, result.line);
  await g.closed;
  assert.equal(running(g.leader), false);
  assert.equal(running(g.member), false);
  assert.deepEqual(fs.readdirSync(g.registry), []);
  assert.equal(notices.length, 1);
});

// protects: stopping another car's member, or treating a matching folder as a registered group (process)
test('[2340-1bbafc] another car and an unregistered member are refused without signalling them', async (t) => {
  const registered = await group(t);
  const wrongCar = await laneStop({ car: 2341, pid: registered.member, registry: registered.registry, tell: () => assert.fail('a refusal sends no stopped notice') });
  assert.equal(wrongCar.exit, EXIT.refused);
  assert.equal(running(registered.member), true);
  assert.equal(running(registered.leader), true);
  const outside = await group(t, false);
  const unregistered = await laneStop({ car: 2340, pid: outside.member, registry: registered.registry, tell: () => assert.fail('a refusal sends no stopped notice') });
  assert.equal(unregistered.exit, EXIT.refused);
  assert.equal(running(outside.member), true);
  assert.equal(running(outside.leader), true);
});
