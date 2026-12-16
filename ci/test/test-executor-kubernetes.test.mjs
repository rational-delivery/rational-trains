// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { asked, cleanUp, SIGNER, tmp } from './fixtures/bundle-run.mjs';
import { kubernetesExecutor } from '../../lib/test-executor/kubernetes.mjs';

after(cleanUp);

const here = path.dirname(fileURLToPath(import.meta.url));
const DIGEST = `sha256:${'cd'.repeat(32)}`;
const IMAGE = `registry.example.test/rt/test-runner@${DIGEST}`;
const CLUSTER = { context: 'lab', namespace: 'rt-tests', registry: null, pullSecret: null };
const ENVIRONMENT = { file: '.env', names: [], secret: null };
const WRITER = `import fs from 'node:fs';
fs.appendFileSync(process.env.WRITE_LOG, JSON.stringify({ run: process.argv[process.argv.indexOf('--run') + 1], inbox: process.argv[process.argv.indexOf('--inbox') + 1] }) + '\\n');
`;

/** A cluster of `parts` ([{ exit, log }]) behind the fake kubectl, and the executor that drives it. */
function cluster(parts, { files = {}, at = {} } = {}) {
  const dir = tmp('rt-2229-kube-');
  fs.writeFileSync(path.join(dir, 'parts.json'), JSON.stringify(parts));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  const source = path.join(dir, 'source.tgz');
  fs.writeFileSync(source, 'the packed tree');
  const writer = path.join(dir, 'writer.mjs');
  fs.writeFileSync(writer, WRITER);
  process.env.RT_FAKE_KUBE = dir;
  process.env.WRITE_LOG = path.join(dir, 'write.log');
  const reports = tmp('rt-2229-reports-');
  let said = '';
  const executor = kubernetesExecutor({ cluster: CLUSTER, signer: SIGNER, environment: ENVIRONMENT, reports: `folder:${reports}`, inbox: 'folder:/inbox', writer, pollMs: 10, out: { write: (t) => (said += t) }, ...at });
  const calls = () => fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const writes = () => (fs.existsSync(process.env.WRITE_LOG) ? fs.readFileSync(process.env.WRITE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, source, reports, executor, calls, writes, said: () => said };
}
const spec = (source, over = {}) => ({ run: 'car-2229-run', image: IMAGE, source, env: {}, resources: { machine: null }, parts: 3, ...over });
/** A call's verb, after the context and namespace every call names first. */
const verbs = (calls) => calls.map((c) => (assert.deepEqual(c.slice(0, 4), ['--context', 'lab', '-n', 'rt-tests'], c.join(' ')), c.slice(4, 6).join(' ')));

// protects: [2229-76c51b] a run in parts whose Job is never applied, watched, collected part by part or deleted
test('[2229-76c51b] through a fake kubectl, a three-part run applies its Job, watches it, streams three logs, collects three reports and deletes the Job', async () => {
  const k = cluster([0, 1, 2].map((i) => ({ exit: 0, log: `part ${i + 1} ran its share\n` })));
  const before = asked.length;
  const result = await k.executor.run(spec(k.source));
  assert.ok(result.ok, JSON.stringify(result));
  const { status, reports, job, parts } = result.value;
  assert.equal(status, 0, k.said());
  assert.deepEqual(parts, [1, 2, 3].map((part) => ({ part, status: 0, report: true })));
  assert.equal(reports, `folder:${k.reports}`);

  const seen = verbs(k.calls());
  assert.deepEqual([seen[0], seen.at(-1)], ['apply -f', 'delete job'], 'applied first, deleted last');
  assert.ok(seen.includes('get job') && seen.includes('get pods'), 'watched');
  assert.equal(seen.filter((v) => v === 'logs -f').length, 3, "each part's log followed once");
  assert.deepEqual(k.calls().at(-1).slice(4), ['delete', 'job', job, '--ignore-not-found', '--wait=false']);
  const env = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(k.dir, 'applied.json'), 'utf8')).spec.template.spec.containers[0].env.map((e) => [e.name, e.value]));
  assert.deepEqual([env.RUN_RUNNER, env.RUN_RUNNER_LOCATION, env.RUN_DIR], ['kubernetes', 'lab/rt-tests', 'car-2229-run'], "the report and the journal row say where the run ran, and its name");
  for (const i of [1, 2, 3]) assert.match(k.said(), new RegExp(`^\\[part ${i}/3\\] part ${i} ran its share$`, 'm'));

  assert.deepEqual(asked.slice(before), ['PUT car-2229-run/source.tgz', 'PUT car-2229-run/report-1.tgz', 'PUT car-2229-run/report-2.tgz', 'PUT car-2229-run/report-3.tgz', 'GET car-2229-run/report-1.tgz', 'GET car-2229-run/report-2.tgz', 'GET car-2229-run/report-3.tgz'], 'the source up, each part\'s report by its own handle');
  for (const part of [1, 2, 3]) assert.equal(JSON.parse(fs.readFileSync(path.join(k.reports, `car-2229-run-part-${part}/summary.json`), 'utf8')).part, part);
  assert.deepEqual(k.writes(), [1, 2, 3].map((part) => ({ run: `car-2229-run-part-${part}`, inbox: 'folder:/inbox' })), 'each part written to the journal by the launcher');
});

