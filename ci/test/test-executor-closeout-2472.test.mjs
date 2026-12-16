import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadSettings } from '../../lib/settings.mjs';
import { collectReport, environmentRefusal } from '../../lib/test-executor/bundle.mjs';
import { renderJob } from '../../lib/test-executor/kubernetes-job.mjs';
import { kubernetesExecutor } from '../../lib/test-executor/kubernetes.mjs';

// Node's asynchronous stdout pipe writes are unavailable in the test-author sandbox.
// Keep TAP visible to the parent runner with synchronous writes in this file's process.
process.stdout._write = (chunk, encoding, callback) => { fs.writeSync(1, chunk); callback(); };
process.stdout._writev = (chunks, callback) => { for (const { chunk } of chunks) fs.writeSync(1, chunk); callback(); };

const IMAGE = `registry.example.test/rt/test-runner@sha256:${'ab'.repeat(32)}`;
const CLUSTER = { context: 'lab', namespace: 'rt-tests', registry: null, pullSecret: null };
const ENVIRONMENT = { file: 'app/.env', names: [], secret: null };
const FAKE_KUBECTL = fileURLToPath(new URL('./fixtures/bin/kubectl', import.meta.url));
const SETTINGS = new URL('../../lib/settings.mjs', import.meta.url).href;
const BUNDLE = new URL('../../lib/test-executor/bundle.mjs', import.meta.url).href;

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2472-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const spec = (source, over = {}) => ({ run: 'car-2472', image: IMAGE, source, env: {}, resources: { machine: null }, parts: 1, ...over });
const lines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

// Extend the existing fake's responses locally, without changing its shared fixture.
// Every operation still goes through that fake, including apply, read and delete.
function cluster(t, { reason = null, parts = 1, at = {} } = {}) {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'parts.json'), JSON.stringify(Array.from({ length: parts }, () => ({ exit: 0 }))));
  fs.writeFileSync(path.join(dir, 'hang'), ''); // The shared fake must never send a real report PUT.
  const source = path.join(dir, 'source.tgz');
  fs.writeFileSync(source, 'packed source');
  const kubectl = path.join(dir, 'kubectl.mjs');
  fs.writeFileSync(kubectl, `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const args = process.argv.slice(2);
const stdin = ${JSON.stringify(path.join(dir, 'stdin-'))} + process.pid;
const stdout = ${JSON.stringify(path.join(dir, 'stdout-'))} + process.pid;
const stderr = ${JSON.stringify(path.join(dir, 'stderr-'))} + process.pid;
fs.writeFileSync(stdin, args.includes('apply') ? fs.readFileSync(0) : '');
const fds = [fs.openSync(stdin, 'r'), fs.openSync(stdout, 'w'), fs.openSync(stderr, 'w')];
const r = spawnSync(process.execPath, [${JSON.stringify(FAKE_KUBECTL)}, ...args], {
  env: { ...process.env, RT_FAKE_KUBE: ${JSON.stringify(dir)} }, stdio: fds,
});
fds.forEach((fd) => fs.closeSync(fd));
fs.writeSync(2, fs.readFileSync(stderr));
if (r.status !== 0) process.exit(r.status ?? 1);
let text = fs.readFileSync(stdout, 'utf8');
const get = args.indexOf('get');
const reason = ${JSON.stringify(reason)};
if (get !== -1 && args[get + 1] === 'pods') {
  const list = JSON.parse(text);
  for (const pod of list.items) pod.status = reason
    ? { phase: 'Pending', containerStatuses: [{ name: 'tests', state: { waiting: { reason } } }] }
    : { phase: 'Succeeded', containerStatuses: [{ name: 'tests', state: { terminated: { exitCode: 0 } } }] };
  text = JSON.stringify(list);
} else if (get !== -1 && args[get + 1] === 'job' && !reason) {
  const job = JSON.parse(text);
  job.status = { conditions: [{ type: 'Complete', status: 'True' }] };
  text = JSON.stringify(job);
}
fs.writeSync(1, text);
`, { mode: 0o755 });
  const signerFile = path.join(dir, 'signer.mjs');
  const signatures = path.join(dir, 'signatures.jsonl');
  fs.writeFileSync(signerFile, `import fs from 'node:fs';
const [method, key, seconds] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(signatures)}, JSON.stringify({ method, key, seconds: Number(seconds) }) + '\\n');
fs.writeSync(1, 'https://store.example.test/' + key + '?method=' + method + '&seconds=' + seconds + '\\n');
`);
  let fetched = 0;
  let collected = 0;
  const executor = kubernetesExecutor({
    cluster: CLUSTER, kubectl, signer: `cmd:${process.execPath} ${signerFile}`,
    environment: ENVIRONMENT, reports: `folder:${dir}/reports`,
    pollMs: 1, limitMs: 1500, out: { write() {} },
    fetchImpl: async () => { fetched++; return { ok: true }; },
    collect: async () => { collected++; return { status: 0 }; },
    ...at,
  });
  return { dir, source, executor, signatures, calls: () => lines(path.join(dir, 'calls.jsonl')), fetched: () => fetched, collected: () => collected };
}

