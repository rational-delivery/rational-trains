import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { activationFile, INSTALL_FILE, markRemoved, tickLock, trainLock } from '../../lib/files.mjs';
import { AFTER_LOG, REFRESH_LOG } from '../../lib/session-hook.mjs';
import { ENV_FILE, loadSettings, PENDING_NAMES, PRODUCT_FILE, stateFolder } from '../../lib/settings.mjs';
import { LEDGER as UPDATE_LEDGER } from '../../lib/update-migrations.mjs';
import { journalFile } from '../../quality/sqlite-schema.mjs';
import { heartbeatFile, lanesFile } from '../../train/beat-file.mjs';
import { PAUSED } from '../../train/dispatch-pause.mjs';
import { doorbellFile, ownerBellFile } from '../../train/doorbell.mjs';
import { pushedFile } from '../../train/heartbeat.mjs';
import { LEGACY_FILE, MEMORY_FILE as HEALTH_MEMORY } from '../../train/health-told.mjs';
import { clockFile, sleepLog } from '../../train/host-clock.mjs';
import { LEDGER_FILE, STATE_FILE as INPUTS } from '../../train/ingest.mjs';
import { RECORD as PULL_RECORD } from '../../train/journal-pull-schedule.mjs';
import { stateFile as laneWatchFile } from '../../train/lane-watch.mjs';
import { MEMORY_FILE as WAITS_MEMORY } from '../../train/notify-decisions.mjs';
import { STATE_FILE as DISPATCH_STATE } from '../../train/question-wait.mjs';
import { ATTEMPT_FILE } from '../../train/setup/board.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { KEPT_ANSWERS, main as wizard } from '../../train/setup/wizard.mjs';
import { stateFile as signalFile } from '../../train/signal.mjs';
import { DISPOSABLE, KEPT } from '../../train/uninstall.mjs';

const DIR = '/state';
const CODEX_CHOICE = 'codex-choice.json';

const WRITERS = [
  ...[heartbeatFile(7, DIR), lanesFile(7, DIR), doorbellFile({ stateDir: DIR }, 7), ownerBellFile({ stateDir: DIR }, 7), pushedFile(7, DIR), laneWatchFile(7, DIR), clockFile(DIR), sleepLog(DIR), tickLock(DIR), trainLock(DIR), journalFile(DIR), signalFile(DIR), activationFile('/home', 'x')].map((f) => path.basename(f)),
  PENDING_NAMES, UPDATE_LEDGER, PAUSED, HEALTH_MEMORY, LEGACY_FILE, WAITS_MEMORY, DISPATCH_STATE, INPUTS, LEDGER_FILE, PULL_RECORD, ATTEMPT_FILE, KEPT_ANSWERS, AFTER_LOG, REFRESH_LOG,
  'test-reach.json', 'snapshot.json', 'snapshot.write.lock', 'train-inputs.read', 'go-config.json', 'health.json', 'settings-digest.json', 'review-rounds-active.json', 'session-hook-held.json', 'dispatch-pause.lock',
  'doorbell-7.lock', 'doorbell-7.read.json', 'ops-center.json', 'cloud-commands.sh', 'diagnostic-bundle-2026-12-04T10-00-00-000Z.json', CODEX_CHOICE, 'journal.db-wal',
];

test('[1991-4b637d] every file the system writes into the state folder is disposable or kept by the uninstall', () => {
  // protects: [1991-4b637d] [2860-e96634] a state file the uninstall neither removes nor keeps on purpose
  const neither = WRITERS.filter((n) => !DISPOSABLE.test(n) && !KEPT.test(n));
  assert.deepEqual(neither, [], 'install.json is the one exception: the uninstall rewrites it, marked removed');
  assert.ok(DISPOSABLE.test('test-reach.json') && !KEPT.test('test-reach.json'), 'the reach trace is rebuilt by the next run');
  assert.ok(!DISPOSABLE.test(INSTALL_FILE) && !KEPT.test(INSTALL_FILE));
  assert.deepEqual(WRITERS.filter((n) => DISPOSABLE.test(n) && KEPT.test(n)), [], 'no file is in both lists');
});

const MACHINE = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
const factsStep = (id, facts) => ({ id, title: id, detect: () => facts, questions: () => [], apply: () => ({ lines: [], status: 0 }) });

function installation(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-reinstall-1991-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  Object.assign(env, { HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-config') });
  const git = (...args) => assert.equal(spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env }).status, 0);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/example-owner/example-app.git');
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  fs.writeFileSync(path.join(root, PRODUCT_FILE), 'RT_PRODUCT_DOC=none\nRT_PRINCIPLES_DOC=none\n');
  const settings = () => loadSettings({ env: {}, root, localDir: null, repoRoot: root, probes: { metadata: () => null, gcloud: () => null } });
  async function round({ available = true, answer = 'no' } = {}) {
    const said = [];
    let codexAsked = 0;
    const keys = { claude: 'found', codex: available ? 'found' : 'missing', deepseek: 'missing', kimi: 'missing', gemini: 'missing', via: { claude: 'the subscription', ...(available ? { codex: 'the Codex login' } : {}) } };
    const io = {
      root, home: root, env: {}, dryRun: false, tty: true,
      run: (file, args) => {
        if (file === 'git') {
          const r = spawnSync(file, args, { encoding: 'utf8', env });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        }
        return { status: 0, stdout: 'Logged in using ChatGPT\n', stderr: '' };
      },
      gh: () => assert.fail('no GitHub request may run'),
      say: (line) => said.push(line), ask: async () => true,
      prompt: async () => {
        if (said.slice(-4).some((line) => line.startsWith('Add Codex as a reviewer:'))) {
          codexAsked += 1;
          return answer;
        }
        return '';
      },
      settings,
    };
    const status = await wizard(['--quick'], { io, steps: [factsStep('machine', MACHINE), factsStep('keys', keys), deploymentStep(() => ({ lines: [], status: 0 }))] });
    assert.equal(status, 0, said.join('\n'));
    return codexAsked;
  }
  const choice = () => path.join(stateFolder(root, settings().get('deployment')), CODEX_CHOICE);
  return { root, round, choice, deployment: () => String(settings().get('deployment')) };
}

test('[1991-13387d] a clean reinstall asks the Codex question again; an update keeps the earlier answer', async (t) => {
  // protects: [1991-13387d] an earlier installation's Codex answer coming back on a clean start
  const p = installation(t);
  assert.equal(await p.round({ answer: 'no' }), 1);
  assert.ok(fs.existsSync(p.choice()), 'the explicit answer is recorded in the state folder');
  assert.equal(await p.round(), 0, 'an update keeps the earlier answer without asking');
  assert.ok(fs.existsSync(p.choice()));
  markRemoved(p.root, p.deployment());
  assert.equal(await p.round({ available: false }), 0, 'Codex not offered on the clean start');
  assert.ok(!fs.existsSync(p.choice()), "the clean start drops the earlier installation's answer");
  assert.equal(await p.round({ answer: 'yes' }), 1, 'the next run asks the question again');
});

test('[1991-13387d] a reinstall that keeps the records keeps the Codex answer', async (t) => {
  const p = installation(t);
  assert.equal(await p.round({ answer: 'no' }), 1);
  markRemoved(p.root, p.deployment(), new Date(), { repo: 'example-owner/example-app' });
  await p.round({ available: false });
  assert.ok(fs.existsSync(p.choice()), 'keep carries the answer on with the journal');
});