// protects: [2229-4e42cb] a failed part read without its log, a part Kubernetes deleted read as passed, or the Job left behind
test('[2229-4e42cb] a failed part is reported with its log, a part deleted with no report is named, the verdict fails and the Job is deleted', async () => {
  const k = cluster([{ exit: 0, log: 'fine\n' }, { exit: 1, log: 'FAIL a.test.mjs\nexpected 1 to be 2\n' }, { exit: null, log: 'still running\n' }]);
  const result = await k.executor.run(spec(k.source, { run: 'car-2229-failed' }));
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.value.status, 1);
  assert.deepEqual(result.value.parts, [{ part: 1, status: 0, report: true }, { part: 2, status: 1, report: true }, { part: 3, status: 1, report: false }]);
  assert.ok(k.said().includes('!! part 2/3 failed, exit 1; its log ends:\n   FAIL a.test.mjs\n   expected 1 to be 2\n'), k.said());
  assert.match(k.said(), /^!! part 3\/3 left no report \(no Pod of it is left: the run's report could not be fetched: HTTP 404\): the run is not passed$/m);
  assert.equal(verbs(k.calls()).at(-1), 'delete job');
  assert.equal(fs.existsSync(path.join(k.dir, 'job.json')), false, 'no Job is left in the namespace');
});

// protects: a healthy run lost to three API blips hours apart, or a stalled kubectl call that never reaches the delete
test('a read that fails now and then is no lost run; a read that never answers is bounded, a refusal, the Job deleted', async () => {
  const blips = cluster([{ exit: 0 }], { files: { blips: '1 3 5', ends: '7' } });
  const fine = await blips.executor.run(spec(blips.source, { run: 'car-2229-blips', parts: 1 }));
  assert.ok(fine.ok, JSON.stringify(fine));
  assert.equal(fine.value.status, 0);

  const stalled = cluster([{ exit: 0 }], { files: { stall: '' }, at: { callMs: 200 } });
  const no = await stalled.executor.run(spec(stalled.source, { run: 'car-2229-stall', parts: 1 }));
  assert.deepEqual([no.ok, no.exit], [false, 64]);
  assert.match(no.reason, /^the Job rt-car-2229-stall-\w+ could not be read: /);
  assert.equal(fs.existsSync(path.join(stalled.dir, 'job.json')), false);
});

// protects: a Job left in the cluster when its apply is refused or it never ends, or a spec staged that no Job could run
test('a refused apply and a Job past its limit are refusals, exit 64, the Job deleted; a spec renderJob refuses stages nothing', async () => {
  const refused = cluster([{ exit: 0 }], { files: { 'apply.err': 'Error from server (Forbidden): jobs.batch is forbidden\n' } });
  const no = await refused.executor.run(spec(refused.source, { parts: 1, env: { RUN_LARGE: 'x'.repeat(300_000) } }));
  assert.deepEqual([no.ok, no.exit], [false, 64]);
  assert.match(no.reason, /^the Job rt-car-2229-run-\w+ was not applied: Error from server \(Forbidden\): jobs\.batch is forbidden$/);
  assert.deepEqual(verbs(refused.calls()), ['apply -f', 'delete job']);

  const hung = cluster([{ exit: 0 }], { files: { hang: '' }, at: { limitMs: 50 } });
  const late = await hung.executor.run(spec(hung.source, { parts: 1 }));
  assert.deepEqual([late.ok, late.exit], [false, 64]);
  assert.match(late.reason, /^the Job rt-car-2229-run-\w+ did not end within 0 minutes: deleted, nothing recorded$/);
  assert.deepEqual([verbs(hung.calls()).includes('delete job'), fs.existsSync(path.join(hung.dir, 'job.json'))], [true, false], 'a log follower may log after the delete');

  const tagged = cluster([{ exit: 0 }]);
  const before = asked.length;
  const bad = await tagged.executor.run(spec(tagged.source, { image: null }));
  assert.deepEqual([bad.ok, bad.exit], [false, 64]);
  assert.match(bad.reason, /pulls the runner image by its digest, and the run spec names none/);
  assert.deepEqual([asked.length - before, fs.existsSync(path.join(tagged.dir, 'calls.jsonl'))], [0, false], 'nothing went up and no kubectl ran');
});

const DRIVEN = `const { kubernetesExecutor } = await import(process.argv[2]);
const [signer, source] = process.argv.slice(3);
await kubernetesExecutor({ cluster: { context: 'lab', namespace: 'rt-tests', registry: null, pullSecret: null }, signer, environment: { file: '.env', names: [], secret: null }, reports: 'folder:/nowhere', pollMs: 10 })
  .run({ run: 'car-2229-signal', image: '${IMAGE}', source, env: {}, resources: { machine: null }, parts: 2 });
`;

/** The launcher in a child, stopped by SIGTERM once `ready(dir)` holds; its exit and the cluster after it. */
async function stopped(files, ready) {
  const k = cluster([{ exit: 0 }, { exit: 0 }], { files });
  const script = path.join(k.dir, 'driven.mjs');
  fs.writeFileSync(script, DRIVEN);
  const child = spawn(process.execPath, [script, pathToFileURL(path.join(here, '../../lib/test-executor/kubernetes.mjs')).href, SIGNER, k.source], { stdio: 'ignore' });
  const ended = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 600 && !ready(k); i++) await new Promise((r) => setTimeout(r, 50));
  child.kill('SIGTERM');
  return { k, end: await ended };
}
const callsSoFar = (k) => (fs.existsSync(path.join(k.dir, 'calls.jsonl')) ? verbs(k.calls()) : []);

