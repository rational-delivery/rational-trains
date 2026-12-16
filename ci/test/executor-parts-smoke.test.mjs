// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { asked, cleanUp, SIGNER, tmp } from './fixtures/bundle-run.mjs';
import { copySystem } from './fixtures/product.mjs';
import { ORAS } from '../image-pins.mjs';
import { stateDir } from '../../lib/files.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { NOT_RUN } from '../../lib/test-executor/port.mjs';
import { coverageOf } from '../../lib/test-executor/schedule.mjs';

after(cleanUp);

const here = path.dirname(fileURLToPath(import.meta.url));
const DIGEST = `sha256:${'cd'.repeat(32)}`;
const LIMIT_MS = 300_000;
const QUOTA = 'exceeded quota: rt-quota, requested: cpu=4, used: cpu=8, limited: cpu=8';
const write = (/** @type {string} */ file, /** @type {string} */ text, mode = 0o644) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text, { mode }));
const lines = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).sort() : []);

// fixtures/bin/kubectl whose admitted Pods run the Job's own command here: their report, exit and log are the story's.
const KUBECTL = `#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.RT_FAKE_KUBE;
const at = (name) => path.join(dir, name);
const json = (name, fallback) => (fs.existsSync(at(name)) ? JSON.parse(fs.readFileSync(at(name), 'utf8')) : fallback);
const argv = process.argv.slice(2);
const verb = argv[4];
const input = verb === 'apply' ? fs.readFileSync(0) : undefined;
const r = spawnSync(process.env.SMOKE_KUBECTL, argv, { input, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'] });
if (r.status === 0 && (verb === 'apply' || verb === 'annotate')) await pods();
process.exit(r.status ?? 1);

function pod(command, env) {
  const child = spawn(command[0], command.slice(1), { cwd: fs.mkdtempSync(at('pod-')), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  return new Promise((done) => child.on('close', (exit) => done({ exit, log })));
}

async function pods() {
  const [job, story, ran] = [json('applied.json'), json('parts.json'), json('ran.json', [])];
  const held = fs.existsSync(at('admitted')) || !fs.existsSync(at('quota')) ? [] : fs.readFileSync(at('quota'), 'utf8').split(/\\s+/).filter(Boolean).map(Number);
  const due = story.flatMap((part, i) => (part.exit === null || ran.includes(i) || held.includes(i) ? [] : [i]));
  if (!due.length) return;
  const run = job.metadata.annotations['rational-trains/run'];
  const c = job.spec.template.spec.containers[0];
  const mounts = (c.volumeMounts ?? []).map((m) => [m.mountPath, at('volume-' + m.name)]);
  for (const [, to] of mounts) (fs.mkdirSync(to, { recursive: true }), fs.writeFileSync(path.join(to, 'config.json'), '{}'));
  const expand = (word) => mounts.reduce((v, [from, to]) => v.replace(from, to), word.replaceAll('$$', '$'));
  const env = Object.fromEntries(c.env.filter((e) => 'value' in e).map((e) => [e.name, expand(e.value)]));
  const app = at('image/app');
  fs.mkdirSync(path.join(app, 'node_modules'), { recursive: true });
  const ended = await Promise.all(due.map((i) => pod(c.command.map(expand), { PATH: process.env.PATH, HOME: fs.mkdtempSync(at('home-')), TMPDIR: fs.mkdtempSync(at('tmp-')), JOB_COMPLETION_INDEX: String(i), RUN_IMAGE_APP: app, ...env })));
  for (const [k, i] of due.entries()) {
    const get = spawnSync('sh', ['-c', process.env.RT_TEST_BUNDLE_SIGNER.replace(/^cmd:/, '') + ' "$@"', 'sign', 'GET', run + '/report-' + (i + 1) + '.tgz', '600'], { encoding: 'utf8' }).stdout.trim();
    const res = await fetch(get);
    fs.mkdirSync(at('reports/' + (i + 1)), { recursive: true });
    if (res.ok) spawnSync('tar', ['-xzf', '-', '-C', at('reports/' + (i + 1))], { input: Buffer.from(await res.arrayBuffer()) });
    story[i] = ended[k];
  }
  fs.writeFileSync(at('parts.json'), JSON.stringify(story));
  fs.writeFileSync(at('ran.json'), JSON.stringify([...ran, ...due]));
}
`;

