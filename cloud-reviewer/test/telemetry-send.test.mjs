import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { PROCESSED, REJECTED } from '../../lib/inbox.mjs';
import { ENV_FILE, loadSettings } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { ingestLine, STAMP, telemetryLine } from '../../train/ingest.mjs';
import { stateFile } from '../../train/signal.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';
import { telemetryStep } from '../../train/setup/steps/70-telemetry.mjs';
import { carKey, FIELDS, machineFile, main, outboxDir, RECEIPTS, sampleText, setupOf, telemetryStatus, tokenFile, validateTelemetry } from '../../quality/telemetry.mjs';
import { underNext, V1_CAR } from './fixtures/telemetry-v1/next.mjs';

const URL_ = 'https://stand-in.test/v1/';
const DEPLOYMENT = 'sendtest';
const NOW = Date.parse('2026-11-04T08:00:00Z');
const DAY = '2026-11-04';
const ENV = { ...process.env, RT_TELEMETRY: 'on', RT_TELEMETRY_URL: URL_, RT_DEPLOYMENT: DEPLOYMENT };
const SAMPLE = JSON.parse(sampleText(setupOf(true)));
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const key = (c) => c.repeat(64);

/** The receiver's routes, each answering its statuses in turn and then its last; 0 is no answer. Health answers `health`, apart from `calls`; null is no answer. */
function receiver({ register = [201], cars = [202], revoke = [200], health = { ok: true, version: rtVersion(), supported: FIELDS.supported } } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const left = { register: [...register], cars: [...cars], revoke: [...revoke] };
  const calls = [];
  const healths = [];
  const fetchImpl = async (url, init = {}) => {
    const route = new URL(String(url)).pathname.replace('/v1/', '');
    if (route === 'health') {
      healths.push(init.method ?? 'GET');
      if (!health) throw new TypeError('fetch failed');
      return Response.json(health);
    }
    calls.push({ route, auth: init.headers.authorization ?? null, body: String(init.body) });
    const status = left[route].length > 1 ? left[route].shift() : left[route][0];
    if (!status) throw new TypeError('fetch failed');
    const body = status === 201 ? { token } : status === 400 ? { error: 'invalid', fields: ['car.prs'] } : { error: 'stand-in' };
    return new Response(JSON.stringify(body), { status });
  };
  return { token, calls, healths, fetchImpl, routes: () => calls.map((c) => c.route) };
}
function queue(home, keys) {
  const dir = outboxDir({ home, deployment: DEPLOYMENT });
  fs.mkdirSync(dir, { recursive: true });
  for (const k of keys) fs.writeFileSync(path.join(dir, `telemetry-car.${k}.json`), `${JSON.stringify({ ...SAMPLE, car_key: k }, null, 2)}\n`);
  return dir;
}
async function run(argv, { home, fetchImpl, env = ENV }) {
  let said = '';
  const code = await main(argv, { out: (s) => (said += s), err: (s) => (said += s), now: NOW, home, env, fetchImpl });
  return { code, said };
}
const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name));
const receipts = (dir) => fs.readFileSync(path.join(dir, RECEIPTS), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// protects: an outbox file lost, sent twice or kept against the receiver's answer, and the token leaking into any output or file
test('--send registers, then claims on 202 and 409, rejects on 400, keeps on 503 and stops on 401; the token is in its own file alone', async () => {
  const home = tmp('telemetry-send-');
  const r = receiver({ cars: [202, 409, 400, 503, 401] });
  const dir = queue(home, ['a', 'b', 'c', 'd'].map(key));
  const first = await run(['--send'], { home, fetchImpl: r.fetchImpl });
  assert.equal(first.code, 1, first.said);
  assert.match(first.said, /^telemetry: registered: this machine's token is in \S+telemetry-sendtest\.token \(mode 600\), never shown$/m);
  assert.match(first.said, /^telemetry: 1 taken, 1 taken before, 1 refused \(\S+\), stopped, 1 left for the next day: the receiver did not answer \(503\)$/m);
  assert.deepEqual(fs.readdirSync(path.join(dir, PROCESSED)).sort(), [`telemetry-car.${key('a')}.json`, `telemetry-car.${key('b')}.json`]);
  assert.deepEqual(fs.readdirSync(path.join(dir, REJECTED)).sort(), [`telemetry-car.${key('c')}.json`, `telemetry-car.${key('c')}.json.reason.txt`]);
  assert.match(fs.readFileSync(path.join(dir, REJECTED, `telemetry-car.${key('c')}.json.reason.txt`), 'utf8'), /^the receiver refused: car\.prs$/m);
  assert.ok(fs.existsSync(path.join(dir, `telemetry-car.${key('d')}.json`)), 'the 503 leaves it for the next day');
  assert.deepEqual(receipts(dir), [{ car_key: key('a'), answer: 202, day: DAY }, { car_key: key('b'), answer: 409, day: DAY }]);

  const second = await run(['--send'], { home, fetchImpl: r.fetchImpl });
  assert.equal(second.code, 1);
  assert.match(second.said, /^telemetry: stopped, 1 left for the next day: this machine's token is unknown or revoked: --register$/m);
  assert.ok(fs.existsSync(path.join(dir, `telemetry-car.${key('d')}.json`)), 'the 401 keeps it too');
  assert.deepEqual(r.routes(), ['register', 'cars', 'cars', 'cars', 'cars', 'cars']);
  assert.deepEqual([...new Set(r.calls.map((c) => c.auth))], [null, `Bearer ${r.token}`], 'the token only in the cars calls, in their header');
  assert.equal(r.calls[1].body, JSON.stringify({ ...SAMPLE, car_key: key('a') }), 'the envelope as one line, nothing added');

  const file = tokenFile({ home, deployment: DEPLOYMENT });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  for (const f of filesUnder(home)) assert.equal(fs.readFileSync(f, 'utf8').includes(r.token), f === file, f);
  for (const text of [first.said, second.said]) assert.ok(!text.includes(r.token));
});

// protects: the status source told of an export or send never recorded, or handed the salt or the token (#1111)
test('#1111 a send records its attempt and outcome, by whoever ran it; telemetryStatus reads them, the receipts and each car, and never a secret', async () => {
  const home = tmp('telemetry-status-');
  const settings = loadSettings({ env: ENV });
  const salt = 'f'.repeat(64);
  const cars = [{ repo: 'o/r', car_issue: 71, train_issue: 70, state: 'MERGED' }, { repo: 'o/r', car_issue: 72, train_issue: 70, state: 'MERGED' }, { repo: 'o/r', car_issue: 73, train_issue: 70, state: 'OPEN' }];
  const dir = queue(home, [carKey(salt, 'o/r', 71)]);
  const unread = telemetryStatus({ home, settings, cars, now: new Date(NOW) });
  assert.deepEqual([unread.consent, unread.pending, unread.export, unread.send, unread.receipts, unread.salted, unread.cars], ['on', 1, null, null, null, false, []]);
  assert.match(unread.unrecorded, /no outcomes\.json in .*: no export or send has recorded its outcome here yet/);
  fs.mkdirSync(path.dirname(machineFile(home, DEPLOYMENT, 'salt')), { recursive: true });
  fs.writeFileSync(machineFile(home, DEPLOYMENT, 'salt'), `${salt}\n`);
  fs.writeFileSync(path.join(dir, 'stamp'), '2026-11-04T07:59:00.000Z\n');
  const r = receiver();
  assert.equal(await main(['--send'], { out: () => {}, err: () => {}, now: NOW, home, env: ENV, fetchImpl: r.fetchImpl, by: 'schedule', clock: () => new Date(NOW + 1000) }), 0);
  const read = telemetryStatus({ home, settings, cars, now: new Date(NOW) });
  assert.deepEqual(read.send, { attempted_at: '2026-11-04T08:00:00.000Z', finished_at: '2026-11-04T08:00:01.000Z', by: 'schedule', outcome: 'ok', code: 0, line: '1 taken' });
  assert.deepEqual([read.pending, read.receipts, read.unrecorded, read.export, read.scheduled_at, read.salted], [0, { taken: 1, newest_day: DAY }, null, null, '2026-11-04T07:59:00.000Z', true]);
  assert.deepEqual(read.cars, [{ train: 70, car: 71, ack: 'taken' }, { train: 70, car: 72, ack: 'waiting' }]);
  const text = JSON.stringify(read);
  for (const secret of [salt, r.token]) assert.ok(!text.includes(secret));
  assert.equal(fs.readdirSync(dir).includes('outcomes.json'), true);
});

// protects: [1810-fb0255] a send or an export killed mid-run read as running for good
test('[1810-fb0255] an attempt left running by a process that is gone reads interrupted; one whose process still runs reads running', async () => {
  const home = tmp('telemetry-killed-');
  const settings = loadSettings({ env: ENV });
  const dir = queue(home, [key('a')]);
  const r = receiver();
  let during = null;
  const watching = async (url, init) => {
    during ??= JSON.parse(fs.readFileSync(path.join(dir, 'outcomes.json'), 'utf8')).send;
    return r.fetchImpl(url, init);
  };
  assert.equal((await run(['--send'], { home, fetchImpl: watching })).code, 0);
  assert.deepEqual([during.outcome, during.pid], ['running', process.pid]);
  assert.equal(telemetryStatus({ home, settings }).send.outcome, 'ok');

  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  const attempt = { attempted_at: '2026-11-04T08:00:00.000Z', finished_at: null, by: 'schedule', outcome: 'running', code: null, line: null };
  fs.writeFileSync(path.join(dir, 'outcomes.json'), JSON.stringify({ send: { ...attempt, pid: gone }, export: { ...attempt, pid: process.pid } }));
  const read = telemetryStatus({ home, settings });
  assert.deepEqual([read.send, read.export], [{ ...attempt, outcome: 'interrupted' }, attempt]);
  fs.writeFileSync(path.join(dir, 'outcomes.json'), JSON.stringify({ send: attempt }));
  assert.equal(telemetryStatus({ home, settings }).send.outcome, 'interrupted', 'an attempt that recorded no process cannot be running');
});

// protects: a car the receiver took posted again every day, and a file the receiver would refuse posted at all
test('--send posts no car unchanged since its claim, and rejects here what validateTelemetry refuses', async () => {
  const home = tmp('telemetry-same-');
  const r = receiver();
  const dir = queue(home, [key('a')]);
  assert.equal((await run(['--send'], { home, fetchImpl: r.fetchImpl })).code, 0);
  queue(home, [key('a')]);
  fs.writeFileSync(path.join(dir, `telemetry-car.${key('e')}.json`), JSON.stringify({ ...SAMPLE, car_key: key('e'), title: 'MARKER-TITLE' }));
  const again = await run(['--send'], { home, fetchImpl: r.fetchImpl });
  assert.match(again.said, /^telemetry: 1 unchanged since taken, not sent again, 1 refused \(\S+\)$/m);
  assert.match(fs.readFileSync(path.join(dir, REJECTED, `telemetry-car.${key('e')}.json.reason.txt`), 'utf8'), /^refused here: "title": is no field of fields\.json/);
  assert.deepEqual(r.routes(), ['register', 'cars']);
  assert.equal(receipts(dir).length, 1);
});

// protects: an outbox an update left behind refused by the updated client's newer profile
test('after an update to the next version, a v1 car queued before it is posted as it is and taken once, the next send reads it as unchanged; a v outside supported is refused here', async () => {
  const home = tmp('telemetry-update-');
  const r = receiver();
  const dir = queue(home, []);
  const queued = `${JSON.stringify(V1_CAR, null, 2)}\n`;
  const name = `telemetry-car.${V1_CAR.car_key}.json`;
  fs.writeFileSync(path.join(dir, name), queued);
  fs.writeFileSync(path.join(dir, `telemetry-car.${key('f')}.json`), JSON.stringify({ ...V1_CAR, car_key: key('f'), v: 9 }));
  const supported = [...FIELDS.supported, FIELDS.v + 1];
  await underNext(FIELDS, async () => {
    const first = await run(['--send'], { home, fetchImpl: r.fetchImpl });
    assert.match(first.said, /^telemetry: 1 taken, 1 refused \(\S+\)$/m);
    fs.writeFileSync(path.join(dir, name), queued);
    const second = await run(['--send'], { home, fetchImpl: r.fetchImpl });
    assert.match(second.said, /^telemetry: 1 unchanged since taken, not sent again$/m);
  });
  assert.deepEqual(r.calls.filter((c) => c.route === 'cars').map((c) => JSON.parse(c.body)), [V1_CAR]);
  assert.equal(fs.readFileSync(path.join(dir, REJECTED, `telemetry-car.${key('f')}.json.reason.txt`), 'utf8').split('\n')[0], `refused here: v: is not a supported version (${supported.join(', ')})`);
  assert.deepEqual(receipts(dir).map((x) => x.car_key), [V1_CAR.car_key]);
});

// protects: #956 D4 a v2 envelope or registration sent to a receiver that takes only v1, or v1 kept once it lists 2
test('--send asks the health first: listing only 1, or none, it registers and posts v1; listing 2, v2; listing 3, v3 as queued; no answer sends nothing', async () => {
  const v3 = { ...SAMPLE, car_key: key('a') };
  assert.deepEqual([v3.v, Object.hasOwn(v3, 'errors')], [3, true]);
  const sent = async (health) => {
    const home = tmp('telemetry-wire-');
    queue(home, [key('a')]);
    const r = receiver({ health });
    const { code, said } = await run(['--send'], { home, fetchImpl: r.fetchImpl });
    assert.equal(code, 0, said);
    assert.deepEqual([r.routes(), r.healths], [['register', 'cars'], ['GET']]);
    return [JSON.parse(r.calls[0].body).v, JSON.parse(r.calls[1].body)];
  };
  const older = { ok: true, version: '0.7.25' };
  for (const health of [{ ...older, supported: [1] }, older]) {
    const [registered, car] = await sent(health);
    assert.deepEqual([registered, car.v, Object.hasOwn(car, 'errors'), validateTelemetry(car)], [1, 1, false, []], JSON.stringify(health));
    assert.deepEqual({ ...car, v: 3, errors: v3.errors }, v3, 'nothing else changed');
  }
  assert.deepEqual(await sent({ ...older, supported: [1, 2] }), [2, { ...v3, v: 2 }]);
  assert.deepEqual(await sent({ ...older, supported: [1, 2, 3] }), [3, v3]);
  const home = tmp('telemetry-wire-');
  const dir = queue(home, [key('a')]);
  const down = receiver({ health: null });
  const { code, said } = await run(['--send'], { home, fetchImpl: down.fetchImpl });
  assert.equal(code, 1);
  assert.match(said, /^telemetry: nothing sent: the receiver's health did not answer; the outbox stays as it is, for the next day$/m);
  assert.deepEqual([down.calls, fs.existsSync(path.join(dir, `telemetry-car.${key('a')}.json`))], [[], true], 'no registration, no car, the file kept');
});

// protects: a send or a registration while RT_TELEMETRY is off, the system's default
test('--send and --register under RT_TELEMETRY=off, the default, say so and call nothing', async () => {
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('telemetry'), 'off');
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('telemetryUrl'), 'https://telemetry.rational.delivery/v1/');
  const home = tmp('telemetry-off-');
  const r = receiver();
  queue(home, [key('a')]);
  for (const argv of [['--send'], ['--register']]) {
    const { code, said } = await run(argv, { home, fetchImpl: r.fetchImpl, env: { ...ENV, RT_TELEMETRY: 'off' } });
    assert.equal(code, 1);
    assert.match(said, /^telemetry: RT_TELEMETRY is off, so nothing is sent/);
  }
  assert.deepEqual(r.calls, []);
  assert.equal((await run(['--send', '--days', '3'], { home, fetchImpl: r.fetchImpl })).code, 64);
});

// protects: a revoked token left on disk, a token kept when the receiver did not answer, and a reset keeping the old salt
test('--revoke removes the token once the receiver drops it, keeps it when it does not answer; --reset makes a new salt and registers', async () => {
  const home = tmp('telemetry-revoke-');
  const file = tokenFile({ home, deployment: DEPLOYMENT });
  const r = receiver({ register: [201], revoke: [0, 200] });
  assert.equal((await run(['--register'], { home, fetchImpl: r.fetchImpl })).code, 0);
  const kept = await run(['--revoke'], { home, fetchImpl: r.fetchImpl });
  assert.equal(kept.code, 1);
  assert.match(kept.said, /^telemetry: not revoked: the receiver did not answer; the token stays, for --revoke again$/m);
  assert.ok(fs.existsSync(file));
  assert.equal((await run(['--revoke'], { home, fetchImpl: r.fetchImpl, env: { ...ENV, RT_TELEMETRY: 'off' } })).code, 0, 'revoking needs no consent');
  assert.ok(!fs.existsSync(file));
  assert.match((await run(['--revoke'], { home, fetchImpl: r.fetchImpl })).said, /^telemetry: no token on this machine: nothing to revoke$/m);

  const salt = path.join(home, '.config', 'rt-train', `telemetry-${DEPLOYMENT}.salt`);
  fs.mkdirSync(path.dirname(salt), { recursive: true });
  fs.writeFileSync(salt, `${'0'.repeat(64)}\n`, { mode: 0o600 });
  assert.equal((await run(['--register'], { home, fetchImpl: r.fetchImpl })).code, 0);
  const reset = await run(['--reset'], { home, fetchImpl: r.fetchImpl });
  assert.equal(reset.code, 0, reset.said);
  assert.match(reset.said, /revoked; .* is removed.*\ntelemetry: a new salt: every car has a new key from now on\ntelemetry: registered: /);
  assert.match(fs.readFileSync(salt, 'utf8'), /^(?!0{64})[0-9a-f]{64}\n$/);
  assert.deepEqual(r.routes(), ['register', 'revoke', 'revoke', 'register', 'revoke', 'register']);
});

// protects: [1810-43ff25] a reset outbox still reporting the export and send from before the reset
test('[1810-43ff25] --reset removes outcomes.json, so the status reports no earlier export or send', async () => {
  const home = tmp('telemetry-reset-outcomes-');
  const settings = loadSettings({ env: ENV });
  const r = receiver();
  queue(home, [key('a')]);
  assert.equal((await run(['--send'], { home, fetchImpl: r.fetchImpl })).code, 0);
  assert.equal(telemetryStatus({ home, settings }).send.outcome, 'ok');
  const reset = await run(['--reset'], { home, fetchImpl: r.fetchImpl });
  assert.equal(reset.code, 0, reset.said);
  const after = telemetryStatus({ home, settings });
  assert.deepEqual([after.send, after.export], [null, null]);
  assert.match(after.unrecorded, /^no outcomes\.json in /);
});

/** A product with an empty rational-trains.env and the step beside a second one, as a whole run has. */
function product(r, extra = {}) {
  const root = tmp('telemetry-step-');
  spawnSync('git', ['-C', root, 'init', '-q']);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  fs.writeFileSync(path.join(root, ENV_FILE), '', { mode: 0o600 });
  const env = { RT_TELEMETRY_URL: URL_, RT_DEPLOYMENT: DEPLOYMENT, RT_GCP_PROJECT: 'example-project', ...extra };
  const said = [];
  const io = { root, home: root, env, dryRun: false, tty: false, run: () => ({ status: 0, stdout: '', stderr: '' }), gh: () => assert.fail('gh was asked'), say: (l) => said.push(l), ask: async () => false, settings: () => loadSettings({ env, root, localDir: null, repoRoot: root }) };
  const other = { id: 'other', title: 'Another step', detect: () => ({}), questions: () => [], apply: () => ({ lines: [], status: 0 }) };
  const go = async (argv = []) => {
    said.length = 0;
    const status = await wizard(argv, { io, steps: [telemetryStep({ fetchImpl: r.fetchImpl }), other] });
    return { status, text: said.join('\n'), file: fs.readFileSync(path.join(root, ENV_FILE), 'utf8') };
  };
  const answer = (answers) => {
    const file = path.join(root, 'answers.json');
    fs.writeFileSync(file, JSON.stringify(answers));
    return ['--answers', file];
  };
  return { root, go, answer, token: () => tokenFile({ home: root, deployment: DEPLOYMENT }) };
}

// protects: the consent's wording, its example and its default, and a yes or a no written as anything but the setting it is
test("the wizard's question names Omicron, says anonymous, shows --sample's envelope and --print; yes writes on and registers, no writes off", async () => {
  const r = receiver();
  const p = product(r);
  const plan = JSON.parse((await p.go(['--plan', '--json'])).text);
  const [question] = plan.steps[0].questions;
  let sample = '';
  assert.equal(await main(['--sample'], { out: (s) => (sample += s), err: () => {} }), 0);
  assert.equal(question.name, 'telemetry.sync');
  assert.equal(question.default, 'yes');
  assert.match(question.text, /^Sync run data with Omicron Software P\.S\.A\.\? Omicron Software P\.S\.A\., who make Rational Trains, would receive anonymous numbers about each car your trains finish: /);
  assert.match(question.text, /Never your code, file names, repository name, issue titles or any other text\. One car looks like this:\n\{/);
  assert.ok(question.text.includes(`:\n${sample}To see exactly what would leave this machine at any time: \`node ${systemPrefix()}quality/telemetry.mjs --print\`. You can turn it off later: \`node ${systemPrefix()}train/setup/wizard.mjs --only telemetry\` asks again.`));

  const yes = await p.go(p.answer({ 'telemetry.sync': 'yes' }));
  assert.equal(yes.status, 0, yes.text);
  assert.match(yes.file, /^RT_TELEMETRY=on$/m);
  assert.match(yes.text, /^✅ registered: this machine's token is in \S+ \(mode 600\), never shown$/m);
  assert.equal(fs.statSync(p.token()).mode & 0o777, 0o600);
  const running = String(rtVersion());
  assert.deepEqual(JSON.parse(r.calls[0].body), { v: FIELDS.v, rt_version: running.split('.').length === 3 ? running : null, os: SAMPLE.setup.os }, '#2556: four parts are sent as null');
  const whole = JSON.parse((await p.go(['--plan', '--json'])).text).steps[0];
  assert.deepEqual([whole.questions, whole.settled], [[], [{ name: 'telemetry.sync', by: 'RT_TELEMETRY=on' }]], 'a whole run asks again only with --only telemetry, and shows the value kept');
  assert.ok((await p.go(['--only', 'telemetry', '--plan'])).text.includes('telemetry.sync'));

  const n = receiver();
  const q = product(n);
  const no = await q.go(q.answer({ 'telemetry.sync': 'no' }));
  assert.equal(no.status, 0, no.text);
  assert.match(no.file, /^RT_TELEMETRY=off$/m);
  assert.ok(!fs.existsSync(q.token()));
  assert.deepEqual(n.calls, [], 'no registers nothing');

  const o = receiver();
  const optedOut = product(o, { RT_TELEMETRY: 'off' });
  fs.writeFileSync(path.join(optedOut.root, ENV_FILE), 'RT_TELEMETRY=on\n');
  const kept = await optedOut.go();
  assert.match(kept.text, /^➖ telemetry is off in your shell's environment, which wins over rational-trains\.env, so nothing is registered: `unset RT_TELEMETRY` there, then run this step again$/m);
  assert.deepEqual(o.calls, [], "the environment's off wins over the file's on");
});

// protects: telemetry turned on, or this machine registered, without the person's answer
test('telemetry.sync unanswered, by a bare run, an answers file without it or --only telemetry, writes no RT_TELEMETRY and calls nothing', async () => {
  const r = receiver();
  const p = product(r);
  for (const argv of [[], p.answer({}), ['--only', 'telemetry']]) {
    const open = await p.go(argv);
    assert.equal(open.status, 0, open.text);
    assert.equal(open.file, '', JSON.stringify(argv));
    assert.match(open.text, /^➖ telemetry: not answered yet, so nothing is written and nothing registered; the next run asks, or `node \S*train\/setup\/wizard\.mjs --only telemetry` alone$/m);
  }
  assert.ok((await p.go(['--plan'])).text.includes('telemetry.sync'), 'a whole run asks it again');
  fs.writeFileSync(path.join(p.root, ENV_FILE), 'RT_TELEMETRY=off\n');
  assert.equal((await p.go(['--only', 'telemetry'])).file, 'RT_TELEMETRY=off\n', 'an off stays off');
  assert.ok(!fs.existsSync(p.token()));
  assert.deepEqual(r.calls, []);
});

// protects: a receiver's outage failing the wizard, or a registration that waited never made
test('a 503 to register: yes writes on and no token, without a ❌; the next --send registers once and then sends', async () => {
  const r = receiver({ register: [503, 201], cars: [202] });
  const p = product(r);
  const yes = await p.go(p.answer({ 'telemetry.sync': 'yes' }));
  assert.equal(yes.status, 0, yes.text);
  assert.match(yes.file, /^RT_TELEMETRY=on$/m);
  assert.match(yes.text, /^➖ registration waits: the receiver did not answer; the daily send registers first$/m);
  assert.ok(!fs.existsSync(p.token()));
  const dir = queue(p.root, [key('a')]);
  const sent = await run(['--send'], { home: p.root, fetchImpl: r.fetchImpl });
  assert.equal(sent.code, 0, sent.said);
  assert.deepEqual(r.routes(), ['register', 'register', 'cars']);
  assert.deepEqual(receipts(dir), [{ car_key: key('a'), answer: 202, day: DAY }]);
  const waits = receiver({ register: [0] });
  const home = tmp('telemetry-waits-');
  queue(home, [key('b')]);
  const left = await run(['--send'], { home, fetchImpl: waits.fetchImpl });
  assert.match(left.said, /registration waits: .*\ntelemetry: nothing sent: the outbox stays as it is, for the next day$/m);
  assert.deepEqual(waits.routes(), ['register']);
});

// protects: the tick sending under the default off, or more than once a day, or a failure stopping the tick
test("the tick's third part: nothing under off, --export then --send once a day under on, and it never throws", async () => {
  const home = tmp('telemetry-tick-');
  const tick = { ...ENV, RT_QUALITY_OFF: '0' };
  const ran = [];
  const runs = async (argv, o = {}) => {
    ran.push(argv);
    if (argv[0] === '--send') o.out?.('telemetry: 2 taken\n');
    return 0;
  };
  for (const env of [{ ...tick, RT_TELEMETRY: 'off' }, (({ RT_TELEMETRY, ...rest }) => rest)(tick), { ...ENV, RT_QUALITY_OFF: '1' }]) {
    assert.equal(await telemetryLine({ env, home, now: NOW, run: runs }), null);
  }
  assert.deepEqual(ran, [], 'off sends nothing');
  assert.equal(await telemetryLine({ env: tick, home, now: NOW, run: runs }), 'telemetry: 2 taken');
  assert.deepEqual(ran, [['--export'], ['--send']]);
  assert.equal(fs.readFileSync(path.join(outboxDir({ home, deployment: DEPLOYMENT }), STAMP), 'utf8'), `${new Date(NOW).toISOString()}\n`);
  assert.equal(await telemetryLine({ env: tick, home, now: NOW + 23 * 3_600_000, run: runs }), null, 'once a day');
  const failing = async (argv) => Promise.reject(new Error(argv[0] === '--export' ? 'the journal did not answer' : 'disk full'));
  assert.equal(await telemetryLine({ env: tick, home, now: NOW + 25 * 3_600_000, run: failing }), 'telemetry: nothing sent (disk full); the tick goes on');
  assert.equal(await ingestLine({ inbox: async () => 'inbox: 1 appended', inputs: async () => null, telemetry: async () => 'telemetry: 1 taken' }), 'inbox: 1 appended; telemetry: 1 taken');
});

// protects: a rehearsal waiting a day for its first receipt, and a reinstall inheriting the old install's stamp
test('the tick exports again before the day is out after an arrival newer than the stamp, or once the token is newer than the stamp', async () => {
  const home = tmp('telemetry-arrival-');
  const tick = { ...ENV, RT_QUALITY_OFF: '0' };
  const ran = [];
  const runs = async (argv) => (ran.push(argv[0]), 0);
  const signal = stateFile(stateDir(home, DEPLOYMENT));
  const arrive = (at) => {
    fs.mkdirSync(path.dirname(signal), { recursive: true });
    fs.writeFileSync(signal, JSON.stringify({ arrivals: { 611: { line: 'x', at: new Date(at).toISOString(), notifiedAt: null } } }));
  };
  const line = (now) => telemetryLine({ env: tick, home, now, run: runs });
  assert.equal(await line(NOW), 'telemetry: ');
  arrive(NOW - 3_600_000);
  assert.equal(await line(NOW + 3_600_000), null, 'an arrival before the stamp');
  arrive(NOW + 2 * 3_600_000);
  assert.equal(await line(NOW + 3 * 3_600_000), 'telemetry: ', 'an arrival after the stamp');
  assert.equal(await line(NOW + 4 * 3_600_000), null, 'that arrival only once');
  const token = tokenFile({ home, deployment: DEPLOYMENT });
  fs.mkdirSync(path.dirname(token), { recursive: true });
  fs.writeFileSync(token, 'stand-in\n');
  fs.utimesSync(token, new Date(NOW + 5 * 3_600_000), new Date(NOW + 5 * 3_600_000));
  assert.equal(await line(NOW + 6 * 3_600_000), 'telemetry: ', 'a stamp older than the token');
  assert.equal(await line(NOW + 7 * 3_600_000), null);
  assert.deepEqual(ran, ['--export', '--send', '--export', '--send', '--export', '--send']);
  const later = (NOW + 31 * 3_600_000 + 60_000.5) / 1000;
  const registers = async (argv) => (argv[0] === '--send' && fs.utimesSync(token, later, later), 0);
  assert.equal(await telemetryLine({ env: tick, home, now: NOW + 31 * 3_600_000, run: registers }), 'telemetry: ');
  assert.equal(await line(NOW + 32 * 3_600_000), null, 'a token the send registered is no reinstall');
});
