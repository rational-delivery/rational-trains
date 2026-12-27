import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentFile, labelOf, minutesOf, readAgent, renderAgent } from '../../lib/launchd.mjs';
import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { moveTickMinute, tagOf } from '../../train/dispatch-cron.mjs';
import { SCHEDULE, scheduleOf } from '../../lib/schedule.mjs';
import { MACHINE, TICK_READER } from '../../train/update-migrate.mjs';
import { settingsStep } from '../../train/update-trial.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-tick-2260-'));
const NIGHTLY = '17 3 * * * /x/nightly.sh  # rt nightly tests';
const tick = (deployment, schedule = SCHEDULE) => `${schedule} FOO=1 '/w/it s/train/dispatch.sh' --tick >> /l/d.log 2>&1  ${tagOf(deployment)}`;

/** A crontab that keeps its text in a file. @param {string} dir @param {string} text */
function fakeCrontab(dir, text) {
  const file = path.join(dir, 'tab');
  fs.writeFileSync(file, text);
  const bin = path.join(dir, 'crontab');
  fs.writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "-l" ]; then cat '${file}'; else cat > '${file}'; fi\n`, { mode: 0o755 });
  return { bin, read: () => fs.readFileSync(file, 'utf8') };
}

test('[2260-d31607] three deployments on one machine get three different minutes, the same on every install, every 20 minutes', () => {
  const names = [null, 'shop', 'rational-trains'];
  const minutes = names.map((d) => minutesOf(scheduleOf(d))[0]);
  assert.equal(new Set(minutes).size, 3, String(minutes));
  assert.deepEqual(names.map((d) => scheduleOf(d)), names.map((d) => scheduleOf(d)));
  assert.equal(scheduleOf(null), SCHEDULE);
  for (const d of names) {
    const m = minutesOf(scheduleOf(d));
    assert.deepEqual(m.slice(1).map((x, i) => x - m[i]), [20, 20]);
  }
});

test('[2260-e2d027] the update moves an installed 4-59/20 crontab line to its minute, its words and the nightly line kept, and runs again as a no-op', () => {
  const dir = tmp();
  const others = `${NIGHTLY}\n${tick(null)}\n${tick('other')}\n`;
  const tab = fakeCrontab(dir, `${others}${tick('shop')}\n`);
  const entry = MIGRATIONS.find((e) => e.machine.includes('tick-minute'));
  assert.equal(entry?.version, '0.8.7');
  assert.deepEqual(MIGRATIONS.filter((e) => e.version === entry?.version).flatMap((e) => e.machine), ['tick-minute', 'journal-pull'], "#2261's after it");
  const env = { DISPATCH_CRONTAB: tab.bin, [TICK_READER]: '1' };
  const dry = MACHINE['tick-minute']({ home: dir, deployment: 'shop', env, dry: true });
  assert.match(String(dry), /would move/);
  assert.equal(tab.read(), `${others}${tick('shop')}\n`);
  const said = MACHINE['tick-minute']({ home: dir, deployment: 'shop', env });
  assert.equal(said, `moved the crontab's tick line to ${scheduleOf('shop')}`);
  assert.equal(tab.read(), `${others}${tick('shop', scheduleOf('shop'))}\n`);
  assert.match(String(MACHINE['tick-minute']({ home: dir, deployment: 'shop', env })), /nothing to move/);
  assert.equal(tab.read(), `${others}${tick('shop', scheduleOf('shop'))}\n`);
});

test('[2260-e2d027] an unreadable crontab is left for the next update, never a failed step', () => {
  const dir = tmp();
  const bin = path.join(dir, 'crontab');
  fs.writeFileSync(bin, '#!/bin/sh\necho broken >&2\nexit 1\n', { mode: 0o755 });
  assert.match(String(/** @type {any} */ (MACHINE['tick-minute']({ home: dir, deployment: 'shop', env: { DISPATCH_CRONTAB: bin, [TICK_READER]: '1' } })).left), /the crontab is not read/);
});