/** @param {string} store the registry's folder: a push keeps the source by its manifest's digest, a pull by digest gets it */
const orasStub = (store) => `#!/bin/sh
echo "$*" >> '${store}/calls'
case "$1" in
  version) echo 'Version:        ${ORAS.version}' ;;
  resolve) echo '${DIGEST}' ;;
  push) sha256sum source.tgz | cut -c1-64 > manifest.json; cp source.tgz '${store}'/"$(sha256sum manifest.json | cut -c1-64)".tgz ;;
  pull) [ -f "$3" ] || exit 1; mkdir -p "$5"; cp '${store}'/"\${6##*@sha256:}".tgz "$5/source.tgz" ;;
  *) exit 1 ;;
esac
`;

/** @param {string} name @param {number} n @param {boolean} [failing] its first test fails under RUN_SMOKE_FAIL=1 */
const nodeTests = (name, n, failing = false) =>
  [
    "import { test } from 'node:test';",
    "import fs from 'node:fs';",
    "import { refused } from '../../lib/test-executor/port.mjs';",
    ...Array.from({ length: n }, (_, k) => `test('${name} ${k + 1}', () => {\n  fs.appendFileSync(process.env.RUN_SMOKE_PROBE, '${name} ${k + 1}\\n');\n  if (${failing && k === 0} && process.env.RUN_SMOKE_FAIL === '1') throw new Error(refused('${name} fails on purpose').reason);\n});`),
  ].join('\n');

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

function product() {
  const dir = path.join(tmp('rt-2234-product-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  for (const n of [1, 2, 3, 4]) write(path.join(dir, `rational-trains/cloud-reviewer/test/r${n}.test.mjs`), nodeTests(`reviewer ${n}`, 1 + (n % 2)));
  for (const n of [1, 2, 3, 4, 5]) write(path.join(dir, `rational-trains/ci/test/c${n}.test.mjs`), nodeTests(`ci ${n}`, 1 + (n % 3), n === 3));
  write(path.join(dir, 'suite.mjs'), "import fs from 'node:fs';\nfs.appendFileSync(process.env.RUN_SMOKE_PROBE, 'suite 1\\nsuite 2\\n');\nconsole.log('ℹ tests 2\\nℹ pass 2\\nℹ fail 0');\n");
  const cases = [1, 2, 3].map((n) => `<testcase classname="jvm" name="t${n}" file="jvm/t.test.js"/>`).join('');
  write(path.join(dir, 'lane.mjs'), `import fs from 'node:fs';\nfs.appendFileSync(process.env.RUN_SMOKE_PROBE, 'jvm 1\\njvm 2\\njvm 3\\n');\nfs.mkdirSync('out', { recursive: true });\nfs.writeFileSync('out/junit.xml', '<testsuites><testsuite name="jvm" file="jvm/t.test.js">${cases}</testsuite></testsuites>');\n`);
  write(path.join(dir, 'lanes.json'), JSON.stringify([{ name: 'jvm', command: 'node lane.mjs', report: { format: 'junit-xml', dialect: 'jest-junit', path: 'out/*.xml' } }]));
  const { name } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  write(path.join(dir, 'package-lock.json'), JSON.stringify({ name, lockfileVersion: 3, requires: true, packages: { '': { name } } }));
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_SYSTEM_LANES=run\nRT_TEST_COMMAND=cmd:node suite.mjs\nRT_TEST_REPORT=none\nRT_TEST_LANES=lanes.json\n');
  write(path.join(dir, '.gitignore'), 'rational-trains.env\nnode_modules/\nout/\n');
  write(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=none\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-product\n');
  fs.mkdirSync(path.join(dir, 'node_modules'));
  git(dir, 'init', '-q', '-b', 'feat/2234-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return dir;
}

function world() {
  const home = tmp('rt-2234-home-');
  const [bin, registry] = [path.join(home, 'bin'), path.join(home, 'registry')];
  fs.mkdirSync(registry);
  write(path.join(bin, 'kubectl'), KUBECTL, 0o755);
  write(path.join(bin, 'oras'), orasStub(registry), 0o755);
  const state = stateDir(home, null);
  return { home, bin, registry, dir: product(), reports: path.join(state, 'reports'), journal: path.join(state, 'journal.db'), inbox: path.join(state, 'inbox') };
}

const QUOTAS = JSON.stringify({ items: [{ metadata: { name: 'rt-quota' }, status: { hard: { 'requests.cpu': '12' }, used: { 'requests.cpu': '0' } } }] });
const THREE = JSON.stringify([{ exit: 0 }, { exit: 0 }, { exit: 0 }]);

/**
 * One cloud-test.sh run of `w`'s product, on this machine, or on the fake cluster whose story `kube` tells.
 * @param {ReturnType<typeof world>} w @param {{ kube?: Record<string, string> | null, env?: Record<string, string>, args?: string[] }} o
 */
function launch(w, { kube = null, env = {}, args = [] }) {
  const cluster = kube && tmp('rt-2234-kube-');
  for (const [name, text] of Object.entries(kube ?? {})) write(path.join(/** @type {string} */ (cluster), name), text);
  const probe = path.join(tmp('rt-2234-probe-'), 'ran.txt');
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|RT_|XDG_|GCLOUD_|REPORTS_BUCKET$|BUILD_ID$|BQ_)/.test(k)));
  const where = cluster
    ? { RT_TEST_EXECUTOR: 'kubernetes', RT_KUBERNETES_CONTEXT: 'lab', RT_KUBERNETES_NAMESPACE: 'rt-tests', RT_KUBERNETES_REGISTRY: 'registry.example.test/rt/runner', RT_TEST_BUNDLE_SIGNER: SIGNER, RT_FAKE_KUBE: cluster, SMOKE_KUBECTL: path.join(here, 'fixtures/bin/kubectl') }
    : { RT_TEST_EXECUTOR: 'local' };
  const names = { ...rest, HOME: w.home, RT_TEST_REAL_HOME: w.home, TMPDIR: tmp('rt-2234-tmp-'), PATH: `${w.bin}${path.delimiter}${process.env.PATH}`, npm_config_update_notifier: 'false', RT_QUALITY_OFF: '0', RT_GCP_PROJECT: 'none', RUN_SMOKE_PROBE: probe, ...where, ...env };
  const child = spawn('bash', ['rational-trains/ci/cloud-test.sh', '--no-local-static', ...args], { cwd: w.dir, env: names, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => child.pid && process.kill(-child.pid, 'SIGKILL'), LIMIT_MS);
  return /** @type {Promise<{ status: number | null, out: string, run: string, summary: any, job: any, ran: string[] }>} */ (
    new Promise((resolve) =>
      child.on('close', (status) => {
        clearTimeout(limit);
        const file = path.join(w.home, `.cache/rt-cloud-test/feat-2234-x${args.includes('--coverage') ? '.coverage' : ''}.json`);
        const run = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).run : '';
        const read = (/** @type {string} */ at) => (fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, 'utf8')) : null);
        resolve({ status, out, run, summary: read(path.join(w.reports, run, 'summary.json')), job: cluster && read(path.join(cluster, 'applied.json')), ran: lines(probe) });
      }),
    )
  );
}

