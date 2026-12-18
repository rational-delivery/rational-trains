// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { validate } from '../../lib/result-file.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ingestInbox } from '../../quality/ingest-inbox.mjs';
import { append, trainStateRow } from '../../quality/journal.mjs';
import { ownerBellFile } from '../../train/doorbell.mjs';
import { awaited, canSend, receipts, sendMessage } from '../../train/ops/core/messages.mjs';
import { profileFile } from '../../train/say.mjs';

const ROOT = systemRoot();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1940-'));
const PRODUCT = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1940-product-'));
const HOME = path.join(DIR, 'home');
const STATE = path.join(HOME, '.rational-trains');
const BOX = path.join(DIR, 'inbox');
const OP = 'op-1a2b3c4d';
const PAGE = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'index.html'), 'utf8');
for (const dir of [STATE, BOX]) fs.mkdirSync(dir, { recursive: true });
Object.assign(process.env, { HOME, DISPATCH_STATE_DIR: STATE, RT_GCP_PROJECT: 'none', RT_INBOX: `folder:${BOX}` });
delete process.env.RT_QUALITY_OFF;
fs.writeFileSync(profileFile(HOME), `${JSON.stringify({ id: OP })}\n`);

const files = () => fs.readdirSync(BOX).filter((n) => n.endsWith('.json')).sort();
const trainIs = (train, state) => append('trains', [trainStateRow({ train, state, source: 'test' })], { token: 'sqlite' });
const station = () => ingestInbox({ box: inbox(folderTransport(BOX), { warn: () => {} }), max: 20, cfg: config() });

/** @type {import('node:child_process').ChildProcess} */
let server;
let AT = '';
const OWN = () => AT.slice(0, -1);
/** The page's fetch: its own address, the Origin a browser sends with a POST. @param {string} origin */
const fromPage = (origin = OWN()) => (/** @type {string} */ u, /** @type {RequestInit} */ init) => fetch(new URL(u, AT), { ...init, headers: { ...init.headers, origin } });
const cardOf = async (train) => receipts((await (await fetch(`${AT}messages.json?train=${train}`)).json()).messages).map((m) => [m.id, m.state]);

