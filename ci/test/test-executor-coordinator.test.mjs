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
import { capacityOf, cloudBuildCapacity, coordinate, fetchPart, kubernetesCapacity, MAX_PARTS, partsFor, runnerImage } from '../../lib/test-executor/coordinator.mjs';
import { fakeExecutor } from '../../lib/test-executor/fake.mjs';
import { NOT_RUN } from '../../lib/test-executor/port.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { planBackfill } from '../../quality/testRuns.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** @type {string[]} */
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const tmp = (/** @type {string} */ prefix) => (made.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix))), /** @type {string} */ (made.at(-1)));
const write = (/** @type {string} */ file, /** @type {string} */ text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));

const DIGEST = `sha256:${'0'.repeat(64)}`;
const BUCKET = 'example-project-test-reports';
const REGION = 'europe-central2';
const QUOTAS = (/** @type {number} */ cpus) => [{ metric: 'cloudbuild.googleapis.com/concurrent_public_pool_build_cpus', dimensionsInfos: [{ dimensions: {}, details: { value: '10' } }, { dimensions: { region: REGION }, details: { value: String(cpus) } }] }];

// protects: [2236-78e527] a run split past its executor's free room, or split at all where the room cannot be read
test('[2236-78e527] the parts follow the free capacity, at most MAX_PARTS, and one part, said, where it is unknown', () => {
  assert.deepEqual(partsFor({ fit: null, why: 'no quota' }), { parts: 1, said: 'one part: the free capacity is unknown (no quota)' });
  assert.deepEqual([2.9, 0.5, 40, Infinity].map((fit) => partsFor({ fit, why: '' }).parts), [2, 1, MAX_PARTS, MAX_PARTS]);

  const quota = (/** @type {Record<string, string>} */ hard, /** @type {Record<string, string>} */ used) => ({ items: [{ metadata: { name: 'rt' }, status: { hard: { pods: '50', ...hard }, used } }] });
  assert.deepEqual(kubernetesCapacity(quota({ 'requests.cpu': '12', 'requests.memory': '64Gi' }, { 'requests.cpu': '2500m', 'requests.memory': '8Gi' }), null), { fit: 9.5 / 4, why: 'the quota rt has 2500m of 12 requests.cpu used, 4 a part' });
  assert.equal(kubernetesCapacity(quota({ 'limits.memory': '20Gi', cpu: '64' }, {}), 'cpu=2,memory=8Gi').fit, 2.5, 'the tightest of cpu and memory');
  assert.deepEqual(kubernetesCapacity({ items: [] }, null), { fit: null, why: 'no ResourceQuota on cpu or memory in the namespace' });

  const at = { region: REGION, machine: 'E2_HIGHCPU_8' };
  assert.deepEqual(cloudBuildCapacity(QUOTAS(32), ['E2_HIGHCPU_8', ''], at), { fit: 22 / 8, why: `22 of 32 build CPUs free in ${REGION}, 8 a part` });
  assert.equal(cloudBuildCapacity(QUOTAS(32), [], { ...at, region: 'us-east1' }).fit, 10 / 8, 'a region with no value of its own takes the default');
  assert.equal(cloudBuildCapacity(QUOTAS(-1), [], at).fit, Infinity);
  assert.equal(cloudBuildCapacity([{ metric: 'cloudbuild.googleapis.com/other' }], [], at).fit, null);
  assert.equal(capacityOf('local', {}), null, "this machine's slot runs one run");
  assert.deepEqual(capacityOf('cloud-build', { gcloud: '/nonexistent/gcloud', project: 'p', region: REGION, machine: 'E2_HIGHCPU_8' }), { fit: null, why: `no build CPU quota of ${REGION} could be read` });
});

