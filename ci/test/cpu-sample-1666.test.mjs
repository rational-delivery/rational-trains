import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { busyCores, cpuSummary, cpuText, readStat, testsSpan } from '../cpu-sample.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { CPU_COLUMNS, runRow, wrapperRow } from '../../quality/testRuns.mjs';
import { LATE_COLUMNS } from '../../quality/write-test-run.mjs';
import { missingOf, PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';
import { options, summaryEnv, tmp } from './run-side.mjs';

const ROOT = systemRoot();
const SAMPLER = path.join(ROOT, 'ci/cpu-sample.mjs');
const RUN = '2026-11-25T10-00-00Z_feat-1666-cpu-sampler_abc1234_1a2b3c';
const stat = (busy, idle, cores = 4) => `cpu  ${busy} 0 0 ${idle} 0 0 0 0 0 0\n${Array.from({ length: cores }, (_, i) => `cpu${i} 1 0 0 1 0 0 0 0 0 0`).join('\n')}\nintr 1\n`;
const TSV = 'time\tseconds\tbusy\tcores\tload1\n1764064800\t2\t8\t32\t7.5\n1764064802\t2\t4\t32\t6.1\n1764064804\t4\t10\t32\t8.2\n1764064806\t2.0';
const NO_STAT = fs.existsSync('/proc/stat') ? false : 'no /proc/stat here: nothing is sampled';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {() => boolean} done @param {number} [ms] the failure bound, never the proof */
async function until(done, ms = 30_000) {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(20);
  return done();
}

const textOf = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('the busy cores from /proc/stat, and the summary of cpu.tsv', () => {
  // protects: busyAvg weighted by each interval's length, iowait counted idle, and a half-written last line read as no sample
  assert.deepEqual(readStat(stat(300, 100)), { cores: 4, busy: 300, all: 400 });
  assert.equal(readStat('intr 1\n'), null);
  assert.equal(busyCores(/** @type {any} */ (readStat(stat(300, 100))), /** @type {any} */ (readStat(stat(600, 200)))), 3);
  assert.equal(readStat('cpu  100 0 0 50 50 0 0 0\ncpu0 1\n')?.busy, 100);
  const cpu = cpuSummary(TSV);
  assert.deepEqual(cpu, { cores: 32, busyAvg: 8, busyP50: 8, busyP90: 10, idleShare: 0.75, seconds: 8 });
  assert.equal(cpuText(/** @type {any} */ (cpu)), '8.0 of 32 cores busy on average, 75% idle');
  assert.deepEqual([cpuSummary('time\tseconds\tbusy\tcores\tload1\n'), cpuSummary(null)], [null, null]);
  assert.equal(cpuSummary('1\t2\t8\t32\t7\n3\t2\t8\t3')?.cores, 32, 'a line cut inside its cores is no row');
});

test('the summary covers the tests alone, from their start to the report', () => {
  // protects: the copy before the tests and the report after them diluting the busy cores the right-sizing reads
  const span = testsSpan('1764064790\tci\tend\n1764064802\ttests\tstart\n1764064803\treport\tstart\n');
  assert.deepEqual(span, { from: 1764064802, to: 1764064803 });
  assert.deepEqual(cpuSummary(TSV, span), { cores: 32, busyAvg: 10, busyP50: 10, busyP90: 10, idleShare: 0.688, seconds: 4 });
  assert.deepEqual(testsSpan(null), { from: -Infinity, to: Infinity });
});

test('the sampler writes cpu.tsv every interval, and marks a lane as its .status appears', async () => {
  // protects: the samples and the lanes' ends the right-sizing reads, and a status already there before the run never marked
  const dir = tmp('rt-1666-sample-');
  const file = path.join(dir, 'stat');
  const [cpu, marks] = [path.join(dir, 'cpu.tsv'), path.join(dir, 'cpu-marks.tsv')];
  fs.writeFileSync(file, stat(300, 100));
  fs.writeFileSync(path.join(dir, 'lint.status'), '0\n');
  const child = spawn(process.execPath, [SAMPLER, '--report', dir, '--stat', file, '--loadavg', path.join(dir, 'none'), '--every', '0.2'], { stdio: 'ignore' });
  const rows = () => textOf(cpu).split('\n').slice(1, -1).map((l) => l.split('\t'));
  const busier = () => rows().find((r) => r[2] !== '0');
  try {
    assert.ok(await until(() => rows().length > 0), 'the sampler took its first reading and wrote a sample');
    fs.writeFileSync(file, stat(600, 200));
    fs.writeFileSync(path.join(dir, 'ci.status'), '0\n');
    assert.ok(await until(() => Boolean(busier())), 'a sample over the busier reading');
    assert.equal(textOf(cpu).split('\n')[0], 'time\tseconds\tbusy\tcores\tload1');
    assert.deepEqual(busier()?.slice(2), ['3', '4', '']);
    assert.ok(await until(() => textOf(marks) !== ''), 'the lane mark is written');
    assert.match(textOf(marks), /^\d+\tci\tend\n$/);
  } finally {
    child.kill();
  }
});

test('with no /proc/stat the sampler says so once and writes nothing', () => {
  // protects: a Mac's local run, which has no /proc/stat, left with a sampler or an empty cpu.tsv
  const dir = tmp('rt-1666-none-');
  const r = spawnSync(process.execPath, [SAMPLER, '--report', dir, '--stat', path.join(dir, 'no-stat')], { encoding: 'utf8', timeout: 10_000 });
  assert.deepEqual([r.status, r.stdout], [0, `== cpu: not sampled, no ${path.join(dir, 'no-stat')} on this system\n`]);
  assert.deepEqual(fs.readdirSync(dir), []);
});

/** run-tests.sh's own lines that start the sampler, then `tail`, in bash. */
function runTestsHead(/** @type {string} */ tail) {
  const lines = fs.readFileSync(path.join(ROOT, 'ci/run-tests.sh'), 'utf8').split('\n');
  const from = lines.findIndex((l) => l.startsWith('node $rt/ci/cpu-sample.mjs '));
  const to = lines.findIndex((l) => l.startsWith('cpu_mark() {'));
  assert.ok(from > 0 && to > from, 'run-tests.sh starts the sampler, then defines cpu_mark');
  const src = tmp('rt-1666-run-');
  fs.mkdirSync(path.join(src, 'report'));
  return { src, code: `set -uo pipefail\nsrc=${JSON.stringify(src)}\nrt=.\n${lines.slice(from, to + 1).join('\n')}\necho "$cpu_sampler" > "$src/pid"\n${tail}\n` };
}

test("run-tests.sh's sampler is stopped on its exit, the exit status kept, and on a TERM too", { skip: NO_STAT }, async () => {
  // protects: a run or a fixture left with a stray sampler, or its exit status changed by the trap
  const done = runTestsHead('cpu_mark tests start\nsleep 1\nexit 3');
  const r = spawnSync('bash', ['-c', done.code], { cwd: ROOT, encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 3, r.stderr);
  assert.ok(await until(() => !alive(Number(fs.readFileSync(path.join(done.src, 'pid'), 'utf8')))), 'the sampler outlived its run');
  assert.match(fs.readFileSync(path.join(done.src, 'report/cpu-marks.tsv'), 'utf8'), /^\d+\ttests\tstart\n$/);
  assert.match(fs.readFileSync(path.join(done.src, 'report/cpu.tsv'), 'utf8'), /^time\tseconds\tbusy\tcores\tload1\n/);

  const term = runTestsHead('sleep 20 & echo $! > "$src/sleep"; wait $!');
  const shell = spawn('bash', ['-c', term.code], { cwd: ROOT, stdio: 'ignore' });
  const sleeper = path.join(term.src, 'sleep');
  assert.ok(await until(() => fs.existsSync(sleeper) && fs.readFileSync(sleeper, 'utf8').trim() !== ''));
  const exited = new Promise((resolve) => shell.on('exit', (code, signal) => resolve(signal ?? code)));
  shell.kill('SIGTERM');
  await exited;
  assert.ok(await until(() => !alive(Number(fs.readFileSync(path.join(term.src, 'pid'), 'utf8')))), 'the sampler outlived a stopped run');
  process.kill(Number(fs.readFileSync(sleeper, 'utf8')), 'SIGKILL');
});

test('a sampler whose run was killed outright stops at its next interval', { skip: NO_STAT }, async () => {
  // protects: a SIGKILLed run, whose trap never ran, leaving its sampler for good
  const parent = spawn('sleep', ['30'], { stdio: 'ignore' });
  const child = spawn(process.execPath, [SAMPLER, '--report', tmp('rt-1666-orphan-'), '--parent', String(parent.pid), '--every', '0.1'], { stdio: 'ignore' });
  const stopped = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  await sleep(300);
  parent.kill('SIGKILL');
  assert.equal(await Promise.race([stopped, sleep(5000).then(() => 'still running')]), 0);
});

test("the report's head and summary.json carry the CPU figures; a run with no cpu.tsv carries none", () => {
  // protects: the busy cores missing from the report or the summary the journal reads, or a 0 made up where nothing was sampled
  const statuses = { reviewer: 'absent', ci: 'absent', services: 'absent' };
  const dir = tmp('rt-1666-report-');
  fs.writeFileSync(path.join(dir, 'cpu.tsv'), TSV);
  const s = summarise(dir, summaryEnv(statuses), options());
  assert.deepEqual(s.cpu, { cores: 32, busyAvg: 8, busyP50: 8, busyP90: 10, idleShare: 0.75, seconds: 8 });
  assert.ok(summaryLines(s).includes('   CPU 8.0 of 32 cores busy on average, 75% idle'));
  assert.match(renderReport(s), /<p>CPU: 8\.0 of 32 cores busy on average, 75% idle<\/p>/);
  fs.writeFileSync(path.join(dir, 'cpu-marks.tsv'), '1764064802\ttests\tstart\n1764064803\treport\tstart\n');
  assert.equal(summarise(dir, summaryEnv(statuses), options()).cpu?.busyAvg, 10, "the marks' span read");
  const none = summarise(tmp('rt-1666-report-'), summaryEnv(statuses), options());
  assert.ok(!('cpu' in none));
  assert.doesNotMatch(renderReport(none), /CPU:/);
  assert.ok(!summaryLines(none).some((l) => l.includes('CPU')));
});

test('test_runs carries cpu_cores and cpu_busy_avg from the report and the wrapper, late and pending until the table has them', () => {
  // protects: a fractional busy figure rounded away, a 0 for an unsampled run, and a table behind refusing the whole row
  const summary = { verdict: 'PASSED', run: RUN, cpu: { cores: 32, busyAvg: 7.93 } };
  const pick = (/** @type {Record<string, unknown>} */ row) => CPU_COLUMNS.map((c) => row[c]);
  assert.deepEqual(pick(runRow(summary)), [32, 7.93]);
  assert.deepEqual(pick(runRow({ ...summary, cpu: { cores: 8, busyAvg: 0 } })), [8, 0]);
  assert.deepEqual(pick(runRow({ verdict: 'PASSED', run: RUN })), [null, null]);
  assert.deepEqual(pick(runRow({ ...summary, cpu: { cores: 'x', busyAvg: -1 } })), [null, null]);
  assert.deepEqual(pick(wrapperRow({ ...summary, exit: 0 })), [32, 7.93]);
  assert.deepEqual(pick(wrapperRow({ run: RUN, exit: 1 })), [null, null]);

  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'quality/schema/test_runs.json'), 'utf8'));
  const names = schema.map((/** @type {{ name: string }} */ f) => f.name);
  const at = names.indexOf('files_selected');
  assert.deepEqual(schema.slice(at + 1, at + 3).map((/** @type {any} */ f) => [f.name, f.type, f.mode]), [['cpu_cores', 'INT64', 'NULLABLE'], ['cpu_busy_avg', 'FLOAT64', 'NULLABLE']]);
  assert.ok(CPU_COLUMNS.every((c) => LATE_COLUMNS.includes(c)));
  assert.deepEqual(PENDING_COLUMNS.find((e) => e.by === '#1666')?.tables, ['test_runs']);
  assert.deepEqual(missingOf('test_runs', new Map()).filter(([c]) => CPU_COLUMNS.includes(c)), [['cpu_cores', 'INT64'], ['cpu_busy_avg', 'FLOAT64']]);
});
