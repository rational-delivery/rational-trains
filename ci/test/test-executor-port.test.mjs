// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { NO_ENGINE } from '../../lib/image-tools.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { fakeExecutor } from '../../lib/test-executor/fake.mjs';
import { imageExecutor } from '../../lib/test-executor/image.mjs';
import { localExecutor } from '../../lib/test-executor/local.mjs';
import { REFUSED } from '../../lib/test-executor/port.mjs';
import { adapterOf, CHOICES, chosenExecutor, effectiveExecutor, launch } from '../../lib/test-executor/select.mjs';
import { analyserCommands } from '../../train/analysers.mjs';
import { defaultIo } from '../../train/deployment.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** @type {string[]} */
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const tmp = (/** @type {string} */ prefix) => (made.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix))), /** @type {string} */ (made.at(-1)));

const DIGEST = `example.com/rt-app-test-runner@sha256:${'a'.repeat(64)}`;
const IMAGE_ID = `sha256:${'d'.repeat(64)}`;
const SUITE = `import fs from 'node:fs';
const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
fs.writeFileSync(out, JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: Date.now(), success: true,
  testResults: [{ name: process.cwd() + '/a.test.js', status: 'passed', startTime: Date.now(), endTime: Date.now(), assertionResults: [{ fullName: 'a', status: 'passed' }] }] }));
`;
const DOCKER = `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(args) + '\\n');
if (args[0] === '--version') { console.log('Docker version 27.3.1, build 2c0f9d1'); process.exit(0); }
const built = fs.existsSync(process.env.DOCKER_LOG + '.built');
if (args[0] === 'image' && built) console.log('${IMAGE_ID}');
if (args[0] === 'image') process.exit(built ? 0 : 1);
if (args[0] === 'build') fs.writeFileSync(process.env.DOCKER_LOG + '.built', '');
if (args[0] !== 'run') process.exit(0);
const env = { PATH: process.env.PATH };
let i = 1;
let cwd = '/';
for (; args[i].startsWith('-'); i++) {
  if (['--rm', '--init'].includes(args[i]) || args[i].includes('=')) continue;
  const [flag, value] = [args[i], args[++i]];
  const eq = value.indexOf('=');
  if (flag === '-e' && eq === -1 && value in process.env) env[value] = process.env[value];
  if (flag === '-e' && eq !== -1) env[value.slice(0, eq)] = value.slice(eq + 1);
  if (flag === '-w') cwd = value;
}
spawn(args[i + 1], args.slice(i + 2), { cwd, env, stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 128));
`;
const LOGGER = `import fs from 'node:fs';
fs.appendFileSync(process.env.RECORDER_LOG, JSON.stringify({ project: process.env.RT_GCP_PROJECT ?? null, args: process.argv.slice(1) }) + '\\n');
`;
const ROWS = `import fs from 'node:fs';
import { rowsFor } from './write-test-run-real.mjs';
const args = process.argv.slice(2);
const at = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const rows = rowsFor({ report: at('--report'), run: at('--run'), cache: at('--cache'), recordedAt: new Date().toISOString() }, { measured: () => [], version: '0.8.6' });
fs.appendFileSync(process.env.RECORDER_LOG, JSON.stringify({ project: process.env.RT_GCP_PROJECT ?? null, args: process.argv.slice(1), links: rows.runs.map((r) => r.report_url) }) + '\\n');
`;
const GCLOUD = `#!/usr/bin/env bash
echo "$*" >> "$GCLOUD_LOG"
exit 1
`;

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir }).status, 0);

