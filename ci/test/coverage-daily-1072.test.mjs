import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { SYSTEM_TEST_DIRS } from '../../lib/product.mjs';
import { loadSettings, RESERVED_DEPLOYMENTS } from '../../lib/settings.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { copySystem, productSettings } from './fixtures/product.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'coverage-daily.sh');

const SCHEDULE_VARS = ['RT_DEPLOYMENT', 'RT_NIGHTLY_CRON', 'RT_TIME_ZONE', 'RT_COVERAGE_JOB', 'RT_NIGHTLY_TRAIN_JOB'];

/**
 * @param {boolean | string} exists true: a job this deployment made; a string: the description of the job its project holds
 * @param {string} [kept] the body a job keeps whatever is written to it: an update that did not take
 */
const schedule = (exists, env = {}, verb = 'schedule', kept = undefined) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1072-'));
  const log = path.join(d, 'argv.log');
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !SCHEDULE_VARS.includes(k)));
  const mark = () => execFileSync(process.execPath, [path.join(path.dirname(script), '..', 'lib', 'config.mjs'), 'jobMark'], { env: { ...base, ...env }, encoding: 'utf8' }).trim();
  const held = exists === true ? `Daily coverage build of main ${mark()}` : exists;
  if (kept !== undefined) fs.writeFileSync(path.join(d, 'kept'), kept);
  fs.writeFileSync(path.join(d, 'gcloud'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
case "$*" in *'value(httpTarget.body)'*) f="${d}/saved-$4"; [ -f "${d}/kept" ] && f="${d}/kept"; [ -f "$f" ] && base64 < "$f" | tr -d '\\n'; exit 0 ;; esac
[ "$3" = describe ] && { ${exists === false ? 'exit 1' : `echo '${held}'; exit 0`}; }
bad=; [ "$3" = update ] && bad=--headers; [ "$3" = create ] && bad=--update-headers
prev=; for a in "$@"; do [ "$a" = "$bad" ] && { echo "unrecognized arguments: $bad" >&2; exit 2; }; [ "$prev" = --message-body-from-file ] && cp "$a" "${d}/saved-$5"; prev=$a; done
exit 0
`, { mode: 0o755 });
  const r = spawnSync('bash', [script, verb], { env: { ...base, ...env, PATH: `${d}:${process.env.PATH}` }, encoding: 'utf8' });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  const saved = Object.fromEntries(fs.readdirSync(d).filter((f) => f.startsWith('saved-')).map((f) => [f.slice('saved-'.length), JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))]));
  fs.rmSync(d, { recursive: true, force: true });
  const writes = calls.filter((c) => / (create|update) http /.test(c));
  return { out: r.stdout, err: r.stderr, status: r.status, write: writes[0], writes, calls, saved };
};

const shape = (c) => c.replace(/ (create|update) http /, ' VERB http ').replace(/--(update-)?headers /, 'HEADERS ').replace(/--message-body-from-file \S+/, 'BODY').replace(/ \[rt-deployment: [a-z0-9-]+\]/, '');

test('schedule picks the headers flag with the verb, and both paths share one line', () => {
  const created = schedule(false);
  const updated = schedule(true);
  assert.match(created.out, /created/);
  assert.match(updated.out, /updated/);
  assert.match(created.write, /^scheduler jobs create http rt-coverage-daily .*--headers Content-Type=application\/json /);
  assert.match(updated.write, /^scheduler jobs update http rt-coverage-daily .*--update-headers Content-Type=application\/json /);
  assert.doesNotMatch(updated.write, / --headers /);
  assert.equal(shape(updated.write), shape(created.write));
  assert.equal(shape(schedule(true).write), shape(updated.write), 'a re-run is the same green update');
});

test("the nightly's job and its schedule are the deployment's", () => {
  const zoned = { RT_TIME_ZONE: productSettings().get('timeZone') };
  const zone = loadSettings({ env: zoned }).get('timeZone');
  const first = schedule(false, zoned);
  assert.equal(first.status, 0, first.err);
  assert.ok(first.write.startsWith('scheduler jobs create http rt-coverage-daily ') && first.write.includes(` --schedule 0 3 * * * --time-zone ${zone} `), first.write);
  assert.ok(first.out.includes(`== rt-coverage-daily: created (0 3 * * * ${zone})`), first.out);

  const named = schedule(false, { RT_DEPLOYMENT: 'rational-delivery', RT_NIGHTLY_CRON: '30 2 * * 1-5', RT_TIME_ZONE: 'America/New_York' });
  assert.equal(named.status, 0, named.err);
  assert.match(named.write, /^scheduler jobs create http rt-rational-delivery-coverage-daily .* --schedule 30 2 \* \* 1-5 --time-zone America\/New_York /);
  assert.equal(shape(named.write).replace(/ --schedule .* --uri /, ' --uri ').replace('rt-rational-delivery-', 'rt-'), shape(first.write).replace(/ --schedule .* --uri /, ' --uri '));

  const reserved = schedule(false, { RT_DEPLOYMENT: RESERVED_DEPLOYMENTS[0] });
  assert.notEqual(reserved.status, 0);
  assert.equal(reserved.write, undefined, 'no job is written');
  assert.match(reserved.err, new RegExp(`never ${RESERVED_DEPLOYMENTS[0]}\\b`));

  const badZone = schedule(false, { RT_DEPLOYMENT: 'rational-delivery', RT_TIME_ZONE: 'Mars/Olympus' });
  assert.notEqual(badZone.status, 0);
  assert.equal(badZone.write, undefined, 'a zone gcloud would refuse is refused before it');
});

// protects: a fresh deployment's default name rescheduling a job another deployment kept or made (#644)
test("#644 schedule writes over a job only when it is the deployment's: its mark, or the name its setting gives", () => {
  const env = { RT_DEPLOYMENT: 'shop' };
  const own = schedule(true, env);
  assert.equal(own.status, 0, own.err);
  assert.match(own.write, /^scheduler jobs update http rt-shop-coverage-daily .* --description Daily coverage build of main .* \[rt-deployment: shop\] --quiet$/);
  for (const [held, whose] of [['Daily coverage build of main (#487)', 'made by no deployment of this release'], ['Daily coverage build of main [rt-deployment: rt-shop]', "the deployment rt-shop's"]]) {
    const taken = schedule(held, env);
    assert.equal(taken.status, 1);
    assert.equal(taken.write, undefined, 'no job is written');
    assert.match(taken.err, new RegExp(`^config: rt-shop-coverage-daily is already in the project, ${whose}.*: name this deployment's own \\(RT_COVERAGE_JOB\\)$`, 'm'));
  }
  const kept = schedule('Daily coverage build of main (#487)', { RT_DEPLOYMENT: 'rt-shop', RT_COVERAGE_JOB: 'rt-shop-coverage-daily', RT_NIGHTLY_TRAIN_JOB: 'rt-shop-nightly-train' });
  assert.equal(kept.status, 0, kept.err);
  assert.match(kept.write, /^scheduler jobs update http rt-shop-coverage-daily .*\[rt-deployment: rt-shop\] --quiet$/);
});