/** What a verdict and its counts are, wherever the run ran. @param {any} s */
const counts = (s) => ({
  verdict: s.verdict,
  tests: s.tests,
  reviewer: [s.reviewer.status, s.reviewer.pass, s.reviewer.fail],
  ci: [s.ci.status, s.ci.pass, s.ci.fail],
  lanes: (s.productLanes ?? []).map((/** @type {any} */ l) => [l.name, l.status, l.pass, l.fail, l.junit?.totals]),
});
const gatesBut = (/** @type {any} */ s, /** @type {string} */ gate) => s.failedGates.filter((/** @type {string} */ g) => g !== gate).sort();

/** The run's rows and result files, and any a part left of its own. @param {ReturnType<typeof world>} w @param {string} run */
function recorded(w, run) {
  const db = openDatabase(w.journal);
  const rows = db.prepare('SELECT source, verdict, runner, runner_location, tests_total, reviewer_lane_pass, runner_lane_pass FROM test_runs WHERE run_id = ? ORDER BY source').all(run);
  const strays = db.prepare('SELECT run_id FROM test_runs WHERE run_id LIKE ?').all(`${run}-part-%`).length;
  const files = (fs.existsSync(w.inbox) ? fs.readdirSync(w.inbox) : []).filter((f) => f.startsWith('test-run.')).map((f) => JSON.parse(fs.readFileSync(path.join(w.inbox, f), 'utf8')).subject.run_id);
  return { rows, strays, files: files.filter((id) => id.startsWith(run)) };
}
const envOf = (/** @type {any} */ job) => Object.fromEntries(job.spec.template.spec.containers[0].env.map((/** @type {any} */ e) => [e.name, e.value]));

/** @type {Promise<{ w: ReturnType<typeof world>, one: Awaited<ReturnType<typeof launch>> }> | null} */
let green = null;
const greenWorld = () =>
  (green ??= (async () => {
    const w = world();
    return { w, one: await launch(w, {}) };
  })());

