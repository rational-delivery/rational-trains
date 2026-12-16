// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { cloudBuildExecutor } from '../../lib/test-executor/cloud-build.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** @type {string[]} */
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const tmp = (/** @type {string} */ prefix) => (made.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix))), /** @type {string} */ (made.at(-1)));

const DIGEST = `sha256:${'0'.repeat(64)}`;
const DESCRIBE = '2026-10-15T10:00:00Z 2026-10-15T10:01:00Z 2026-10-15T10:11:00Z';
const BUILT = 'Created [https://cloudbuild.googleapis.com/v1/projects/example-project/locations/europe-central2/builds/b-2222].';
const ENDED = (/** @type {string} */ status) => `ERROR: (gcloud.beta.builds.submit) build b-2222 completed with status "${status}"`;
const DENIED = 'ERROR: (gcloud.beta.builds.submit) PERMISSION_DENIED: The caller does not have permission';
/** The writer-867 summary, as a build of this branch uploads it. @param {string} verdict */
const SUMMARY = (verdict) =>
  JSON.stringify({
    kind: 'app-tests', buildId: 'b-2222', verdict, branch: 'feat/2222-x', commit: 'abc1234', runner: 'cloud-build', runnerLocation: 'E2_HIGHCPU_8',
    tests: { total: 10, passed: verdict === 'PASSED' ? 10 : 9, failed: verdict === 'PASSED' ? 0 : 1, skipped: 0 }, files: { total: 2, failed: verdict === 'PASSED' ? 0 : 1 },
    vitest: { status: verdict === 'PASSED' ? 0 : 1, seconds: 100, wroteReport: true }, lint: { status: 0, errors: 0, warnings: 0 }, typecheck: { status: 0, errors: 0 },
    reviewer: { present: true, status: 0, pass: 1, fail: 0 }, ci: { present: true, status: 0, pass: 1, fail: 0 }, seconds: 120, failures: [], brokenFiles: [],
  });

/** A stand-in gcloud: each call logged; the submit says GCLOUD_SAID and exits GCLOUD_EXIT; the bucket holds GCLOUD_SUMMARY, if any. */
const GCLOUD = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GCLOUD_LOG"
case "$1 $2" in
  "artifacts docker") case "$*" in *image_summary.digest*) echo '${DIGEST}' ;; esac; exit 0 ;;
  "beta builds")
    echo 'Step #0 - "tests": the build log'
    [ -n "\${GCLOUD_SAID:-}" ] && printf '%s\\n' "$GCLOUD_SAID" >&2
    exit "\${GCLOUD_EXIT:-0}" ;;
  "storage cat") [ -f "\${GCLOUD_SUMMARY:-}" ] && cat "$GCLOUD_SUMMARY" && exit 0; exit 1 ;;
  "builds describe") echo '${DESCRIBE}'; exit 0 ;;