test('run: the access token is on no command line', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1258-'));
  const log = path.join(d, 'curl.json');
  const token = 'ya29.stand-in-token-0123456789';
  fs.writeFileSync(path.join(d, 'gcloud'), `#!/usr/bin/env bash\n[ "$1 $2" = "auth print-access-token" ] && echo ${token}\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'curl'), `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const files = args.filter((a, i) => args[i - 1] === '-H' && a.startsWith('@')).map((a) => fs.readFileSync(a.slice(1), 'utf8'));
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, files }));
process.stdout.write(JSON.stringify({ metadata: { build: { id: 'b-1258' } } }));
`, { mode: 0o755 });
  try {
    const out = execFileSync('bash', [script, 'run'], { env: { ...process.env, PATH: `${d}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.match(out, /coverage build started: b-1258/);
    const { args, files } = JSON.parse(fs.readFileSync(log, 'utf8'));
    assert.ok(!args.some((a) => a.includes(token) || a.includes('Bearer')), 'no token in argv');
    assert.deepEqual(files, [`Authorization: Bearer ${token}\n`]);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

/**
 * Runs the rendered build's tests step as Cloud Build would ($$ to $), with stand-in docker and curl.
 * @param {{ rc: number, curlRc?: number, failed?: number }} o
 */
const testsStep = ({ rc, curlRc = 0, failed = 3 }) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1699-'));
  const ws = path.join(d, 'workspace');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'commit'), 'abc12345\n');
  fs.writeFileSync(path.join(ws, 'tag'), 't1\n');
  const summary = JSON.stringify({ verdict: rc ? 'FAILED' : 'PASSED', tests: { total: 10, passed: 10 - failed, failed, skipped: 0 }, files: { total: 2, failed: 1 } }, null, 2);
  fs.writeFileSync(path.join(d, 'summary.json'), summary);
  fs.writeFileSync(path.join(d, 'docker'), `#!/usr/bin/env bash\n[ "$1" = run ] || exit 0\nmkdir -p "${ws}/src/report" && cp "${d}/summary.json" "${ws}/src/report/summary.json"\nexit ${rc}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'curl'), `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const k = args[args.indexOf('-K') + 1];
fs.writeFileSync(${JSON.stringify(path.join(d, 'curl.json'))}, JSON.stringify({ args, config: fs.readFileSync(k, 'utf8'), body: fs.readFileSync(0, 'utf8') }));
process.exit(${curlRc});
`, { mode: 0o755 });
  const build = JSON.parse(renderTemplate(fs.readFileSync(path.join(path.dirname(script), 'coverage-daily-build.json'), 'utf8'), loadConfig({ root: null, env: NAMES_ENV })));
  const step = build.steps.find((s) => s.id === 'tests');
  const body = step.args[1].replace(/(?<!\$)\$BUILD_ID/g, 'b-1699').replaceAll('$$', '$').replaceAll('/workspace', ws);
  const topic = 'secret-topic-1699';
  const r = spawnSync('bash', ['-c', body], { env: { ...process.env, PATH: `${d}:${process.env.PATH}`, NTFY_TOPIC: topic, APP_ENV: 'x' }, encoding: 'utf8' });
  const curl = fs.existsSync(path.join(d, 'curl.json')) ? JSON.parse(fs.readFileSync(path.join(d, 'curl.json'), 'utf8')) : null;
  fs.rmSync(d, { recursive: true, force: true });
  return { build, step, status: r.status, log: r.stdout + r.stderr, curl, topic };
};

test("the nightly's tests step exits with run-tests.sh's status and pushes only on a red one", () => {
  const green = testsStep({ rc: 0 });
  assert.deepEqual(green.step.secretEnv, ['APP_ENV', 'NTFY_TOPIC', 'RT_GITHUB_ALERTS_TOKEN']);
  assert.ok(green.build.availableSecrets.secretManager.some((s) => s.env === 'NTFY_TOPIC' && s.versionName.endsWith('/secrets/ci-ntfy-topic/versions/latest')));
  assert.equal(green.status, 0);
  assert.equal(green.curl, null, 'no push on a green night');
  assert.match(green.log, /tests exit 0/);

  const red = testsStep({ rc: 1, failed: 3 });
  assert.equal(red.status, 1, 'the build fails with the tests');
  assert.ok(red.curl, 'one push');
  assert.match(red.curl.body, /^coverage-daily red on main abc12345: 3 failed tests, report https:\/\/storage\.cloud\.google\.com\/\S+_main_abc12345_daily\/report\.html\n$/);
  assert.equal(red.curl.config, `url = "https://ntfy.sh/${red.topic}"\n`);
  assert.ok(!red.curl.args.some((a) => a.includes(red.topic)), 'the topic is on no command line');
  assert.ok(!red.log.includes(red.topic), 'the topic is in no log');
  assert.match(red.log, /== pushed: coverage-daily red/);

  const unpushed = testsStep({ rc: 2, curlRc: 6 });
  assert.equal(unpushed.status, 2, 'a failed push never changes the exit status');
  assert.match(unpushed.log, /the push did not go out \(curl exit 6\): the build stays red/);
  assert.ok(!unpushed.log.includes(unpushed.topic));
});

const sentBody = (env = {}, from = script) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-2014-'));
  fs.writeFileSync(path.join(d, 'gcloud'), '#!/usr/bin/env bash\n[ "$1 $2" = "auth print-access-token" ] && echo t\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'curl'), `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.copyFileSync(args[args.indexOf('--data-binary') + 1].slice(1), ${JSON.stringify(path.join(d, 'body.json'))});
process.stdout.write(JSON.stringify({ metadata: { build: { id: 'b-2014' } } }));
`, { mode: 0o755 });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['RT_DEPLOYMENT', 'RT_APP_ENV_SECRET', 'RT_PRODUCT_FACTS'].includes(k)));
  try {
    const r = spawnSync('bash', [from, 'run'], { env: { ...base, ...env, PATH: `${d}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const config = path.join(path.dirname(from), '..', 'lib', 'config.mjs');
    const rendered = execFileSync('node', [config, '--render', path.join(path.dirname(from), 'coverage-daily-build.json')], { env: { ...base, ...env }, encoding: 'utf8' });
    return { sent: fs.readFileSync(path.join(d, 'body.json'), 'utf8'), rendered };
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
};

