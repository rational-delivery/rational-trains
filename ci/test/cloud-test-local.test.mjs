import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { validate } from '../../lib/result-file.mjs';
import { formatBaseline } from '../static/ratchet.mjs';
import { renderCar } from '../../cloud-reviewer/car-report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

// A stand-in for Vitest: the run's names and the static context it was handed, then a passing (or, SUITE_FAIL=1, failing) report.
const SUITE = `import fs from 'node:fs';
const context = 'rational-trains/ci/static-context.json';
const names = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(RUN_|RT_|VITEST_COVERAGE$|BUILD_ID$|REPORTS_BUCKET$)/.test(k)));
fs.writeFileSync(process.env.SUITE_SEEN, JSON.stringify({ names, release: fs.existsSync(context) ? JSON.parse(fs.readFileSync(context, 'utf8')).release ?? null : null }));
const failed = process.env.SUITE_FAIL === '1' ? 1 : 0;
const out = process.argv.find((a) => a.startsWith('--outputFile.json=')).slice('--outputFile.json='.length);
const status = failed ? 'failed' : 'passed';
fs.writeFileSync(out, JSON.stringify({ numTotalTests: 1, numPassedTests: 1 - failed, numFailedTests: failed, numPendingTests: 0, numTodoTests: 0, startTime: Date.now(), success: !failed,
  testResults: [{ name: process.cwd() + '/a.test.js', status, startTime: Date.now(), endTime: Date.now(), assertionResults: [{ fullName: 'a', status }] }] }));
process.exit(failed);
`;

const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

let system;
/** #1474 @param {{ project?: string }} [o] */
function product({ project = 'none' } = {}) {
  system ??= copySystem(path.join(tmp('rt-213-system-'), 'rational-trains'), { tests: false });
  const dir = path.join(tmp('rt-213-product-'), 'product');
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
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_GCP_PROJECT=${project}\n`);
  git(dir, 'init', '-q', '-b', 'feat/213-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return { dir, home: tmp('rt-213-home-'), commit: git(dir, 'rev-parse', '--short', 'HEAD') };
}

const LIMIT_MS = 120_000;

/** Its exit and output, the names the suite saw, and every stub call. @returns {Promise<{ status: number | null, out: string, seen: any, calls: string[] }>} */
function cloudTest(box, args = [], extra = {}) {
  const seen = path.join(box.home, 'seen.json');
  const log = path.join(box.home, 'calls');
  fs.rmSync(seen, { force: true });
  fs.rmSync(log, { force: true });
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|REPORTS_BUCKET$|BUILD_ID$|RT_TEST_|XDG_)/.test(k)));
  const env = { ...rest, HOME: box.home, RT_TEST_REAL_HOME: box.home, TMPDIR: tmp('rt-213-tmp-'), RT_GCP_PROJECT: 'none', RT_STUB_LOG: log, SUITE_SEEN: seen, npm_config_update_notifier: 'false', ...extra };
  const child = spawn('bash', ['rational-trains/ci/cloud-test.sh', ...args], { cwd: box.dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => {
    out += `\n(killed after ${LIMIT_MS} ms)`;
    process.kill(-child.pid, 'SIGKILL');
  }, LIMIT_MS);
  return new Promise((resolve) =>
    child.on('close', (status) => {
      clearTimeout(limit);
      const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
      resolve({ status, out, seen: fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, 'utf8')) : null, calls });
    }),
  );
}

const cacheOf = (box, name = 'feat-213-x.json') => JSON.parse(fs.readFileSync(path.join(box.home, '.cache/rt-cloud-test', name), 'utf8'));
const reports = (box) => path.join(box.home, '.rational-trains/reports');
const inbox = (box) => path.join(box.home, '.rational-trains/inbox');
const BUILD_NAMES = [...fs.readFileSync(path.join(here, '../cloudbuild-tests.yaml'), 'utf8').matchAll(/^ {6}- '([A-Z_]+)=/gm)].map((m) => m[1]);

test('cloud-test.sh with RT_GCP_PROJECT=none: local-run.sh with the build step\'s names, the report folder, the cache, the inbox, the verdict, and no gcloud', { timeout: 2 * LIMIT_MS }, async () => {
  const box = product();
  const pass = await cloudTest(box);
  assert.equal(pass.status, 0, pass.out);
  assert.deepEqual(pass.calls.filter((c) => c.startsWith('gcloud')), [], 'no gcloud');
  assert.match(pass.out, /^== tests on this machine: /m);
  const cache = cacheOf(box);
  const run = cache.run;
  assert.ok(pass.seen, pass.out);
  const names = pass.seen.names;
  for (const name of BUILD_NAMES.filter((n) => !['BUILD_ID', 'RT_DATASET'].includes(n))) assert.ok(name in names, `${name} reaches the run`);
  assert.equal(names.BUILD_ID, undefined, 'no build');
  assert.deepEqual(
    [names.RUN_DIR, names.RUN_BRANCH, names.RUN_COMMIT, names.RT_GCP_PROJECT, names.RUN_APP_ENV_SECRET, names.VITEST_COVERAGE, names.RUN_SURVEY, names.RUN_SYSTEM_LANES, names.RT_REPO_OWNER, names.RUN_INBOX, names.REPORTS_BUCKET],
    [run, 'feat/213-x', box.commit, 'none', 'none', '0', '0', 'run', 'example-owner', `folder:${inbox(box)}`, `folder:${reports(box)}`],
  );
  assert.equal(pass.seen.release, null, 'a car run carries no release mark');
  for (const f of ['summary.json', 'report.html', 'status']) assert.ok(fs.existsSync(path.join(reports(box), run, f)), f);
  assert.equal(JSON.parse(fs.readFileSync(path.join(reports(box), run, 'summary.json'), 'utf8')).verdict, 'PASSED');
  assert.deepEqual([cache.runner, cache.verdict, cache.exit, cache.provisionSeconds, cache.costUsd], ['local', 'PASSED', 0, 0, 0]);
  assert.ok(Number.isInteger(cache.buildSeconds));
  assert.equal(cache.report, `file://${reports(box)}/${run}/report.html`);
  assert.match(pass.out, new RegExp(`^== report: file://.*/${run}/report\\.html$`, 'm'));
  const files = fs.readdirSync(inbox(box)).filter((f) => f.startsWith('test-run.'));
  assert.equal(files.length, 1, pass.out);
  const file = JSON.parse(fs.readFileSync(path.join(inbox(box), files[0]), 'utf8'));
  assert.deepEqual(validate(file), []);
  assert.equal(file.subject.run_id, run);
  assert.ok(String(file.rows.test_runs[0].report_url).startsWith(`file://${reports(box)}/${run}/`));

  const fail = await cloudTest(box, [], { SUITE_FAIL: '1' });
  assert.equal(fail.status, 1, fail.out);
  assert.deepEqual([cacheOf(box).verdict, cacheOf(box).exit], ['FAILED', 1]);
});

