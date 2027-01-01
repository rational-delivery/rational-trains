import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { billedCost, perMinute } from '../build-times.mjs';
import { loadConfig, PLACEHOLDERS, renderTemplate } from '../../lib/config.mjs';
import { renderBuild } from '../cloud-checkout.mjs';
import { loadSettings, OLD_CLOUD_NAMES } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { shortHash } from '../../quality/sqlite-views.mjs';
import { runRow } from '../../quality/testRuns.mjs';
import { itemsOf, namesOf } from '../../train/setup/steps/50-cloud.mjs';
import { copySystem } from './fixtures/product.mjs';

const RT = systemRoot();
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(RT, f), 'utf8');
const KEPT = Object.fromEntries(Object.entries(PLACEHOLDERS).map(([name, key]) => [key, `{{${name}}}`]));
// Each template's shortHash at origin/train/0.7.15, where the region and the machine were written in; the tests' since #604, #643, #674, #73 and #1663, the nightlies' since #651 and #674, the coverage one's since #1071, the sweep's since #1261; the e2e's, the sweep's, the coverage one's and the nightlies' since #1502's pins; the tests', the e2e's and the sweep's comments since #2085; the coverage one's and the nightlies' since #2231's native platform; the tests' since #2628 and #2810; the e2e's since #2339; the coverage one's and the nightlies' since #2757 and #2801.
const BEFORE = {
  'ci/cloudbuild-tests.yaml': '44e8da913fe9',
  'ci/cloudbuild-e2e.yaml': '1edf3591fbef',
  'ci/cloudbuild-sweep.yaml': 'b06e40adf85b',
  'ci/coverage-daily-build.json': '3cf58743a68a',
  'ci/nightly-train-build.json': '1c7cd50f757a',
};
const HANDED_ON = /\n {6}- 'RT_GCP_REGION=europe-central2'| -e RT_GCP_REGION=europe-central2/g;
const OTHER = 'europe-west9';
/** process.env without either setting: a cloud build hands RT_GCP_REGION to its tests. */
const plain = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !['RT_GCP_REGION', 'RT_TEST_MACHINE'].includes(k)));
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-69-'));

// protects: the first deployment's builds and schedules changed by the region and the machine becoming settings
test('with the defaults every build config renders as before the settings, but for the line that hands the region on', () => {
  const blank = scratch();
  const system = loadSettings({ env: {}, root: null, repoRoot: blank });
  fs.rmSync(blank, { recursive: true });
  assert.deepEqual([system.get('region'), system.get('testMachine')], ['europe-central2', 'E2_HIGHCPU_32']);
  for (const [file, hash] of Object.entries(BEFORE)) {
    const text = renderBuild(read(file), { ...KEPT, repo: 'kept/repo', region: system.get('region'), testMachine: system.get('testMachine'), runnerRepository: OLD_CLOUD_NAMES.runnerRepository }, { fact: () => null });
    assert.equal(shortHash(text.replace(HANDED_ON, '').replaceAll('kept/repo', '{{repo}}')), hash, `${file} changed since #69; if on purpose, write its new hash here`);
  }
  assert.equal(perMinute('E2_HIGHCPU_32', 'europe-central2'), 32 * 0.002064 + 32 * 0.0004515);
  assert.equal(perMinute('E2_HIGHCPU_8', 'europe-central2'), 8 * 0.002064 + 8 * 0.0004515);
});

