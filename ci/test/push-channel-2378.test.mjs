import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { arrivalStep } from '../../train/arrival.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { defaultIo, render, runChecks } from '../../train/doctor.mjs';
import { notifyCmd } from '../../train/notify.mjs';
import { NOTIFY_ENV } from '../../train/push-verdict.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';

const NOW = new Date('2026-12-13T10:00:00Z');
const LATER = new Date('2026-12-13T10:01:00Z');
const TRAIN = { number: 2378, kind: 'standard', shortName: 'One channel', version: '0.5.99' };
const REPO = { RT_REPO_OWNER: 'example-owner', RT_REPO_NAME: 'example-repo' };

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'push-channel-2378-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  writeUi({ notifications: 'all' }, home);
  return { home, file: path.join(home, 'signal.json') };
}

// The journal and transport are both stand-ins: no command can reach a phone.
function transport(env) {
  const rows = [];
  const calls = [];
  let status = 0;
  const send = (text) => notifyCmd(text, {
    env, repo: REPO, kind: 'arrival',
    journal: (batch) => rows.push(...batch),
    spawn: (cmd, args, options) => {
      // A fallback may probe tmux; this fixture has no running conductor.
      if (cmd !== 'sh' || args[0] !== '-c' || args[1] !== 'stand-in-push') return { status: 1, stdout: '', stderr: '' };
      calls.push({ cmd, args, text: options.input, severity: options.env.RT_NOTICE_SEVERITY });
      return { status };
    },
  });
  return { send, rows, calls, fail: () => { status = 1; }, recover: () => { status = 0; } };
}

function arrivalRunner(file, notify) {
  return (trains, now) => arrivalStep(trains, {
    post: true, file, notify, now, manualImpl: async () => false,
  });
}

test('[2378-7bc2f1] an arrival with no conductor or command stays undelivered and can reach a later channel', async (t) => {
  const { home, file } = fixture(t);
  const env = { HOME: home, PATH: process.env.PATH };
  const s = transport(env);
  const step = arrivalRunner(file, s.send);

  await step([TRAIN], NOW);
  assert.equal(s.calls.length, 0, 'there is neither a command nor a conductor in this isolated home');
  assert.ok(s.rows.length > 0, 'the undelivered notice is journalled');
  assert.ok(s.rows.every((row) => row.pushed !== true), 'no journal row claims delivery');
  const first = JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[TRAIN.number];
  assert.equal(first.notifiedAt, null, 'no successful delivery occurred: arrival delivery memory must remain incomplete');

  env.WATCHDOG_NOTIFY_CMD = 'stand-in-push';
  // The train need not appear in the next signal: its saved arrival still needs delivery.
  await step([], LATER);
  assert.equal(s.calls.length, 1, 'a newly available deployment channel takes the saved arrival');
  assert.equal(s.calls[0].text, first.line, 'the retry preserves the original notice');
  assert.equal(s.calls[0].severity, 'info');
  assert.equal(s.rows.at(-1).pushed, true);
  assert.equal(s.rows.at(-1).notification_id, s.rows[0].notification_id, 'delivery remains correlated with the original notice');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[TRAIN.number].notifiedAt, LATER.toISOString());

  await step([], new Date('2026-12-13T10:02:00Z'));
  assert.equal(s.calls.length, 1, 'successful delivery is remembered across ticks');
});

test('[2378-7bc2f1] a failed command leaves arrival delivery incomplete until a successful retry', async (t) => {
  const { home, file } = fixture(t);
  const s = transport({ HOME: home, PATH: process.env.PATH, WATCHDOG_NOTIFY_CMD: 'stand-in-push' });
  const step = arrivalRunner(file, s.send);
  s.fail();
  await step([TRAIN], NOW);
  assert.equal(s.calls.length, 1);
  assert.equal(s.rows.at(-1).pushed, false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[TRAIN.number].notifiedAt, null);
  s.recover();
  await step([], LATER);
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[0].text, s.calls[1].text);
  assert.equal(s.rows.at(-1).notification_id, s.rows[0].notification_id);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[TRAIN.number].notifiedAt, LATER.toISOString());
});

function doctor(home, command) {
  const settings = {
    get: (key) => key === 'notifyCommand' ? command : null,
    atLevel: (key, level) => key === 'notifyCommand' && level === 'local' ? command : null,
  };
  const io = defaultIo({
    env: { HOME: home, RT_PLATFORM_STANDIN: 'linux' }, root: home,
    settings: () => settings,
    run: () => ({ status: 1, stdout: '', stderr: '' }),
  });
  const check = CORE.find((c) => c.id === 'push');
  assert.ok(check, 'the doctor has its existing push check');
  return runChecks(io, [check]);
}

test('[2378-97c4dc] the doctor names every sender and the silent channels without exposing channel values', (t) => {
  const { home } = fixture(t);
  const topic = 'private-fixture-topic-2378';
  const token = 'private-fixture-token-2378';
  const file = path.join(home, ...NOTIFY_ENV);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `NTFY_TOPIC=${topic}\nNTFY_TOKEN=${token}\n`);

  // A topic alone cannot give this deployment a command or a capable conductor.
  const result = doctor(home, null);
  assert.equal(result.status, 0, 'optional push diagnostics do not fail the doctor');
  const output = render(result.checks).join('\n');
  assert.ok(!output.includes(topic) && !output.includes(token), 'the topic and token stay private');
  for (const sender of ['dispatcher', 'watchdog', 'arrival', 'conductor']) {
    assert.match(output, new RegExp(sender, 'i'), `the owner must be able to identify the ${sender}'s channel`);
  }
  assert.match(output, /silent|not pushed|no (?:push )?channel|unsupported|unavailable/i, 'the silent sender is explained');
});

test('[2378-97c4dc] a deployment command is diagnosed without requiring an unrelated ntfy topic', (t) => {
  const { home } = fixture(t);
  const command = 'stand-in-push --token private-command-value-2378';
  const result = doctor(home, command);
  const output = render(result.checks).join('\n');
  assert.ok(!output.includes('private-command-value-2378'), 'the command value stays private');
  assert.doesNotMatch(output, /no NTFY_TOPIC|NTFY_TOPIC.*(?:missing|not set)/i, 'an arbitrary deployment push command need not use ntfy');
  for (const sender of ['dispatcher', 'watchdog', 'arrival', 'conductor']) {
    assert.match(output, new RegExp(sender, 'i'), `the ${sender}'s selected channel is named`);
  }
});
