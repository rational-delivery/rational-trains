import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { awaited, keptSaid } from '../../train/ops/core/messages.mjs';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const at = (/** @type {number} */ minutes) => new Date(NOW - minutes * 60_000).toISOString();
const message = (/** @type {string} */ id, /** @type {number} */ minutes, /** @type {string | null} */ read = null) => ({ id, train: 2332, text: id, sent_at: at(minutes), rung_at: at(minutes), read_at: read });

// protects: a kept message drawn out of the card's newest-first order, or asked for every 20 seconds after a read held it again (unit)
test('[2332-d70db9] a kept message keeps its place by time, and the read that holds it again takes its row', () => {
  const [oldest, middle, newest] = [message('a', 30, at(29)), message('b', 20, at(19)), message('c', 10, at(9))];
  const kept = keptSaid([middle], [newest, oldest], NOW);
  assert.deepEqual(kept.map((m) => m.id), ['c', 'b', 'a']);
  assert.equal(awaited(kept, NOW), true, 'its row is still to come, though it was read');
  const back = keptSaid(kept, [newest, middle, oldest], NOW);
  assert.deepEqual(back, [newest, middle, oldest]);
  assert.equal(awaited(back, NOW), false);
});