// protects: a deployment in another region whose builds, images, links and resources stay in the first deployment's region
test('a region set only in rational-trains.env reaches every build config, the worker, the links and the wizard', () => {
  const root = scratch();
  try {
    fs.writeFileSync(path.join(root, 'rational-trains.env'), `RT_GCP_REGION=${OTHER}\nRT_TEST_MACHINE=E2_HIGHCPU_8\n`);
    const cfg = loadConfig({ env: plain(), root });
    assert.deepEqual([cfg.region, cfg.testMachine], [OTHER, 'E2_HIGHCPU_8']);
    for (const file of Object.keys(BEFORE)) {
      const text = renderBuild(read(file), cfg);
      assert.ok(!text.includes('europe-central2'), file);
      assert.ok(text.includes(`${OTHER}-docker.pkg.dev/example-project/${cfg.runnerRepository}/app-test-runner`), file);
    }
    const tests = renderTemplate(read('ci/cloudbuild-tests.yaml'), cfg);
    assert.match(tests, /\n {6}- 'RT_GCP_REGION=europe-west9'\n/);
    assert.match(tests, /\n {2}machineType: E2_HIGHCPU_8\n/);
    for (const file of ['ci/coverage-daily-build.json', 'ci/nightly-train-build.json']) {
      const build = JSON.parse(renderBuild(read(file), cfg));
      assert.match(build.steps.find((s) => s.id === 'tests').args.join(' '), / -e RT_GCP_PROJECT=example-project -e RT_GCP_REGION=europe-west9 /, file);
      assert.equal(build.options.machineType, 'E2_HIGHCPU_8', file);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const links = spawnSync(process.execPath, ['--input-type=module', '-e', `const t = await import(${JSON.stringify(path.join(RT, 'quality/testRuns.mjs'))}); const c = await import(${JSON.stringify(path.join(RT, 'cloud-reviewer/cloud-run.mjs'))}); console.log(t.logUrl('b-1')); console.log(c.executionUrl('x-1'));`], { env: { ...plain(), RT_GCP_REGION: OTHER }, encoding: 'utf8' });
  assert.equal(links.stdout, `https://console.cloud.google.com/cloud-build/builds;region=${OTHER}/b-1?project=example-project\nhttps://console.cloud.google.com/run/jobs/executions/details/${OTHER}/x-1?project=example-project\n`, links.stderr);
  assert.match(runRow({ run: 'r-1', buildId: 'b-2', region: OTHER }).log_url, /builds;region=europe-west9\/b-2\?/, 'a backfill links the region the build ran in');
  const made = itemsOf(namesOf('acme-trains-1', 'rational_trains', OTHER, 'rt-tools'), { home: '/home/someone', system: RT }).flatMap((i) => i.commands.map((c) => c.argv)).filter((argv) => argv.includes('create') && argv.some((a) => a.startsWith('--location=')));
  assert.deepEqual(made.map((argv) => argv.find((a) => a.startsWith('--location='))), Array(4).fill(`--location=${OTHER}`));
  assert.equal(perMinute('E2_HIGHCPU_8', OTHER), null, 'a region with no known rate');
  assert.equal(billedCost(150, 50, perMinute('E2_HIGHCPU_8', OTHER)), null, 'never priced at another region\'s rate');
});

// protects: the nightly builds of another region posted to the first deployment's region, or their link pointing there
test("coverage-daily.sh run posts the build to the region's endpoint, its body in that region, and links there", () => {
  const dir = scratch();
  try {
    copySystem(path.join(dir, 'rational-trains'));
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_GCP_REGION=${OTHER}\nRT_TEST_MACHINE=E2_HIGHCPU_8\n`);
    const bin = path.join(dir, 'bin');
    const log = path.join(dir, 'curl.log');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'gcloud'), '#!/usr/bin/env bash\n[ "$1 $2" = "auth print-access-token" ] && echo stand-in-token\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\nfor a in "$@"; do case "$a" in https://*) echo "url $a" >> "${log}" ;; @/*) cat "\${a#@}" >> "${log}" ;; esac; done\necho '{"metadata":{"build":{"id":"b-9"}}}'\n`, { mode: 0o755 });
    const r = spawnSync('bash', [path.join(dir, 'rational-trains/ci/coverage-daily.sh'), 'run'], { env: { ...plain(), PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    const sent = fs.readFileSync(log, 'utf8');
    assert.match(sent, /^url https:\/\/cloudbuild\.googleapis\.com\/v1\/projects\/example-project\/locations\/europe-west9\/builds$/m);
    const body = JSON.parse(sent.slice(sent.indexOf('{')));
    assert.match(body.steps.find((s) => s.id === 'tests').args.join(' '), /img=europe-west9-docker\.pkg\.dev\/.* -e RT_GCP_REGION=europe-west9 /);
    assert.equal(body.options.machineType, 'E2_HIGHCPU_8');
    assert.match(r.stdout, /builds;region=europe-west9\/b-9\?project=example-project/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