const secretOf = (b, env) => b.availableSecrets.secretManager.find((s) => s.env === env)?.versionName.replace(/^.*\/secrets\/([^/]+)\/.*$/, '$1');

/** This system copied as a product's rational-trains/ (`product`) or as a repository's root (`root`): its coverage-daily.sh. */
const copied = (layout) => {
  const at = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cov-741-')), layout === 'product' ? 'product/rational-trains' : 'system');
  copySystem(at, { skip: (rel) => rel === 'docs' });
  return { at, script: path.join(at, 'ci/coverage-daily.sh'), done: () => fs.rmSync(path.dirname(layout === 'product' ? path.dirname(at) : at), { recursive: true, force: true }) };
};
const steps = (body) => Object.fromEntries(JSON.parse(body).steps.map((s) => [s.id, s.args[1]]));

test("the nightly's deploy key and app .env are the deployment's", () => {
  const copy = copied('product');
  const first = sentBody({}, copy.script);
  copy.done();
  assert.equal(first.sent, first.rendered, "ACME's body is the rendered template, byte for byte");
  const r = JSON.parse(first.sent);
  assert.equal(secretOf(r, 'DEPLOY_KEY'), 'ci-repo-deploy-key');
  assert.equal(secretOf(r, 'APP_ENV'), 'ci-app-env');

  const named = JSON.parse(sentBody({ RT_DEPLOYMENT: 'rational-delivery', RT_PRODUCT_FACTS: 'off' }).sent);
  const tests = named.steps.find((s) => s.id === 'tests');
  assert.equal(secretOf(named, 'DEPLOY_KEY'), 'rational-delivery-repo-deploy-key');
  assert.equal(secretOf(named, 'APP_ENV'), undefined, 'no app-env secret is fetched');
  assert.deepEqual(tests.secretEnv, ['NTFY_TOPIC', 'RT_GITHUB_ALERTS_TOKEN']);
  assert.match(tests.args[1], / -e RUN_APP_ENV_SECRET=none -e RT_GITHUB_ALERTS_TOKEN /);
  assert.doesNotMatch(tests.args[1], /-e APP_ENV /);

  const own = JSON.parse(sentBody({ RT_DEPLOYMENT: 'rational-delivery', RT_APP_ENV_SECRET: 'rd-app-env' }).sent);
  const ownTests = own.steps.find((s) => s.id === 'tests');
  assert.equal(secretOf(own, 'APP_ENV'), 'rd-app-env');
  assert.ok(ownTests.secretEnv.includes('APP_ENV'));
  assert.match(ownTests.args[1], / -e APP_ENV -e RUN_APP_ENV_SECRET=rd-app-env /);
});