// protects: #2436 SK1, a launcher stopped mid-run, or mid-apply, that leaves its Job's parts running in the cluster
test('a launcher stopped by a signal deletes its Job before it ends by that signal, an apply in flight first settled', { timeout: 60_000 }, async () => {
  for (const [files, ready] of [[{ hang: '' }, (k) => Number(fs.existsSync(path.join(k.dir, 'reads')) && fs.readFileSync(path.join(k.dir, 'reads'), 'utf8')) >= 2], [{ hang: '', 'apply.ms': '1500' }, (k) => callsSoFar(k).includes('apply -f')]]) {
    const { k, end } = await stopped(files, ready);
    assert.deepEqual(end, { code: null, signal: 'SIGTERM' }, JSON.stringify(files));
    await new Promise((r) => setTimeout(r, Number(files['apply.ms'] ?? 0) + 500));
    assert.ok(callsSoFar(k).includes('delete job'), 'deleted; a read already in flight may log after it');
    assert.equal(fs.existsSync(path.join(k.dir, 'job.json')), false, `${JSON.stringify(files)}: no Job is left`);
  }
});

const select = (env, args) => spawnSync(process.execPath, [path.join(here, '../../lib/test-executor/select.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, RT_GCP_PROJECT: 'none', RT_TEST_EXECUTOR: 'kubernetes', ...env } });

// protects: RT_TEST_EXECUTOR=kubernetes refused once its adapter exists, or launched in kubectl's current context
test('select.mjs: kubernetes is chosen in its context and namespace, refused without them, and its launch refused with no signer, exit 64', () => {
  const chosen = select({ RT_KUBERNETES_CONTEXT: 'lab', RT_KUBERNETES_NAMESPACE: 'rt-tests' }, ['--choose']);
  assert.deepEqual([chosen.status, chosen.stdout], [0, 'kubernetes||lab/rt-tests||\n'], chosen.stderr);
  const unset = select({}, ['--choose']);
  assert.equal(unset.status, 64);
  assert.match(unset.stderr, /^!! RT_TEST_EXECUTOR=kubernetes runs in one namespace of one kubeconfig context, never kubectl's current one, and RT_KUBERNETES_CONTEXT and RT_KUBERNETES_NAMESPACE are unset \(#2228\): nothing ran and nothing is recorded$/m);
  const dir = tmp('rt-2229-launch-');
  const launched = select({ RT_KUBERNETES_CONTEXT: 'lab', RT_KUBERNETES_NAMESPACE: 'rt-tests', RT_TEST_BUNDLE_SIGNER: '', RT_FAKE_KUBE: dir }, ['--launch', 'kubernetes', '--image', IMAGE, '--source', path.join(dir, 'none.tgz'), '--reports', dir, '--run', 'car-2229', '--checkout', dir, '--out', path.join(dir, 'outcome.json')]);
  assert.equal(launched.status, 64, launched.stderr);
  assert.match(launched.stderr, /^!! the kubernetes executor refused the run: RT_TEST_BUNDLE_SIGNER is unset: /m);
  assert.equal(fs.existsSync(path.join(dir, 'calls.jsonl')), false, 'no kubectl ran');
});
