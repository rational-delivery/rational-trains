// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { fileName, ownerMessageFile, resultEventId, validate } from '../../lib/result-file.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { ingestInbox, stampOf } from '../../quality/ingest-inbox.mjs';
import { appendRows, ID_OF, query, replyKey } from '../../quality/journal.mjs';
import { expandTwin, twins } from '../../quality/sqlite-views.mjs';
import { messagesOf, reply, run } from '../../train/say.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2271-'));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
process.env.DISPATCH_STATE_DIR = path.join(DIR, 'state');

const AT = '2026-12-09T14:00:00.000Z';
const READ = '2026-12-09T14:05:00.000Z';
const ANSWERED = '2026-12-09T14:59:00.000Z';
const OP = { id: 'op-1a2b3c4d', login: 'octo-owner' };
const ASKED = 'как там дела с поездом?';
const ANSWER = 'Going on: car 3 is in review, car 4 waits for its gate.';
const URL_OF = (train) => `https://github.com/${config().repo}/issues/${train}#issuecomment-1234567`;
const token = 'sqlite';
const T = (table) => `\`{{project}}.{{dataset}}.${table}\``;
const quiet = { warn: () => {} };
const epoch = (iso) => String(Date.parse(iso) / 1000);

let boxes = 0;
const folder = () => {
  const dir = path.join(DIR, `inbox-${(boxes += 1)}`);
  fs.mkdirSync(dir, { recursive: true });
  return { dir, box: inbox(folderTransport(dir), quiet), top: () => fs.readdirSync(dir).filter((n) => n.endsWith('.json')) };
};
const said = (train, id, text = ASKED) => ({ message_id: id, train_issue: train, car_issue: null, sender: OP.id, sender_login: OP.login, text, sent_at: AT, recorded_at: AT, source: 'say' });
const receipt = (train, id, at = READ, text = ASKED) => ({ ...said(train, id, text), source: 'doorbell', rung_at: AT, read_at: at, read_run: null, recorded_at: at });
const answered = (train, id, text = ANSWER, at = ANSWERED) => ({ ...said(train, id), source: 'reply', recorded_at: at, reply_text: text, replied_at: at, reply_url: URL_OF(train) });
const fileOf = (row) => ownerMessageFile({ repo: config().repo, row, producer: 'test', now: new Date(row.recorded_at) });
const take = (f) => ingestInbox({ box: f.box, max: 10, cfg: config(), ring: () => true });
const stored = async (train) => (await query(`SELECT message_id, source, read_at, reply_text FROM ${T('owner_messages')} WHERE train_issue = ${train} ORDER BY recorded_at`, { token })).map((r) => [r.source, r.read_at == null ? null : 'read', r.reply_text ?? null]);
const journalOf = (rows) => async () => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /_at$/.test(k) && v != null ? epoch(v) : v])));