// protects: the system's own nightly naming rational-trains/ci/ scripts its root-layout clone does not have
test('#741 the coverage build names the system scripts where the system lives, and the root layout reaches both system lanes', () => {
  const copy = copied('root');
  try {
    const { sent, rendered } = sentBody({}, copy.script);
    const [at, was] = [steps(sent), steps(rendered)];
    assert.match(was.tests, / bash rational-trains\/ci\/run-tests\.sh;/, 'the template is written for a product');
    assert.match(at.tests, / bash ci\/run-tests\.sh;/);
    assert.equal(`${at.runner}${at.tests}${at.journal}`.includes('rational-trains/'), false);
    assert.equal(at.clone, was.clone);
    const scripts = [...`${at.runner} ${at.tests} ${at.journal}`.matchAll(/(?:node|bash) ((?:ci|lib|quality)\/[\w./-]+\.(?:mjs|sh))/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(scripts)].sort(), ['ci/changed-lines.mjs', 'ci/run-tests.sh', 'ci/runner-tag.mjs', 'quality/backfill-railgun.mjs']);
    for (const file of scripts) assert.ok(fs.existsSync(path.join(copy.at, file)), `${file} is in the root-layout clone`);
    const decision = fs.readFileSync(path.join(copy.at, 'ci/run-tests.sh'), 'utf8').split('\n').find((l) => l.startsWith('system_lanes=$('));
    const lanes = spawnSync('bash', ['-c', `set -uo pipefail\nrt=.\n${decision}\nprintf '%s' "$system_lanes"`], { cwd: copy.at, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: copy.at, ...NAMES_ENV, RT_DEPLOYMENT: '', RUN_DEPLOYMENT: '' } });
    assert.equal(lanes.stdout, 'run', lanes.stderr);
    for (const dir of SYSTEM_TEST_DIRS) assert.ok(fs.existsSync(path.join(copy.at, dir)), `${dir} is in the root-layout clone`);
  } finally {
    copy.done();
  }
});

