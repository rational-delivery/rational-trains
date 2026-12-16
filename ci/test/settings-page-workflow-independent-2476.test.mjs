import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { codeFiles, main, PAGE, renderPage } from '../../lib/settings-page.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const WORKFLOWS = '.github/workflows';
const WORKFLOW = `${WORKFLOWS}/macos-smoke.yml`;
// A synthetic workflow keeps these cases runnable in the published tree too.
const FLOW = `name: macos-smoke
jobs:
  macos:
    runs-on: \${{ vars.RT_RUNNER_MACOS_ARM64 && fromJSON(vars.RT_RUNNER_MACOS_ARM64) || 'macos-latest' }}
`;

function sandbox(t, { scanSources = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-settings-page-2476-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = new Set([
    'settings.defaults.conf',
    'train/systemd/rt-train-watchdog.service',
    'train/systemd/rt-train-watchdog.timer',
    'cloud-reviewer/deploy.sh',
    ...fs.readdirSync(path.join(systemRoot(), 'ci')).filter((f) => /\.(?:ya?ml|json)$/.test(f)).map((f) => `ci/${f}`),
    ...(scanSources ? codeFiles(systemRoot()).map((f) => path.relative(systemRoot(), f)) : []),
  ]);
  for (const file of files) {
    const destination = path.join(root, systemPrefix(), file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(systemRoot(), file), destination);
  }
  const workflow = path.join(root, systemPrefix(), WORKFLOW);
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.writeFileSync(workflow, FLOW);
  fs.mkdirSync(path.dirname(path.join(root, PAGE)), { recursive: true });
  return { root, workflow };
}

const variants = [
  ['changed runner variable and default', (workflow) => {
    fs.writeFileSync(workflow, FLOW.replaceAll('RT_RUNNER_MACOS_ARM64', 'RT_RUNNER_MACOS_X64').replace('macos-latest', 'macos-13'));
  }],
  ['malformed workflow', (workflow) => fs.writeFileSync(workflow, 'jobs: [malformed workflow\n')],
  ['absent workflow file', (workflow) => fs.rmSync(workflow)],
  ['absent workflows folder', (workflow) => fs.rmSync(path.dirname(workflow), { recursive: true })],
];

for (const [state, change] of variants) {
  test(`[2476-10bbca] the settings page is unchanged with ${state}`, (t) => {
    const { root, workflow } = sandbox(t);
    const expected = renderPage({ root });
    assert.match(expected, /### the forge's repository variables/);
    assert.match(expected, /gh variable get RT_RUNNER_MACOS_ARM64/);
    assert.match(expected, /hosted `macos-latest`/);
    change(workflow);
    assert.ok(renderPage({ root }) === expected, `${state} must not change the settings page or remove its forge-variable home`);
  });
}

test('[2476-10bbca] --check accepts the committed page without workflows and still rejects a stale page', (t) => {
  const { root, workflow } = sandbox(t, { scanSources: true });
  const page = path.join(root, PAGE);
  fs.copyFileSync(path.join(productRoot(), PAGE), page);
  fs.rmSync(path.dirname(workflow), { recursive: true });
  const check = () => {
    const out = [];
    const err = [];
    const code = main(['--check'], { root, page, log: (s) => out.push(s), err: (s) => err.push(s) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const current = check();
  assert.equal(current.code, 0, current.err);
  assert.match(current.out, /is current, and every name the code reads from the environment is accounted for/);
  fs.appendFileSync(page, '\nAn edit outside the generator.\n');
  const stale = check();
  assert.equal(stale.code, 1);
  assert.match(stale.err, /rational-trains-settings\.md is stale/);
});