/** BigQuery's own file run on SQLite: its two `*` forms spelled as the schema's columns, nothing else changed. */
function bigQueryView() {
  const text = fs.readFileSync(path.join(systemRoot(), 'quality', 'views', 'owner_messages_latest.sql'), 'utf8');
  const forms = [
    ["* REPLACE (COALESCE(repo, '{{repo}}') AS repo)", "{{columns:owner_messages -repo}}, COALESCE(repo, '{{repo}}') AS repo"],
    ['m.* EXCEPT (rn, reply_rn, reply_text, replied_at, reply_url)', '{{columns:owner_messages -reply_text -replied_at -reply_url @m}}'],
  ];
  for (const [form] of forms) assert.ok(text.includes(form), `the BigQuery view still reads ${form}`);
  const body = text.replace(/^--.*\n/gm, '').replace(/^CREATE OR REPLACE VIEW `[^`]+` AS\n/, '');
  return expandTwin(forms.reduce((sql, [form, spelled]) => sql.replace(form, spelled), body));
}

const VIEW_COLUMNS = 'message_id, text, sender, source, read_at, rung_at, reply_text, replied_at, reply_url';
/** @param {Record<string, any>[]} rows */
function bothViews(rows) {
  const j = fixtureJournal({ rows: { owner_messages: rows }, twins: twins().filter((t) => t.name === 'owner_messages_latest') });
  try {
    const of = (sql) => j.query(`SELECT ${VIEW_COLUMNS} FROM (${sql}) ORDER BY message_id`).map((r) => VIEW_COLUMNS.split(', ').map((c) => (r[c] == null ? null : /_at$/.test(c) ? new Date(Number(r[c]) * 1000).toISOString() : String(r[c]))));
    return { bigquery: of(bigQueryView()), sqlite: of(`SELECT * FROM ${T('owner_messages_latest')}`) };
  } finally {
    j.close();
  }
}

// protects: an answer that reaches the train issue but not the owner's card, one that passes for the owner's words, or a secret posted or put
test('[2271-c27902] say.mjs --reply posts the answer on the train and puts a reply row with the message\'s id, its text, time and comment link; a secret, an unknown message or a failed post puts nothing', async () => {
  const f = folder();
  const read = journalOf([{ ...said(2290, 'cc51ae1d44f9'), rung_at: AT, read_at: null, read_run: null }]);
  /** @type {[number, string][]} */
  const posted = [];
  const post = (train, body) => (posted.push([train, body]), URL_OF(train));
  const r = await run(['--reply', 'cc51ae1d44f9', '--train', '2290', 'Going on: car 3 is in review,', 'car 4 waits for its gate.'], { box: f.box, read, post, now: new Date(ANSWERED) });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(posted, [[2290, `Answer to message \`cc51ae1d44f9\`:\n\n${ANSWER}`]]);
  const [name] = f.top();
  const file = JSON.parse(fs.readFileSync(path.join(f.dir, name), 'utf8'));
  assert.deepEqual([file.kind, file.subject], ['owner-message', { train: 2290, message: 'cc51ae1d44f9', reply: replyKey(ANSWER) }]);
  assert.deepEqual(file.rows.owner_messages, [answered(2290, 'cc51ae1d44f9')], "the owner's words, sender and time as they were; the answer, its time and link beside them");
  assert.deepEqual(validate(file), []);
  assert.match(String(r.out), new RegExp(`^the answer to message cc51ae1d44f9 is posted on #2290 \\(${URL_OF(2290).replace(/[.?]/g, '\\$&')}\\) and put in the inbox \\(${path.join(f.dir, name)}\\); no tick kicked from a test$`));

  const refused = async (argv, why, o = {}) => {
    const out = await run(argv, { box: f.box, read, post, ...o });
    assert.deepEqual([out.code, out.out], [1, undefined], argv.join(' '));
    assert.match(String(out.err), why, argv.join(' '));
  };
  await refused(['--reply', 'cc51ae1d44f9', '--train', '2290', `the token is ghp_${'a1B2'.repeat(9)}`], /^say: refused: the reply holds the shape of a secret/);
  await refused(['--reply', 'cc51ae1d44f9', '--train', '2290', '  '], /the reply is empty/);
  await refused(['--reply', 'not an id', '--train', '2290', 'ok'], /"not an id" is not a message id/);
  await refused(['--reply', 'ffffffffffff', '--train', '2290', 'ok'], /#2290 has no message ffffffffffff/, { read: async () => [] });
  assert.deepEqual([posted.length, f.top()], [1, [name]], 'nothing refused was posted or put');
  const down = await reply({ train: 2290, id: 'cc51ae1d44f9', text: 'ok', box: f.box, read, post: () => { throw new Error('HTTP 502'); } });
  assert.deepEqual([down, f.top()], [{ ok: false, refused: 'the answer was not posted on #2290 (HTTP 502), so nothing was put' }, [name]]);
  assert.equal((await run(['--reply', 'cc51ae1d44f9', 'ok'], { box: f.box, read, post })).code, 2, 'a reply names its train');
});

