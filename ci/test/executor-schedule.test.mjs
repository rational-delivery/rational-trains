import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../../lib/config.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { coverageOf, migrate, runNight, TAG, whereOf } from '../../lib/test-executor/schedule.mjs';
import { runner } from '../../train/command-result.mjs';
import { copySystem } from './fixtures/product.mjs';

const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
const SCRIPT = path.join(systemRoot(), 'ci', 'coverage-daily.sh');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).trim();
const BIGQUERY = { RT_GCP_PROJECT: 'example-project', RT_TEST_EXECUTOR: 'kubernetes' };
const SQLITE = { RT_GCP_PROJECT: 'none' };

/** A repository whose origin holds main, a train ahead of it and a train already released. */
function repository(d) {
  const work = path.join(d, 'work');
  git(d, 'init', '-q', '-b', 'main', work);
  git(work, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(work, 'branch', 'train/0.5.9');
  git(work, 'switch', '-qc', 'train/0.5.10');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'a car');
  git(work, 'switch', '-q', 'main');
  git(d, 'clone', '-q', '--bare', work, path.join(d, 'origin.git'));
  git(d, 'clone', '-q', path.join(d, 'origin.git'), path.join(d, 'root'));
  git(path.join(d, 'root'), 'update-ref', 'refs/remotes/origin/train/0.5.11', git(work, 'rev-parse', 'train/0.5.10'));
  return { root: path.join(d, 'root'), main: git(work, 'rev-parse', 'main') };
}

/** A coverage build's report folder, as cloud-test.sh leaves one through a folder executor. */
function report(reports, run, summary, lcov = 'SF:a.mjs\nend_of_record\n') {
  fs.mkdirSync(path.join(reports, run, 'coverage'), { recursive: true });
  fs.writeFileSync(path.join(reports, run, 'summary.json'), JSON.stringify({ coverageBuild: true, ...summary }));
  if (lcov) fs.writeFileSync(path.join(reports, run, 'coverage', 'lcov.info'), lcov);
}

/**
 * The night against a fake of every command but git: cloud-test.sh leaves the report `leave` gives it (its call's index and
 * the commit), the rest exit 0. @param {Record<string, string>} names @param {(n: number, commit: string) => object | null} leave
 */
