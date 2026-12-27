// @ts-check
// The update's machine step into 0.8.11 over jobs an older release saved. gcloud and crontab are stand-ins, first on the step's PATH;
// systemctl is one on this process's, where the step's last part, the watchdog's install, looks for it.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TEST_REAL_HOME } from '../../lib/env-names.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { TAG } from '../../lib/test-executor/schedule.mjs';
import { ledgerFile, MIGRATIONS, readLedger } from '../../lib/update-migrations.mjs';
import { migrateMachine } from '../../train/update-migrate.mjs';

const KEY = '0.8.11 machine nightly-schedule';
const LIST = MIGRATIONS.filter((e) => e.machine.includes('nightly-schedule'));
const JOBS = ['rt-coverage-daily', 'rt-nightly-train'];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-nightly-schedule-2757-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const services = path.join(dir, 'services');
fs.mkdirSync(services);
for (const tool of ['systemctl', 'loginctl', 'launchctl']) fs.writeFileSync(path.join(services, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${services}${path.delimiter}${process.env.PATH}`;
process.env.RT_PLATFORM_STANDIN = 'linux';

/** A machine on 0.8.10 whose project holds `held`, their bodies as that release saved them. @param {string} executor @param {{ held?: string[], line?: string }} [o] line: its own crontab's */
function machine(executor, { held = JOBS, line = '' } = {}) {
  const at = fs.mkdtempSync(path.join(dir, 'machine-'));
  const [bin, log, tab] = ['bin', 'writes', 'crontab'].map((name) => path.join(at, name));
  const saved = (/** @type {string} */ job) => path.join(at, `saved.${job}`);
  fs.mkdirSync(bin);
  fs.writeFileSync(log, '');
  fs.writeFileSync(tab, line);
  for (const job of held) fs.writeFileSync(saved(job), JSON.stringify({ steps: [{ id: 'clone' }, { id: 'journal' }] }));
  fs.writeFileSync(path.join(bin, 'gcloud'), `#!/usr/bin/env bash
held='Daily coverage build of main [rt-deployment: first]'
case "$*" in 'scheduler jobs describe '*) [ -f '${at}/saved.'"$4" ] || { echo 'NOT_FOUND: no job' >&2; exit 1; } ;; esac
case "$*" in
  'scheduler jobs describe '*'json(description,state)'*) printf '{"description":"%s","state":"ENABLED"}\\n' "$held" ;;
  'scheduler jobs describe '*'value(description)'*) echo "$held" ;;
  'scheduler jobs describe '*'value(httpTarget.body)'*) base64 < '${at}/saved.'"$4" | tr -d '\\n' ;;
  'scheduler jobs update http '* | 'scheduler jobs create http '*) echo "$5" >> '${log}'; prev=; for a in "$@"; do [ "$prev" = --message-body-from-file ] && cp "$a" '${at}/saved.'"$5"; prev=$a; done ;;
  'scheduler jobs pause '*) echo "paused $4" >> '${log}' ;;
  'secrets describe '*) exit 1 ;;
  *) echo "gcloud $*" >> '${log}'; exit 1 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'crontab'), `#!/bin/sh\nif [ "$1" = -l ]; then exec cat '${tab}'; fi\nexec cat > '${tab}'\n`, { mode: 0o755 });
  // Without this name the step's child asks its gcloud, which is the stand-in; its home is this folder.
  const env = { ...process.env, [TEST_REAL_HOME]: undefined, HOME: at, RT_TICKS_HOME: undefined, RT_DEPLOYMENT: '', PATH: `${bin}${path.delimiter}${process.env.PATH}`, DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_GCP_PROJECT: 'example-project', RT_TEST_EXECUTOR: executor, RT_SERVICES_STAND_IN: '1' };
  const run = () => ({ status: 0, stdout: 'done\n', stderr: '', error: null });
  return {
    env,
    writes: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean),
    lays: () => JOBS.map((job) => fs.existsSync(saved(job)) && JSON.parse(fs.readFileSync(saved(job), 'utf8')).steps.some((/** @type {{ id: string }} */ s) => s.id === 'lay')),
    tab: () => fs.readFileSync(tab, 'utf8'),
    applied: () => typeof readLedger(ledgerFile(at, null)).applied[KEY] === 'string',
    update: () => migrateMachine({ from: '0.8.10', to: '0.8.11', env, run, held: true, list: LIST }),
  };
}