// protects: [2234-df11a2] a run in parts on the executor whose verdict or counts differ from the same tests run once, a test run twice or never, or a part recorded as a run
test('[2234-df11a2] the three-part run on the fake cluster gives the single run\'s verdict and counts: one run here, then three Pods from the presigned bundle, merged and recorded once', { timeout: LIMIT_MS * 2 }, async () => {
  const { w, one } = await greenWorld();
  assert.equal(one.status, 0, one.out);
  const three = await launch(w, { kube: { 'parts.json': THREE, 'quotas.json': QUOTAS } });
  assert.equal(three.status, 0, three.out);
  assert.match(three.out, /^== the run in 3 parts: the quota rt-quota has 0 of 12 requests\.cpu used, 4 a part$/m);
  assert.deepEqual([three.job.spec.completions, three.job.spec.parallelism, three.job.spec.template.spec.containers[0].command[2]], [3, 3, 'exec "$@" --part "$((JOB_COMPLETION_INDEX + 1))/3"']);

  assert.deepEqual(counts(three.summary), counts(one.summary), three.out);
  assert.deepEqual([one.summary.verdict, one.summary.reviewer.pass, one.summary.ci.pass, one.summary.tests.total, one.summary.productLanes[0].pass], ['PASSED', 6, 11, 2, 3]);
  assert.deepEqual([three.summary.failedGates, three.summary.parts, three.summary.runner, one.summary.runner], [[], { count: 3, problems: [] }, 'kubernetes', 'local']);
  assert.deepEqual(three.ran, one.ran, 'every test ran once, in one part');
  assert.equal(new Set(three.ran).size, three.ran.length);

  const store = asked.filter((a) => a.includes(` ${three.run}/source.tgz`));
  assert.deepEqual(store, [`PUT ${three.run}/source.tgz`, ...Array(3).fill(`GET ${three.run}/source.tgz`)], 'the source went up once, by its presigned PUT, and each Pod took it by its GET');
  assert.equal(envOf(three.job).RUN_SOURCE_OCI, undefined);

  const { rows, strays, files } = recorded(w, three.run);
  const byOne = recorded(w, one.run).rows.map((r) => [r.source, r.verdict, r.tests_total, r.reviewer_lane_pass, r.runner_lane_pass]);
  assert.deepEqual(rows.map((r) => [r.source, r.verdict, r.tests_total, r.reviewer_lane_pass, r.runner_lane_pass]), byOne, 'the same rows as the run in one piece');
  assert.deepEqual(rows.map((r) => [r.runner, r.runner_location]), [['kubernetes', 'lab/rt-tests'], ['kubernetes', 'lab/rt-tests']]);
  assert.deepEqual([strays, files], [0, [three.run]], 'one result file, and no part recorded as a run of its own');
});

// protects: a part that fails read as passed or counted otherwise than in one run, a source by OCI that the Pods never pull, or a missing part read as passed
test('a failed test fails the merged verdict with the same counts as one run, its part named, over an OCI source; a missing part fails it, never read as passed', { timeout: LIMIT_MS * 3 }, async () => {
  const w = world();
  const red = { RUN_SMOKE_FAIL: '1' };
  const one = await launch(w, { env: red });
  assert.equal(one.status, 1, one.out);
  const oci = { RT_TEST_BUNDLE_REPOSITORY: 'registry.example.test/rt/source', RT_TEST_BUNDLE_PULL_SECRET: 'rt-bundle-read' };
  const three = await launch(w, { kube: { 'parts.json': THREE, 'quotas.json': QUOTAS }, env: { ...red, ...oci } });
  assert.equal(three.status, 1, three.out);
  assert.deepEqual(counts(three.summary), counts(one.summary), three.out);
  assert.deepEqual([one.summary.verdict, one.summary.ci.fail, gatesBut(three.summary, 'parts'), gatesBut(one.summary, 'parts')], ['FAILED', 1, one.summary.failedGates, ['ci']]);
  assert.equal(three.summary.parts.problems.length, 1, three.out);
  assert.match(three.summary.parts.problems[0], /^part [123]\/3 failed, exit 1$/);
  assert.deepEqual(three.ran, one.ran);

  const env = envOf(three.job);
  assert.match(env.RUN_SOURCE_OCI, /^registry\.example\.test\/rt\/source@sha256:[0-9a-f]{64}$/);
  assert.equal(env.RUN_SOURCE_GET, undefined);
  assert.deepEqual(three.job.spec.template.spec.volumes.map((/** @type {any} */ v) => v.secret.secretName), ['rt-bundle-read']);
  assert.equal(lines(path.join(w.registry, 'calls')).filter((c) => c.startsWith(`pull --registry-config `) && c.endsWith(env.RUN_SOURCE_OCI)).length, 3, 'each Pod pulled the source by its digest');
  assert.deepEqual(asked.filter((a) => a.includes(` ${three.run}/source.tgz`)), [], 'the store never saw the source');

  const missing = await launch(w, { kube: { 'parts.json': JSON.stringify([{ exit: 0 }, { exit: 0 }, { exit: null }]), 'quotas.json': QUOTAS } });
  assert.equal(missing.status, 1, missing.out);
  assert.match(missing.out, /^!! part 3\/3 left no report \(no Pod of it is left: its report could not be fetched: HTTP 404\): the run is not passed$/m);
  assert.deepEqual([missing.summary.verdict, missing.summary.failedGates.includes('parts'), missing.summary.parts.problems], ['FAILED', true, ['part 3/3 is missing']]);
  const { rows, strays, files } = recorded(w, missing.run);
  assert.deepEqual([rows.map((r) => [r.source, r.verdict]), strays, files], [[['build', 'FAILED'], ['wrapper', 'FAILED']], 0, [missing.run]]);
});