// protects: a reply the inbox's ledger or the journal's dedupe takes for its message or receipt, or one that replaces the owner's words or the read receipt
test('[2271-acf000] sent, read, then answered, the same reply taken twice: one message, one receipt and one reply on SQLite and in BigQuery\'s insert ids, and the view keeps the owner\'s words, the receipt and the answer once', async () => {
  const f = folder();
  const id = 'a1b2c3d4e5f6';
  await f.box.put(fileOf(said(2291, id)));
  assert.deepEqual([(await take(f)).appended, await stored(2291)], [1, [['say', null, null]]]);
  await f.box.put(fileOf(receipt(2291, id)));
  assert.equal((await take(f)).appended, 1);
  const r = await reply({ train: 2291, id, text: ANSWER, box: f.box, post: URL_OF, now: new Date(ANSWERED) });
  assert.ok(r.ok, JSON.stringify(r));
  const [name] = f.top();
  const file = JSON.parse(fs.readFileSync(path.join(f.dir, name), 'utf8'));
  assert.deepEqual([...new Set([fileOf(said(2291, id)), fileOf(receipt(2291, id)), file].map(fileName))].length, 3, "the reply's file is neither the message's nor the receipt's");
  const first = await take(f);
  assert.deepEqual([first.appended, first.rung], [1, 0], 'a reply rings nothing');
  await f.box.put(file);
  assert.deepEqual([(await take(f)).again, (await take(f)).appended], [1, 0], "the ledger holds the reply's file");
  await appendRows('owner_messages', file.rows.owner_messages, { token, repo: stampOf(file.repo, config()), version: file.rt_version, provenance: null });
  assert.deepEqual(await stored(2291), [['say', null, null], ['doorbell', 'read', null], ['reply', null, ANSWER]], 'the same reply written again is the same row');

  const [view] = await query(`SELECT text, source, read_at, reply_text, reply_url FROM ${T('owner_messages_latest')} WHERE message_id = '${id}'`, { token });
  assert.deepEqual({ ...view, read_at: new Date(Number(view.read_at) * 1000).toISOString() }, { text: ASKED, source: 'doorbell', read_at: READ, reply_text: ANSWER, reply_url: URL_OF(2291) });

  const repo = config().repo;
  const ids = [said(2291, id), receipt(2291, id), file.rows.owner_messages[0], { ...file.rows.owner_messages[0] }].map((row) => ID_OF.owner_messages({ ...row, repo }));
  assert.deepEqual([new Set(ids).size, ids[2] === ids[3]], [3, true], "BigQuery's insert ids: the reply's its own, the same reply's the same");
  assert.notEqual(ID_OF.owner_messages(answered(2291, id, 'Another answer.')), ids[2], 'another answer is another reply');
  const twice = bothViews([said(2291, id), receipt(2291, id), answered(2291, id), answered(2291, id)]);
  const want = [[id, ASKED, OP.id, 'doorbell', READ, AT, ANSWER, ANSWERED, URL_OF(2291)]];
  assert.deepEqual(twice, { bigquery: want, sqlite: want }, 'a reply BigQuery keeps twice is one answer in both views');
});