function night(kind, names, leave = (_, commit) => ({ commit: commit.slice(0, 9) }), statusOf = () => 0) {
  const d = tmp('night-2237-');
  const { root, main } = repository(d);
  const env = { ...process.env, ...GIT_ENV, ...names, HOME: d };
  const settings = loadSettings({ env });
  const reports = loadConfig({ env, settings }).reportsDir;
  const calls = [];
  const said = [];
  const exec = (cmd, args, o = {}) => {
    if (cmd === 'git') {
      const r = spawnSync(cmd, args, { encoding: 'utf8', env });
      return { status: r.status ?? 1, stdout: r.stdout ?? '' };
    }
    const [file, ...rest] = args;
    const call = { what: path.basename(file ?? cmd), args: rest, cwd: o.cwd, env: o.env };
    calls.push(call);
    if (call.what === 'product.mjs') return { status: 0, stdout: 'none\n' };
    if (call.what === 'cloud-test.sh' && rest[0] === '--coverage') {
      const n = calls.filter((c) => c.what === 'cloud-test.sh').length;
      const at = git(o.cwd, 'rev-parse', 'HEAD');
      const summary = leave(n, at);
      if (summary) report(reports, `2026-12-15T03-00-0${n}Z_main_${at.slice(0, 9)}_daily`, summary);
      return { status: statusOf(n), stdout: '' };
    }
    return { status: 0, stdout: '' };
  };
  try {
    const status = runNight(kind, { settings, env, root, exec, say: (l) => said.push(l) });
    const worktrees = git(root, 'worktree', 'list').split('\n').length;
    return { status, calls, said: said.join('\n'), main, reports, worktrees, where: whereOf(settings) };
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

const named = (calls, what) => calls.filter((c) => c.what === what);

for (const [backend, names] of [['BigQuery', BIGQUERY], ['SQLite', SQLITE]]) {
  // protects: the nightly coverage build and its mutation run, scheduled off Cloud Build, go through cloud-test.sh's executor
  test(`[2237-0e6419] a scheduled coverage build and mutation run go through the executor on the ${backend} journal`, () => {
    const r = night('night', names);
    assert.equal(r.status, 0, r.said);
    assert.equal(r.where, 'machine');
    const [train, coverage] = named(r.calls, 'cloud-test.sh');
    assert.deepEqual(coverage.args, ['--coverage', 'coverage-daily']);
    assert.equal(coverage.env.RT_RUN_BRANCH, 'main');
    assert.equal(coverage.env.RT_GCP_PROJECT, names.RT_GCP_PROJECT, "the launcher's journal, never one of its own");
    assert.equal(coverage.env.RT_TEST_EXECUTOR, names.RT_TEST_EXECUTOR);
    assert.deepEqual(train.args, ['--full', 'nightly-train']);
    assert.equal(train.env.RT_RUN_BRANCH, 'train/0.5.10', 'the newest train branch origin still has ahead of main, never a pruned one');
    const [mutation] = named(r.calls, 'mutation-nightly.mjs');
    assert.equal(mutation.cwd, coverage.cwd, "the mutation run in the coverage build's own worktree");
    assert.equal(mutation.args[mutation.args.indexOf('--out') + 1], path.join(r.reports, `2026-12-15T03-00-02Z_main_${r.main.slice(0, 9)}_daily`, 'mutation.json'), 'its ledgered job, #2233');
    assert.equal(mutation.args[mutation.args.indexOf('--report') + 1], path.join(r.reports, `2026-12-15T03-00-02Z_main_${r.main.slice(0, 9)}_daily`));
    assert.equal(named(r.calls, 'backfill-railgun.mjs').length, backend === 'BigQuery' ? 1 : 0);
    if (backend === 'SQLite') assert.match(r.said, /main_commits: the journal is this machine's \(RT_GCP_PROJECT=none\)/);
    assert.equal(r.worktrees, 1, 'each run removes its worktree');
  });
}

test('[2237-0e6419] a product with no tests collects the journal alone, and Cloud Build keeps its own schedule', () => {
  const r = night('night', { ...BIGQUERY, RT_TEST_COMMAND: 'none', RT_SYSTEM_LANES: 'skip' });
  assert.deepEqual(r.calls.map((c) => c.what), ['backfill-railgun.mjs']);
  assert.match(r.said, /no tests: no nightly builds .*: the night collects the journal alone/);
  assert.equal(whereOf(loadSettings({ env: { ...process.env, RT_GCP_PROJECT: 'example-project', RT_TEST_EXECUTOR: '' } })), 'cloud');
});

// protects: the mutation run reads the LCOV of its own commit's whole coverage build, never another's
test('[2237-7f8402] the mutation run refuses an LCOV of another commit, and reruns coverage for its own', () => {
  const reports = tmp('lcov-2237-');
  try {
    const commit = 'abcdef1234567890';
    assert.match(coverageOf({ reports, commit }).why, /^no coverage build of abcdef12 is in /);
    report(reports, '2026-12-15T03-00-00Z_main_abcdef1_daily', { commit: 'abcdef1' });
    report(reports, '2026-12-15T04-00-00Z_main_9999999_daily', { commit: '9999999' });
    assert.deepEqual(coverageOf({ reports, commit }), { dir: path.join(reports, '2026-12-15T03-00-00Z_main_abcdef1_daily') }, 'its own commit, though not the newest');
    assert.match(coverageOf({ reports, commit: '1234567' }).why, /the newest coverage build \(2026-12-15T04-00-00Z_main_9999999_daily\) is of 9999999, not 1234567/);
    report(reports, '2026-12-15T05-00-00Z_main_1234567-dirty_daily', { commit: '1234567-dirty' });
    assert.match(coverageOf({ reports, commit: '1234567' }).why, /is of 1234567-dirty, not 1234567/, 'a dirty tree is another commit');
    report(reports, '2026-12-15T06-00-00Z_main_7777777_daily', { commit: '7777777', parts: { count: 3, problems: ['part 2/3 failed, exit 1'], expired: [3] } });
    assert.match(coverageOf({ reports, commit: '7777777' }).why, /is not whole: part 2\/3 failed, exit 1; part 3 never ran/);
    report(reports, '2026-12-15T07-00-00Z_main_8888888_daily', { commit: '8888888' }, '');
    assert.match(coverageOf({ reports, commit: '8888888' }).why, /left no LCOV/);
  } finally {
    fs.rmSync(reports, { recursive: true, force: true });
  }

  const again = night('coverage', SQLITE, (n, commit) => ({ commit: n === 1 ? '0123456' : commit.slice(0, 9) }));
  assert.equal(again.status, 0, again.said);
  assert.match(again.said, /the mutation run: the newest coverage build .* is of 0123456, not [0-9a-f]{8}: the coverage build runs again/);
  assert.equal(named(again.calls, 'cloud-test.sh').length, 2);
  const [mutation] = named(again.calls, 'mutation-nightly.mjs');
  assert.match(mutation.args[mutation.args.indexOf('--report') + 1], /03-00-02Z_main_/, "the rerun's LCOV");

  const redAgain = night('coverage', SQLITE, (n, commit) => ({ commit: n === 1 ? '0123456' : commit.slice(0, 9) }), (n) => (n === 1 ? 75 : 1));
  assert.equal(redAgain.status, 1, "a not-run build whose rerun is red is a red night: the rerun's status counts");

  const never = night('coverage', SQLITE, () => ({ commit: '0123456' }));
  assert.equal(never.status, 75, 'not run, never a pass');
  assert.deepEqual(named(never.calls, 'mutation-nightly.mjs').map((c) => c.args.slice(0, 1)), [['--no-coverage']], 'its ledger says why the share waits (#2233)');
  assert.match(never.said, /!! the mutation run: not run \(waited too long\), the newest coverage build .* is of 0123456/);
});

/** A fake gcloud and crontab, each call a line of `log`; the jobs `job.held` names (both by default) described as `job` says, its saved body in `saved`. */
function machine(d, job) {
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  const [log, cron, saved] = ['calls', 'crontab.txt', 'saved.json'].map((f) => path.join(d, f));
  const held = (job.held ?? ['rt-coverage-daily', 'rt-nightly-train']).join('|');
  if (job.body) fs.writeFileSync(`${saved}.rt-coverage-daily`, JSON.stringify(job.body));
  fs.writeFileSync(path.join(bin, 'gcloud'), `#!/usr/bin/env bash
printf 'gcloud %s\\n' "$*" >> '${log}'
case "$*" in
  'scheduler jobs describe '*'json(description,state)'*) case "$4" in ${held}) ;; *) false ;; esac && [ -n '${job.state ?? ''}' ] && [ ! -f '${d}/deleted.'"$4" ] || { echo 'NOT_FOUND: no job' >&2; exit 1; }; printf '{"description":"Daily coverage build of main [rt-deployment: first]","state":"%s"}\\n' '${job.state}' ;;
  'scheduler jobs describe '*'value(description)'*) case "$4" in ${held}) ;; *) exit 1 ;; esac; [ -n '${job.state ?? ''}' ] && [ ! -f '${d}/deleted.'"$4" ] || exit 1; echo 'Daily coverage build of main [rt-deployment: first]' ;;
  'scheduler jobs delete '*) touch '${d}/deleted.'"$4" ;;
  'scheduler jobs describe '*'value(httpTarget.body)'*) base64 < '${saved}'."$4" | tr -d '\\n' ;;
  'scheduler jobs '*' http '*) prev=; for a in "$@"; do [ "$prev" = --message-body-from-file ] && cp "$a" '${saved}'."$5"; prev=$a; done ;;
  'secrets describe '*) exit 1 ;;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'crontab'), `#!/usr/bin/env bash
printf 'crontab %s\\n' "$*" >> '${log}'
if [ "$1" = -l ]; then [ -f '${cron}' ] && exec cat '${cron}'; echo 'no crontab for t' >&2; exit 1; fi
cat > '${cron}'
`, { mode: 0o755 });
  const env = { ...process.env, HOME: d, PATH: `${bin}:${process.env.PATH}`, DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_GCP_PROJECT: 'example-project', RT_TEST_EXECUTOR: '', RT_RUNNER_REGISTRY: 'registry.example/rt/runner' };
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  return { env, crontab: path.join(bin, 'crontab'), calls: () => read(log).trim().split('\n').filter(Boolean), lines: () => read(cron).split('\n').filter(Boolean), saved: (name = 'rt-coverage-daily') => JSON.parse(read(`${saved}.${name}`) || 'null') };
}

const step = (m, extra = {}) => {
  const env = { ...m.env, ...extra };
  return migrate({ settings: loadSettings({ env }), env, run: runner, crontab: m.crontab });
};

test("[2237-0e6419] the update's step: a saved pre-train body is written again, and a second run changes nothing more", () => {
  const d = tmp('migrate-2237-');
  try {
    const before = { steps: [{ id: 'clone' }, { id: 'tests', args: ['-c', 'docker build --platform linux/amd64 -t app-test-runner .'] }] };
    const m = machine(d, { state: 'ENABLED', body: before });
    assert.match(step(m), /^the nightly schedule on Cloud Scheduler's builds: .*== rt-coverage-daily: updated/);
    const body = JSON.stringify(m.saved());
    assert.doesNotMatch(body, /--platform linux\/amd64/, "the train's template, not the saved one");
    assert.match(body, /img=registry\.example\/rt\/runner:\$\$\(cat \/workspace\/tag\)/, 'SK1: the runner looked for where RT_RUNNER_REGISTRY publishes it');
    assert.ok(m.saved().steps.some((s) => s.id === 'journal'));
    const first = m.calls().filter((c) => / (update|create) http /.test(c));
    step(m);
    assert.deepEqual(m.calls().filter((c) => / (update|create) http /.test(c)).slice(first.length).map((c) => c.split(' ')[5]), first.map((c) => c.split(' ')[5]), 'the same jobs updated again, none created');
    assert.equal(JSON.stringify(m.saved()), body);
    assert.deepEqual(m.lines(), [], 'no crontab line beside the jobs');
    assert.match(step(m, { DISPATCH_CRONTAB: path.join(d, 'no-crontab-here') }), /rt-coverage-daily: updated/, 'a machine with no crontab program still writes the jobs');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: a schedule moved off Cloud Scheduler runs each night once, and stays off where it was paused
test('[2237-5d3cf2] schedule by hand replaces a paused Cloud Scheduler job with a crontab line, off, and deletes the job', () => {
  const d = tmp('migrate-2237-');
  try {
    const m = machine(d, { state: 'PAUSED' });
    const r = spawnSync('bash', [SCRIPT, 'schedule'], { env: { ...m.env, RT_TEST_EXECUTOR: 'kubernetes' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^the nightly runs: added in the crontab at 0 3 \* \* \*, this machine's time, off as the schedule it replaces was\nrt-coverage-daily: deleted from Cloud Scheduler/);
    const [line] = m.lines();
    assert.equal(m.lines().length, 1);
    assert.ok(line.startsWith('# 0 3 * * * PATH=') && line.endsWith(TAG) && line.includes(' --run night >> '), line);
    assert.ok(m.calls().some((c) => c.startsWith('gcloud scheduler jobs delete rt-coverage-daily ')));
    assert.ok(!m.calls().some((c) => / (update|create) http /.test(c)), 'no Cloud Build body is written');
    const again = step(m, { RT_TEST_EXECUTOR: 'kubernetes' });
    assert.match(again, /the crontab line is already there/);
    assert.deepEqual(m.lines(), [line]);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: one machine's RT_TEST_EXECUTOR deleting the deployment's shared Cloud Scheduler jobs on its update (#2473 L17)
test('[2473-ffdb17] an update on a machine whose executor is not cloud leaves the held jobs and prints the hand command', () => {
  const d = tmp('migrate-2473-');
  try {
    const m = machine(d, { state: 'ENABLED' });
    const hand = /^the nightly schedule stays on Cloud Scheduler \(rt-coverage-daily, rt-nightly-train\): .*run bash (rational-trains\/)?ci\/coverage-daily\.sh schedule by hand$/;
    assert.match(step(m, { RT_TEST_EXECUTOR: 'kubernetes' }), hand);
    const env = { ...m.env, RT_TEST_EXECUTOR: 'kubernetes' };
    assert.match(migrate({ settings: loadSettings({ env }), env, run: runner, crontab: m.crontab, dry: true }), hand, 'the dry run says the same');
    assert.ok(!m.calls().some((c) => / jobs (delete|pause|update|create) /.test(c)), 'no job is deleted or written');
    assert.deepEqual(m.lines(), [], 'no crontab line beside the jobs');
    const off = `# 0 3 * * * PATH=/usr/bin node /x/lib/test-executor/schedule.mjs --run night >> /x.log 2>&1  ${TAG}`;
    fs.writeFileSync(path.join(d, 'crontab.txt'), `${off}\n`);
    assert.match(step(m, { RT_TEST_EXECUTOR: 'kubernetes' }), hand, "this machine's own line is no reason to delete the shared jobs");
    assert.ok(!m.calls().some((c) => / jobs (delete|pause|update|create) /.test(c)));
    assert.deepEqual(m.lines(), [off]);
    fs.mkdirSync(path.join(d, 'only'));
    const only = machine(path.join(d, 'only'), { state: 'ENABLED', held: ['rt-coverage-daily'] });
    assert.match(step(only, { RT_TEST_EXECUTOR: 'kubernetes' }), /\(rt-coverage-daily\): .*coverage-daily\.sh schedule-coverage by hand$/);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: an update giving a coverage-only deployment a nightly train job it never had (#2473 L18)
test('[2473-9fa4ac] an update whose held jobs are the coverage job alone re-lays the coverage job alone', () => {
  const d = tmp('migrate-2473-');
  try {
    const m = machine(d, { state: 'ENABLED', held: ['rt-coverage-daily'] });
    assert.match(step(m), /^the nightly schedule on Cloud Scheduler's builds: .*== rt-coverage-daily: updated/);
    const writes = () => m.calls().filter((c) => / (update|create) http /.test(c)).map((c) => c.split(' ')[5]);
    assert.deepEqual(writes(), ['rt-coverage-daily'], 'no train job is created');
    fs.writeFileSync(path.join(d, 'crontab.txt'), `0 3 * * * PATH=/usr/bin node /x/lib/test-executor/schedule.mjs --run coverage >> /x.log 2>&1  ${TAG}\n`);
    step(m);
    assert.deepEqual(writes(), ['rt-coverage-daily', 'rt-coverage-daily'], "a crontab line's coverage night moves as one too");
    assert.deepEqual(m.lines(), []);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

// protects: schedule-coverage on a machine laying the train's night too, or running the night as it lays its line (#2473)
test('[2473-9fa4ac] schedule-coverage on a machine lays a --run coverage line and runs nothing now', () => {
  const d = tmp('schedule-2473-');
  try {
    const copy = copySystem(path.join(d, 'system'), { skip: (rel) => rel === 'docs' });
    const m = machine(d, {});
    const r = spawnSync('bash', [path.join(copy, 'ci', 'coverage-daily.sh'), 'schedule-coverage'], { cwd: d, env: { ...m.env, ...SQLITE }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "the nightly runs: added in the crontab at 0 3 * * *, this machine's time", 'no test, mutation run or journal collection ran');
    const [line] = m.lines();
    assert.ok(line.includes('lib/test-executor/schedule.mjs --run coverage >> ') && line.endsWith(TAG), line);
    assert.deepEqual(m.calls().filter((c) => c.startsWith('gcloud')), []);
    fs.mkdirSync(path.join(d, 'held'));
    const both = machine(path.join(d, 'held'), { state: 'ENABLED' });
    const moved = spawnSync('bash', [path.join(copy, 'ci', 'coverage-daily.sh'), 'schedule-coverage'], { cwd: d, env: { ...both.env, RT_TEST_EXECUTOR: 'kubernetes' }, encoding: 'utf8' });
    assert.equal(moved.status, 0, moved.stderr);
    assert.deepEqual(both.calls().filter((c) => / jobs delete /.test(c)).map((c) => c.split(' ')[4]), ['rt-coverage-daily'], "the train's job keeps its night");
    assert.doesNotMatch(moved.stdout, /nightly-train/);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('[2237-5d3cf2] a schedule runs with no Google Cloud configured', () => {
  const d = tmp('schedule-2237-');
  try {
    const m = machine(d, {});
    assert.equal(step(m, SQLITE), 'no nightly schedule is installed here: nothing to reconcile');
    const env = { ...m.env, ...SQLITE };
    const r = spawnSync('bash', [SCRIPT, 'schedule'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /the nightly runs: added in the crontab at 0 3 \* \* \*/);
    const [line] = m.lines();
    assert.ok(line.startsWith('0 3 * * * PATH=') && line.includes('lib/test-executor/schedule.mjs --run night >> ') && line.endsWith(TAG), line);
    assert.equal(spawnSync('bash', [SCRIPT, 'schedule'], { env, encoding: 'utf8' }).stdout.trim(), 'the nightly runs: the crontab line is already there (0 3 * * *)');
    assert.deepEqual(m.calls().filter((c) => c.startsWith('gcloud')), [], 'no Google Cloud is asked anything');
    assert.match(step(m, SQLITE), /^the nightly schedule on this machine's crontab: the nightly runs: the crontab line is already there/);
    const run = night('night', SQLITE);
    assert.equal(run.status, 0, run.said);
    assert.deepEqual(run.calls.map((c) => c.what), ['product.mjs', 'cloud-test.sh', 'product.mjs', 'cloud-test.sh', 'run.mjs', 'mutation-nightly.mjs']);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('[2237-5d3cf2] a crontab line turned off hands Cloud Scheduler its nights paused, and goes', () => {
  const d = tmp('migrate-2237-');
  try {
    const m = machine(d, {});
    fs.writeFileSync(path.join(d, 'crontab.txt'), `MAILTO=""\n# 0 3 * * * PATH=/usr/bin node /x/lib/test-executor/schedule.mjs --run night >> /x.log 2>&1  ${TAG}\n`);
    assert.match(step(m), /rt-coverage-daily: created .*rt-coverage-daily: paused, as the crontab line it replaces was; == rt-nightly-train: paused/);
    assert.deepEqual(m.lines(), ['MAILTO=""'], "another line stays; this deployment's goes");
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});
