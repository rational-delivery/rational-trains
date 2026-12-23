import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { main } from '../../train/setup/wizard.mjs';
import { proofStep } from '../../train/setup/steps/95-proof.mjs';

const OFF = { RT_APP_DIR: '.', RT_LINT: 'none', RT_FORMAT_CHECK: 'none', RT_TYPECHECK: 'none', RT_STATIC_BASELINES: 'none' };
const ON = { RT_LINT: 'cmd:true', RT_FORMAT_CHECK: 'cmd:true', RT_TYPECHECK: 'cmd:true', RT_ANALYSIS_CLASSES: 'classes.json' };
const TOPIC = 'fixture-finale-private-topic';

async function finale(t, { train = false, checks = false, command = null, topic = false, green = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-finale-2104-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.config/rt-train'), { recursive: true });
  if (topic) fs.writeFileSync(path.join(home, '.config/rt-train/notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  const env = { ...process.env, ...OFF, ...(checks ? ON : {}), HOME: home, NTFY_TOPIC: TOPIC };
  delete env.WATCHDOG_NOTIFY_CMD;
  if (command) env.WATCHDOG_NOTIFY_CMD = command;
  fs.writeFileSync(path.join(root, 'classes.json'), JSON.stringify(Object.fromEntries(ANALYSIS_CLASSES.map((c) => [c.id, { inapplicable: 'a fixture' }]))));
  const settings = loadSettings({ env, root, repoRoot: root, localDir: null });
  const said = [];
  const io = {
    root, home, env, dryRun: false, tty: false,
    settings: () => settings,
    say: (text) => said.push(text),
    run: () => assert.fail('declining or reading an arrived proof executes no command'),
    gh: () => assert.fail('declining or reading an arrived proof needs no GitHub request'),
    ask: async () => assert.fail('the proof answer is already supplied'),
  };
  const step = proofStep({
    check: async () => green ? [] : [{ label: 'a red check' }],
    read: (sql) => train && sql.includes('trains_latest') ? [{ train_issue: 42, state: 'arrived', version: '0.5.4' }] : [],
  });
  const status = await main(['--only', 'proof'], { io, steps: [step], answers: { 'proof.car': 'no' } });
  assert.equal(status, 0, said.join('\n'));
  return said.join('\n');
}

test('[2104-c81c74] --only proof with a green check and no proof car still prints the install finale and off checks', async (t) => {
  const text = await finale(t);
  assert.match(text, /Rational Trains is installed and checked/);
  assert.doesNotMatch(text, /Train (?:null|42)|version .*released|proved: the train has arrived/);
  assert.match(text, /Off, so the trains neither pass nor fail them:/);
  assert.match(text, /: lint, format, typecheck, class:mutation, .*class:types \(`node \S*train\/deployment\.mjs --check` says why\)\./);
  assert.match(text, /Your first train puts a break-in car first that switches them on \(train-groom\)/);
  assert.match(text, /How to work from here:/);
  assert.match(text, /Enjoy building!/);
});

test('[2104-c81c74] no finale is printed while the installation check is red', async (t) => {
  const text = await finale(t, { green: false });
  assert.match(text, /not offered while the check reports/);
  assert.doesNotMatch(text, /Congratulations|Rational Trains is installed|Enjoy building!/);
});

for (const train of [false, true]) {
  test(`[2104-b617f6] the finale ${train ? 'after arrival' : 'without a train'} says pushes are off even with a topic in settings`, async (t) => {
    const text = await finale(t, { train, command: 'notify.sh' });
    assert.match(text, /pushes are off \(.*no NTFY_TOPIC in ~\/\.config\/rt-train\/notify\.env.*\):/);
    assert.match(text, /a train's start, stop and arrival reach no phone/);
    assert.match(text, /switch them on with node rational-trains\/train\/setup\/wizard\.mjs --only machine-install/);
    assert.ok(!text.includes(TOPIC), 'the topic stays private');
    assert.doesNotMatch(text, /notices to your phone:/);
  });

  test(`[2104-b617f6] the finale ${train ? 'after arrival' : 'without a train'} omits off lines when checks and pushes run`, async (t) => {
    const text = await finale(t, { train, checks: true, command: 'notify.sh', topic: true });
    assert.match(text, /Rational Trains is installed/);
    assert.doesNotMatch(text, /Off, so the trains neither pass nor fail them:|pushes are off|notices to your phone:/);
    if (train) assert.match(text, /Train 42 arrived, version 0\.5\.4 released/);
  });
}