esac
exit 1
`;
const LOGGER = `import fs from 'node:fs';
fs.appendFileSync(process.env.RECORDER_LOG, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');
`;
const ROWS = `import fs from 'node:fs';
import { rowsFor } from './write-test-run-real.mjs';
const args = process.argv.slice(2);
const rows = rowsFor({ cache: args[args.indexOf('--cache') + 1], recordedAt: '2026-12-14T10:00:00.000Z' }, { measured: () => [], version: '0.8.6' });
fs.appendFileSync(process.env.RECORDER_LOG, JSON.stringify({ args, runs: rows.runs, events: rows.events }) + '\\n');
`;

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir }).status, 0);

/** The #1663 product: the system copied in, a project named, every recorder a logger. */
function product() {
  const dir = path.join(tmp('rt-2222-product-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const { name } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name, lockfileVersion: 3, requires: true, packages: { '': { name } } }));
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_SYSTEM_LANES=skip\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=example-project\nRT_DATASET=example_dataset\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-product\n');
  fs.copyFileSync(path.join(here, '../../quality/write-test-run.mjs'), path.join(dir, 'rational-trains/quality/write-test-run-real.mjs'));
  fs.writeFileSync(path.join(dir, 'rational-trains/quality/write-test-run.mjs'), ROWS);
  fs.writeFileSync(path.join(dir, 'rational-trains/quality/record-event.mjs'), LOGGER);
  git(dir, 'init', '-q', '-b', 'feat/2222-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return dir;
}

const LIMIT_MS = 180_000;
/** One cloud-test.sh run through the stand-in. @param {string} dir @param {{ said?: string, exit?: number, summary?: string | null }} build */
function cloudTest(dir, { said = BUILT, exit = 0, summary = null }) {
  const home = tmp('rt-2222-home-');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gcloud'), GCLOUD, { mode: 0o755 });
  const logs = { GCLOUD_LOG: path.join(home, 'gcloud.log'), RECORDER_LOG: path.join(home, 'recorders.log') };
  const held = summary == null ? '' : path.join(home, 'summary.json');
  if (summary != null) fs.writeFileSync(held, `${summary}\n`);
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|RT_|XDG_|GCLOUD_|REPORTS_BUCKET$|BUILD_ID$)/.test(k)));
  const env = { ...rest, HOME: home, RT_TEST_REAL_HOME: home, TMPDIR: tmp('rt-2222-tmp-'), PATH: `${bin}${path.delimiter}${process.env.PATH}`, npm_config_update_notifier: 'false', ...logs, GCLOUD_SAID: said, GCLOUD_EXIT: String(exit), GCLOUD_SUMMARY: held };
  const child = spawn('bash', ['rational-trains/ci/cloud-test.sh', '--no-local-static'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => child.pid && process.kill(-child.pid, 'SIGKILL'), LIMIT_MS);
  return /** @type {Promise<{ status: number | null, out: string, calls: string[], recorders: any[], cache: any }>} */ (
    new Promise((resolve) =>
      child.on('close', (status) => {
        clearTimeout(limit);
        const lines = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
        const file = path.join(home, '.cache/rt-cloud-test/feat-2222-x.json');
        resolve({ status, out, calls: lines(logs.GCLOUD_LOG), recorders: lines(logs.RECORDER_LOG).map((l) => JSON.parse(l)), cache: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null });
      }),
    )
  );
}

/** The lines the wrapper and the build say from the upload on, with the run's name and the upload's size as RUN and SIZE. @param {string} out @param {string} run */
const said = (out, run) =>
  out
    .slice(out.indexOf('== tests in Cloud Build'))
    .split('\n')
    .filter((l) => /^(==|!!|Step #|Created \[|ERROR: )/.test(l))
    .map((l) => l.replaceAll(run, 'RUN').replace(/\(\S+ upload\)$/, '(SIZE upload)'));

/** report.mjs's own print of a summary, as the wrapper hands it. @param {string} summary */
const printed = (summary) => execFileSync(process.execPath, [path.join(here, '../report.mjs'), '--print'], { input: summary, encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('=='));

const BUCKET = 'example-project-test-reports';
/** The fixture's resolved facts, after the run's own names. */
const REST = '_COVERAGE=0~_PRODUCT_FACTS=on~_TEST_COMMAND=~_TEST_REPORT=~_TEST_LANES=~_LINT=~_FORMAT_CHECK=~_FORMAT_FIX=~_TYPECHECK=~_SYSTEM_LANES=skip~_INSTALL_COMMAND=~_PRODUCT_ADAPTER=~_IMPORT_ROOTS=~_GATES=~_STATIC_MISSING=warn~_STATIC_LIMIT_MS=~_APP_ENV_SECRET=none~_SURVEY=0~_SURVEY_MINUTES=~_SYSTEM_NAME=~_RT=rational-trains~_INSTALL_ID=~_DEPLOYMENT=';
const RUNNER = `europe-central2-docker.pkg.dev/example-project/rt-tools/app-test-runner`;

// protects: [2222-ae4bee] a cloud run whose submit, summary, times, cache, journal rows or printed lines changed when the launch moved behind the port
test('[2222-ae4bee] a cloud run through the adapter: the same submit, the summary and the billed times read back, the same cache, journal rows and lines, a pass and a failed run alike', { timeout: 3 * LIMIT_MS }, async () => {
  const dir = product();
  for (const [verdict, exit, end] of /** @type {const} */ ([['PASSED', 0, []], ['FAILED', 1, [ENDED('FAILURE')]]])) {
    const summary = SUMMARY(verdict);
    const run = await cloudTest(dir, { said: [BUILT, ...end].join('\n'), exit, summary });
    assert.equal(run.status, exit, run.out);
    const { cache } = run;
    const name = cache.run;
    const [submit, cat, describe, ...more] = run.calls.filter((c) => /^(beta builds|storage|builds describe)/.test(c));
    assert.deepEqual(more, [], run.calls.join('\n'));
    assert.match(submit, new RegExp(`^beta builds submit \\S+/source\\.tgz --project example-project --region europe-central2 --config \\S+/cloudbuild-tests\\.yaml --substitutions \\^~\\^_RUNNER=${RUNNER}:\\S+@${DIGEST}~_RUN=${name}~_LABEL=car-2222~_BRANCH=feat/2222-x~_COMMIT=${name.split('_')[2]}~_BRANCH_TAG=feat-2222-x~${REST} --gcs-source-staging-dir gs://example-project_cloudbuild/source --quiet$`));
    assert.deepEqual([cat, describe], [`storage cat gs://${BUCKET}/${name}/summary.json`, 'builds describe b-2222 --project example-project --region europe-central2 --format=value(createTime,startTime,finishTime)']);
    const report = `https://storage.cloud.google.com/${BUCKET}/${name}/report.html`;
    assert.deepEqual([cache.exit, cache.verdict, cache.buildId, cache.buildSeconds, cache.provisionSeconds, cache.costUsd, cache.report, cache.runner, cache.runnerLocation], [exit, verdict, 'b-2222', 600, 60, 0.221, report, 'cloud-build', 'E2_HIGHCPU_8']);
    assert.deepEqual(said(run.out, name), ['== tests in Cloud Build on E2_HIGHCPU_8: RUN (SIZE upload)', '== the run in one part: the free capacity is unknown (no build CPU quota of europe-central2 could be read)', 'Step #0 - "tests": the build log', BUILT, ...end, ...printed(summary), `== report: ${report.replace(name, 'RUN')}`]);
    const [start, rows] = run.recorders;
    assert.deepEqual(start.args.slice(0, 6), ['--source', 'cloud-test', '--stage', 'tests_start', '--id', `${name}:tests_start`]);
    assert.equal(run.recorders.length, 2, JSON.stringify(run.recorders));
    const [row] = rows.runs;
    assert.deepEqual([row.run_id, row.source, row.verdict, row.exit_code, row.build_id, row.build_seconds, row.provision_seconds, row.cost_usd, row.report_url, row.runner, row.runner_location], [name, 'wrapper', verdict, exit, 'b-2222', 600, 60, '0.221', report, 'cloud-build', 'E2_HIGHCPU_8']);
    assert.deepEqual(rows.events.map((/** @type {any} */ e) => [e.stage, e.event_id, e.detail, e.link]), [['tests_end', `${name}:tests_end`, verdict, report]]);
  }
});