// protects: a Kubernetes part's report recorded on its own, read as passed without its status, or its image pulled by a tag
test("a Kubernetes part's report is unpacked into its folder, unrecorded, its status read; the runner image is resolved to its digest", async () => {
  const report = tmp('rt-2236-report-');
  write(path.join(report, 'status'), '1\n');
  write(path.join(report, 'part.json'), '{}');
  write(path.join(report, 'run-workspace.txt'), '/tmp/rt-run.x1/app\n');
  write(path.join(report, 'ci.txt'), 'not ok 1 - /tmp/rt-run.x1/app/ci/test/a.test.mjs\n');
  const packed = spawnSync('tar', ['-czf', '-', '-C', report, '.']).stdout;
  const into = path.join(tmp('rt-2236-into-'), 'run-part-2');
  const got = await fetchPart('https://bucket.example/report-2.tgz', into, /** @type {typeof fetch} */ (async () => new Response(packed)));
  assert.deepEqual([got, fs.readdirSync(into).sort()], [{ status: 1 }, ['ci.txt', 'part.json', 'status']]);
  assert.equal(fs.readFileSync(path.join(into, 'ci.txt'), 'utf8'), 'not ok 1 - /app/ci/test/a.test.mjs\n', "the pod's workspace reads as the cloud's /app, which every reader strips");
  await assert.rejects(fetchPart('https://bucket.example/x', into, /** @type {typeof fetch} */ (async () => new Response('', { status: 403 }))), /HTTP 403/);
  const resolve = (/** @type {string} */ ref) => (ref === 'registry.example/rt/runner:t1' ? DIGEST : '');
  assert.equal(runnerImage({ registry: 'registry.example/rt/runner', tag: () => 't1', resolve }), `registry.example/rt/runner@${DIGEST}`);
  assert.throws(() => runnerImage({ registry: 'registry.example/rt/runner', tag: () => 't2', resolve }), /registry\.example\/rt\/runner:t2 has no digest there/);
  assert.throws(() => runnerImage({ registry: null, tag: () => assert.fail('no tag without a registry'), resolve }), /RT_KUBERNETES_REGISTRY, which is unset/);
});

// protects: a run split where the merge cannot run here, or a part's folder backfilled into the journal as a run of its own
test('one part where the checkout has no install for the merge; a part folder is never backfilled as a run', async () => {
  const executor = fakeExecutor();
  const said = /** @type {string[]} */ ([]);
  const checkout = tmp('rt-2236-bare-');
  const spec = { run: 'r1', image: null, source: '/x.tgz', env: {}, resources: { machine: null }, parts: 1 };
  const r = await coordinate({ executor, spec, capacity: { fit: 3, why: 'room' }, reports: tmp('rt-2236-r-'), checkout, say: (l) => said.push(l) });
  assert.deepEqual([r.ok, executor.calls.map((c) => c.parts)], [true, [1]]);
  assert.deepEqual(said, [`== the run in one part: the free capacity is unknown (the merge here needs ${path.join(checkout, 'node_modules')}, which is not installed)`]);
  const folders = ['r1', 'r1-part-1', 'r1-part-2'].map((runId) => ({ runId, hasSummary: true }));
  assert.deepEqual(planBackfill(folders, [], []).map((f) => f.runId), ['r1']);
});

const MERGE = `import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ merge: args, env: { RUN_DIR: process.env.RUN_DIR, RUN_RUNNER: process.env.RUN_RUNNER } }) + '\\n');
const out = args[args.indexOf('--out') + 1];
fs.mkdirSync(out, { recursive: true });
if (process.env.STUB_SUMMARY) fs.writeFileSync(path.join(out, 'summary.json'), process.env.STUB_SUMMARY);
process.exitCode = Number(process.env.STUB_EXIT);
`;
const WRITER = `import fs from 'node:fs';
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ writer: process.argv.slice(2), bucket: process.env.REPORTS_BUCKET, project: process.env.RT_GCP_PROJECT ?? null }) + '\\n');
`;

