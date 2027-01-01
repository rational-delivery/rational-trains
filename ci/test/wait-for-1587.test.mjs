// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkState, checksOf, EXIT, main, parseWait, waitFor } from '../../train/wait-for.mjs';

const WAIT_FOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../train/wait-for.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-1587-'));
const later = (/** @type {number} */ ms, /** @type {() => void} */ fn) => setTimeout(fn, ms);
/** A check run as ci-status's GitHub host gives it: one workflow's run 1, attempt 1, job 1 unless said. */
const job = (/** @type {'passed' | 'failed' | 'pending'} */ state, /** @type {string} */ conclusion, /** @type {Record<string, unknown>} */ o = {}) => ({ name: 'test', sha: 'x', state, conclusion, url: '', workflow: 'workflow:1', run: 1, attempt: 1, job: 1, ...o });
const status = (/** @type {'passed' | 'failed' | 'pending'} */ state, /** @type {string} */ conclusion) => ({ name: 'test', sha: 'x', state, conclusion, url: '', workflow: 'status' });

/** @param {string[]} args @param {() => void} [meanwhile] run every 100 ms until the waiter exits (#1727) @returns {Promise<{ code: number | null, out: string, ms: number }>} */
function waitCli(args, meanwhile) {
  const started = Date.now();
  const child = spawn(process.execPath, [WAIT_FOR, ...args, '--every', '0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const tick = meanwhile && setInterval(meanwhile, 100);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((resolve) => child.on('close', (code) => (clearInterval(tick), resolve({ code, out: out.trim(), ms: Date.now() - started }))));
}

// protects: a wait on a process ends when it ends, at its timeout when it never does, at once when there is none
test('#1587 --pid: its end, its timeout, and a pid that is not running', async () => {
  const short = spawn('sleep', ['1'], { stdio: 'ignore' });
  const ended = await waitFor({ kind: 'pid', pid: Number(short.pid) }, { timeoutMs: 20_000, everyMs: 100 });
  assert.equal(ended.exit, EXIT.event, ended.line);
  assert.match(ended.line, new RegExp(`^wait-for: pid ${short.pid}: ended after \\d+s$`));
  const long = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    const timedOut = await waitCli(['--pid', String(long.pid), '--timeout', '1']);
    assert.equal(timedOut.code, EXIT.timeout, timedOut.out);
    assert.match(timedOut.out, new RegExp(`^wait-for: timed out after \\ds waiting for pid ${long.pid}$`));
  } finally {
    long.kill('SIGKILL');
  }
  await new Promise((resolve) => long.once('close', resolve));
  const none = await waitCli(['--pid', String(long.pid), '--timeout', '20s']);
  assert.deepEqual([none.code, none.out], [EXIT.missing, `wait-for: nothing to wait on: pid ${long.pid} is not running`]);
});

// protects: a file absent at the start grows only once it holds a byte: an empty file created later is no growth
test('[1823-7dc668] --file --grows on a file absent at the start: an empty file is no growth, a byte is', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'later.log');
    const empty = waitFor({ kind: 'file', file, grows: true }, { timeoutMs: 600, everyMs: 20 });
    later(100, () => fs.writeFileSync(file, ''));
    assert.equal((await empty).exit, EXIT.timeout);
    fs.rmSync(file);
    const grew = waitFor({ kind: 'file', file, grows: true }, { timeoutMs: 20_000, everyMs: 20 });
    later(100, () => fs.writeFileSync(file, ''));
    later(300, () => fs.writeFileSync(file, 'x'));
    const r = await grew;
    assert.equal(r.exit, EXIT.event, r.line);
    assert.match(r.line, /to grow: grew after \d+s$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a wait on a file ends when it appears or grows past its size at the start, and at its timeout when it never does
test('#1587 --file: appears, grows, never comes', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'report.json');
    later(300, () => fs.writeFileSync(file, '{}'));
    const appeared = await waitCli(['--file', file, '--timeout', '20s']);
    assert.equal(appeared.code, EXIT.event, appeared.out);
    assert.match(appeared.out, /: exists after \d+s$/);
    const still = await waitCli(['--file', file, '--grows', '--timeout', '0.5']);
    assert.equal(still.code, EXIT.timeout, still.out);
    const grew = await waitCli(['--file', file, '--grows', '--timeout', '20s'], () => fs.appendFileSync(file, '\n'));
    assert.equal(grew.code, EXIT.event, grew.out);
    assert.match(grew.out, /to grow: grew after \d+s$/);
    const never = await waitCli(['--file', path.join(dir, 'never'), '--timeout', '0.5']);
    assert.equal(never.code, EXIT.timeout, never.out);
    assert.match(never.out, /^wait-for: timed out after \d+s waiting for file /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a wait on the line a script prints ends when it is printed, across reads, and never on a missing log
test('#1587 --line --in: printed later, already printed, and a log that never comes', async () => {
  const dir = tmp();
  try {
    const log = path.join(dir, 'run.log');
    fs.writeFileSync(log, 'starting\nGATE: ');
    later(300, () => fs.appendFileSync(log, 'GO\n'));
    const printed = await waitCli(['--line', 'GATE: GO', '--in', log, '--timeout', '20s']);
    assert.equal(printed.code, EXIT.event, printed.out);
    assert.match(printed.out, /^wait-for: the line "GATE: GO" in .*run\.log: printed after \d+s$/);
    const again = await waitCli(['--line', 'starting', '--in', log, '--timeout', '20s']);
    assert.equal(again.code, EXIT.event, again.out);
    const missing = await waitCli(['--line', 'PASS', '--in', path.join(dir, 'no.log'), '--timeout', '0.5']);
    assert.equal(missing.code, EXIT.timeout, missing.out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a wait on a PR's check ends with the check's end, waits while it has not reported, and stops on a PR it cannot read
test('#1587 --pr --check: passed, failed, never reported, unreadable', async () => {
  const states = (/** @type {object[][]} */ ...answers) => {
    let i = 0;
    return () => answers[Math.min(i++, answers.length - 1)];
  };
  const target = /** @type {const} */ ({ kind: 'pr', pr: 7, check: 'test' });
  const o = { timeoutMs: 20_000, everyMs: 10 };
  const passed = await waitFor(target, { ...o, checks: states([], [], [job('pending', 'in_progress')], [job('passed', 'success')]) });
  assert.equal(passed.exit, EXIT.event);
  assert.match(passed.line, /^wait-for: check "test" on PR #7: passed after \d+s$/);
  assert.equal((await waitFor(target, { ...o, checks: states([status('failed', 'failure')]) })).exit, EXIT.failed);
  assert.equal((await waitFor(target, { ...o, timeoutMs: 200, checks: states([{ ...job('passed', 'success'), name: 'other' }]) })).exit, EXIT.timeout);
  const unreadable = await waitFor(target, { ...o, checks: () => { throw Object.assign(new Error('gh failed'), { stderr: 'GraphQL: Could not resolve to a PullRequest\n' }); } });
  assert.deepEqual([unreadable.exit, unreadable.line], [EXIT.missing, 'wait-for: nothing to wait on: PR #7 cannot be read (GraphQL: Could not resolve to a PullRequest)']);
  assert.equal(checkState([job('passed', 'success'), job('pending', 'in_progress', { job: 2 })], 'test'), null, 'a matrix entry still running is no end');
  assert.equal(checkState([job('failed', 'skipped'), job('failed', 'neutral', { job: 2 })], 'test'), 'passed', 'NEUTRAL and SKIPPED pass');
});

// protects: a failed run that a passing re-run replaced reads passed, never failed (#1616)
test('#1616 checkState: the newest run of each workflow is the check', () => {
  const at = (/** @type {'passed' | 'failed' | 'pending'} */ state, /** @type {number} */ run, workflow = 'workflow:1') => job(state, { passed: 'success', failed: 'failure', pending: 'queued' }[state], { run, job: run, workflow });
  assert.equal(checkState([at('failed', 1), at('passed', 2)], 'test'), 'passed');
  assert.equal(checkState([at('passed', 2), at('failed', 1)], 'test'), 'passed', 'by run, not by place');
  assert.equal(checkState([at('passed', 1), at('failed', 2)], 'test'), 'failed');
  assert.equal(checkState([at('failed', 1), at('pending', 2)], 'test'), null, 'a re-run still queued or running is no end');
  assert.equal(checkState([at('failed', 1, 'workflow:9'), at('passed', 2)], 'test'), 'failed', "another workflow's run is no re-run");
  const app = (/** @type {'passed' | 'failed'} */ state, /** @type {number} */ id) => job(state, state === 'passed' ? 'success' : 'failure', { job: id, attempt: null, workflow: 'app:pages' });
  assert.equal(checkState([app('failed', 1), app('passed', 2)], 'test'), 'passed', "an app's re-requested check run stands for the one before it");
  const external = job('passed', 'success', { run: 2 });
  assert.equal(checkState([status('failed', 'failure'), external], 'test'), 'failed', 'a status and a check run of one name are two checks, never a re-run');
  assert.equal(checkState([external, status('failed', 'failure')], 'test'), 'failed');
});

test('[1823-3d495c] a failed matrix entry beside a passing one fails, and its passing re-run, the other kept, passes', () => {
  const entry = (/** @type {'passed' | 'failed'} */ state, /** @type {number} */ id, attempt = 1) => job(state, state === 'passed' ? 'success' : 'failure', { attempt, job: id });
  const first = [entry('failed', 11), entry('passed', 12)];
  assert.equal(checkState(first, 'test'), 'failed', 'two jobs of one name in one attempt are two checks');
  assert.equal(checkState([...first, entry('passed', 21, 2), entry('passed', 22, 2)], 'test'), 'passed', 'the re-run attempt carries the job it did not re-run, as GitHub does');
  assert.equal(checkState([...first, entry('passed', 21, 2), entry('failed', 22, 2)], 'test'), 'failed', 'a carried failure still fails');
  assert.equal(checkState([entry('passed', 12), entry('failed', 21, 2)], 'test'), 'failed', 'a later attempt stands for the earlier');
});

// protects: the wait reads the PR's head through ci-status's host, each check with its identity, and no call outlives the time left
test("[1823-3d495c] the wait reads the PR head's checks through the ci-status host, with run, attempt and job", () => {
  const SHA = 'a'.repeat(40);
  const base = 'api repos/{owner}/{repo}';
  /** @type {Record<string, unknown>} */
  const answers = {
    'pr view 7 --json headRefOid --jq .headRefOid': SHA,
    [`${base}/commits/${SHA}/status?per_page=100&page=1`]: { sha: SHA, total_count: 0, statuses: [] },
    [`${base}/actions/runs?head_sha=${SHA}&per_page=100&page=1`]: { total_count: 1, workflow_runs: [{ id: 5, run_attempt: 2, check_suite_id: 50, workflow_id: 500 }] },
    [`${base}/actions/runs/5/jobs?filter=all&per_page=100&page=1`]: { total_count: 4, jobs: [{ id: 11, run_attempt: 1 }, { id: 12, run_attempt: 1 }, { id: 21, run_attempt: 2 }, { id: 22, run_attempt: 2 }] },
    [`${base}/commits/${SHA}/check-runs?filter=all&per_page=100&page=1`]: { total_count: 4, check_runs: [
      { id: 11, name: 'test', head_sha: SHA, status: 'completed', conclusion: 'failure', check_suite: { id: 50 } },
      { id: 12, name: 'test', head_sha: SHA, status: 'completed', conclusion: 'success', check_suite: { id: 50 } },
      { id: 21, name: 'test', head_sha: SHA, status: 'completed', conclusion: 'success', check_suite: { id: 50 } },
      { id: 22, name: 'test', head_sha: SHA, status: 'completed', conclusion: 'success', check_suite: { id: 50 } },
    ] },
  };
  /** @type {number[]} */
  const timeouts = [];
  const text = (/** @type {string[]} */ args, /** @type {unknown} */ _input, /** @type {{ timeout?: number }} */ o = {}) => {
    timeouts.push(Number(o.timeout));
    const answer = answers[args.join(' ')];
    if (!answer) throw new Error(`unexpected call: ${args.join(' ')}`);
    return typeof answer === 'string' ? answer : JSON.stringify(answer);
  };
  const found = checksOf({ pr: 7 }, 5000, /** @type {any} */ (text));
  assert.deepEqual(found.map((c) => [c.job, c.run, c.attempt, c.workflow]), [[11, 50, 1, 'workflow:500'], [12, 50, 1, 'workflow:500'], [21, 50, 2, 'workflow:500'], [22, 50, 2, 'workflow:500']]);
  assert.equal(checkState(found, 'test'), 'passed');
  assert.equal(timeouts.length, Object.keys(answers).length);
  assert.ok(timeouts.every((ms) => ms > 0 && ms <= 5000), String(timeouts));
});

// protects: another repository's pull request awaited by the checks of the one the command runs in (unit)
test('#2911 --repo names that repository in each call', () => {
  /** @type {string[]} */
  const calls = [];
  const text = (/** @type {string[]} */ args) => {
    calls.push(args.join(' '));
    if (args[0] === 'pr') return 'a'.repeat(40);
    return JSON.stringify({ sha: 'a'.repeat(40), total_count: 0, statuses: [], workflow_runs: [], check_runs: [] });
  };
  assert.deepEqual(checksOf({ pr: 7, repo: 'other/one' }, 5000, /** @type {any} */ (text)), []);
  assert.ok(calls.length > 1 && calls.every((c) => / (?:--repo |repos\/)other\/one\b/.test(c)), calls.join('\n'));
});

// protects: [2155-da2361] a cancelled check read through the shared reader reported as failed, or as a success, by the wait
test('[2155-da2361] a cancelled check, as the shared reader reads it, ends the wait as not run with its reason and exit 5, never as failed', async () => {
  const SHA = 'c'.repeat(40);
  const base = 'api repos/{owner}/{repo}';
  /** @type {Record<string, unknown>} */
  const answers = {
    'pr view 7 --json headRefOid --jq .headRefOid': SHA,
    [`${base}/commits/${SHA}/status?per_page=100&page=1`]: { sha: SHA, total_count: 0, statuses: [] },
    [`${base}/actions/runs?head_sha=${SHA}&per_page=100&page=1`]: { total_count: 1, workflow_runs: [{ id: 5, run_attempt: 1, check_suite_id: 50, workflow_id: 500 }] },
    [`${base}/commits/${SHA}/check-runs?filter=all&per_page=100&page=1`]: { total_count: 1, check_runs: [{ id: 11, name: 'macos (24)', head_sha: SHA, status: 'completed', conclusion: 'cancelled', check_suite: { id: 50 } }] },
  };
  const text = (/** @type {string[]} */ args) => {
    const answer = answers[args.join(' ')] ?? assert.fail(`unexpected call: ${args.join(' ')}`);
    return typeof answer === 'string' ? answer : JSON.stringify(answer);
  };
  const found = checksOf({ pr: 7 }, 5000, /** @type {any} */ (text));
  assert.deepEqual(found.map((c) => [c.name, c.state, c.conclusion]), [['macos (24)', 'not run', 'cancelled']]);
  assert.equal(checkState(found, 'macos (24)'), 'not run (cancelled)');
  assert.equal(checkState([...found, job('failed', 'failure', { name: 'macos (24)', job: 12 })], 'macos (24)'), 'failed', 'a failed entry beside it still fails');
  const target = /** @type {const} */ ({ kind: 'pr', pr: 7, check: 'macos (24)' });
  const printed = /** @type {string[]} */ ([]);
  const exit = await main(['--pr', '7', '--check', 'macos (24)', '--timeout', '1m'], { env: { ...process.env, RT_WAIT_CEILING_MIN: '20' }, print: (l) => printed.push(l), wait: (t, o) => waitFor(t, { ...o, everyMs: 10, checks: (x, left) => checksOf(x, left, /** @type {any} */ (text)) }) });
  assert.deepEqual([exit, printed.length], [EXIT.notRun, 1]);
  assert.ok(![EXIT.event, EXIT.failed, EXIT.missing, EXIT.unknown, EXIT.timeout].includes(EXIT.notRun));
  assert.match(printed[0], /^wait-for: check "macos \(24\)" on PR #7: not run \(cancelled\) after \d+s$/);
  assert.equal((await waitFor(target, { timeoutMs: 200, everyMs: 10, checks: () => [job('pending', 'queued', { name: 'macos (24)' })] })).exit, EXIT.timeout, 'a queued one is waited for');
});

// protects: a check read after the deadline is the deadline's, and each read is given only the time left (PR #1612's C2)
test('#1587 --pr --check: a slow read past the timeout times out', async () => {
  const lefts = [];
  const slow = (/** @type {unknown} */ _t, /** @type {number} */ leftMs) => {
    lefts.push(leftMs);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80);
    return [job('passed', 'success')];
  };
  const r = await waitFor({ kind: 'pr', pr: 7, check: 'test' }, { timeoutMs: 10, everyMs: 5, checks: slow });
  assert.equal(r.exit, EXIT.timeout, r.line);
  assert.deepEqual(lefts.length, 1);
  assert.ok(lefts[0] <= 10);
});

// protects: [1823-3d495c] the deadline holds across the host's several reads: none starts past it, none is given more than is left (PR #1891's C1)
test('#1823 --pr --check: a read sequence that outlives the timeout stops at it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  /** @type {number[]} */
  const given = [];
  const slow = (/** @type {string[]} */ args, /** @type {unknown} */ _input, /** @type {{ timeout?: number }} */ o = {}) => {
    given.push(Number(o.timeout));
    t.mock.timers.tick(80);
    return args[0] === 'pr' ? 'a'.repeat(40) : JSON.stringify({ total_count: 0 });
  };
  assert.equal(checksOf({ pr: 7 }, 100, /** @type {any} */ (slow)), null, 'out of time: no checks, no failure');
  assert.deepEqual(given, [100, 20], 'the second read is given what the first left, and none starts past the deadline');
  given.length = 0;
  const r = await waitFor({ kind: 'pr', pr: 7, check: 'test' }, { timeoutMs: 100, everyMs: 5, checks: (c, leftMs) => checksOf(c, leftMs, /** @type {any} */ (slow)) });
  assert.equal(r.exit, EXIT.timeout, r.line);
  assert.deepEqual(given, [100, 20], 'the wait stops at the deadline its reads ran past');
});

// protects: a wait with no timeout, no target or two targets never starts
test('#1587 usage: --timeout is required, one target, its partners', () => {
  for (const args of [['--pid', '5'], ['--pid', '5', '--timeout', '0'], ['--timeout', '5'], ['--pid', '5', '--file', 'x', '--timeout', '5'], ['--line', 'x', '--timeout', '5'], ['--pr', '5', '--timeout', '5'], ['--pid', 'x', '--timeout', '5'], ['--grows', '--pid', '5', '--timeout', '5']]) assert.equal(typeof parseWait(args), 'string', args.join(' '));
  assert.deepEqual(parseWait(['--pr', '12', '--check', 'test', '--timeout', '10m']), { target: { kind: 'pr', pr: 12, check: 'test' }, timeoutMs: 600_000 });
});

// protects: a --timeout above RT_WAIT_CEILING_MIN waits the ceiling, and says so when it ends there
test('#1587 the ceiling caps the timeout', async () => {
  const dir = tmp();
  try {
    const seen = [];
    const write = process.stdout.write;
    process.stdout.write = (/** @type {any} */ s) => (seen.push(String(s)), true);
    let code;
    try {
      code = await main(['--file', path.join(dir, 'never'), '--timeout', '2h'], { env: { ...process.env, RT_WAIT_CEILING_MIN: '1' }, wait: async (_t, o) => (seen.push(JSON.stringify(o)), { exit: EXIT.timeout, line: 'x' }) });
    } finally {
      process.stdout.write = write;
    }
    assert.equal(code, EXIT.timeout);
    assert.deepEqual(JSON.parse(seen[0]), { timeoutMs: 60_000, capped: true });
    const ended = await waitFor({ kind: 'file', file: path.join(dir, 'never'), grows: false }, { timeoutMs: 100, everyMs: 20, capped: true });
    assert.equal(ended.line.replace(/ after \d+s /, ' after Ns '), `wait-for: timed out after Ns (RT_WAIT_CEILING_MIN) waiting for file ${path.join(dir, 'never')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