// protects: [2222-ae4bee] a build that ran and left no summary read as a refusal, or priced and linked as if its report arrived
test('[2222-ae4bee] a build that ran and failed before its summary: exit as gcloud, no report, no price, as before', { timeout: LIMIT_MS }, async () => {
  const run = await cloudTest(product(), { said: [BUILT, ENDED('FAILURE')].join('\n'), exit: 1 });
  assert.equal(run.status, 1, run.out);
  assert.deepEqual([run.cache.exit, run.cache.report, run.cache.buildSeconds, run.cache.provisionSeconds, run.cache.costUsd], [1, null, null, null, null]);
  assert.deepEqual(said(run.out, run.cache.run).slice(-2), [ENDED('FAILURE'), '== no report for this run: its upload failed, or the build never got that far (see the build log)']);
  assert.doesNotMatch(run.out, /^!! /m);
  assert.ok(!run.calls.some((c) => c.startsWith('builds describe')), 'no build id, no lookup');
});

// protects: [2222-40edf3] a timed-out or refused build read as the tests' own failure, without its reason, or its exit and rows changed
test('[2222-40edf3] cloud-test.sh: a timed-out build is the port\'s refusal with its reason, the exit and the record as before', { timeout: LIMIT_MS }, async () => {
  const run = await cloudTest(product(), { said: [BUILT, ENDED('TIMEOUT')].join('\n'), exit: 1 });
  assert.equal(run.status, 1, run.out);
  assert.match(run.out, /^!! the cloud-build executor refused the run: Cloud Build ended the build b-2222 TIMEOUT: it ran past its timeout$/m);
  assert.deepEqual([run.cache.exit, run.cache.report, run.cache.buildSeconds, run.cache.runner], [1, null, null, 'cloud-build']);
  assert.match(run.out, /^== no report for this run: /m);
  assert.equal(run.recorders.length, 2, 'the start and the wrapper\'s row, as before');
});

