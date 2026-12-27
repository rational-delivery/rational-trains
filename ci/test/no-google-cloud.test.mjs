import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, loadConfig, NoGoogleCloud } from '../../lib/config.mjs';
import { stateDir } from '../../lib/files.mjs';
import { gcloudToken } from '../../lib/gcloud.mjs';
import { carReviewers } from '../../lib/reviewers.mjs';
import { googleCloudOff, loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const OFF = /^Google Cloud is off \(RT_GCP_PROJECT=none\): /;
const OFF_LINE = 'config: Google Cloud is off (RT_GCP_PROJECT=none): this command has no project';
const NEVER = { metadata: () => assert.fail('the metadata probe ran'), gcloud: () => assert.fail('the gcloud probe ran'), gitRemote: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const calls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
/** @param {Record<string, string>} env */
const offEnv = (env = {}) => ({ ...process.env, RT_TEST_REAL_TOOLS: '', RT_GCP_PROJECT: 'none', ...env });

test('config: none is off, every project-named value refuses by name, and no probe runs', () => {
  const cfg = loadConfig({ env: { RT_GCP_PROJECT: 'none', RT_DATASET: 'a_dataset' }, root: null, probes: NEVER });
  assert.equal(cfg.cloud, false);
  for (const [what, read] of [['this command', () => cfg.project], ['the reports bucket', () => cfg.reportsBucket], ['the lane-lock bucket', () => cfg.locksBucket], ["the journal's table runs", () => cfg.table('runs')]]) {
    assert.throws(read, (e) => e instanceof NoGoogleCloud && OFF.test(e.message) && e.message.endsWith(`${what} has no project`), what);
  }
  assert.equal(cfg.dataset, 'a_dataset', 'the other names read as before');
  assert.equal(loadConfig({ env: {}, root: null, probes: { ...NEVER, metadata: () => null, gcloud: () => 'probed-project' } }).cloud, true, 'unset: on, the project resolved at its use');
  assert.throws(() => loadConfig({ env: { RT_BOARD_NUMBER: 'none' }, root: null, probes: NEVER }).boardNumber, (e) => e instanceof ConfigError && e.message === 'no board: RT_BOARD_NUMBER is none');
});

test('googleCloudOff: the environment first, then rational-trains.env', () => {
  const dir = tmp('no-gcp-210-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n');
    const at = (env) => googleCloudOff(loadSettings({ env, root: dir, localDir: null, probes: NEVER }));
    assert.equal(at({}), true);
    assert.equal(at({ RT_GCP_PROJECT: 'env-project' }), false);
    fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=file-project\n');
    assert.equal(at({ RT_GCP_PROJECT: 'none' }), true);
    assert.equal(at({}), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI: project exits 1 with the line, cloud prints off, reportsDir the state folder, no gcloud asked', () => {
  const dir = tmp('no-gcp-cli-210-');
  try {
    const log = path.join(dir, 'calls');
    const ask = (name, env = {}) => spawnSync(process.execPath, [path.join(systemRoot(), 'lib/config.mjs'), name], { encoding: 'utf8', env: offEnv({ RT_STUB_LOG: log, ...env }) });
    const project = ask('project');
    assert.deepEqual([project.status, project.stdout, project.stderr.trim()], [1, '', OFF_LINE]);
    assert.equal(ask('cloud').stdout, 'off\n');
    assert.equal(ask('cloud', { RT_GCP_PROJECT: 'example-project' }).stdout, 'on\n');
    assert.equal(ask('reportsDir').stdout, `${path.join(stateDir(), 'reports')}\n`);
    assert.deepEqual(calls(log), []);

    const lone = path.join(dir, 'lone', 'rational-trains', 'lib');
    fs.mkdirSync(lone, { recursive: true });
    for (const f of ['config.mjs', 'release.mjs', 'settings.mjs', 'env-names.mjs', 'pin.mjs', 'system-root.mjs']) fs.copyFileSync(path.join(systemRoot(), 'lib', f), path.join(lone, f));
    const run = (name) => spawnSync(process.execPath, [path.join(lone, 'config.mjs'), name], { encoding: 'utf8', env: offEnv() });
    assert.equal(run('cloud').stdout, 'off\n', 'a copy beside settings.mjs alone still loads');
    assert.match(run('reportsDir').stderr, /lib\/files\.mjs, which is not beside/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gcloudToken refuses before gcloud is started', () => {
  const dir = tmp('no-gcp-token-210-');
  const before = { project: process.env.RT_GCP_PROJECT, log: process.env.RT_STUB_LOG };
  try {
    Object.assign(process.env, { RT_GCP_PROJECT: 'none', RT_STUB_LOG: path.join(dir, 'calls') });
    assert.throws(gcloudToken, /^ConfigError: Google Cloud is off \(RT_GCP_PROJECT=none\): no gcloud token is asked for$/);
    assert.deepEqual(calls(path.join(dir, 'calls')), []);
  } finally {
    process.env.RT_GCP_PROJECT = before.project;
    if (before.log === undefined) delete process.env.RT_STUB_LOG;
    else process.env.RT_STUB_LOG = before.log;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("carReviewers: Google Cloud off drops both Geminis and names them; on, the list as before", () => {
  const listed = 'sonnet,gemini,gemini_toolless,kimi_agentic';
  const load = (env) => () => loadSettings({ env: { RT_CAR_REVIEWERS: listed, ...env }, root: null, localDir: null, probes: NEVER });
  assert.deepEqual(carReviewers(load({ RT_GCP_PROJECT: 'none' })), { keys: ['sonnet', 'kimi_agentic'], level: 'env', error: null, off: ['gemini', 'gemini_toolless'] });
  assert.deepEqual(carReviewers(load({ RT_GCP_PROJECT: process.env.RT_GCP_PROJECT })), { keys: ['sonnet', 'gemini', 'gemini_toolless', 'kimi_agentic'], level: 'env', error: null });
});

test('every cloud-only script stops at its first project with the line, before any gcloud or bq call', () => {
  const dir = tmp('no-gcp-scripts-210-');
  try {
    copySystem(path.join(dir, 'rational-trains'), { tests: false });
    fs.mkdirSync(path.join(dir, '.git'));
    fs.mkdirSync(path.join(dir, '.rational'));
    fs.writeFileSync(path.join(dir, '.rational', 'probes.json'), JSON.stringify([{ name: 'app', url: 'https://example.org/' }]));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "${dir}"\n`, { mode: 0o755 });
    const log = path.join(dir, 'calls');
    for (const [script, ...args] of [['ci/cloud-e2e.sh'], ['ci/cloud-sweep.sh'], ['cloud-reviewer/deploy.sh', 'gemini'], ['quality/probe.sh', 'deploy']]) {
      const r = spawnSync('bash', [path.join(dir, 'rational-trains', script), ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: offEnv({ RT_STUB_LOG: log, RT_PROBE_TARGETS: '.rational/probes.json', PATH: `${bin}${path.delimiter}${process.env.PATH}` }) });
      assert.notEqual(r.status, 0, script);
      assert.ok(r.stderr.includes(OFF_LINE), `${script}: ${r.stderr}`);
      assert.deepEqual(calls(log), [], script);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
