import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { servedHub } from '../../train/ops/hub-address.mjs';

// protects: [2742-478c6f] a zero-wait check skipping a healthy hub when the clock advances (unit)
test('[2742-478c6f] servedHub looks once with no wait even when each clock read is later', async (t) => {
  let at = 1_000;
  t.mock.method(Date, 'now', () => at++);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(String(url));
    const body = String(url).endsWith('/hub.json')
      ? { pid: 77, supervised: true }
      : { deployments: [{ checkout: '/fixture/product' }] };
    return { ok: true, json: async () => body };
  });
  const result = await servedHub({ port: 8799, products: ['/fixture/product'], waitMs: 0 });
  assert.deepEqual(result, { ok: true, pid: 77, why: null });
  assert.deepEqual(requests, ['http://127.0.0.1:8799/hub.json', 'http://127.0.0.1:8799/deployments.json']);
});