/** A stand-in gcloud for the adapter alone. @param {{ said: string, exit: number, summary?: string }} world */
function stub({ said, exit, summary }) {
  const dir = tmp('rt-2222-stub-');
  const log = path.join(dir, 'calls');
  const file = path.join(dir, 'gcloud');
  const held = summary ? `[ "$1" = storage ] && echo '${summary}' && exit 0\n` : '[ "$1" = storage ] && exit 1\n';
  fs.writeFileSync(file, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> '${log}'\n${held}[ "$1" = builds ] && echo '${DESCRIBE}' && exit 0\nprintf '%s\\n' '${said}' >&2\nexit ${exit}\n`, { mode: 0o755 });
  return { gcloud: file, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
}
const AT = { project: 'example-project', region: 'europe-central2', config: '/fixture/cloudbuild-tests.yaml', substitutions: '_RUN=run-2222', staging: 'gs://example-project_cloudbuild/source', bucket: BUCKET };
/** @param {Partial<import('../../lib/test-executor/port.mjs').RunSpec>} [over] @returns {import('../../lib/test-executor/port.mjs').RunSpec} */
const specOf = (over = {}) => ({ run: 'run-2222', image: `${RUNNER}:t@${DIGEST}`, source: '/fixture/source.tgz', env: {}, resources: { machine: null }, parts: 1, ...over });

// protects: [2222-40edf3] a build Cloud Build refused, timed out or cancelled answering as a run, or a refusal in another shape than the port's
test("[2222-40edf3] the adapter: refused, timed-out and cancelled builds answer as the port's refusal with the reason and gcloud's exit; a spec it cannot run is refused before any gcloud call", async () => {
  for (const [said, exit, reason] of /** @type {const} */ ([
    [DENIED, 1, `Cloud Build took no build: ${DENIED}`],
    ['', 2, 'Cloud Build took no build: gcloud exited 2'],
    [`${BUILT}\n${ENDED('TIMEOUT')}`, 1, 'Cloud Build ended the build b-2222 TIMEOUT: it ran past its timeout'],
    [`${BUILT}\n${ENDED('CANCELLED')}`, 1, 'Cloud Build ended the build b-2222 CANCELLED: it was cancelled'],
  ])) {
    const world = stub({ said, exit });
    const r = await cloudBuildExecutor({ ...AT, gcloud: world.gcloud }).run(specOf());
    assert.ok(!r.ok, JSON.stringify(r));
    assert.deepEqual([r.op, r.exit, r.reason], ['run', exit, reason]);
    assert.ok(!world.calls().some((c) => c.startsWith('builds describe')), 'no times for a build that never reported');
  }
  for (const over of [{ image: null }, { image: 'app-test-runner:latest' }, { parts: 0 }]) {
    const world = stub({ said: '', exit: 0 });
    const r = await cloudBuildExecutor({ ...AT, gcloud: world.gcloud }).run(specOf(over));
    assert.deepEqual([r.ok, !r.ok && r.op, !r.ok && r.exit], [false, 'run', 64], JSON.stringify(over));
    assert.deepEqual(world.calls(), [], `${JSON.stringify(over)}: nothing submitted`);
  }
  const passed = stub({ said: BUILT, exit: 0, summary: SUMMARY('PASSED') });
  const done = await cloudBuildExecutor({ ...AT, gcloud: passed.gcloud }).run(specOf());
  assert.deepEqual(done, { ok: true, value: { status: 0, log: null, reports: BUCKET, seconds: { run: 600, provision: 60 }, summary: SUMMARY('PASSED') } });
  const timedOutAfter = stub({ said: `${BUILT}\n${ENDED('TIMEOUT')}`, exit: 1, summary: SUMMARY('PASSED') });
  const late = await cloudBuildExecutor({ ...AT, gcloud: timedOutAfter.gcloud }).run(specOf());
  assert.deepEqual([late.ok, late.ok && late.value.status], [true, 1], 'a summary arrived: the run reported, whatever ended the build after');
});

/** A stand-in gcloud for a run in parts: each part by its number told to be refused, to fail, to leave no summary or a folder that cannot be fetched. @param {{ refused?: number[], failed?: number[], unsummed?: number[], unfetched?: number[] }} parts */
function fanStub({ refused = [], failed = [], unsummed = [], unfetched = [] }) {
  const dir = tmp('rt-2466-fan-');
  const log = path.join(dir, 'calls');
  const summary = path.join(dir, 'summary.json');
  fs.writeFileSync(summary, SUMMARY('PASSED'));
  const among = (/** @type {number[]} */ list) => `" ${list.join(' ')} " == *" $part "*`;
  fs.writeFileSync(path.join(dir, 'gcloud'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> '${log}'
part=$(printf '%s' "$*" | sed -n 's/.*-part-\\([0-9][0-9]*\\).*/\\1/p')
case "$1 $2" in
  "beta builds")
    if [[ ${among(refused)} ]]; then printf '%s\\n' '${DENIED}' >&2; exit 1; fi
    if [[ ${among(failed)} ]]; then printf '%s\\n' '${BUILT}' '${ENDED('FAILURE')}' >&2; exit 1; fi
    printf '%s\\n' '${BUILT}' >&2; exit 0 ;;
  "storage cat") [[ ${among([...refused, ...unsummed])} ]] && exit 1; cat '${summary}'; exit 0 ;;
  "storage cp") [[ ${among(unfetched)} ]] && exit 1; mkdir -p "$5/run-2466-part-$part" && cp '${summary}' "$5/run-2466-part-$part/"; exit 0 ;;
  "builds describe") echo '${DESCRIBE}'; exit 0 ;;
esac
exit 1
`, { mode: 0o755 });
  const config = path.join(dir, 'cloudbuild-tests.yaml');
  fs.writeFileSync(config, "steps:\n  - id: tests\n    args: ['${_RT}/ci/run-tests.sh']\n    env:\n      - 'RUN_DIR=${_RUN}'\n");
  const at = { ...AT, substitutions: '_LABEL=car-2466', config, gcloud: path.join(dir, 'gcloud'), parts: path.join(dir, 'parts') };
  return { at, dir, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n') };
}

// protects: [2466-7be1d6] a run in parts that loses a part's build, summary or report silently, sums times it does not have, or passes with a part failed
test('[2466-7be1d6] fanOut: one build a part with its own config and name, each report fetched, a part that left none named, the first failed exit kept and times summed only when every part has them', async (t) => {
  const err = t.mock.method(process.stderr, 'write', () => true);
  const all = fanStub({});
  const done = await cloudBuildExecutor(all.at).run(specOf({ run: 'run-2466', parts: 2 }));
  assert.deepEqual(done, { ok: true, value: { status: 0, log: null, reports: BUCKET, seconds: { run: 1200, provision: 120 }, summary: null, parts: [{ part: 1, status: 0, report: true }, { part: 2, status: 0, report: true }] } });
  assert.deepEqual(fs.readdirSync(all.at.parts).sort(), ['run-2466-part-1', 'run-2466-part-2']);
  assert.deepEqual(fs.readdirSync(all.dir).filter((n) => n.endsWith('.yaml')).sort(), ['cloudbuild-tests.part-1.yaml', 'cloudbuild-tests.part-2.yaml', 'cloudbuild-tests.yaml']);
  assert.equal(fs.readFileSync(path.join(all.dir, 'cloudbuild-tests.part-2.yaml'), 'utf8'), "steps:\n  - id: tests\n    args: ['${_RT}/ci/run-tests.sh', '--part', '2/2']\n    env:\n      - 'RUN_DIR=${_RUN}'\n      - 'RUN_JOURNAL=host'\n");
  const submits = all.calls().filter((c) => c.startsWith('beta builds submit'));
  assert.deepEqual(submits.map((c) => /--config (\S+) .*~_RUN=([^~]+)~_LABEL=car-2466 /.exec(c)?.slice(1).map((s) => path.basename(s)).join(' ')).sort(), ['cloudbuild-tests.part-1.yaml run-2466-part-1', 'cloudbuild-tests.part-2.yaml run-2466-part-2']);

  const mixed = fanStub({ failed: [2], refused: [3], unsummed: [4], unfetched: [5] });
  const some = await cloudBuildExecutor(mixed.at).run(specOf({ run: 'run-2466', parts: 5 }));
  assert.deepEqual(some, { ok: true, value: { status: 1, log: null, reports: BUCKET, seconds: { run: null, provision: null }, summary: null, parts: [
    { part: 1, status: 0, report: true }, { part: 2, status: 1, report: true }, { part: 3, status: 1, report: false }, { part: 4, status: 0, report: false }, { part: 5, status: 0, report: false },
  ] } });
  assert.deepEqual(fs.readdirSync(mixed.at.parts).sort(), ['run-2466-part-1', 'run-2466-part-2']);
  assert.deepEqual(err.mock.calls.map((c) => String(c.arguments[0])).filter((l) => l.startsWith('!! part')), [
    `!! part 3/5 left no report (Cloud Build took no build: ${DENIED}): the run is not passed\n`,
    '!! part 4/5 left no report (no summary in the bucket): the run is not passed\n',
    '!! part 5/5 left no report (its folder could not be fetched): the run is not passed\n',
  ]);

  const none = fanStub({ refused: [1, 2] });
  const no = await cloudBuildExecutor(none.at).run(specOf({ run: 'run-2466', parts: 2 }));
  assert.deepEqual([no.ok, !no.ok && no.op, !no.ok && no.exit, !no.ok && no.reason], [false, 'run', 1, `Cloud Build took no build: ${DENIED}`]);
  assert.ok(!fs.existsSync(none.at.parts), 'no part ran: nothing is fetched');
});