// protects: the saved jobs keeping a body that fails on the first night after their product takes a pin (process)
test('[2757-4dac8e] the update into 0.8.11 writes each saved job once, with the lay step, and a second run changes nothing', () => {
  const m = machine('cloud-build');
  assert.deepEqual(m.lays(), [false, false]);
  const first = m.update();
  assert.equal(first.ok, true, first.why);
  assert.deepEqual([m.writes(), m.lays(), m.applied()], [JOBS, [true, true], true], first.lines.join('\n'));
  const second = m.update();
  assert.equal(second.ok, true, second.why);
  assert.deepEqual(m.writes(), JOBS, 'nothing is written again');
});

/** The step's line on a machine whose tests run elsewhere, which writes nothing, and the command it names for the jobs. @param {ReturnType<typeof machine>} m */
function left(m) {
  const said = m.update().lines.join('\n');
  assert.deepEqual([m.writes(), m.lays()], [[], [false, false]]);
  const [, executor, verb, also] = /to write them again in place, run RT_TEST_EXECUTOR=(\S+) bash \S*ci\/coverage-daily\.sh ([\w-]+)(.*?); to move/.exec(said) ?? assert.fail(said);
  const r = spawnSync('bash', [path.join(systemRoot(), 'ci/coverage-daily.sh'), verb], { env: { ...m.env, RT_TEST_EXECUTOR: executor }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { said, also };
}

// protects: a machine that runs its own tests leaving the shared jobs on an old body, with nobody told what writes them (process)
test('#2757 where the test executor is not Cloud Build the jobs stay, and the line\'s own command writes them in place', () => {
  const m = machine('local');
  assert.equal(left(m).also, '');
  assert.deepEqual([m.writes(), m.lays()], [JOBS, [true, true]]);
});

// protects: the train's job kept on its old body where this machine's own line runs the coverage night alone (process)
test("#2757 a train job held beside this machine's coverage line is written too, by hand or by the update, and the line goes", () => {
  const line = `0 3 * * * PATH=/usr/bin node /x/lib/test-executor/schedule.mjs --run coverage >> /x.log 2>&1  ${TAG}\n`;
  const [byHand, byUpdate] = ['local', 'cloud-build'].map((executor) => machine(executor, { held: ['rt-nightly-train'], line }));
  assert.equal(left(byHand).also, ", which takes this machine's crontab line out");
  assert.equal(byUpdate.update().ok, true);
  for (const m of [byHand, byUpdate]) assert.deepEqual([m.writes(), m.lays(), m.tab()], [JOBS, [true, true], '']);
});

// protects: a train's night stopped by a line that never ran it, turned off on this machine (process)
test("#2757 this machine's coverage line, turned off, pauses the coverage job alone, and no command that moves the nights here takes the train's", () => {
  const line = `# 0 3 * * * PATH=/usr/bin node /x/lib/test-executor/schedule.mjs --run coverage >> /x.log 2>&1  ${TAG}\n`;
  const [byHand, byUpdate] = ['local', 'cloud-build'].map((executor) => machine(executor, { held: ['rt-nightly-train'], line }));
  const { said, also } = left(byHand);
  assert.match(said, /ci\/coverage-daily\.sh schedule-coverage by hand$/m);
  assert.equal(also, ", which takes this machine's crontab line out and, as that line is off, pauses the coverage job");
  assert.equal(byUpdate.update().ok, true);
  for (const m of [byHand, byUpdate]) assert.deepEqual([m.writes(), m.lays(), m.tab()], [[...JOBS, 'paused rt-coverage-daily'], [true, true], '']);
});