test('#741 schedule-coverage writes the coverage job alone; schedule writes both', () => {
  const coverage = schedule(false, {}, 'schedule-coverage');
  assert.equal(coverage.status, 0, coverage.err);
  assert.deepEqual(coverage.writes.map((c) => c.split(' ')[4]), ['rt-coverage-daily']);
  assert.doesNotMatch(coverage.out, /nightly-train/);
  const both = schedule(false);
  assert.deepEqual(both.writes.map((c) => c.split(' ')[4]), ['rt-coverage-daily', 'rt-nightly-train']);
});

// protects: a product with no tests told to schedule nightly builds it cannot use, or its gcloud asked for them (#872)
test("#872 no tests: with no cloud, schedule and schedule-coverage refuse before any gcloud call; the system's own lanes are tests", () => {
  for (const verb of ['schedule', 'schedule-coverage']) {
    const r = schedule(false, { RT_TEST_COMMAND: 'none', RT_SYSTEM_LANES: 'skip', RT_GCP_PROJECT: 'none' }, verb);
    assert.equal(r.status, 1, `${verb}: ${r.out}`);
    assert.deepEqual(r.calls, [], 'gcloud is never invoked');
    assert.match(r.err, /^product: no tests: no nightly builds \(RT_TEST_COMMAND=none, the system lanes skipped\)$/m);
  }
  for (const env of [{ RT_PRODUCT_FACTS: 'off' }, { RT_SYSTEM_LANES: 'run' }]) {
    const r = schedule(false, { RT_TEST_COMMAND: 'none', RT_SYSTEM_LANES: 'skip', ...env }, 'schedule-coverage');
    assert.equal(r.status, 0, r.err);
    assert.ok(r.saved['rt-coverage-daily'].steps.some((x) => x.id === 'tests'), 'a suite to run: the full body');
  }
});

// protects: a cloud deployment with its tests off never collecting main_commits, or given a test build it has no suite for (#1071)
test('#1071 no tests, in the cloud: the coverage job is the journal collection alone, and no train job is written', () => {
  const env = { RT_TEST_COMMAND: 'none', RT_SYSTEM_LANES: 'skip' };
  for (const verb of ['schedule', 'schedule-coverage']) {
    const r = schedule(false, env, verb);
    assert.equal(r.status, 0, r.err);
    assert.deepEqual(r.writes.map((c) => c.split(' ')[4]), ['rt-coverage-daily']);
    const body = r.saved['rt-coverage-daily'];
    assert.deepEqual(body.steps.map((x) => x.id), ['clone', 'lay', 'journal', 'journal-verdict']);
    assert.deepEqual(body.availableSecrets.secretManager.map((x) => x.env), ['DEPLOY_KEY']);
    assert.equal(body.options.machineType, undefined);
    assert.match(r.out, /collects the journal alone, with no test build/);
    assert.match(r.out, /== rt-coverage-daily: its saved body collects main_commits/);
  }
  const train = schedule(false, env, 'run-train');
  assert.equal(train.status, 1);
  assert.deepEqual(train.calls, []);
  const sent = JSON.parse(sentBody(env).sent);
  assert.deepEqual(sent.steps.map((x) => x.id), ['clone', 'lay', 'journal', 'journal-verdict']);
});