// protects: a reply file made by hand that carries a secret into the journal, or rings the doorbell as a message
test('[2271-86ef16] the station refuses a reply envelope whose text has a secret\'s shape: no owner_messages row, no ring; another repository\'s reply is left for its station', async () => {
  const f = folder();
  const secret = `here: ghp_${'a1B2'.repeat(9)}`;
  const row = answered(2292, 'b1c2d3e4f5a6', secret);
  const subject = { train: 2292, message: 'b1c2d3e4f5a6', reply: replyKey(secret) };
  const forged = { ...fileOf(answered(2292, 'b1c2d3e4f5a6')), subject, event_id: resultEventId('owner-message', config().repo, subject), rows: { owner_messages: [row] } };
  assert.throws(() => fileOf(row), /reply_text: the reply holds the shape of a secret/, 'say would never make it');
  fs.writeFileSync(path.join(f.dir, fileName(forged)), JSON.stringify(forged));
  const s = await ingestInbox({ box: f.box, max: 10, cfg: config(), ring: () => assert.fail('a reply rings nothing') });
  assert.deepEqual([s.appended, s.rejected.length, s.rung], [0, 1, 0]);
  assert.match(s.rejected[0].reason, /rows\.owner_messages\[0\]\.reply_text: the reply holds the shape of a secret/);
  assert.deepEqual(await stored(2292), []);

  const good = fileOf(answered(2292, 'b1c2d3e4f5a6'));
  const [ok] = good.rows.owner_messages;
  const problems = (r, s = good.subject) => validate({ ...good, subject: s, event_id: resultEventId('owner-message', good.repo, s), rows: { owner_messages: [r] } }).join('\n');
  assert.match(problems({ ...ok, read_at: READ }), /a reply is source reply, with reply_text, replied_at and reply_url and no read_at/);
  assert.match(problems({ ...ok, reply_url: 'javascript:alert(1)' }), /reply_url "javascript:alert\(1\)" is not a comment's link/);
  assert.match(problems(ok, { ...good.subject, reply: replyKey('other words') }), /the subject's reply is not its reply_text's key/);
  assert.match(problems({ ...said(2292, 'b1c2d3e4f5a6'), reply_text: ANSWER }, { train: 2292, message: 'b1c2d3e4f5a6' }), /only a reply carries reply_text, replied_at and reply_url/);
  assert.match(problems({ ...ok, text: secret }), /rows\.owner_messages\[0\]\.text: the message holds the shape of a secret/, "the owner's words copied into a reply are checked as theirs");

  const shared = folder();
  const theirs = ownerMessageFile({ repo: 'other-org/other-repo', row: answered(2292, 'c1d2e3f4a5b7'), producer: 'test', now: new Date(ANSWERED) });
  await shared.box.put(theirs);
  const left = await ingestInbox({ box: shared.box, max: 10, cfg: config(), ring: () => assert.fail('a reply rings nothing') });
  assert.deepEqual([left.appended, left.foreign, shared.top()], [0, [fileName(theirs)], [fileName(theirs)]], "another repository's reply is left for its own station, unclaimed");
  assert.deepEqual(await stored(2292), []);
});

// protects: a view that loses the reply, the owner's text or a late receipt when rows come out of order, or invents a reply for a message without one
test('[2271-448ab3] both views, BigQuery\'s file and the SQLite twin, return the reply with its message, with late receipts and rows out of order, and messages without a reply as before', () => {
  const late = '2026-12-09T15:30:00.000Z';
  const rows = [
    answered(2293, 'out0f0rder01', ANSWER, '2026-12-09T14:10:00.000Z'),
    said(2293, 'out0f0rder01'),
    receipt(2293, 'out0f0rder01', late),
    answered(2293, 'out0f0rder01', 'A later word: car 4 has passed its gate.', '2026-12-09T14:20:00.000Z'),
    said(2293, 'hist0ry00001', 'An old message.'),
    receipt(2293, 'hist0ry00001', READ, 'An old message.'),
    said(2293, 'unread000001', 'Not read yet.'),
    answered(2293, 'replyonly001', ANSWER),
    answered(2293, 'receiptlate1', ANSWER),
    { ...said(2293, 'receiptlate1'), rung_at: AT },
  ];
  const want = [
    ['hist0ry00001', 'An old message.', OP.id, 'doorbell', READ, AT, null, null, null],
    ['out0f0rder01', ASKED, OP.id, 'doorbell', late, AT, 'A later word: car 4 has passed its gate.', '2026-12-09T14:20:00.000Z', URL_OF(2293)],
    ['receiptlate1', ASKED, OP.id, 'say', null, AT, ANSWER, ANSWERED, URL_OF(2293)],
    ['replyonly001', ASKED, OP.id, 'reply', null, null, ANSWER, ANSWERED, URL_OF(2293)],
    ['unread000001', 'Not read yet.', OP.id, 'say', null, null, null, null, null],
  ];
  assert.deepEqual(bothViews(rows), { bigquery: want, sqlite: want });
  assert.deepEqual(bothViews([...rows].reverse()), { bigquery: want, sqlite: want }, 'whatever order the rows arrive in');
});

// protects: a reply the journal holds that the page's reader drops, or a historical message that reads otherwise than before
test('[2271-9b2631] the reply travels journal → messagesOf → messages.json with its text, time and link; a message without one reads with nulls', async () => {
  const f = folder();
  for (const row of [said(2294, 'c1d2e3f4a5b6'), receipt(2294, 'c1d2e3f4a5b6'), said(2294, 'd1e2f3a4b5c6', 'An old message.')]) {
    await f.box.put(fileOf(row));
    await take(f);
  }
  assert.ok((await reply({ train: 2294, id: 'c1d2e3f4a5b6', text: ANSWER, box: f.box, post: URL_OF, now: new Date(ANSWERED) })).ok);
  await take(f);
  const served = JSON.parse(JSON.stringify({ train: 2294, messages: await messagesOf({ train: 2294, box: f.box }) }));
  const shown = served.messages.map((m) => [m.id, m.text, m.read_at, m.reply_text, m.replied_at, m.reply_url]);
  assert.deepEqual(shown.sort(), [
    ['c1d2e3f4a5b6', ASKED, READ, ANSWER, ANSWERED, URL_OF(2294)],
    ['d1e2f3a4b5c6', 'An old message.', null, null, null, null],
  ]);
  const status = await run(['--status', 'c1d2e3f4a5b6'], { box: f.box });
  assert.match(String(status.out), /· read 2026-12-09 14:05 UTC · answered 2026-12-09 14:59 UTC \(https:\/\/github\.com\/\S+#issuecomment-1234567\): "как там дела с поездом\?"$/);
});