/** @type {string | undefined} */
let system;
/** A product holding the system, one commit, a docker and a gcloud that log; `files` over it before the commit. @param {Record<string, string>} [files] */
function product(files = {}) {
  system ??= copySystem(path.join(tmp('rt-2221-system-'), 'rational-trains'), { tests: false });
  const dir = path.join(tmp('rt-2221-product-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  fs.cpSync(system, path.join(dir, 'rational-trains'), { recursive: true });
  for (const lane of ['ci', 'cloud-reviewer']) {
    fs.mkdirSync(path.join(dir, `rational-trains/${lane}/test`), { recursive: true });
    fs.writeFileSync(path.join(dir, `rational-trains/${lane}/test/a.test.mjs`), "import { test } from 'node:test';\ntest('a', () => {});\n");
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, scripts: { test: 'node suite.mjs' } }));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name: pkg.name, lockfileVersion: 3, requires: true, packages: { '': { name: pkg.name } } }));
  fs.writeFileSync(path.join(dir, 'suite.mjs'), SUITE);
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_TEST_COMMAND=test\nRT_TEST_REPORT=vitest-json\nRT_SYSTEM_LANES=run\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=none\n');
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
  git(dir, 'init', '-q', '-b', 'feat/2221-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  const bin = tmp('rt-2221-bin-');
  fs.writeFileSync(path.join(bin, 'docker'), DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gcloud'), GCLOUD, { mode: 0o755 });
  const home = tmp('rt-2221-home-');
  const logs = { DOCKER_LOG: path.join(home, 'docker.log'), GCLOUD_LOG: path.join(home, 'gcloud.log'), RECORDER_LOG: path.join(home, 'recorders.log') };
  return { dir, home, bin, logs };
}

/** Every folder of PATH but `left`'s programs, linked into one. @param {string[]} left */
function pathWithout(left) {
  const bin = tmp('rt-2221-path-');
  const linked = new Set(left);
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!linked.has(name)) fs.symlinkSync(path.join(dir, name), path.join(bin, name));
      linked.add(name);
    }
  }
  return bin;
}

const LIMIT_MS = 120_000;
/** @param {ReturnType<typeof product>} box @param {Record<string, string>} [extra] @param {string[]} [args] @param {string} [script] @returns {Promise<{ status: number | null, out: string }>} */
function cloudTest(box, extra = {}, args = [], script = 'rational-trains/ci/cloud-test.sh') {
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|REPORTS_BUCKET$|BUILD_ID$|RT_TEST_|RT_LOCAL_RUNNER$|RT_GCP_PROJECT$|XDG_)/.test(k)));
  const env = { ...rest, HOME: box.home, RT_TEST_REAL_HOME: box.home, TMPDIR: tmp('rt-2221-tmp-'), PATH: `${box.bin}${path.delimiter}${process.env.PATH}`, npm_config_update_notifier: 'false', ...box.logs, ...extra };
  const child = spawn(script.endsWith('.sh') ? 'bash' : process.execPath, [script, ...args], { cwd: box.dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => {
    out += `\n(killed after ${LIMIT_MS} ms)`;
    if (child.pid) process.kill(-child.pid, 'SIGKILL');
  }, LIMIT_MS);
  return new Promise((resolve) => child.on('close', (status) => (clearTimeout(limit), resolve({ status, out }))));
}

const cacheFile = (/** @type {ReturnType<typeof product>} */ box) => path.join(box.home, '.cache/rt-cloud-test/feat-2221-x.json');
const cacheOf = (/** @type {ReturnType<typeof product>} */ box) => JSON.parse(fs.readFileSync(cacheFile(box), 'utf8'));
const lines = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
const dockerCalls = (/** @type {ReturnType<typeof product>} */ box) => lines(box.logs.DOCKER_LOG).map((l) => JSON.parse(l));
const reportsOf = (/** @type {ReturnType<typeof product>} */ box) => path.join(box.home, '.rational-trains/reports');
const where = (/** @type {Record<string, unknown>} */ c) => [c.runner, c.runnerLocation, c.fellBackFrom ?? null, c.fallbackReason ?? null];

const STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" "$RUN_RUNNER|$RUN_ENGINE|$RUN_IMAGE|$RUN_RUNNER_LOCATION" >> "$STUB_LOG"
exit "\${STUB_EXIT:-0}"
`;
/** @param {Record<string, string>} env @returns {import('../../lib/test-executor/port.mjs').RunSpec} */
const specOf = (env) => ({ run: 'run-2221', image: null, source: '/fixture/source.tgz', env: { PATH: process.env.PATH, ...env }, resources: { machine: null }, parts: 1 });

// protects: [2221-9b29c5] an adapter whose result or refusal takes another shape than the port's, so a caller reads one adapter's status as another's
test('[2221-9b29c5] the port holds the fake, local and image adapters to one contract: a run spec in; the status, the log and the report place out; a spec no adapter takes refused, nothing run', async () => {
  const dir = tmp('rt-2221-contract-');
  const at = { checkout: dir, reports: path.join(dir, 'reports'), script: path.join(dir, 'local-run.sh') };
  fs.writeFileSync(at.script, STUB, { mode: 0o755 });
  const log = path.join(dir, 'stub.log');
  const adapters = [fakeExecutor({ status: 3, reports: `folder:${at.reports}` }), localExecutor(at), imageExecutor({ ...at, engine: 'docker' })];
  for (const adapter of adapters) {
    const done = await adapter.run(specOf({ STUB_LOG: log, STUB_EXIT: '3' }));
    assert.ok(done.ok, `${adapter.name}: ${JSON.stringify(done)}`);
    assert.deepEqual([done.value.status, done.value.log, done.value.reports, done.value.seconds.provision], [3, null, `folder:${at.reports}`, 0], adapter.name);
    assert.ok(Number.isInteger(done.value.seconds.run) && done.value.seconds.run >= 0, adapter.name);
    for (const bad of [{ image: 'rt-app-test-runner:latest' }, { parts: 0 }, { run: 'a b' }, { source: '' }]) {
      const r = await adapter.run({ ...specOf({ STUB_LOG: log }), ...bad });
      assert.ok(!r.ok);
      assert.deepEqual([r.op, r.exit, typeof r.reason], ['run', 64, 'string'], `${adapter.name} ${JSON.stringify(bad)}`);
    }
  }
  const args = `--source /fixture/source.tgz --reports ${at.reports} --run run-2221 --checkout ${dir}`;
  assert.deepEqual(lines(log), [args, `local|||${os.hostname()}`, args, 'image|docker||docker'], 'local-run.sh as it runs today, each adapter its own names; no refused spec ran');
  const unnamed = await imageExecutor({ ...at, engine: null }).run(specOf({ STUB_LOG: log }));
  assert.deepEqual([unnamed.ok, !unnamed.ok && unnamed.exit], [false, 64], 'an image with no engine named is refused');
  assert.equal(adapters[0].calls.length, 1, 'the fake keeps the one spec it ran');
});

/** The packed tree as cloud-test.sh packs it. @param {ReturnType<typeof product>} box */
function pack(box) {
  const tgz = path.join(tmp('rt-2221-pack-'), 'source.tgz');
  assert.equal(spawnSync('tar', ['-czf', tgz, '--exclude=node_modules', '-C', box.dir, '.']).status, 0);
  return tgz;
}

// protects: [2221-9b29c5] an image run handed a digest that rebuilds or retags the image, so the run is not the one asked for
test("[2221-9b29c5] the image adapter: a supplied digest reaches the engine's run unchanged, with no image prepared; with none, the prepared image runs by its id", { timeout: 2 * LIMIT_MS }, async () => {
  const box = product();
  const reports = tmp('rt-2221-reports-');
  const launch = (/** @type {string[]} */ image) => cloudTest(box, { RT_GCP_PROJECT: 'none', RUN_TEST_COMMAND: 'test', RUN_TEST_REPORT: 'vitest-json', RUN_SYSTEM_LANES: 'run' }, ['--launch', 'image', '--engine', 'docker', ...image, '--source', pack(box), '--reports', reports, '--run', `run-${image.length}`, '--checkout', box.dir, '--out', path.join(reports, `outcome-${image.length}.json`)], 'rational-trains/lib/test-executor/select.mjs');
  const given = await launch(['--image', DIGEST]);
  assert.equal(given.status, 0, given.out);
  assert.deepEqual(dockerCalls(box).map((c) => c[0]), ['run'], 'no inspect, no build: the digest is the image');
  assert.ok(dockerCalls(box)[0].includes(DIGEST), `the digest as given: ${dockerCalls(box)[0]}`);
  const outcome = JSON.parse(fs.readFileSync(path.join(reports, 'outcome-2.json'), 'utf8'));
  assert.deepEqual([outcome.status, outcome.reports], [0, `folder:${reports}`]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(reports, 'run-2/summary.json'), 'utf8')).runner, 'image');

  const prepared = await launch([]);
  assert.equal(prepared.status, 0, prepared.out);
  const [inspect, build, id, run] = dockerCalls(box).slice(1);
  assert.deepEqual([inspect.slice(0, 4), build[0], id.slice(0, 4)], [['image', 'inspect', '--format', '{{.Id}}'], 'build', ['image', 'inspect', '--format', '{{.Id}}']]);
  assert.ok(run.includes(IMAGE_ID) && !run.includes(inspect[4]), `run by the id it resolved, never the tag: ${run}`);
});

// protects: [2221-d7dd75] the executor's settings read in another order than the owner's word: legacy over a set value, or Cloud Build left for a deployment with a project
test('[2221-d7dd75] the choice: a set RT_TEST_EXECUTOR wins; unset, Cloud Build with a project, else RT_LOCAL_RUNNER in canonical names, said; neither set is local', () => {
  assert.deepEqual(CHOICES, ['cloud-build', 'local', 'image', 'kubernetes', 'image,local']);
  assert.deepEqual(effectiveExecutor({ executor: null, legacy: null, cloud: false }), { choice: 'local', said: null }, 'as before: this machine');
  assert.deepEqual(effectiveExecutor({ executor: null, legacy: 'image', cloud: true }), { choice: 'cloud-build', said: null }, 'as before: a project runs Cloud Build');
  assert.deepEqual(effectiveExecutor({ executor: 'image', legacy: 'host', cloud: true }), { choice: 'image', said: null });
  for (const [legacy, choice] of [['host', 'local'], ['image', 'image'], ['image,host', 'image,local']]) {
    assert.deepEqual(effectiveExecutor({ executor: null, legacy, cloud: false }), { choice, said: `RT_LOCAL_RUNNER=${legacy} is read as RT_TEST_EXECUTOR=${choice}, its legacy alias: set RT_TEST_EXECUTOR=${choice} in its place` });
  }
  const root = tmp('rt-2221-settings-');
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\n');
  const chosen = (/** @type {Record<string, string>} */ env, here = false) => chosenExecutor(loadSettings({ env, root, repoRoot: root }), { here }).choice;
  assert.equal(chosen({ RT_GCP_PROJECT: 'none' }), 'local', "the system's own RT_LOCAL_RUNNER=host is no legacy use");
  assert.equal(chosen({ RT_GCP_PROJECT: 'example-project', RT_LOCAL_RUNNER: 'image' }), 'cloud-build');
  assert.equal(chosen({ RT_GCP_PROJECT: 'example-project', RT_LOCAL_RUNNER: 'image' }, true), 'image', 'local-run.sh alone runs here whatever the project');
  assert.equal(chosen({ RT_GCP_PROJECT: 'example-project', RT_TEST_EXECUTOR: 'local', RT_LOCAL_RUNNER: 'image' }), 'local');
});

// protects: [2221-d7dd75] a deployment that set nothing new finding its local runs moved, priced, or said to use a legacy setting
test('[2221-d7dd75] cloud-test.sh with neither setting: the run on this machine as before, its report a file link, no cost, no engine asked and nothing said of legacy', { timeout: LIMIT_MS }, async () => {
  const box = product();
  const run = await cloudTest(box, { RT_GCP_PROJECT: 'none' });
  assert.equal(run.status, 0, run.out);
  const cache = cacheOf(box);
  assert.deepEqual(where(cache), ['local', os.hostname(), null, null]);
  assert.deepEqual([cache.report, cache.costUsd, cache.provisionSeconds], [`file://${reportsOf(box)}/${cache.run}/report.html`, 0, 0]);
  assert.match(run.out, new RegExp(`^== report: file://${reportsOf(box)}/${cache.run}/report.html$`, 'm'));
  assert.doesNotMatch(run.out, /legacy alias|RT_TEST_EXECUTOR/);
  assert.deepEqual(dockerCalls(box), [], 'local never asks an engine');
});

