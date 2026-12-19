import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { serve } from '../../quality/telemetry/receiver.mjs';

test('[2556-L1] a machine on 0.8.7.1 registers with the real receiver using a null wire version', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-registration-2556-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const system = copySystem(path.join(dir, 'system'), { tests: false });
  fs.writeFileSync(path.join(system, 'VERSION'), '0.8.7.1\n');
  const { main, tokenFile } = await import(pathToFileURL(path.join(system, 'quality/telemetry.mjs')).href);
  const stored = [];
  // Keep the real HTTP listener and request validation, without opening a socket.
  t.mock.method(http.Server.prototype, 'listen', function (_port, ready) {
    queueMicrotask(ready);
  });
  const server = await serve({ port: 0, project: 'example-project', token: () => 'stand-in', log: () => {},
    fetchImpl: async (url, init) => {
      assert.match(String(url), /^https:\/\/bigquery\.googleapis\.com\/bigquery\/v2\/projects\/example-project\/datasets\/rt_telemetry\/tables\/telemetry_installs\/insertAll$/);
      stored.push(...JSON.parse(init.body).rows.map((r) => r.json));
      return Response.json({});
    } });
  const call = (route, init = {}) => new Promise((resolve) => {
    const req = Readable.from(init.body ? [Buffer.from(init.body)] : []);
    Object.assign(req, { method: init.method ?? 'GET', url: `/v1/${route}`, headers: init.headers ?? {}, socket: { remoteAddress: '127.0.0.1' } });
    const res = { headersSent: false, status: 200,
      writeHead(status) { res.status = status; res.headersSent = true; },
      end(body) { resolve(new Response(body, { status: res.status })); } };
    server.emit('request', req, res);
  });
  // The receiver's own validation is part of the test, not a permissive registration stub.
  const bad = await call('register', { method: 'POST', body: JSON.stringify({ v: 2, rt_version: '0.8.7.1', os: 'linux' }) });
  assert.equal(bad.status, 400);
  assert.deepEqual((await bad.json()).fields, ['rt_version']);
  const bodies = [];
  const fetchImpl = async (url, init) => {
    assert.ok(String(url).startsWith('https://receiver.example.test/v1/'));
    if (String(url).endsWith('/register')) bodies.push(JSON.parse(init.body));
    return call(String(url).split('/v1/')[1], init);
  };
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  let said = '';
  const code = await main(['--register'], { home,
    env: { ...process.env, HOME: home, RT_TELEMETRY: 'on', RT_TELEMETRY_URL: 'https://receiver.example.test/v1/', RT_DEPLOYMENT: 'registration2556' },
    fetchImpl, out: (s) => { said += s; }, err: (s) => { said += s; } });
  assert.equal(code, 0, said);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].rt_version, null);
  assert.match(said, /telemetry: registered:/);
  const file = tokenFile({ home, deployment: 'registration2556' });
  assert.match(fs.readFileSync(file, 'utf8').trim(), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].rt_version ?? null, null);
});