before(async () => {
  await trainIs(7101, 'running');
  await trainIs(7102, 'arrived');
  await trainIs(7103, 'running');
  fs.mkdirSync(path.join(PRODUCT, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(PRODUCT, 'rational-trains', part), { recursive: true });
  const env = { ...process.env, RT_TODO_LIST: '', NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT ?? 'child', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` };
  server = spawn(process.execPath, [path.join(PRODUCT, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', PRODUCT, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  AT = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`no address in 30 s: ${out}`)), 30_000);
    const said = (/** @type {Buffer} */ d) => {
      out += d;
      const m = /Factory Center on (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    server.stdout?.on('data', said);
    server.stderr?.on('data', said);
    server.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
  });
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const gone = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await gone;
  }
  fs.rmSync(DIR, { recursive: true, force: true });
  if (!process.env.NODE_V8_COVERAGE) fs.rmSync(PRODUCT, { recursive: true, force: true });
});

// protects: a Send that is on with no running train or a blank text, a click that asks again, or one that writes its own file instead of say.mjs's
test('[1940-dd7be0] Send is on for a running train and a text, and its click puts exactly one owner message through say.mjs, with no second confirmation', async () => {
  const running = { n: 7101, state: 'running' };
  assert.deepEqual([canSend(running, 'Hold'), canSend(running, ' \n '), canSend(null, 'Hold'), canSend({ n: 7102, state: 'arrived' }, 'Hold')], [true, false, false, false]);
  assert.match(PAGE, /<button class="btn primary" id="send" disabled>Send to the conductor<\/button>/);
  assert.match(PAGE, /\$\('#send'\)\.disabled = sending \|\| !canSend\(r, \$\('#msg'\)\.value\);/);
  const click = /\$\('#send'\)\.onclick = async \(\) => \{([\s\S]*?)\n\};/.exec(PAGE)?.[1] ?? '';
  assert.match(click, /await sendMessage\(/);
  assert.doesNotMatch(click, /confirm\(|prompt\(|showModal|dialog/, 'the click is the confirmation');
  assert.match(click, /if \(sent\.ok && \$\('#msg'\)\.value === text\) \$\('#msg'\)\.value = '';/, 'a text typed while it was sending is kept (R1 C1)');

  const was = files();
  const sent = await sendMessage(fromPage(), 7101, 'Hold the release until the smoke is green.');
  assert.ok(sent.ok, JSON.stringify(sent));
  const added = files().filter((n) => !was.includes(n));
  assert.equal(added.length, 1, 'one file in the inbox');
  const file = JSON.parse(fs.readFileSync(path.join(BOX, added[0]), 'utf8'));
  assert.deepEqual(validate(file), []);
  const [row] = file.rows.owner_messages;
  assert.deepEqual([file.kind, file.producer, row.message_id, row.train_issue, row.text, row.sender, row.source], ['owner-message', 'say.mjs', sent.id, 7101, 'Hold the release until the smoke is green.', OP, 'factory-center']);
});

// protects: a message sent by another site, by a request with no Origin or no JSON body, to a train not running, or a read route that writes
test('[1940-6950c7] POST /say refuses another Origin, none, a missing or broken body and a train not running; the other routes write nothing', async () => {
  const was = files();
  const json = { 'content-type': 'application/json' };
  const body = JSON.stringify({ train: 7101, text: 'go on' });
  const post = (/** @type {Record<string, string>} */ headers, /** @type {string | null} */ b = body) => fetch(`${AT}say`, { method: 'POST', headers, body: b });
  const answers = [
    await post({ ...json, origin: 'http://elsewhere.example' }),
    await post({ ...json, origin: 'http://127.0.0.1:1' }),
    await post(json),
    await post({ origin: OWN() }),
    await post({ ...json, origin: OWN() }, null),
    await post({ ...json, origin: OWN() }, '{"train": 7101'),
    await post({ ...json, origin: OWN() }, JSON.stringify({ train: '7101', text: 'go on' })),
    await post({ ...json, origin: OWN() }, JSON.stringify({ train: 7102, text: 'go on' })),
    await post({ ...json, origin: OWN() }, JSON.stringify({ train: 7101, text: '   ' })),
  ];
  assert.deepEqual(answers.map((r) => r.status), [403, 403, 403, 400, 400, 400, 400, 409, 409]);
  assert.deepEqual(await answers[7].json(), { refused: "#7102 is arrived, not running: a message goes only to a running train's conductor" }, "say's own refusal");
  assert.deepEqual(await answers[8].json(), { refused: 'the message is empty' });
  assert.deepEqual(files(), was, 'no refused message reached the inbox');

  for (const [method, route] of [['GET', ''], ['GET', 'view.json'], ['GET', 'code.json'], ['GET', 'refresh'], ['GET', 'messages.json?train=7101'], ['GET', 'core/messages.mjs'], ['POST', 'refresh?mode=todo'], ['POST', 'train-quality?train=7101']]) {
    await (await fetch(`${AT}${route}`, { method, headers: { origin: OWN() } })).arrayBuffer();
  }
  assert.deepEqual(files(), was, 'no other route puts a file');
  assert.equal(fs.existsSync(ownerBellFile({ stateDir: STATE }, 7101)), false, 'and none rings a doorbell');
  const code = fs.readFileSync(path.join(ROOT, 'train', 'ops', 'server.mjs'), 'utf8');
  assert.equal(code.match(/\bawait say\(|\bsay\(\{/g)?.length, 1, "say.mjs's say() is its one write");
  assert.doesNotMatch(code, /\b(?:putResult|openInbox|append|appendRows|ringDoorbell|ownerMessageFile)\(|\.put\(/, 'never a second writer');
});

// protects: a card that cannot tell sent, rung and read apart, shows an older day's message, or loses them once its train is not running
test("[1940-ba7f46] a train's card shows each message of the last day as sent, rung or read, from owner_messages_latest's rows, running, arrived or closed", () => {
  const now = Date.parse('2026-12-03T12:00:00.000Z');
  const m = (/** @type {string} */ id, /** @type {string} */ sent, rung = null, read = null) => ({ id, text: `text ${id}`, sent_at: sent, rung_at: rung, read_at: read });
  const list = [m('c', '2026-12-03T11:00:00.000Z'), m('b', '2026-12-03T10:00:00.000Z', '2026-12-03T10:01:00.000Z'), m('a', '2026-12-03T09:00:00.000Z', '2026-12-03T09:01:00.000Z', '2026-12-03T09:20:00.000Z'), m('z', '2026-12-02T11:59:00.000Z', '2026-12-02T12:00:00.000Z', '2026-12-02T12:30:00.000Z')];
  assert.deepEqual(receipts(list, now).map((r) => [r.id, r.state, r.at]), [['c', 'sent', '2026-12-03T11:00:00.000Z'], ['b', 'rung', '2026-12-03T10:01:00.000Z'], ['a', 'read', '2026-12-03T09:20:00.000Z']]);
  assert.deepEqual([awaited(list, now), awaited(list.slice(2), now), awaited(null, now)], [true, false, false], 'asked again soon only while a receipt is to come');
  assert.match(PAGE, /\$\{saidHtml\(t\.n\)\}/, "#2273: every train's card, whatever its state; ci/test/owner-reply-page-2273.test.mjs draws arrived and closed ones");
  assert.match(PAGE, /receipts\(SAID\.list\)\.filter\(\(m\) => m\.train === n\)\.map\(\(m\) => \{[\s\S]*?`<div class="msg"[^`]*st-\$\{m\.state\}[^`]*>\$\{m\.state\} /);
  assert.match(PAGE, /fetch\('messages\.json\?recent'/);
  assert.doesNotMatch(PAGE, /not built yet|which is planned/, 'the hint and the fold say what the button does');
});

// protects: the doorbell path broken anywhere between the page's click and the card's "read"
test('[1940-d47a2f] page → inbox → station → doorbell → receipt → card on a temporary state folder and the SQLite journal', async () => {
  const sent = await sendMessage(fromPage(), 7103, 'Pause after the current car.');
  assert.ok(sent.ok, JSON.stringify(sent));
  const id = sent.ok ? sent.id : '';
  assert.deepEqual(await cardOf(7103), [[id, 'sent']], 'in the inbox, not taken yet');

  assert.ok((await station()).rung >= 1);
  assert.deepEqual(await cardOf(7103), [[id, 'rung']]);
  const rings = JSON.parse(fs.readFileSync(ownerBellFile({ stateDir: STATE }, 7103), 'utf8')).rings;
  assert.deepEqual(rings.map((/** @type {any} */ r) => [r.kind, r.id, r.sender]), [['owner', id, OP]]);

  const bell = spawnSync(path.join(ROOT, 'train', 'dispatch.sh'), ['--doorbell', '7103'], { env: process.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(bell.status, 0, bell.stderr);
  assert.match(bell.stdout, new RegExp(`- message ${id}, from ${OP}, sent at [^\\n]+:\\n  > Pause after the current car\\.`));
  assert.ok(files().length >= 1, 'its receipt is in the inbox');

  const took = await station();
  assert.deepEqual(took.rejected, []);
  assert.deepEqual(await cardOf(7103), [[id, 'read']], 'the card reads "read"');
});