test('[2472-9482e4] one-part report collection resolves the journal project from settings despite cloud-test.sh injecting none', async (t) => {
  const dir = scratch(t);
  const config = path.join(dir, 'settings');
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, 'dispatch.env'), 'RT_GCP_PROJECT=journal-project-2472\n');
  const report = path.join(dir, 'report');
  fs.mkdirSync(report);
  fs.writeFileSync(path.join(report, 'status'), '0\n');
  fs.writeFileSync(path.join(report, 'summary.json'), '{"verdict":"PASSED"}\n');
  const packed = spawnSync('tar', ['-czf', '-', '-C', report, '.']);
  assert.equal(packed.status, 0, String(packed.stderr));
  const archive = path.join(dir, 'report.tgz');
  fs.writeFileSync(archive, packed.stdout);
  const writer = path.join(dir, 'writer.mjs');
  const log = path.join(dir, 'journal.json');
  // Observe the settings the real writer would resolve; no database or cloud credentials are used.
  fs.writeFileSync(writer, `import fs from 'node:fs';
import { loadSettings } from ${JSON.stringify(SETTINGS)};
const s = loadSettings({ root: null, repoRoot: ${JSON.stringify(config)} });
fs.writeFileSync(process.env.WRITE_LOG, JSON.stringify({ project: s.get('project'), source: s.sourceOf('project').level }));
`);
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME,
    RT_TEST_REAL_HOME: process.env.RT_TEST_REAL_HOME, RT_TEST_CHECKOUT: process.env.RT_TEST_CHECKOUT,
    RT_LOCAL_SETTINGS_DIR: config, RT_GCP_PROJECT: 'none', WRITE_LOG: log,
  };
  assert.equal(loadSettings({ env: { ...env, RT_GCP_PROJECT: undefined }, root: null, repoRoot: config }).get('project'), 'journal-project-2472');
  assert.equal(env.RUN_JOURNAL_PROJECT, undefined, 'the project is set only in the settings file');
  // Keep real archive extraction, using a file so the journal test does not depend on stdin pipe EOF behavior.
  const actualSpawn = childProcess.spawnSync;
  const extraction = t.mock.method(childProcess, 'spawnSync', (program, args, options) => {
    if (program === 'tar' && args[0] === '-xzf') {
      assert.deepEqual(options.input, packed.stdout, 'extract the report that was fetched');
      return actualSpawn(program, ['-xzf', archive, ...args.slice(2)]);
    }
    return actualSpawn(program, args, options);
  });
  syncBuiltinESMExports();
  let got;
  try {
    got = await collectReport({ get: 'https://store.example.test/report-1.tgz', run: 'car-2472-whole', reports: `folder:${dir}/kept`, writer, env, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => packed.stdout }) });
  } finally {
    extraction.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(got, { status: 0, uploaded: true });
  assert.ok(fs.existsSync(log), 'the report writer ran');
  assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).project, 'journal-project-2472');
});