// protects: a release declared delivered while the deployment's saved Scheduler body still runs no collector (#1071)
test('#1071 schedule reads the saved body back: one with no journal step fails the run', () => {
  const fresh = schedule(true, {}, 'schedule-coverage');
  assert.equal(fresh.status, 0, fresh.err);
  assert.ok(fresh.calls.some((c) => /^scheduler jobs describe rt-coverage-daily .*value\(httpTarget\.body\)/.test(c)));
  assert.match(fresh.out, /== rt-coverage-daily: its saved body collects main_commits/);
  const old = JSON.parse(fs.readFileSync(path.join(path.dirname(script), 'coverage-daily-build.json'), 'utf8'));
  old.steps = old.steps.filter((x) => x.id !== 'journal');
  for (const kept of [JSON.stringify(old), '']) {
    const stale = schedule(true, {}, 'schedule', kept);
    assert.equal(stale.status, 1);
    assert.match(stale.err, /!! rt-coverage-daily: its saved body has no journal step/);
    assert.equal(stale.writes.length, 1, 'the train job waits for the coverage job to be right');
  }
});

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_NOSYSTEM: '1' };
const gitIn = (cwd, ...args) => execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' });

/** main: a, b, c, a merge of a branch, d; its clone at depth 2 cuts the merge's first parent. */
const mainRepo = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1071-'));
  const origin = path.join(root, 'origin');
  fs.mkdirSync(origin);
  gitIn(origin, 'init', '-q');
  const commit = (file, lines, message) => {
    fs.writeFileSync(path.join(origin, file), `${lines.join('\n')}\n`);
    gitIn(origin, 'add', file);
    gitIn(origin, 'commit', '-q', '-m', message);
  };
  commit('a.txt', ['1', '2', '3'], 'a');
  commit('a.txt', ['1', 'two', '3', '4'], 'b');
  gitIn(origin, 'checkout', '-q', '-b', 'feat');
  commit('f.txt', ['f1', 'f2'], 'feature');
  gitIn(origin, 'checkout', '-q', 'main');
  commit('b.txt', ['x'], 'c');
  gitIn(origin, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #7 from o/feat', 'feat');
  commit('b.txt', ['x', 'y', 'z'], 'd');
  gitIn(root, 'clone', '-q', '--depth', '2', `file://${origin}`, 'shallow');
  return { root, origin, shallow: path.join(root, 'shallow'), done: () => fs.rmSync(root, { recursive: true, force: true }) };
};

const own = (rows) => rows.filter((r) => r.path == null).map((r) => [r.sha, r.parents, r.additions, r.deletions]);

/** A journal and a metadata server in memory: what was read and written, and with which token. */
const journal = (loaded = [], { failMain = false } = {}) => {
  const seen = { urls: [], reads: [], writes: [] };
  const fetchImpl = async (url) => {
    seen.urls.push(String(url));
    return new Response(JSON.stringify({ access_token: 'metadata-token' }), { status: 200 });
  };
  const read = async (table, fields, { token }) => {
    seen.reads.push({ table, fields, token });
    return loaded;
  };
  const write = async (tables, { token }) => {
    seen.writes.push({ tables, token });
    if (failMain && tables.main_commits) return { ok: false, error: 'refused', written: {} };
    return { ok: true, written: Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.length])) };
  };
  return { seen, opts: { fetchImpl, read, write, log: () => {} } };
};