// protects: [2221-006e38] RT_TEST_EXECUTOR=image run on the host, a legacy value winning over a set one, or a value no adapter has run or recorded
test('[2221-006e38] cloud-test.sh: RT_TEST_EXECUTOR=image runs by the image adapter, over a legacy RT_LOCAL_RUNNER; local wins over a legacy image; an unknown value, kubernetes, Cloud Build with no project and an image with no engine are refused, exit 64 with the reason, nothing recorded', { timeout: 4 * LIMIT_MS }, async () => {
  const box = product();
  const image = await cloudTest(box, { RT_GCP_PROJECT: 'none', RT_TEST_EXECUTOR: 'image', RT_LOCAL_RUNNER: 'host' });
  assert.equal(image.status, 0, image.out);
  assert.deepEqual(where(cacheOf(box)), ['image', 'docker 27.3.1', null, null]);
  assert.ok(dockerCalls(box).some((c) => c[0] === 'run' && c.includes(IMAGE_ID)), 'the image adapter ran it by its id');
  assert.doesNotMatch(image.out, /legacy alias/, 'a set value: the legacy one is not read');
  const before = dockerCalls(box).length;
  const local = await cloudTest(box, { RT_GCP_PROJECT: 'none', RT_TEST_EXECUTOR: 'local', RT_LOCAL_RUNNER: 'image' });
  assert.equal(local.status, 0, local.out);
  assert.deepEqual([where(cacheOf(box)), dockerCalls(box).length], [['local', os.hostname(), null, null], before]);

  const quiet = product({ 'rational-trains/quality/record-event.mjs': LOGGER, 'rational-trains/quality/write-test-run.mjs': LOGGER });
  const noEngine = pathWithout(['docker', 'podman']);
  for (const [extra, said] of /** @type {[Record<string, string>, RegExp][]} */ ([
    [{ RT_TEST_EXECUTOR: 'podman' }, /^!! .*\(RT_TEST_EXECUTOR\) is not cloud-build, local, image, kubernetes or image,local: "podman", from RT_TEST_EXECUTOR in the environment\. Correct it there\. Nothing ran and nothing is recorded\.$/m],
    [{ RT_TEST_EXECUTOR: 'kubernetes' }, /^!! RT_TEST_EXECUTOR=kubernetes runs in one namespace of one kubeconfig context, never kubectl's current one, and RT_KUBERNETES_CONTEXT and RT_KUBERNETES_NAMESPACE are unset \(#2228\): nothing ran and nothing is recorded$/m],
    [{ RT_TEST_EXECUTOR: 'kubernetes', RT_KUBERNETES_CONTEXT: 'lab', RT_KUBERNETES_NAMESPACE: 'rt-tests' }, /^!! RT_TEST_EXECUTOR=kubernetes pulls the runner image by its digest in RT_KUBERNETES_REGISTRY, which is unset: publish the image there and name it \(#2231\): nothing ran and nothing is recorded$/m],
    [{ RT_TEST_EXECUTOR: 'cloud-build' }, /^!! RT_TEST_EXECUTOR=cloud-build, and RT_GCP_PROJECT is none: /m],
    [{ RT_LOCAL_RUNNER: 'image', PATH: noEngine }, new RegExp(`^!! RT_TEST_EXECUTOR=image, and ${NO_ENGINE}: nothing ran and nothing is recorded\\.`, 'm')],
  ])) {
    const refused = await cloudTest(quiet, { RT_GCP_PROJECT: 'none', ...extra });
    assert.equal(refused.status, 64, refused.out);
    assert.match(refused.out, said);
    assert.deepEqual([lines(quiet.logs.RECORDER_LOG), fs.existsSync(cacheFile(quiet)), fs.existsSync(reportsOf(quiet))], [[], false, false], `${JSON.stringify(extra)}: no recorder ran, no cache, no report`);
  }
});

// protects: [2221-006e38] a legacy image,host read silently, or its fallback recorded under another name than the canonical one
test('[2221-006e38] the legacy RT_LOCAL_RUNNER=image,host with no engine: said once as image,local, run on the host and recorded as fallen back from image', { timeout: LIMIT_MS }, async () => {
  const box = product();
  const fell = await cloudTest(box, { RT_GCP_PROJECT: 'none', RT_LOCAL_RUNNER: 'image,host', PATH: pathWithout(['docker', 'podman']) });
  assert.equal(fell.status, 0, fell.out);
  assert.equal(fell.out.match(/^== RT_LOCAL_RUNNER=image,host is read as RT_TEST_EXECUTOR=image,local, its legacy alias/gm)?.length, 1, fell.out);
  assert.equal(fell.out.match(/^== RT_TEST_EXECUTOR=image,local, and no docker or podman answers here: the run is on this machine's tools/gm)?.length, 1, fell.out);
  assert.deepEqual(where(cacheOf(box)), ['local', os.hostname(), 'image', NO_ENGINE]);
});

// protects: [2221-006e38] a local or image run of a deployment with a project sent through Cloud Build's staging, secrets or bucket, priced, or its reach map fetched from a bucket
test('[2221-006e38] with a BigQuery journal, RT_TEST_EXECUTOR=local and image run here: no gcloud call, the journal its own, the report, the reach map and the cost from the run\'s own folder', { timeout: 3 * LIMIT_MS }, async () => {
  const real = fs.readFileSync(path.join(here, '../../quality/write-test-run.mjs'), 'utf8');
  const box = product({ 'rational-trains.env': 'RT_GCP_PROJECT=example-project\n', 'rational-trains/quality/record-event.mjs': LOGGER, 'rational-trains/quality/write-test-run-real.mjs': real, 'rational-trains/quality/write-test-run.mjs': ROWS, 'rational-trains/ci/reach-map.mjs': LOGGER });
  for (const executor of ['local', 'image']) {
    const run = await cloudTest(box, { RT_TEST_EXECUTOR: executor }, ['--release', 'release-queue']);
    assert.equal(run.status, 0, run.out);
    const cache = cacheOf(box);
    assert.equal(cache.runner, executor, run.out);
    assert.deepEqual([cache.report, cache.costUsd], [`file://${reportsOf(box)}/${cache.run}/report.html`, 0], run.out);
    const calls = lines(box.logs.RECORDER_LOG).map((l) => JSON.parse(l));
    assert.ok(calls.some((c) => c.args[0].endsWith('write-test-run.mjs') && c.args.includes('--cache')), run.out);
    assert.ok(calls.filter((c) => /(record-event|write-test-run)\.mjs$/.test(c.args[0])).every((c) => c.project !== 'none'), `each recorder reads the deployment's project, its BigQuery journal: ${JSON.stringify(calls)}`);
    assert.ok(calls.some((c) => c.args[0].endsWith('reach-map.mjs') && c.args.join(' ') === `${c.args[0]} --keep ${reportsOf(box)}/${cache.run}/test-reach.json`), `the reach map from the run's folder: ${JSON.stringify(calls)}`);
    const links = calls.filter((c) => c.args[0].endsWith('write-test-run.mjs')).flatMap((c) => c.links);
    assert.deepEqual(links, [cache.report, cache.report], `the build's row and the wrapper's link the report where it is, never a bucket it never reached: ${JSON.stringify(calls)}`);
    fs.rmSync(box.logs.RECORDER_LOG, { force: true });
  }
  assert.deepEqual(lines(box.logs.GCLOUD_LOG), [], 'no staging, no secret, no build, no bucket');
});

// protects: [2221-006e38] a run whose project came from the environment splitting its rows: the wrapper's into that project, the run's own into the file's
test('[2221-006e38] a project named in the environment alone, over the file\'s: every recorder of a local run writes to it', { timeout: LIMIT_MS }, async () => {
  const box = product({ 'rational-trains.env': 'RT_GCP_PROJECT=example-project\n', 'rational-trains/quality/record-event.mjs': LOGGER, 'rational-trains/quality/write-test-run.mjs': LOGGER });
  const run = await cloudTest(box, { RT_TEST_EXECUTOR: 'local', RT_GCP_PROJECT: 'chosen-project' });
  assert.equal(run.status, 0, run.out);
  const recorders = lines(box.logs.RECORDER_LOG).map((l) => JSON.parse(l));
  assert.deepEqual(recorders.map((c) => [path.basename(c.args[0]), c.args.includes('--report'), c.project]), [['record-event.mjs', false, 'chosen-project'], ['write-test-run.mjs', true, 'chosen-project'], ['write-test-run.mjs', false, 'chosen-project']], run.out);
});

// protects: [2221-006e38] the deployment check or analysers.mjs judging the host's tools for an image run, or the image for a local one, by the journal's place
test("[2221-006e38] the analysers follow the executor, either journal and a conflicting legacy value: local lists this machine's missing tools, image its engine", async () => {
  const root = tmp('rt-2221-analysers-');
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\n');
  const bin = tmp('rt-2221-engine-');
  fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
  const run = async (/** @type {Record<string, string>} */ extra) => {
    const env = { PATH: bin, RT_SEMGREP_RULES: path.join(root, 'none'), ...extra };
    const asked = (/** @type {string} */ file, /** @type {string[]} */ args) => ((r) => (r.status === 0 ? r.stdout : null))(spawnSync(file, args, { env, encoding: 'utf8' }));
    return (await analyserCommands({ ...defaultIo({ root, env }), run: asked })).lines.join('\n');
  };
  for (const project of ['none', 'example-project']) {
    const local = await run({ RT_GCP_PROJECT: project, RT_TEST_EXECUTOR: 'local', RT_LOCAL_RUNNER: 'image' });
    assert.match(local, /python3 -m venv/, `${project}: this machine's missing tools, with their commands`);
    assert.match(local, /# Run by a person/);
    const image = await run({ RT_GCP_PROJECT: project, RT_TEST_EXECUTOR: 'image', RT_LOCAL_RUNNER: 'host' });
    assert.equal(image, 'Nothing to install: in the runner image (RT_TEST_EXECUTOR=image, docker).', project);
    const stopped = await run({ RT_GCP_PROJECT: project, RT_TEST_EXECUTOR: 'image', PATH: tmp('rt-2221-no-engine-') });
    assert.match(stopped, /RT_TEST_EXECUTOR=image, and no docker or podman answers here: every run on this machine stops, exit 64, until one answers; RT_TEST_EXECUTOR=image,local /, project);
  }
  assert.equal(await run({ RT_GCP_PROJECT: 'example-project', RT_LOCAL_RUNNER: 'image' }), 'Nothing to install: in the runner image, where RT_TEST_EXECUTOR=cloud-build runs the step.');
});

/** `fn` run with `vars` in this process's environment, each put back after, and what it wrote to stdout and stderr. @param {Record<string, string>} vars @param {() => unknown} fn */
async function inProcess(vars, fn) {
  const kept = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const writes = { stdout: process.stdout.write, stderr: process.stderr.write };
  const said = { stdout: '', stderr: '' };
  Object.assign(process.env, vars);
  for (const stream of /** @type {const} */ (['stdout', 'stderr'])) process[stream].write = /** @type {any} */ ((/** @type {string} */ chunk) => ((said[stream] += chunk), true));
  try {
    return { value: await fn(), ...said };
  } finally {
    Object.assign(process.stdout, { write: writes.stdout });
    Object.assign(process.stderr, { write: writes.stderr });
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

// protects: [2467-7a7d74] adapterOf reached in-process: each --launch built by its own adapter, its capacity read where it has one, an unknown one none
test('[2467-7a7d74] adapterOf in-process: local and image read no capacity, Kubernetes and Cloud Build read theirs, an unknown launch has no adapter', async () => {
  const dir = tmp('rt-2467-adapters-');
  const at = { checkout: dir, reports: dir, run: 'r1' };
  const mark = () => assert.fail('no event is marked before a run');
  const { value } = await inProcess({ PATH: tmp('rt-2467-no-tools-'), RT_KUBERNETES_CONTEXT: 'lab', RT_KUBERNETES_NAMESPACE: 'rt-tests', RT_TEST_BUNDLE_SIGNER: 'cmd:true', RT_TEST_BUNDLE_REPOSITORY: 'none', RT_TEST_WAIT_SECONDS: '60' }, () =>
    [{ launch: 'local' }, { launch: 'image', engine: 'podman' }, { launch: 'image' }, { launch: 'kubernetes' }, { launch: 'cloud-build', project: 'p', region: 'r' }].map((o) => {
      const adapter = adapterOf({ ...at, ...o }, mark);
      return adapter && [adapter.executor.name, adapter.capacity()];
    }),
  );
  assert.deepEqual(value, [
    ['local', null],
    ['image', null],
    ['image', null],
    ['kubernetes', { fit: null, why: "the namespace's quotas could not be read" }],
    ['cloud-build', { fit: null, why: 'no build CPU quota of r could be read' }],
  ]);
  assert.equal(adapterOf({ ...at, launch: 'nope' }, mark), null);
  const unset = await inProcess({ RT_KUBERNETES_CONTEXT: '', RT_KUBERNETES_NAMESPACE: '' }, () => assert.throws(() => adapterOf({ ...at, launch: 'kubernetes' }, mark), /RT_KUBERNETES_CONTEXT and RT_KUBERNETES_NAMESPACE are unset/));
  assert.equal(unset.stderr, '');
});

// protects: [2467-7a7d74] launch reached in-process: a refused or unknown adapter, a refused run, the outcome written and its status the exit, --whole kept in one part
test('[2467-7a7d74] launch in-process: an adapter that throws or is missing and a refused run exit with the reason; a run writes its outcome and exits its status, --whole kept whole', async () => {
  const dir = tmp('rt-2467-launch-');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  const o = { run: 'r2', source: path.join(dir, 'source.tgz'), reports: dir, checkout: dir, out: path.join(dir, 'outcome.json') };
  const throwing = await inProcess({}, () => launch({ ...o, launch: 'kubernetes' }, () => assert.fail('no cluster')));
  assert.deepEqual([throwing.value, throwing.stderr], [REFUSED, '!! the kubernetes executor refused the run: no cluster\n']);
  const missing = await inProcess({}, () => launch({ ...o, launch: 'nope' }, () => null));
  assert.deepEqual([missing.value, missing.stderr], [REFUSED, '!! no adapter here launches nope: local, image, kubernetes or cloud-build\n']);

  const cloud = fakeExecutor({ name: 'cloud-build', status: 3 });
  const whole = await inProcess({}, () => launch({ ...o, launch: 'cloud-build', image: DIGEST, whole: 'a coverage build stays whole' }, () => ({ executor: cloud, capacity: () => assert.fail('--whole reads no capacity') })));
  assert.deepEqual([whole.value, whole.stdout, whole.stderr], [3, '== the run in one part: a coverage build stays whole\n', '']);
  assert.deepEqual([cloud.calls[0].image, cloud.calls[0].parts, JSON.parse(fs.readFileSync(o.out, 'utf8')).status], [DIGEST, 1, 3]);

  const local = fakeExecutor({ fail: 'the slot is taken' });
  const refused = await inProcess({}, () => launch({ ...o, launch: 'local', whole: 'kept' }, () => ({ executor: local, capacity: () => null })));
  assert.deepEqual([refused.value, refused.stderr, local.calls.length], [REFUSED, '!! the local executor refused the run: the slot is taken\n', 1]);
});
