import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { fileName, ownerMessageFile, SCHEMA_DIR } from '../../lib/result-file.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { ingestInbox } from '../../quality/ingest-inbox.mjs';
import { ownerBellFile, ownerRing, putReceipts, ringDoorbell, takeRings } from '../../train/doorbell.mjs';

const FIRST = '2026-12-24T10:00:00.000Z';
const READ = '2026-12-24T10:01:00.000Z';
const RETRY = '2026-12-24T10:02:00.000Z';
const CFG = { repo: REPO, deployment: 'test-2332', installId: '0123456789abcdef' };
const rowOf = (id = 'a1b2c3d4e5f6') => ({ message_id: id, train_issue: 2332, car_issue: null, sender: 'op-1234abcd', sender_login: null, text: 'Hold the release.', sent_at: FIRST, recorded_at: FIRST, source: 'say' });
const envelopeOf = (row, repo = REPO) => ownerMessageFile({ repo, row, producer: 'test', now: new Date(row.recorded_at) });

function station(t, { fail = false, legacy = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2332-ring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const saved = [process.env.DISPATCH_STATE_DIR, process.env.RT_GCP_PROJECT];
  t.after(() => ['DISPATCH_STATE_DIR', 'RT_GCP_PROJECT'].forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; }));
  process.env.DISPATCH_STATE_DIR = path.join(dir, 'bell');
  process.env.RT_GCP_PROJECT = 'example-project';
  const c = { stateDir: path.join(dir, 'bell'), env: { ...process.env } };
  const boxDir = path.join(dir, 'inbox');
  fs.mkdirSync(boxDir);
  const box = inbox(folderTransport(boxDir), { warn() {} });
  const written = [];
  const fetchImpl = async (url, init = {}) => {
    const table = /\/tables\/([a-z_]+)(\/insertAll)?$/.exec(String(url));
    if (table && !table[2]) return Response.json({ schema: { fields: JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table[1]}.json`), 'utf8')) } });
    if (table?.[2]) {
      if (table[1] === 'owner_messages' && fail) {
        fail = false;
        return new Response('injected append fault', { status: 503 });
      }
      written.push({ table: table[1], rows: JSON.parse(init.body).rows.map((r) => r.json) });
      return Response.json({});
    }
    if (String(url).endsWith('/queries')) return Response.json({ jobComplete: true, schema: { fields: [{ name: 'file' }, { name: 'outcome' }] }, rows: [] });
    assert.fail(`unexpected journal call: ${init.method ?? 'GET'} ${url}`);
  };
  const ring = legacy ? () => true : undefined;
  return {
    box, c, lock: path.join(dir, 'absent-lock.json'),
    top: () => fs.readdirSync(boxDir).filter((n) => n.endsWith('.json')),
    rows: (table = 'owner_messages') => written.filter((w) => w.table === table).flatMap((w) => w.rows),
    ingest: (at) => ingestInbox({ box, max: 10, cfg: CFG, token: () => 'test-token', fetchImpl, now: () => new Date(at), ring }),
  };
}

// protects: a retry after the ring but before the journal append changing the displayed ring time (integration)
test('[2332-a8d7b4] an append fault leaves one ring and a retry journals its original time', async (t) => {
  const s = station(t, { fail: true });
  const file = envelopeOf(rowOf());
  assert.equal((await s.box.put(file)).ok, true);
  const first = await s.ingest(FIRST);
  assert.match(first.stopped?.error, /injected append fault/);
  assert.deepEqual([first.appended, first.rung, s.rows(), s.top()], [0, 1, [], [fileName(file)]]);
  const held = fs.readFileSync(ownerBellFile(s.c, 2332), 'utf8');
  const second = await s.ingest(RETRY);
  assert.deepEqual([second.appended, second.rung, second.stopped, s.top()], [1, 1, null, []]);
  assert.equal(fs.readFileSync(ownerBellFile(s.c, 2332), 'utf8'), held);
  assert.equal(JSON.parse(held).rings.length, 1);
  assert.equal(s.rows()[0].rung_at, FIRST);
});

// protects: the owner's ring returning only a boolean when its held timestamp is needed by the station (integration)
test('[2332-a8d7b4] owner rings return the held time and dispatcher rings still return booleans', (t) => {
  const s = station(t);
  assert.equal(ringDoorbell(s.c, 2332, { kind: 'retry', startedAt: FIRST, at: FIRST, count: 1 }), true);
  assert.equal(ringDoorbell(s.c, 2332, ownerRing(rowOf(), FIRST)), FIRST);
  assert.equal(ringDoorbell(s.c, 2332, ownerRing(rowOf(), RETRY)), FIRST);
});

// protects: an older ring implementation that answers true leaving rung_at unset (integration)
test('[2332-a8d7b4] a boolean-only ring retains the current attempt time', async (t) => {
  const s = station(t, { legacy: true });
  await s.box.put(envelopeOf(rowOf()));
  assert.equal((await s.ingest(RETRY)).appended, 1);
  assert.equal(s.rows()[0].rung_at, RETRY);
});

// protects: a message taken before its failed append is retried ringing twice or replacing the read receipt (integration)
test('[2332-adf619] a taken id is never rung twice and the read receipt wins in owner_messages_latest', async (t) => {
  const s = station(t, { fail: true });
  await s.box.put(envelopeOf(rowOf()));
  assert.match((await s.ingest(FIRST)).stopped?.error, /injected append fault/);
  const taken = takeRings(s.c, 2332, s.lock);
  assert.deepEqual(taken.map((r) => r.id), [rowOf().message_id]);
  const put = await putReceipts(s.c, 2332, taken, { lock: s.lock, now: new Date(READ), put: (file) => s.box.put(file) });
  assert.equal(put[0].ok, true);
  const retried = await s.ingest(RETRY);
  assert.deepEqual([retried.appended, retried.rung, retried.stopped], [2, 1, null]);
  assert.equal(fs.existsSync(ownerBellFile(s.c, 2332)), false);
  assert.deepEqual(takeRings(s.c, 2332, s.lock), []);
  const journal = fixtureJournal({ rows: { owner_messages: s.rows() } });
  try {
    const latest = journal.query('SELECT source, rung_at, read_at FROM owner_messages_latest');
    assert.equal(latest.length, 1);
    assert.equal(latest[0].source, 'doorbell');
    assert.deepEqual([latest[0].rung_at, latest[0].read_at].map((at) => new Date(Number(at) * 1000).toISOString()), [FIRST, READ]);
  } finally {
    journal.close();
  }
  assert.equal(ringDoorbell(s.c, 2332, ownerRing(rowOf(), RETRY)), RETRY);
  assert.equal(fs.existsSync(ownerBellFile(s.c, 2332)), false);
});

// protects: a shared inbox's foreign read receipt being claimed without the installation that owns it (integration)
test('[2332-1ad154] another repository read receipt stays foreign and this repository receipt gets its install stamp', async (t) => {
  const s = station(t);
  const receipt = { ...rowOf(), source: 'doorbell', rung_at: FIRST, read_at: READ, recorded_at: READ, read_run: null };
  const foreign = envelopeOf(receipt, 'another-owner/another-repo');
  const own = envelopeOf(receipt);
  await s.box.put(foreign);
  await s.box.put(own);
  const result = await s.ingest(RETRY);
  assert.deepEqual([result.appended, result.rung, result.foreign, s.top()], [1, 0, [fileName(foreign)], [fileName(foreign)]]);
  assert.deepEqual(s.rows().map((r) => [r.source, r.repo, r.read_at]), [['doorbell', `${REPO}@${CFG.installId}`, READ]]);
  assert.deepEqual(s.rows('inbox_ledger').map((r) => r.file), [fileName(own)]);
  assert.equal(fs.existsSync(ownerBellFile(s.c, 2332)), false);
});