// protects: main's statistics taken from a shallow clone, its boundary commit counted against a parent it does not hold (#1071)
test('#1071 the collector refuses a shallow clone, and the whole history gives every commit its own lines and parents', async () => {
  const { loadMain } = await import('../../quality/backfill-railgun.mjs');
  const { MAIN_LOG_ARGS, mainRows, parseMainLog } = await import('../../quality/railgun.mjs');
  const repo = mainRepo();
  try {
    const truth = own(mainRows(parseMainLog(gitIn(repo.origin, ...MAIN_LOG_ARGS, 'HEAD'))));
    assert.deepEqual(truth.map((c) => c[1]), [1, 2, 1, 1, 0], 'd, the merge, c, b, a');
    const cut = own(mainRows(parseMainLog(gitIn(repo.shallow, ...MAIN_LOG_ARGS, 'HEAD'))));
    assert.notDeepEqual(cut, truth.slice(0, cut.length), 'the boundary reads wrong');
    const j = journal();
    await assert.rejects(loadMain({ build: true, cwd: repo.shallow, ...j.opts }), /the clone is shallow/);
    assert.deepEqual(j.seen.writes, [], 'nothing written from a shallow clone');
    gitIn(repo.shallow, 'fetch', '-q', '--unshallow');
    await loadMain({ build: true, cwd: repo.shallow, ...j.opts });
    assert.deepEqual(own(j.seen.writes[0].tables.main_commits), truth);
  } finally {
    repo.done();
  }
});

// protects: the nightly reaching for local credentials, or a repository's import suppressed by another's row of the same SHA (#1071)
test("#1071 --build reads the clone's HEAD with the metadata server's token; only this repository's rows, and the first deployment's unstamped ones, count as loaded", async () => {
  const { CHECKPOINT } = await import('../../quality/check-views/freshness.mjs');
  const { loadMain, seenShas } = await import('../../quality/backfill-railgun.mjs');
  const { REPO } = await import('../../lib/test-names.mjs');
  const repo = mainRepo();
  try {
    const [d, merge, c, b, a] = gitIn(repo.origin, 'rev-list', '--first-parent', 'HEAD').trim().split('\n');
    const loaded = [
      { sha: a, path: null, repo: REPO },
      { sha: b, path: null, repo: null },
      { sha: c, path: 'b.txt', repo: REPO },
      { sha: d, path: null, repo: 'other-owner/other-repo' },
      { sha: merge, path: null, repo: `${REPO}@0123abcd` },
    ];
    assert.deepEqual([...seenShas(loaded, { stamp: REPO, first: false })], [a]);
    const j = journal(loaded);
    await loadMain({ build: true, cwd: repo.origin, now: () => new Date('2026-11-13T03:00:00Z'), ...j.opts });
    assert.deepEqual(j.seen.urls, ['http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token']);
    assert.deepEqual(j.seen.reads, [{ table: 'main_commits', fields: ['sha', 'path', 'repo'], token: 'metadata-token' }]);
    const [commits, mark] = j.seen.writes;
    assert.deepEqual(own(commits.tables.main_commits).map((r) => r[0]), [d, merge, c], "another repository's d and another install's merge are not this one's");
    assert.deepEqual(mark, { tables: { journal_identity: [{ key: CHECKPOINT, value: d, recorded_at: '2026-11-13T03:00:00.000Z' }] }, token: 'metadata-token' });

    const again = journal([a, b, c, d, merge].map((sha) => ({ sha, path: null, repo: REPO })));
    await loadMain({ build: true, cwd: repo.origin, ...again.opts });
    assert.deepEqual(again.seen.writes.map((w) => Object.keys(w.tables)), [['journal_identity']], 'nothing new: the checkpoint alone');

    const failed = journal([], { failMain: true });
    await assert.rejects(loadMain({ build: true, cwd: repo.origin, ...failed.opts }), /main_commits not written: refused/);
    assert.deepEqual(failed.seen.writes.map((w) => Object.keys(w.tables)), [['main_commits']], 'no checkpoint after a failed write');

    const dry = journal();
    await loadMain({ build: true, dryRun: true, cwd: repo.origin, ...dry.opts });
    assert.deepEqual(dry.seen.writes, []);
  } finally {
    repo.done();
  }
});