// protects: a part the quota held that never runs once room frees, or runs and changes the verdict; a run past its wait read as failed or passed
test('a part the quota holds waits, then runs once its Job is nudged into room, and the run gives the single run\'s verdict and counts; past its wait another is not run', { timeout: LIMIT_MS * 3 }, async () => {
  const { w, one } = await greenWorld();
  const held = await launch(w, { kube: { 'parts.json': THREE, 'quotas.json': QUOTAS, quota: '2', room: 'nudge 1' }, env: { RT_TEST_WAIT_SECONDS: '600' } });
  assert.equal(held.status, 0, held.out);
  assert.match(held.out, new RegExp(`^== waiting \\(quota\\): ${QUOTA}; the run starts when room frees, and is not run past 10 min$`, 'm'));
  assert.match(held.out, /^== resumed: every part has its Pod, after \d+ s waiting \(quota\)$/m);
  assert.deepEqual(counts(held.summary), counts(one.summary), held.out);
  assert.deepEqual(held.ran, one.ran);

  const expired = await launch(w, { kube: { 'parts.json': THREE, 'quotas.json': QUOTAS, quota: '2' }, env: { RT_TEST_WAIT_SECONDS: '2' } });
  assert.equal(expired.status, NOT_RUN.exit, expired.out);
  assert.deepEqual([expired.summary.verdict, expired.summary.failedGates, expired.summary.parts.expired], [NOT_RUN.verdict, [], ['part 3/3 never ran: not run (waited too long)']]);
  assert.ok(expired.ran.length < one.ran.length && expired.ran.every((t) => one.ran.includes(t)), "the held part's tests never ran");
});

// protects: #2236 a coverage build split on the executor, its LCOV partial or not of its own commit, which the nightly mutation run would then read
test('the nightly coverage build on the executor runs in one piece, its LCOV that of the run here for the same commit, which the mutation run reads by its share on this machine, never in parts (#2233)', { timeout: LIMIT_MS * 2 }, async () => {
  const { w } = await greenWorld();
  const args = ['--coverage', 'coverage-daily'];
  const one = await launch(w, { args });
  assert.equal(one.status, 0, one.out);
  const whole = await launch(w, { kube: { 'parts.json': JSON.stringify([{ exit: 0 }]), 'quotas.json': QUOTAS }, args });
  assert.equal(whole.status, 0, whole.out);
  assert.match(whole.out, /^== the run in one part: a coverage build scores and mutates its LCOV in the runner image, in one piece$/m);
  assert.deepEqual([whole.job.spec.completions, whole.summary.coverageBuild, whole.summary.runner], [1, true, 'kubernetes']);
  assert.deepEqual(counts(whole.summary), counts(one.summary));
  const sources = (/** @type {string} */ run) => fs.readdirSync(path.join(w.reports, run, 'coverage')).filter((f) => f.endsWith('.lcov')).flatMap((f) => lines(path.join(w.reports, run, 'coverage', f)).filter((l) => l.startsWith('SF:')).map((l) => `${f} ${l.replace(/^SF:.*?rational-trains\//, '')}`));
  assert.ok(sources(one.run).some((s) => s.endsWith('lib/test-executor/port.mjs')), sources(one.run).join('\n'));
  assert.deepEqual(sources(whole.run).sort(), sources(one.run).sort());
  assert.deepEqual(coverageOf({ reports: w.reports, commit: git(w.dir, 'rev-parse', 'HEAD') }), { dir: path.join(w.reports, whole.run) }, "the night's mutation run takes this build's LCOV");
});