/** A run's source holding a stand-in merge-parts.mjs, a writer stand-in and a checkout installed for the merge. */
function mergeWorld() {
  const root = tmp('rt-2467-merge-');
  const src = path.join(root, 'src');
  write(path.join(src, systemPrefix(), 'ci/merge-parts.mjs'), MERGE);
  const source = path.join(root, 'source.tgz');
  assert.equal(spawnSync('tar', ['-czf', source, '-C', src, '.']).status, 0);
  const writer = path.join(root, 'writer.mjs');
  write(writer, WRITER);
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(path.join(checkout, 'node_modules'), { recursive: true });
  const log = path.join(root, 'stub.log');
  const reports = path.join(root, 'reports');
  const logged = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { source, writer, checkout, log, reports, logged };
}

/** An executor that ran the parts it was given, each as `parts` says, its own words beside them. @param {import('../../lib/test-executor/coordinator.mjs').PartOutcome[] | null} parts @param {{ keep?: (dir: string) => string }} [o] */
function partsExecutor(parts, { keep } = {}) {
  /** @type {any[]} */
  const calls = [];
  const run = async (/** @type {any} */ spec) => {
    calls.push(spec);
    if (!parts) return { ok: false, exit: 64, reason: 'refused' };
    return { ok: true, value: { status: 0, log: null, reports: 'folder:/elsewhere', seconds: { run: 0, provision: 0 }, notRun: 'the executor says', parts } };
  };
  return /** @type {any} */ ({ name: 'cloud-build', calls, run, ...(keep ? { keep } : {}) });
}

// protects: [2467-7a7d74] coordinate and mergedOutcome reached in-process: the merge's verdict, the parts it is told of, the not run of an expired part, the record and the report's place
test('[2467-7a7d74] coordinate in-process: the parts merged in the source with the failed and expired named, recorded once, the merge status read as the verdict', async () => {
  const w = mergeWorld();
  const said = /** @type {string[]} */ ([]);
  const base = { capacity: { fit: 3, why: 'room for three' }, reports: w.reports, checkout: w.checkout, say: (/** @type {string} */ l) => said.push(l), writer: w.writer };
  const spec = (/** @type {Record<string, string>} */ env) => ({ run: 'r9', image: null, source: w.source, env: { STUB_LOG: w.log, ...env }, resources: { machine: null }, parts: 1 });
  const parts = [
    { part: 1, status: 0, report: true },
    { part: 2, status: 1, report: true },
    { part: 3, status: 0, report: false },
  ];
  const failed = { verdict: 'FAILED' };
  const keep = (/** @type {string} */ dir) => `gs://bucket/${path.basename(dir)}`;
  const one = await coordinate({ ...base, executor: partsExecutor(parts, { keep }), spec: spec({ STUB_EXIT: '1', STUB_SUMMARY: JSON.stringify(failed), RUN_INBOX: 'gcs' }) });
  assert.deepEqual(said, ['== the run in 3 parts: room for three']);
  assert.deepEqual(one, { ok: true, value: { status: 1, log: null, reports: 'gs://bucket/r9', seconds: { run: 0, provision: 0 }, parts, summary: JSON.stringify(failed) } }, 'the executor\'s own not run is never the verdict');
  const [merge, record] = w.logged();
  const out = path.join(w.reports, 'r9');
  assert.deepEqual(merge.merge, [path.join(w.reports, 'r9-part-1'), path.join(w.reports, 'r9-part-2'), '--out', out, '--failed', 'part 2/3 failed, exit 1']);
  assert.deepEqual(merge.env, { RUN_DIR: 'r9', RUN_RUNNER: 'cloud-build' });
  assert.deepEqual(record, { writer: ['--report', out, '--run', 'r9', '--uploaded', '1', '--inbox', 'gcs'], bucket: 'gs://bucket/r9', project: null });

  fs.rmSync(w.log);
  const expired = parts.map((p) => (p.part === 3 ? { ...p, expired: true } : { ...p, status: 0 }));
  const notRun = await coordinate({ ...base, executor: partsExecutor(expired), spec: spec({ STUB_EXIT: '1', STUB_SUMMARY: JSON.stringify({ verdict: NOT_RUN.verdict }), RUN_RUNNER: 'kubernetes', RUN_JOURNAL_PROJECT: 'journal-project' }) });
  assert.ok(notRun.ok);
  assert.deepEqual([notRun.value.status, notRun.value.notRun, notRun.value.reports], [NOT_RUN.exit, NOT_RUN.why, `folder:${w.reports}`]);
  const [expiredMerge, expiredRecord] = w.logged();
  assert.deepEqual([expiredMerge.merge.slice(-2), expiredMerge.env.RUN_RUNNER, expiredRecord.writer.at(-1), expiredRecord.project], [['--expired', '3'], 'kubernetes', '', 'journal-project']);

  const garbled = await coordinate({ ...base, executor: partsExecutor(expired), spec: spec({ STUB_EXIT: '1', STUB_SUMMARY: '{ not json' }) });
  assert.deepEqual(garbled.ok && [garbled.value.status, 'notRun' in garbled.value], [1, false], 'a summary that cannot be read is no not run');
  const passed = await coordinate({ ...base, executor: partsExecutor(parts.map((p) => ({ ...p, status: 0, report: true }))), spec: spec({ STUB_EXIT: '0', STUB_SUMMARY: '{"verdict":"PASSED"}' }) });
  assert.deepEqual(passed.ok && passed.value.status, 0);
});

