import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { admit, localStore, objectName, syncLeases } from '../../train/lease.mjs';

test('[2362-256aa0] a queue hold newer than the lease frees the lane despite an older owner-merge hold', async () => {
  const store = localStore({ file: ':memory:' });
  const train = 2149;
  const car = 2362;
  const at = (minute) => Date.parse('2026-12-11T08:00:00Z') + minute * 60_000;
  const iso = (minute) => new Date(at(minute)).toISOString();
  const options = { store, train, deployment: null, ttlMs: 60 * 60_000 };
  const parkedOf = async () => new Map([[car, iso(0)]]);
  const statuses = { [car]: 'Ready for Deployment' };

  const taken = await admit({ ...options, lane: '1', car, cap: 1, now: () => at(10) });
  assert.equal(taken.outcome, 'taken');
  assert.equal(taken.lease?.taken_at, iso(10));

  const fixing = await syncLeases({ ...options, statuses, parkedOf, cap: async () => 1, now: () => at(15) });
  assert.deepEqual(fixing.released, [], 'the fix took its lease after the owner-merge hold');
  assert.match(fixing.lines[0], /^lane 1: renewed for car #2362 until /);

  const beat = await syncLeases({
    ...options,
    statuses,
    parkedOf,
    heldOf: async () => new Map([[car, iso(20)]]),
    cap: async () => 1,
    now: () => at(40),
  });

  assert.equal(await store.read(objectName('1')), null, 'the 08:40 beat must delete the still-live lease held at the queue since 08:20');
  assert.deepEqual(beat.released.map((lease) => lease.lease_id), [taken.lease.lease_id]);
  assert.deepEqual(beat.lines, ['lane 1: released (car #2362 is held at the release queue)']);
  assert.deepEqual(beat.expired, [], 'the lane is released by its queue hold, before its TTL runs out');

  const next = await admit({ ...options, lane: '1', car: 2363, cap: 1, now: () => at(40) });
  assert.equal(next.outcome, 'taken', 'the next car can take the freed lane under the cap of one');
});
