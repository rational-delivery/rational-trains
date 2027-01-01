// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { historyOn, updateHistory } from '../../quality/history.mjs';
import { earlierTrains, FACTORY_CENTER } from '../../quality/train-status.mjs';
import { renderStatus } from '../../quality/ride.mjs';
import { REGISTRY } from '../../lib/settings.mjs';

const settingsOf = (value) => ({ get: (key) => (key === 'qualityHistory' ? value : undefined) });

// protects: off leaves #97 untouched while the Gemini sync still runs (#1281)
test('#1281 off: no history issue read or written, the Gemini sync runs', async () => {
  const calls = [];
  const synced = [];
  const gh = (args) => {
    calls.push(args);
    return args[1] === 'list' ? '[]' : '';
  };
  const r = await updateHistory({ post: true, token: 't', queryImpl: async () => [], syncImpl: async (o) => (synced.push(o), { ok: true }), ghImpl: gh, on: () => false });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.off, true);
  assert.deepEqual(synced, [{ days: 3 }]);
  assert.ok(!calls.some((a) => a.includes('quality-history') || (a[0] === 'issue' && ['edit', 'create'].includes(a[1]))), JSON.stringify(calls));
});

// protects: on, the default, renders #97 as before
test('#1281 on: the history issue is written', async () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[1] === 'create') return 'https://github.com/example-owner/example-repo/issues/97\n';
    return args[1] === 'list' ? '[]' : '';
  };
  const r = await updateHistory({ post: true, token: 't', queryImpl: async () => [], syncImpl: async () => ({ ok: true }), ghImpl: gh, on: () => true });
  assert.equal(r.issue, 97, r.error);
  assert.equal(r.off, undefined);
});

test('#1281 the setting: on unless it says off, registered on or off', () => {
  assert.equal(historyOn({ settings: settingsOf('on') }), true);
  assert.equal(historyOn({ settings: settingsOf(undefined) }), true);
  assert.equal(historyOn({ settings: settingsOf('off') }), false);
  const entry = REGISTRY.find((e) => e.variable === 'RT_QUALITY_HISTORY');
  assert.ok(entry.valid.test('on') && entry.valid.test('off') && !entry.valid.test('yes'));
});

// protects: off, the train status's Earlier trains points at the Factory Center, never #97
test('#1281 Earlier trains: the Factory Center when off, #97 when on', () => {
  const gh = () => [{ url: 'https://github.com/example-owner/example-repo/issues/97' }];
  assert.equal(earlierTrains({ gh, on: () => false }), FACTORY_CENTER);
  assert.deepEqual(earlierTrains({ gh, on: () => true }), { name: 'Quality history', url: 'https://github.com/example-owner/example-repo/issues/97' });
  assert.equal(earlierTrains({ gh: () => '', on: () => true }), null);
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    assert.equal(earlierTrains({ gh, on: () => { throw new Error('RT_QUALITY_HISTORY is not on or off'); } }).name, 'Quality history', 'a bad value never stops the status');
  } finally {
    process.stderr.write = write;
  }
  const body = renderStatus({ train: 1285, repoUrl: 'https://github.com/example-owner/example-repo', cars: [], earlier: FACTORY_CENTER });
  assert.ok(body.includes(`Earlier trains: [${FACTORY_CENTER.name}](${FACTORY_CENTER.url}).`), body);
});