// protects: [2467-7a7d74] a merge that could not run read as a pass, a report the bucket refused lost, or a run with no part merged and recorded
test('[2467-7a7d74] coordinate in-process: a merge that could not run fails the run, a report the bucket refused stays here, and a run with no part run or refused is the executor\'s word', async () => {
  const w = mergeWorld();
  const said = /** @type {string[]} */ ([]);
  const base = { capacity: { fit: 2, why: 'room for two' }, reports: w.reports, checkout: w.checkout, say: (/** @type {string} */ l) => said.push(l), writer: w.writer };
  const spec = { run: 'r8', image: null, source: path.join(w.reports, 'no-such.tgz'), env: { STUB_LOG: w.log }, resources: { machine: null }, parts: 1 };
  const parts = [
    { part: 1, status: 0, report: true },
    { part: 2, status: 0, report: true },
  ];
  const keep = () => assert.fail('the bucket refused it');
  const broken = await coordinate({ ...base, executor: partsExecutor(parts, { keep }), spec });
  assert.deepEqual(broken.ok && [broken.value.status, broken.value.summary, broken.value.reports], [1, null, `folder:${w.reports}`]);
  assert.equal(said[1], `!! the parts were not merged (the source ${spec.source} could not be unpacked): the run is not passed`);
  assert.match(said[2], new RegExp(`^!! the merged report stays in ${w.reports}: the bucket refused it`));
  assert.deepEqual(w.logged().map((l) => Object.keys(l)[0]), ['writer'], 'recorded once, with no merge');

  const none = partsExecutor(parts.map((p) => ({ ...p, expired: true })));
  const never = await coordinate({ ...base, executor: none, spec });
  assert.deepEqual([never.ok && never.value.notRun, never.ok && never.value.status], ['the executor says', 0], "no part ran: the executor's word, nothing merged");
  const refusing = partsExecutor(null);
  assert.deepEqual(await coordinate({ ...base, executor: refusing, spec }), { ok: false, exit: 64, reason: 'refused' });
  const whole = partsExecutor(null);
  await coordinate({ ...base, capacity: null, executor: whole, spec });
  assert.deepEqual([whole.calls[0].parts, said.length], [1, 5], 'no capacity: one part, unsaid');
  const unknown = partsExecutor(null);
  await coordinate({ ...base, capacity: { fit: null, why: 'no quota read' }, executor: unknown, spec });
  assert.deepEqual([unknown.calls[0].parts, said.at(-1)], [1, '== the run in one part: the free capacity is unknown (no quota read)']);
  assert.equal(w.logged().length, 1);
});

/**
 * A stand-in gcloud: each call logged, and each submitted config's step and RUN_JOURNAL lines; part i's build exits
 * <parts>/<i>/exit, its summary and report folder are <parts>/<i>, where there is one.
 */
