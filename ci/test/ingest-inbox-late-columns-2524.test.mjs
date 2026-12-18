// Imported first: made-up names and an isolated HOME, before the code under test.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, inbox, PROCESSED } from '../../lib/inbox.mjs';
import { fileName, ownerMessageFile, pushRequestFile, SCHEMA_DIR } from '../../lib/result-file.mjs';
import { ingestInbox, ingestLine as inboxLine, LEDGER } from '../../quality/ingest-inbox.mjs';
import { spoolLine } from '../../train/conductor-push.mjs';
import { takeRings } from '../../train/doorbell.mjs';
import { ingestLine as tickIngest } from '../../train/ingest.mjs';
import { entryOf, handOff } from '../../train/push-handoff.mjs';

delete process.env.RT_QUALITY_OFF;
const AT = '2026-12-17T10:00:00.000Z';
const CFG = { deployment: null, repo: REPO, installId: null };
const REPLY_COLUMNS = ['reply_text', 'replied_at', 'reply_url'];

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-inbox-2524-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, box: inbox(folderTransport(dir), { warn: () => {} }) };
}

// Only BigQuery's REST seam is replaced. The real journal, adapter, validation,
// inbox ordering and ledger run; every unexpected request fails locally.
function warehouse({ missingReplies = false } = {}) {
  const tables = new Map();
  const rows = (table) => [...(tables.get(table)?.values() ?? [])];
  const schema = (table) => JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table}.json`), 'utf8'));
  const live = { missingReplies };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const table = /\/tables\/([a-z_]+)(\/insertAll)?$/.exec(u);
    if (init.method === 'POST' && u.endsWith('/queries')) {
      const body = JSON.parse(String(init.body));
      assert.match(body.query, /inbox_ledger/, 'only the inbox ledger is queried');
      const names = body.queryParameters.find((p) => p.name === 'files').parameterValue.value.split(',');
      return Response.json({
        jobComplete: true,
        schema: { fields: [{ name: 'file' }, { name: 'outcome' }] },
        rows: rows(LEDGER).filter((r) => names.includes(r.file)).map((r) => ({ f: [{ v: r.file }, { v: r.outcome }] })),
      });
    }
    if (table && !table[2] && (init.method ?? 'GET') === 'GET') {
      const fields = schema(table[1]).filter((f) => !(live.missingReplies && table[1] === 'owner_messages' && REPLY_COLUMNS.includes(f.name)));
      return Response.json({ schema: { fields } });
    }
    if (table?.[2] && init.method === 'POST') {
      const sent = JSON.parse(String(init.body)).rows;
      const missing = live.missingReplies && table[1] === 'owner_messages'
        ? REPLY_COLUMNS.find((c) => sent.some((r) => Object.hasOwn(r.json, c))) : null;
      if (missing) {
        return Response.json({ insertErrors: sent.map((_, index) => ({ index, errors: [{ reason: 'invalid', location: missing, message: `no such field: ${missing}.` }] })) });
      }
      if (!tables.has(table[1])) tables.set(table[1], new Map());
      for (const { insertId, json } of sent) tables.get(table[1]).set(insertId, json);
      return Response.json({});
    }
    assert.fail(`unexpected journal request: ${init.method ?? 'GET'} ${u}`);
  };
  return { fetchImpl, rows, live };
}

const options = (f, w) => ({ box: f.box, cfg: CFG, max: 20, token: () => 'test-token', fetchImpl: w.fetchImpl, now: () => new Date(AT) });
const ownerRow = (source = 'say') => ({
  message_id: 'a1b2c3d4e5f6', train_issue: 4100, car_issue: null,
  sender: 'test-owner', sender_login: 'octo-owner', text: 'How is the train?',
  sent_at: AT, recorded_at: AT, source,
});

// protects: [2524-fdf02b] an answer before the reply schema stops unrelated ingest or is discarded.
test('[2524-fdf02b] a reply before its columns exist leaves other files ingestible and keeps the answer', async (t) => {
  const f = folder(t);
  const w = warehouse({ missingReplies: true });
  const answer = { ...ownerRow('reply'), reply_text: 'Car 3 is in review.', replied_at: AT, reply_url: `https://github.com/${REPO}/issues/4100#issuecomment-1234567` };
  const reply = ownerMessageFile({ repo: REPO, row: answer, producer: 'test', now: new Date(AT) });
  // An append kind after owner-message in name order; a receipt rings nothing.
  const unrelated = pushRequestFile({
    repo: REPO, request: '0123456789abcdef-1', receipt: 'delivered',
    row: {
      notification_id: '2524-unrelated', recorded_at: AT, source: 'test',
      kind: 'report', severity: 'info', train_issue: 4100,
      text: 'An unrelated push was delivered.', pushed: true, push_error: null,
    },
    producer: 'test', now: new Date(AT),
  });
  for (const file of [reply, unrelated]) assert.equal((await f.box.put(file)).ok, true);
  assert.deepEqual(await f.box.list(), [fileName(reply), fileName(unrelated)], 'the answer is encountered before the unrelated file');

  const first = await ingestInbox(options(f, w));
  assert.equal(first.stopped, null, `missing reply columns must not stop this run: ${JSON.stringify(first)}`);
  assert.deepEqual(first.rejected, [], 'a valid reply waits or lands without the missing columns');
  assert.equal(w.rows('notifications').filter((r) => r.notification_id === '2524-unrelated').length, 1, 'the unrelated file lands in the same run');
  assert.equal(w.rows(LEDGER).find((r) => r.file === fileName(unrelated))?.outcome, 'appended');

  const waiting = (await f.box.list()).includes(fileName(reply));
  const retained = path.join(f.dir, ...(waiting ? [] : [PROCESSED]), fileName(reply));
  assert.deepEqual(JSON.parse(fs.readFileSync(retained, 'utf8')).rows.owner_messages, [answer], 'the complete answer remains in its pending or processed file');
  if (waiting) assert.equal(w.rows(LEDGER).some((r) => r.file === fileName(reply)), false, 'a pending answer is not marked taken');
  else assert.equal(w.rows(LEDGER).find((r) => r.file === fileName(reply))?.outcome, 'appended');

  w.live.missingReplies = false;
  const later = await ingestInbox(options(f, w));
  assert.equal(later.stopped, null);
  assert.deepEqual(later.rejected, []);
  assert.deepEqual(await f.box.list(), [], 'nothing remains stuck after the table expansion');
  assert.equal(w.rows(LEDGER).find((r) => r.file === fileName(reply))?.outcome, 'appended');
  if (waiting) assert.equal(w.rows('owner_messages').find((r) => r.message_id === answer.message_id)?.reply_text, answer.reply_text, 'a deferred answer lands intact after activation');
  assert.equal(w.rows('notifications').length, 1, 'the later tick does not duplicate unrelated results');
});