// protects: update.mjs's queue, whose local run inherits RT_PRODUCT_ROOT naming the trial checkout
test("#502 an outer RT_PRODUCT_ROOT on the checkout: the unpacked tree's lanes import and pass, and its tests never see it", { timeout: 2 * LIMIT_MS }, async () => {
  const box = product();
  const run = await cloudTest(box, [], { RT_PRODUCT_ROOT: box.dir });
  assert.equal(run.status, 0, run.out);
  assert.ok(run.seen, run.out);
  assert.equal(run.seen.names.RT_PRODUCT_ROOT, undefined);
  for (const lane of ['ci', 'reviewer']) assert.match(fs.readFileSync(path.join(reports(box), cacheOf(box).run, `${lane}.txt`), 'utf8'), /^ℹ pass 1$/m, lane);
});

test('findRun and fetchRun read the reports folder with Google Cloud off, and lowerBaselines lowers from it, leaving the run in place', () => {
  const home = tmp('rt-213-ratchet-');
  const env = { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, RT_GCP_PROJECT: 'none', RT_STUB_LOG: path.join(home, 'calls') };
  const folder = spawnSync(process.execPath, [path.join(here, '../../lib/config.mjs'), 'reportsDir'], { encoding: 'utf8', env }).stdout.trim();
  assert.ok(folder.startsWith(path.join(home, '.rational-trains')), folder);
  const SHA = 'abc1234e5f60718293a4b5c6d7e8f90123456789';
  const RUN = `2026-11-03T10-00-00Z_train-0.7.11_${SHA.slice(0, 8)}_0a1b2c`;
  for (const name of [RUN, `2026-11-03T11-00-00Z_train-0.7.11_${SHA.slice(0, 8)}-dirty_111111`, `2026-11-03T12-00-00Z_train-0.7.11_abc1234f_222222`, `2026-11-03T13-00-00Z_train-0.7.11_${SHA.slice(0, 8)}_333333`]) {
    fs.mkdirSync(path.join(folder, name, 'static'), { recursive: true });
    if (!name.endsWith('_333333')) fs.writeFileSync(path.join(folder, name, 'summary.json'), '{}');
  }
  fs.writeFileSync(path.join(folder, RUN, 'static/jscpd.json'), JSON.stringify({ status: 'ok', rules: { 'duplicated-lines': { count: 1004 } } }));
  const baselineDir = path.join(home, 'baseline');
  fs.mkdirSync(baselineDir);
  fs.writeFileSync(path.join(baselineDir, 'jscpd.json'), formatBaseline({ tool: 'jscpd', note: null, reportOnly: {}, mode: 'enforce', rules: { 'duplicated-lines': 1080 } }));
  const ratchet = JSON.stringify(path.join(here, '../static/ratchet.mjs'));
  const script = `const r = await import(${ratchet});
const found = r.findRun(${JSON.stringify(SHA)});
const copy = r.fetchRun(found);
const lowered = r.lowerBaselines({ commit: ${JSON.stringify(SHA)}, baselineDir: ${JSON.stringify(baselineDir)}, copy: false, write: false });
console.log(JSON.stringify({ found, copied: (await import('node:fs')).readdirSync(copy + '/static'), lowered: lowered.lowered, none: r.findRun('f'.repeat(40)) }));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  assert.equal(out.status, 0, out.stderr);
  const got = JSON.parse(out.stdout.trim().split('\n').at(-1));
  assert.deepEqual(got, { found: RUN, copied: ['jscpd.json'], lowered: [{ tool: 'jscpd', rule: 'duplicated-lines', before: 1080, after: 1004 }], none: null }, 'the last clean run with a summary');
  assert.ok(fs.existsSync(path.join(folder, RUN, 'static/jscpd.json')), 'the run itself is left as it was');
  assert.equal(fs.existsSync(path.join(home, 'calls')), false, 'no gcloud');
});

test('syncGeminiRuns with Google Cloud off: no gcloud, and a sync of none', () => {
  const home = tmp('rt-213-gemini-');
  const log = path.join(home, 'calls');
  const runs = JSON.stringify(path.join(here, '../../quality/gemini-runs.mjs'));
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', `console.log(JSON.stringify(await (await import(${runs})).syncGeminiRuns()));`], { encoding: 'utf8', env: { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, RT_GCP_PROJECT: 'none', RT_STUB_LOG: log } });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout.trim()), { ok: true, runs: 0, off: true });
  assert.equal(fs.existsSync(log), false, 'no gcloud');
});

test("the car report: a local run's tests line, and round 1 names the reviewers Google Cloud off turned off", () => {
  const head = 'a'.repeat(40);
  const tests = { commit: 'aaaaaaa', run: 'r', runner: 'local', verdict: 'PASSED', exit: 0, costUsd: 0, report: 'file:///x/r/report.html' };
  const body = renderCar({ pr: 1, head, tests, rows: [], version: null, dueFrom: { keys: ['sonnet'], level: 'project', error: null, off: ['gemini'] } });
  assert.match(body, /^\*\*Tests on this machine:\*\* PASSED .*\$0\.00 · \[report\]\(file:\/\/\/x\/r\/report\.html\)$/m);
  assert.doesNotMatch(body, /Tests in the cloud/);
  assert.match(body, /^\*\*Round 1's reviewers:\*\* Sonnet, from `RT_CAR_REVIEWERS` \(project level\); a car's own \*\*Reviewers:\*\* line wins over it\. Gemini: off, no Google Cloud\.$/m);
  assert.match(renderCar({ pr: 1, head, tests: { ...tests, runner: undefined }, rows: [], version: null }), /^\*\*Tests in the cloud:\*\* PASSED/m);
});

// protects: a checkout's RT_STATIC_MISSING=fail, in its ignored rational-trains.env, read by the packed run and not the default warn; never by a lane (#2220)
test('#823 C9 the checkout\'s RT_STATIC_MISSING reaches the local run as RUN_STATIC_MISSING, though its rational-trains.env is not packed, and no lane sees either setting', { timeout: 2 * LIMIT_MS }, async () => {
  const box = product();
  fs.appendFileSync(path.join(box.dir, 'rational-trains.env'), 'RT_STATIC_MISSING=fail\nRT_STATIC_LIMIT_MS=120000\n');
  const run = await cloudTest(box, [], { RT_STATIC_LIMIT_MS: '120000' });
  assert.deepEqual([run.seen?.names.RUN_STATIC_MISSING, run.seen?.names.RUN_STATIC_LIMIT_MS], ['fail', '120000'], run.out);
  assert.deepEqual([run.seen?.names.RT_STATIC_MISSING, run.seen?.names.RT_STATIC_LIMIT_MS], [undefined, undefined], run.out);
});

const RECORDER = `import fs from 'node:fs';
fs.appendFileSync(process.env.RECORDER_LOG, JSON.stringify([process.argv[1].split('/').pop(), process.argv[2], process.env.RT_GCP_PROJECT ?? null]) + '\\n');
`;

// protects: a run sent here by RT_GCP_PROJECT=none in its environment alone writing its rows into the pull's local copy (#1474)
test('#1474 none in the environment alone: the run is here, each recorder runs once and without it; a deployment\'s own none keeps it', { timeout: 4 * LIMIT_MS }, async () => {
  const seen = [];
  for (const project of ['example-project', 'none']) {
    const box = product({ project });
    for (const name of ['record-event.mjs', 'write-test-run.mjs']) fs.writeFileSync(path.join(box.dir, 'rational-trains/quality', name), RECORDER);
    const log = path.join(box.home, 'recorders');
    const run = await cloudTest(box, [], { RECORDER_LOG: log });
    assert.match(run.out, /^== tests on this machine: /m);
    seen.push(fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  }
  const once = (/** @type {string | null} */ project) => [['record-event.mjs', '--source', project], ['write-test-run.mjs', '--report', project], ['write-test-run.mjs', '--cache', project]];
  assert.deepEqual(seen, [once(null), once('none')]);
});

const RESOLVER = `import fs from 'node:fs';
import { config } from '../lib/config.mjs';
let got;
try { got = [config().project, config().dataset]; } catch (error) { got = String(error.message); }
fs.appendFileSync(process.env.RECORDER_LOG, JSON.stringify([process.argv[2], got]) + '\\n');
`;

// protects: the local run's journal rows lost because its recorder, unpacked with no .git, never read the checkout's rational-trains.env
test("#1553 the local run's recorder resolves the project and dataset from the checkout's rational-trains.env", { timeout: 2 * LIMIT_MS }, async () => {
  const box = product({ project: 'checkout-project' });
  fs.appendFileSync(path.join(box.dir, 'rational-trains.env'), 'RT_DATASET=checkout_journal\n');
  fs.writeFileSync(path.join(box.dir, 'rational-trains/quality/write-test-run.mjs'), RESOLVER);
  const log = path.join(box.home, 'recorders');
  const run = await cloudTest(box, [], { RECORDER_LOG: log, RT_DATASET: '' });
  assert.match(run.out, /^== tests on this machine: /m);
  const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.find(([flag]) => flag === '--report'), ['--report', ['checkout-project', 'checkout_journal']], run.out);
});

test('--coverage, --release and --survey reach the local run', { timeout: 4 * LIMIT_MS }, async () => {
  const box = product();
  const coverage = await cloudTest(box, ['--coverage']);
  assert.equal(coverage.seen?.names.VITEST_COVERAGE, '1', coverage.out);
  assert.equal(cacheOf(box, 'feat-213-x.coverage.json').runner, 'local');

  const release = await cloudTest(box, ['--release']);
  assert.equal(release.seen?.release, true, release.out);
  assert.equal(release.seen.names.VITEST_COVERAGE, '0');

  const survey = await cloudTest(box, ['--survey']);
  assert.deepEqual([survey.seen?.names.RUN_SURVEY, survey.seen?.names.VITEST_COVERAGE, survey.seen?.names.RUN_LABEL], ['1', '1', 'survey'], survey.out);
  assert.match(survey.seen.names.RUN_SURVEY_MINUTES, /^[0-9]+$/);
  for (const r of [coverage, release, survey]) assert.deepEqual(r.calls.filter((c) => c.startsWith('gcloud')), []);
});