const GCLOUD = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GCLOUD_LOG"
partOf() { printf '%s' "$1" | sed -n 's/.*-part-\\([0-9]*\\).*/\\1/p'; }
case "$1 $2" in
  "artifacts docker") case "$*" in *image_summary.digest*) echo '${DIGEST}' ;; esac; exit 0 ;;
  "quotas info") cat "$GCLOUD_QUOTAS"; exit $? ;;
  "builds list") echo '[]'; exit 0 ;;
  "builds describe") echo '2026-12-15T10:00:00Z 2026-12-15T10:01:00Z 2026-12-15T10:11:00Z'; exit 0 ;;
  "beta builds")
    prev=; for a in "$@"; do [ "$prev" = --config ] && config=$a; [ "$prev" = --substitutions ] && subs=$a; prev=$a; done
    grep -E "run-tests.sh|RUN_JOURNAL" "$config" | sed 's/^ *//' >> "$GCLOUD_LOG"
    part=$(partOf "$subs")
    echo 'Step #0 - "tests": the build log'
    echo "Created [https://cloudbuild.googleapis.com/v1/projects/example-project/locations/${REGION}/builds/b-$part]." >&2
    exit "$(cat "$GCLOUD_PARTS/$part/exit" 2>/dev/null || echo 0)" ;;
  "storage cat") cat "$GCLOUD_PARTS/$(partOf "$3")/summary.json" 2>/dev/null; exit $? ;;
  "storage cp")
    case "$4" in
      gs://*) part=$(partOf "$4"); [ -d "$GCLOUD_PARTS/$part" ] || exit 1; cp -r "$GCLOUD_PARTS/$part" "$5/\${4##*/}" ;;
      *) [ -z "\${GCLOUD_KEEP_FAILS:-}" ] ;;
    esac ;;
  *) exit 1 ;;