const notice = () => ({
  notification_id: 'test:stall:4100:2524', recorded_at: AT, source: 'test',
  kind: 'stall', severity: 'warn', train_issue: 4100, text: 'The running conductor needs to push this notice.',
  pushed: false, push_error: 'not pushed yet',
});

for (const spooled of [false, true]) {
  // protects: [2524-9b3919] a paused tick starves the running conductor's inbox or spool of push requests.
  test(`[2524-9b3919] a paused tick hands a ${spooled ? 'spooled' : 'queued'} push to the running conductor`, async (t) => {
    const f = folder(t);
    const w = warehouse();
    const state = path.join(f.dir, 'state');
    fs.mkdirSync(state);
    const previousState = process.env.DISPATCH_STATE_DIR;
    process.env.DISPATCH_STATE_DIR = state;
    t.after(() => {
      if (previousState === undefined) delete process.env.DISPATCH_STATE_DIR;
      else process.env.DISPATCH_STATE_DIR = previousState;
    });
    const lock = path.join(state, 'dispatch-lock.json');
    fs.writeFileSync(lock, JSON.stringify({ train: 4100, session: 'train-4100', socket: 'test-trains', startedAt: AT, remote: { host: 'claude', state: 'on' } }));
    fs.writeFileSync(path.join(state, 'dispatch-paused.json'), JSON.stringify({ owner: 'owner', at: AT, reason: 'No new trains' }));
    const env = { ...process.env, DISPATCH_STATE_DIR: state };
    const spawn = (cmd, args) => {
      assert.equal(cmd, 'tmux');
      assert.deepEqual(args, ['-L', 'test-trains', 'has-session', '-t', '=train-4100']);
      return { status: 0, stdout: '', stderr: '' };
    };
    let request = '0123456789abcdef-1';
    if (spooled) {
      const handed = handOff(notice(), { env, spawn, dir: state, now: new Date(AT) });
      assert.ok(handed.pending, 'the live conductor accepted the hand-off into its spool');
      request = handed.pending;
      assert.equal(entryOf(state, request)?.state, 'spooled');
    } else {
      assert.equal((await f.box.put(pushRequestFile({ repo: REPO, request, conductor: 4100, row: notice(), producer: 'test', now: new Date(AT) }))).ok, true);
    }
    const message = ownerMessageFile({ repo: REPO, row: ownerRow(), producer: 'test', now: new Date(AT) });
    assert.equal((await f.box.put(message)).ok, true);

    const tick = () => tickIngest({
      paused: true,
      inbox: (o) => inboxLine({ ...options(f, w), ...o, spool: () => spoolLine({ env, dir: state, put: f.box.put, spawn, now: new Date(AT) }) }),
      inputs: async () => assert.fail('a paused tick reads no train inputs'),
      telemetry: async () => assert.fail('a paused tick sends no telemetry'),
    });
    const line = await tick();
    const bell = { stateDir: state, env };
    const rings = takeRings(bell, 4100, lock);
    assert.equal(rings.length, 1, `the paused tick must ring the running conductor for ${request}: ${line}`);
    assert.deepEqual([rings[0].kind, rings[0].id, rings[0].text], ['push', request, notice().text]);
    assert.equal(w.rows('notifications').length, 1, 'the request is journaled');
    assert.deepEqual(await f.box.list(), [fileName(message)], 'the ordinary owner message waits for an unpaused tick');
    await tick();
    assert.deepEqual(takeRings(bell, 4100, lock), [], 'a second paused tick does not ring the same request twice');
    assert.equal(w.rows('notifications').length, 1);
  });
}
