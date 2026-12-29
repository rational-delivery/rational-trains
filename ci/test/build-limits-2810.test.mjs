import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { SYSTEM_BASELINE_DIR, listTools } from '../static/ratchet.mjs';
import { limitOf, stageLimits } from '../static/run.mjs';

const read = (file) => fs.readFileSync(path.join(systemRoot(), file), 'utf8');
const shell = (text) => {
  const ran = spawnSync('bash', ['-c', text], { encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  return Number(ran.stdout.trim());
};
const settingsFor = (t, env = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2810-limits-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return loadSettings({ env: { HOME: dir, ...env }, root: dir, repoRoot: dir, localDir: dir });
};

// protects: slow cloud machines exhausting the build or the step before a report can be kept (integration)
test('[2810-99335f] the rendered build has 3000 seconds inside the default 55 minute step', (t) => {
  const rendered = renderTemplate(read('ci/cloudbuild-tests.yaml'), loadConfig());
  const seconds = Number(/^timeout: (\d+)s$/m.exec(rendered)?.[1]);
  const settings = settingsFor(t);
  assert.equal(seconds, 3000);
  assert.equal(Number(settings.get('stepCeilingMinutes')), 55);
  assert.ok(seconds + 150 < Number(settings.get('stepCeilingMinutes')) * 60);
  assert.equal(Number(settingsFor(t, { RT_STEP_CEILING_MIN: '60' }).get('stepCeilingMinutes')), 60);
  assert.equal(JSON.parse(read('ci/nightly-train-build.json')).timeout, '1800s');
  assert.equal(JSON.parse(read('ci/coverage-daily-build.json')).timeout, '2400s');
});

test('[2810-30bd09] semgrep gets 600 seconds while the mutator keeps 300 and rt-tsc and eslint keep 240', async () => {
  const own = {};
  for (const tool of ['semgrep', 'mutator', 'rt-tsc', 'eslint']) own[tool] = await limitOf(tool);
  assert.deepEqual(own, { semgrep: 600_000, mutator: 300_000, 'rt-tsc': 240_000, eslint: 240_000 });
});

test('[2810-30bd09] on every machine from 1 to 64 cores the tools stop at least 30 seconds before a stage of at most 1320 seconds', async (t) => {
  const settings = settingsFor(t);
  const runner = read('ci/run-tests.sh').split('\n');
  const start = runner.findIndex((line) => line.startsWith('static_seconds=$(('));
  assert.ok(start >= 0, 'the runner computes the static budget without starting the stage');
  const calculation = runner.slice(start, start + 3).join('\n');
  const tools = listTools([SYSTEM_BASELINE_DIR]);
  for (let cores = 1; cores <= 64; cores++) {
    const limits = stageLimits({ settings, cores });
    assert.equal(limits.stageSeconds, Math.min(1320, Math.ceil(630 * Math.max(1, Math.min(4, 32 / cores)))));
    assert.equal(shell(`cores=${cores}\n${calculation}\necho "$static_seconds"`), limits.stageSeconds, `${cores} cores: shell and stage agree`);
    for (const tool of tools) {
      const ms = await limitOf(tool, { fallback: limits.limitMs, scale: limits.scale });
      assert.ok(ms <= (limits.stageSeconds - 30) * 1000, `${tool}: ${ms} ms on ${cores} cores, stage ${limits.stageSeconds} s`);
    }
  }
  assert.equal(await limitOf('semgrep', { scale: stageLimits({ settings, cores: 8 }).scale }), 1_290_000);
});

test('[2810-b32e6d] the after-tests pass reserves 240 seconds from the build and preserves the scheduled builds\' previous budgets', () => {
  const runner = read('ci/run-tests.sh').split('\n');
  const start = runner.indexOf('after_seconds=$static_seconds');
  assert.ok(start >= 0);
  const calculation = runner.slice(start, runner.indexOf('fi', start) + 1).join('\n');
  const left = (elapsed, label = 'car-2810', local = 0) => shell(`static_seconds=1320\nlocal_run=${local}\nRUN_LABEL=${label}\nunset SECONDS\nSECONDS=${elapsed}\n${calculation}\necho "$after_seconds"`);
  assert.deepEqual([left(1000), left(2300), left(2700), left(3000)], [1320, 460, 60, 30]);
  for (const label of ['nightly-train', 'coverage-daily']) assert.deepEqual([left(1000, label), left(1700, label)], [560, 30], label);
  assert.equal(left(2700, 'car-2810', 1), 1320);
});