esac
`;
const LOGGER = `import fs from 'node:fs';
fs.appendFileSync(process.env.RECORDER_LOG, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');
`;
const lane = (/** @type {number} */ pass, fail = 0) => `ℹ tests ${pass + fail}\nℹ pass ${pass}\nℹ fail ${fail}\n`;

/** The parts' report folders as each build leaves them, by #2225's shape; `exits[i]` null for a part that left none. @param {(number | null)[]} exits */
function partsWorld(exits) {
  const root = tmp('rt-2236-parts-');
  exits.forEach((exit, k) => {
    if (exit === null) return;
    const dir = path.join(root, String(k + 1));
    for (const name of ['lint', 'format', 'typecheck']) (write(path.join(dir, `${name}.txt`), ''), write(path.join(dir, `${name}.status`), '0\n'));
    write(path.join(dir, 'ci.txt'), lane(2, exit ? 1 : 0));
    write(path.join(dir, 'ci.status'), `${exit}\n`);
    write(path.join(dir, 'reviewer.txt'), lane(1));
    write(path.join(dir, 'reviewer.status'), '0\n');
    write(path.join(dir, 'vitest.txt'), 'no tests ran: RT_TEST_COMMAND is none\n');
    write(path.join(dir, 'vitest.status'), 'none\n');
    write(path.join(dir, 'static.txt'), k ? 'the static stage runs in part 1/3\n' : 'the static stage: nothing to run\n');
    write(path.join(dir, 'part.json'), JSON.stringify({ part: k + 1, parts: exits.length, inputs: 'd1g35t', loads: [3, 3, 3], owners: { static: 1 }, files: { ci: [1, 1, 1], reviewer: [1, 1, 1] } }));
    write(path.join(dir, 'part-run.json'), JSON.stringify({ SUITE_COMMAND: 'none', SUITE_REPORT: '', PRODUCT_LANES: '', SYSTEM_LANES: 'run', APP_SRC: '', RT_GATES: 'tests lint format typecheck lanes', RT_STATIC_MISSING: '', app: '.', vitest: [], coverage: [] }));
    write(path.join(dir, 'summary.json'), JSON.stringify({ commit: 'c0ffee1', seconds: 100, version: '0.8.6', buildId: `b-${k + 1}`, nodeVersion: '22.11.0' }));
    write(path.join(dir, 'status'), `${exit}\n`);
    write(path.join(dir, 'exit'), `${exit}\n`);
  });
  return root;
}

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir }).status, 0);

/** A product with a project, the system copied in, its recorders loggers. */
function product() {
  const dir = path.join(tmp('rt-2236-product-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const { name } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name, lockfileVersion: 3, requires: true, packages: { '': { name } } }));
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_SYSTEM_LANES=skip\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=example-project\nRT_DATASET=example_dataset\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-product\n');
  for (const recorder of ['quality/write-test-run.mjs', 'quality/record-event.mjs']) fs.writeFileSync(path.join(dir, 'rational-trains', recorder), LOGGER);
  fs.mkdirSync(path.join(dir, 'node_modules'));
  git(dir, 'init', '-q', '-b', 'feat/2236-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return dir;
}

const LIMIT_MS = 240_000;
/** One cloud-test.sh run through the stand-in, its build CPUs `cpus` and its parts `parts`. @param {string} dir @param {{ cpus: number, parts: string, keepFails?: boolean, args?: string[] }} world */
function cloudTest(dir, { cpus, parts, keepFails = false, args = [] }) {
  const home = tmp('rt-2236-home-');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gcloud'), GCLOUD, { mode: 0o755 });
  const logs = { GCLOUD_LOG: path.join(home, 'gcloud.log'), RECORDER_LOG: path.join(home, 'recorders.log'), GCLOUD_QUOTAS: path.join(home, 'quotas.json') };
  fs.writeFileSync(logs.GCLOUD_QUOTAS, JSON.stringify(QUOTAS(cpus)));
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|RT_|XDG_|GCLOUD_|REPORTS_BUCKET$|BUILD_ID$)/.test(k)));
  const env = { ...rest, HOME: home, RT_TEST_REAL_HOME: home, TMPDIR: tmp('rt-2236-tmp-'), PATH: `${bin}${path.delimiter}${process.env.PATH}`, npm_config_update_notifier: 'false', ...logs, GCLOUD_PARTS: parts, GCLOUD_KEEP_FAILS: keepFails ? '1' : '' };
  const child = spawn('bash', ['rational-trains/ci/cloud-test.sh', '--no-local-static', ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => child.pid && process.kill(-child.pid, 'SIGKILL'), LIMIT_MS);
  const lines = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
  return /** @type {Promise<{ status: number | null, out: string, calls: string[], recorders: { args: string[] }[], cache: any, reports: string }>} */ (
    new Promise((resolve) =>
      child.on('close', (status) => {
        clearTimeout(limit);
        const file = path.join(home, `.cache/rt-cloud-test/feat-2236-x${args.includes('--coverage') ? '.coverage' : ''}.json`);
        resolve({ status, out, calls: lines(logs.GCLOUD_LOG), recorders: lines(logs.RECORDER_LOG).map((l) => JSON.parse(l)), cache: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null, reports: path.join(home, '.rational-trains/reports') });
      }),
    )
  );
}

/** The run's one record of its report, then the wrapper's, after its start. @param {{ args: string[] }[]} recorders @param {string} reports @param {string} name */
function oneRecord(recorders, reports, name) {
  const [start, report, wrapper, ...more] = recorders;
  assert.deepEqual([start.args[3], report.args, wrapper.args[0], more], ['tests_start', ['--report', path.join(reports, name), '--run', name, '--uploaded', '1', '--inbox', 'gcs'], '--cache', []], JSON.stringify(recorders));
}

// protects: [2236-552d5d] a fan-out whose parts are not each run-tests.sh --part i/n, record their own rows, or whose merge is not the run's one recorded verdict and report
test('[2236-552d5d] a Cloud Build fan-out of three parts through cloud-test.sh: one build a part, merged into one passed verdict, its report kept in the bucket and recorded once', { timeout: LIMIT_MS }, async () => {
  const run = await cloudTest(product(), { cpus: 24, parts: partsWorld([0, 0, 0]) });
  assert.equal(run.status, 0, run.out);
  const name = run.cache.run;
  assert.match(run.out, new RegExp(`^== the run in 3 parts: 24 of 24 build CPUs free in ${REGION}, 8 a part$`, 'm'));
  const submits = run.calls.filter((c) => c.startsWith('beta builds submit'));
  assert.deepEqual(submits.map((c) => /~_RUN=(\S+?)~/.exec(c)?.[1]).sort(), [1, 2, 3].map((i) => `${name}-part-${i}`));
  assert.deepEqual(run.calls.filter((c) => c.startsWith('args:')).sort(), [1, 2, 3].map((i) => `args: ['\${_RT}/ci/run-tests.sh', '--part', '${i}/3']`));
  assert.equal(run.calls.filter((c) => c === "- 'RUN_JOURNAL=host'").length, 3, 'no part records itself');
  assert.ok(run.calls.includes(`storage cp -r ${path.join(run.reports, name)} gs://${BUCKET}/`), run.calls.join('\n'));
  oneRecord(run.recorders, run.reports, name);
  const merged = JSON.parse(fs.readFileSync(path.join(run.reports, name, 'summary.json'), 'utf8'));
  assert.deepEqual([merged.verdict, merged.run, merged.runner, merged.nodeVersion, merged.parts], ['PASSED', name, 'cloud-build', '22.11.0', { count: 3, problems: [] }]);
  const { cache } = run;
  assert.deepEqual([cache.exit, cache.verdict, cache.report, cache.buildSeconds, cache.provisionSeconds, cache.runner], [0, 'PASSED', `https://storage.cloud.google.com/${BUCKET}/${name}/report.html`, 1800, 180, 'cloud-build']);
  assert.ok(cache.costUsd > 0.6, `three builds are priced: ${cache.costUsd}`);

  const kept = await cloudTest(product(), { cpus: 24, parts: partsWorld([0, 0, 0]), keepFails: true });
  assert.equal(kept.status, 0, kept.out);
  assert.match(kept.out, new RegExp(`^!! the merged report stays in ${kept.reports}: gcloud storage cp exited 1$`, 'm'));
  assert.equal(kept.cache.report, `file://${kept.reports}/${kept.cache.run}/report.html`);
  assert.equal(kept.cache.costUsd, cache.costUsd, 'a report kept here after its upload failed: the three builds are still priced');

  const coverage = await cloudTest(product(), { cpus: 96, parts: partsWorld([0, 0, 0]), args: ['--coverage'] });
  assert.match(coverage.out, /^== the run in one part: a coverage build scores and mutates its LCOV in the runner image, in one piece$/m);
  assert.deepEqual([coverage.calls.filter((c) => c.startsWith('beta builds submit')).length, coverage.cache.coverageBuild], [1, true], 'a coverage build is never split');
});

// protects: [2236-a29535] a part that failed or never reported read as a pass, or failing the run without being named
test('[2236-a29535] a failed part and a missing one fail the merged verdict, each named, and the run is still recorded once', { timeout: LIMIT_MS }, async () => {
  const run = await cloudTest(product(), { cpus: 24, parts: partsWorld([0, 1, null]) });
  assert.equal(run.status, 1, run.out);
  const name = run.cache.run;
  assert.match(run.out, /^!! part 3\/3 left no report \(no summary in the bucket\): the run is not passed$/m);
  assert.match(run.out, /^ {3}PARTS part 3\/3 is missing$/m);
  assert.match(run.out, /^ {3}PARTS part 2\/3 failed, exit 1$/m);
  const merged = JSON.parse(fs.readFileSync(path.join(run.reports, name, 'summary.json'), 'utf8'));
  assert.deepEqual([merged.verdict, merged.failedGates.includes('parts'), merged.parts.problems], ['FAILED', true, ['part 3/3 is missing', 'part 2/3 failed, exit 1']]);
  assert.deepEqual([run.cache.exit, run.cache.verdict], [1, 'FAILED']);
  oneRecord(run.recorders, run.reports, name);
});