// protects: ci-tester's read needing a query job it has no role for, or a page or a column order misread (#1071)
test("#1071 the collector's read is tabledata.list: every page, in the live table's column order, a column it lacks null", async () => {
  const { tableRows } = await import('../../quality/journal.mjs');
  const urls = [];
  const pages = [{ rows: [{ f: [{ v: 's1' }, { v: null }] }], pageToken: 'p 2' }, { rows: [{ f: [{ v: 's2' }, { v: 'a.txt' }] }] }];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const body = /\/data\?/.test(String(url)) ? pages.shift() : { schema: { fields: [{ name: 'sha' }, { name: 'committed_at' }, { name: 'path' }] } };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const rows = await tableRows('main_commits', ['repo', 'path', 'sha'], { token: 't', fetchImpl, project: 'example-project', dataset: 'example_dataset' });
  assert.deepEqual(rows, [{ repo: null, path: null, sha: 's1' }, { repo: null, path: 'a.txt', sha: 's2' }]);
  assert.equal(urls.length, 3);
  assert.match(urls[1], /\/tables\/main_commits\/data\?selectedFields=sha,path&maxResults=10000$/);
  assert.match(urls[2], /&pageToken=p%202$/);
  assert.ok(!urls.some((u) => /\/queries/.test(u)), 'no query job');
});

/** The rendered build's journal and verdict steps, run as Cloud Build would ($$ to $), in a workspace whose src is `src`. */
const journalSteps = (src, env = {}) => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1071-ws-'));
  fs.symlinkSync(src, path.join(ws, 'src'));
  const build = JSON.parse(renderTemplate(fs.readFileSync(path.join(path.dirname(script), 'coverage-daily-build.json'), 'utf8'), loadConfig({ root: null, env: NAMES_ENV })));
  const run = (id) => {
    const step = build.steps.find((s) => s.id === id);
    const stepEnv = Object.fromEntries((step.env ?? []).map((e) => e.split(/=(.*)/s).slice(0, 2)));
    const r = spawnSync('bash', ['-c', step.args[1].replaceAll('$$', '$').replaceAll('/workspace', ws)], { cwd: path.join(ws, 'src'), env: { ...process.env, HOME: ws, ...stepEnv, ...env }, encoding: 'utf8' });
    return { step, status: r.status, log: r.stdout + r.stderr };
  };
  const journalStep = run('journal');
  const verdict = run('journal-verdict');
  fs.rmSync(ws, { recursive: true, force: true });
  return { build, journal: journalStep, verdict };
};

// protects: a nightly whose collection failed reading green, or a collector that needs a secret or a fetch the clone already did (#1071)
test('#1071 the rendered build collects from the full clone with no credential, before the tests, and a failed collection turns the build red', () => {
  const repo = mainRepo();
  fs.symlinkSync(path.resolve(path.dirname(script), '..'), path.join(repo.shallow, 'rational-trains'));
  try {
    const { build, journal: step, verdict } = journalSteps(repo.shallow);
    assert.deepEqual(build.steps.map((s) => s.id), ['clone', 'lay', 'journal', 'runner', 'tests', 'journal-verdict']);
    assert.doesNotMatch(build.steps[0].args[1], /--depth/, 'the clone holds the whole history');
    assert.equal(step.step.secretEnv, undefined, 'no secret: the metadata server is its credential');
    assert.match(step.step.args[1], /^node rational-trains\/quality\/backfill-railgun\.mjs --main --build \|\|/);
    assert.deepEqual(step.step.env.map((e) => e.split('=')[0]), ['RT_GCP_PROJECT', 'RT_GCP_REGION', 'RT_DATASET', 'RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_DEPLOYMENT', 'RT_INSTALL_ID']);
    assert.equal(step.status, 0, 'the tests still run');
    assert.match(step.log, /backfill failed: the clone is shallow/);
    assert.match(step.log, /== main_commits not collected \(exit 1\): the build goes red after the tests/);
    assert.equal(verdict.status, 1);
    assert.match(verdict.log, /the journal step did not collect main_commits/);
  } finally {
    repo.done();
  }
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1071-bin-'));
  fs.writeFileSync(path.join(bin, 'node'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  try {
    const green = journalSteps(bin, { PATH: `${bin}:${process.env.PATH}` });
    assert.equal(green.journal.status, 0);
    assert.equal(green.verdict.status, 0, green.verdict.log);
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
});