test('[2472-eb1708] all Kubernetes source and report links cover a configured 20-hour wait and the two-hour run limit', async (t) => {
  const settings = loadSettings({ env: { RT_TEST_WAIT_SECONDS: '72000' }, root: null, localDir: null });
  const waitSeconds = Number(settings.get('testWaitSeconds'));
  const k = cluster(t, { parts: 2, at: { waitMs: waitSeconds * 1000, limitMs: 2 * 3600_000 } });
  const result = await k.executor.run(spec(k.source, { parts: 2 }));
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.value.status, 0);
  assert.equal(k.collected(), 2);
  const signed = lines(k.signatures);
  assert.deepEqual(signed.map(({ method, key }) => `${method} ${key}`).sort(), [
    'PUT car-2472/source.tgz', 'GET car-2472/source.tgz',
    'PUT car-2472/report-1.tgz', 'GET car-2472/report-1.tgz',
    'PUT car-2472/report-2.tgz', 'GET car-2472/report-2.tgz',
  ].sort());
  for (const link of signed) assert.ok(link.seconds >= waitSeconds + 2 * 3600,
    `${link.method} ${link.key} lives ${link.seconds}s, less than the ${waitSeconds + 2 * 3600}s wait plus run limit`);
});

test('[2472-defd82] an absent app-env Secret lets the worker start and refuse with exit 64 naming that Secret', (t) => {
  const dir = scratch(t);
  const environment = { file: 'app/.env', names: ['EXAMPLE_KEY'], secret: 'rt-app-env-2472' };
  const worker = spawnSync(process.execPath, ['--input-type=module', '-e', `
import fs from 'node:fs';
console.error = (...args) => fs.writeSync(2, args.join(' ') + '\\n');
import { work } from ${JSON.stringify(BUNDLE)};
process.exitCode = await work(process.argv[1], [], { RUN_TEST_ENV: process.argv[2] });
`, dir, JSON.stringify(environment)], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  assert.equal(worker.status, 64, worker.stderr);
  assert.match(worker.stderr, /EXAMPLE_KEY/);
  assert.match(worker.stderr, /deliver the secret rt-app-env-2472 as APP_ENV/);
  assert.match(worker.stderr, /No test ran/);
  assert.equal(environmentRefusal({ ...environment, names: [] }, undefined), null, 'no .env names need no Secret');
  const job = renderJob(spec('/unused/source.tgz'), { ...CLUSTER, staged: {
    env: { RUN_TEST_ENV: JSON.stringify(environment), RUN_REPORT_PUT: 'https://store.example.test/report', RUN_REPORTS_AT: 'folder:/reports' }, reports: [],
  } });
  const appEnv = job.spec.template.spec.containers[0].env.find(({ name }) => name === 'APP_ENV');
  assert.deepEqual(appEnv.valueFrom.secretKeyRef, { name: environment.secret, key: '.env', optional: true },
    'a missing Secret or .env key must reach the worker instead of blocking container creation');
});

for (const reason of ['CreateContainerConfigError', 'ErrImagePull', 'ImagePullBackOff', 'InvalidImageName']) {
  test(`[2472-b5aaad] a Pending Pod waiting on ${reason} refuses on its first read and deletes its Job`, async (t) => {
    const k = cluster(t, { reason });
    const result = await k.executor.run(spec(k.source));
    const calls = k.calls().map((args) => args.slice(4, 6).join(' '));
    assert.equal(calls.at(-1), 'delete job');
    assert.equal(fs.existsSync(path.join(k.dir, 'job.json')), false);
    assert.equal(k.collected(), 0, 'a container that never started has no report to collect');
    assert.equal(k.fetched(), 1, 'only the source upload uses the fake store');
    assert.deepEqual([result.ok, result.exit], [false, 64]);
    assert.ok(result.reason.includes(reason), `refusal must name ${reason}: ${result.reason}`);
    assert.equal(calls.filter((verb) => verb === 'get pods').length, 1, 'the first Pending Pod read must refuse without waiting for the run limit');
    assert.equal(calls.includes('logs -f'), false, 'a container that cannot start has no log to follow');
  });
}