/** An installed agent at 4-59/20 and a launchctl that answers `answers` by its verb. @param {Record<string, number>} [answers] */
function macAgent(answers = {}) {
  const home = tmp();
  const label = labelOf('dispatcher', 'shop');
  const agent = { label, program: ['/w/train/dispatch.sh', '--tick'], env: { FOO: '1' }, minutes: minutesOf(SCHEDULE), log: '/l/d.log', abandonProcessGroup: true, processType: 'Interactive' };
  const file = agentFile(home, label);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, renderAgent(agent));
  /** @type {string[][]} */
  const calls = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (calls.push([cmd, ...args]), { status: answers[args[0]] ?? 0, stdout: '', stderr: '', error: null });
  return { home, agent, file, calls, run };
}

/** @template T @param {() => T} fn @returns {T} */
function onDarwin(fn) {
  const was = process.env.RT_PLATFORM_STANDIN;
  process.env.RT_PLATFORM_STANDIN = 'darwin';
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env.RT_PLATFORM_STANDIN;
    else process.env.RT_PLATFORM_STANDIN = was;
  }
}

test('[2260-e2d027] on macOS the installed agent takes the same minutes, its other keys kept', () => {
  const m = macAgent();
  onDarwin(() => {
    assert.match(String(moveTickMinute({ home: m.home, deployment: 'shop', crontab: 'unused', run: m.run, dry: true })), /would move/);
    assert.ok(!m.calls.some((c) => c[1] === 'bootstrap'));
    moveTickMinute({ home: m.home, deployment: 'shop', crontab: 'unused', run: m.run });
  });
  assert.deepEqual(readAgent(fs.readFileSync(m.file, 'utf8')), { ...m.agent, minutes: minutesOf(scheduleOf('shop')) });
  assert.ok(m.calls.some((c) => c[1] === 'bootstrap'));
});

// protects: an update that switches a stopped dispatcher back on, or leaves it unloaded after a failed reload
test('[2260-e2d027] on macOS a stopped agent is left stopped, and a reload that fails puts the old agent back', () => {
  const stopped = macAgent({ print: 113 });
  const said = onDarwin(() => moveTickMinute({ home: stopped.home, deployment: 'shop', crontab: 'unused', run: stopped.run }));
  assert.match(String(/** @type {any} */ (said).left), /not loaded/);
  assert.deepEqual(readAgent(fs.readFileSync(stopped.file, 'utf8')), stopped.agent);
  let bootstraps = 0;
  const failing = macAgent();
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (args[0] === 'bootstrap' && ++bootstraps <= 3 ? { status: 1, stdout: '', stderr: 'no', error: null } : failing.run(cmd, args));
  assert.throws(() => onDarwin(() => moveTickMinute({ home: failing.home, deployment: 'shop', crontab: 'unused', run })), /bootstrap/);
  assert.deepEqual(readAgent(fs.readFileSync(failing.file, 'utf8')), failing.agent);
});

// protects: a rollback below 0.8.7 blocked by the older copy's check of the moved tick line
test('[2260-e2d027] a rollback moves the tick back to 4-59/20, and its trial reads the moved line as its own skew', () => {
  const dir = tmp();
  const tab = fakeCrontab(dir, `${NIGHTLY}\n${tick('shop', scheduleOf('shop'))}\n`);
  assert.equal(moveTickMinute({ home: dir, deployment: 'shop', crontab: tab.bin, back: true }), `moved the crontab's tick line to ${SCHEDULE}`);
  assert.equal(tab.read(), `${NIGHTLY}\n${tick('shop')}\n`);
  const red = new Map([["the dispatcher's crontab line", 'the crontab line does not run /w/train/dispatch.sh: a person re-installs it']]);
  assert.equal(settingsStep(new Map(), red, { down: true }).ok, true);
  assert.equal(settingsStep(new Map(), red).ok, false);
});
