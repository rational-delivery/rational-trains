// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { presign } from '../../lib/test-executor/bundle.mjs';

// Node's default idle limit, 5 s and a 1 s buffer, shortened to 3 s: under it, fetch drops the idle connection first, by a precise timer.
const IDLE_MS = 3000;
const createServer = http.createServer;
const shortened = mock.method(http, 'createServer', (listener) => createServer({ keepAliveTimeout: IDLE_MS, keepAliveTimeoutBuffer: 0 }, listener));
const { cleanUp, SIGNER } = await import('./fixtures/bundle-run.mjs');
shortened.mock.restore();
after(cleanUp);

// protects: [2631-5a9240] a stand-in store that closes an idle connection under the next request, read as ECONNRESET
test("[2631-5a9240] two requests to the store, idle past the server's default limit with the event loop blocked, both succeed", async () => {
  assert.equal(shortened.mock.callCount(), 1, 'the store was made with the shortened default');
  const [put, get] = ['PUT', 'GET'].map((method) => presign(SIGNER, method, 'idle-2631'));
  const first = await fetch(put, { method: 'PUT', body: 'kept' });
  assert.equal(first.status, 200);
  await first.arrayBuffer();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Resumed outside the timers phase, as after a child's exit: the server's overdue timer then runs before it reads the request.
  await new Promise((resolve) => setImmediate(resolve));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, IDLE_MS + 300);
  const second = await fetch(get);
  assert.deepEqual([second.status, await second.text()], [200, 'kept']);
});
