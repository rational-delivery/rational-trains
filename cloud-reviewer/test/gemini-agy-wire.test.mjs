// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { FAKE } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { lockFile, logFile, main, markerFile, runKey } from '../gemini-agy.mjs';
import { buildCar, postedData } from '../car-report.mjs';
import { runAgy } from '../lib/agy.mjs';
import { costOf, GEMINI_RATES } from '../lib/gemini-rates.mjs';
import { cacheDir } from '../../lib/files.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { runRow } from '../../quality/gemini-runs.mjs';
import { FIELDS, sampleText, setupOf, validateTelemetry } from '../../quality/telemetry.mjs';
import { reviewCommands, stillOut } from '../../train/lane-exec.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, '..', 'gemini-agy.mjs');
const STREAM = fs.readFileSync(path.join(here, 'fixtures', 'agy-stream.ndjson'), 'utf8');
const VERSION = '1.5.24';
const PR = 7;
const SETUP = "export const STEPS = ['kinds', 'brokers'];\n\nexport function finish(state) {\n  state.done = true;\n  return state;\n}\n";
const RUN_1 = { input: 276_584, cached: 2_421_275, output: 43_556 };
const made = [];
const tmp = (prefix) => made[made.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix))) - 1];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const GH = `#!${process.execPath}
const fs = require('fs');
const dir = process.env.AGY_WIRE_GH;
const args = process.argv.slice(2);
fs.appendFileSync(dir + '/gh.log', JSON.stringify(args) + '\\n');
if (args[0] === 'pr' && args[1] === 'view') process.stdout.write(fs.readFileSync(dir + '/view.json', 'utf8'));
else if (args[0] === 'pr' && args[1] === 'comment') { fs.appendFileSync(dir + '/comments.md', fs.readFileSync(0, 'utf8')); process.stdout.write('https://example.test/pull/7#issuecomment-1'); }
else if (args[0] === 'issue' && args[1] === 'view') process.stdout.write('{"body":""}');
else { process.stderr.write('not answered here: ' + args.join(' ')); process.exit(1); }
`;
const BWRAP = `#!${process.execPath}
require('fs').appendFileSync(process.env.AGY_WIRE_GH + '/bwrap.log', JSON.stringify(process.argv.slice(2)) + '\\n');
process.exit(1);
`;

/** A car branch's PR #7 with a base and a head, its origin itself; gh and bwrap stand-ins first on PATH. */
function standIn() {
  const dir = tmp('agy-wire-');
  const [repo, bin, gh] = ['repo', 'bin', 'gh'].map((name) => path.join(dir, name));
  for (const d of [repo, bin, gh]) fs.mkdirSync(d);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  git('init', '-q', '-b', 'main');
  put('src/example-store.mjs', 'export const store = new Map();\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('remote', 'add', 'origin', repo);
  git('checkout', '-q', '-b', 'feat/2096-gemini-agy');
  put('src/example-setup.mjs', SETUP);
  put('src/example-store.mjs', 'export const store = new Map();\nexport const kept = () => store;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  const head = git('rev-parse', 'HEAD');
  const view = { number: PR, title: 'Gemini through Antigravity (#2096)', headRefOid: head, headRefName: 'feat/2096-gemini-agy', baseRefName: 'main', state: 'OPEN' };
  fs.writeFileSync(path.join(gh, 'view.json'), JSON.stringify(view));
  fs.writeFileSync(path.join(bin, 'gh'), GH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'bwrap'), BWRAP, { mode: 0o755 });
  return { dir, repo, bin, gh, head, view };
}

/** The install a run is handed in place of the machine's: a binary, a service account's key file of made-up values. */
function install(dir) {
  const bin = path.join(dir, 'agy');
  fs.writeFileSync(bin, '#!/bin/false\n', { mode: 0o555 });
  const credentials = path.join(dir, 'sa.json');
  fs.writeFileSync(credentials, JSON.stringify({ type: 'service_account', project_id: FAKE.project, private_key_id: 'f'.repeat(40), private_key: '', client_email: `reviewer@${FAKE.project}.iam.gserviceaccount.com` }));
  return { bin, version: VERSION, credentials, project: FAKE.project };
}

/** bwrap answered as told: the probe, agy --version, then the recorded review; every call kept. */
function fakeSpawn({ probe = { status: 0, stdout: '', stderr: '' } } = {}) {
  const calls = [];
  const spawn = (command, args) => {
    const cmd = args.slice(args.indexOf('--') + 1);
    calls.push(cmd);
    if (cmd[0] === '/usr/bin/true') return probe;
    if (cmd[1] === '--version') return { status: 0, stdout: `Antigravity CLI ${VERSION}\n`, stderr: '' };
    return { status: 0, signal: null, stdout: STREAM, stderr: '' };
  };
  return { spawn, calls };
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/** `fn` in the stand-in's checkout, with a cache of its own and the stand-ins first on PATH, all put back after. */
async function within(s, fn) {
  const saved = { cwd: process.cwd(), PATH: process.env.PATH, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, AGY_WIRE_GH: process.env.AGY_WIRE_GH };
  process.chdir(s.repo);
  Object.assign(process.env, { PATH: `${s.bin}${path.delimiter}${process.env.PATH}`, XDG_CACHE_HOME: tmp('agy-wire-cache-'), AGY_WIRE_GH: s.gh });
  fs.rmSync(path.join(s.gh, 'comments.md'), { force: true });
  try {
    return await fn(reviewsDir());
  } finally {
    process.chdir(saved.cwd);
    for (const [name, value] of Object.entries(saved).filter(([name]) => name !== 'cwd')) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const depsOf = (dir, writes, { spawn = fakeSpawn().spawn, given = {}, run } = {}) => ({ dir, write: async (tables) => void writes.push(tables), refresh: () => false, agy: { spawn, install: { ...install(tmp('agy-wire-install-')), ...given }, canWrite: () => false }, ...(run ? { run } : {}) });

/** main() within the stand-in; `then` reads what it left while the cache still holds. */
async function inProcess(s, argv, { then = () => null, ...o } = {}) {
  return within(s, async (dir) => {
    const writes = [];
    const out = [];
    let code = null;
    let error = null;
    try {
      code = await main(['--pr', String(PR), ...argv], depsOf(dir, writes, o), (text) => void out.push(text));
    } catch (e) {
      error = e;
    }
    const verdict = JSON.parse(read(path.join(dir, `gemini-${PR}.json`)) || 'null');
    return { code, error, dir, writes, verdict, line: out.length ? JSON.parse(out.join('')) : null, comments: read(path.join(s.gh, 'comments.md')), seen: then(dir) };
  });
}

/** What `seen` reads once it holds, polled: the detached run is another process, and no shell loop waits for it. */
async function until(seen, ms, what) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = seen();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`${what} within ${ms} ms`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

// protects: a Gemini review in agy priced at null or at another model's rate, which misstates every car's money
test('[2096-4f1796] Neon at $3.00 / $0.15 / $15.00 and Hydrogen at $1.50 / $0.075 / $7.50 per 1M, flat, with their SKUs, no discount; #2690 run 1 is $1.846 on Neon', () => {
  const { 'gemini-4-neon': neon, 'gemini-4-hydrogen': hydrogen } = GEMINI_RATES.models;
  assert.deepEqual([neon.input, neon.cache_read, neon.output, neon.long], [3, 0.15, 15, undefined]);
  assert.deepEqual([hydrogen.input, hydrogen.cache_read, hydrogen.output, hydrogen.long], [1.5, 0.075, 7.5, undefined]);
  for (const sku of ['BD37-A5DA-7EB1', 'FEAF-9EAF-DE2D', '6C09-0CBD-7C87']) assert.ok(neon.skus.includes(sku), sku);
  for (const sku of ['F4D7-3BA1-107D', '5B21-AB3A-5B24', 'E576-C50D-41EF']) assert.ok(hydrogen.skus.includes(sku), sku);
  assert.equal(GEMINI_RATES.discounts.some((d) => ['gemini-4-neon', 'gemini-4-hydrogen'].includes(d.model)), false, 'the bill of 2026-12-04 showed none');
  assert.deepEqual(costOf(RUN_1, 'gemini-4-neon', '2026-12-04T12:00:00Z'), { costUsd: 1.846, costEffectiveUsd: 1.846, discount: null, tier: 'flat' });
  assert.deepEqual(costOf(RUN_1, 'gemini-4-hydrogen', '2026-12-04T12:00:00Z'), { costUsd: 0.923, costEffectiveUsd: 0.923, discount: null, tier: 'flat' });
  assert.equal(costOf({ ...RUN_1, cached: 3_000_000 }, 'gemini-4-neon', '2026-12-04T12:00:00Z').tier, 'flat', 'no long tier, however big the prompt');
});

// protects: an agy review whose verdict, row or comment never lands, or lands with the cache reads counted as input
test("[2096-887d52] the recorded stream through gemini-agy.mjs: the marker while it runs, the quote gate, gemini-<pr>.json and its per-head copy, the PR's comment, a gemini_runs row with source agy, and the car report's Gemini column", async () => {
  const s = standIn();
  let during = null;
  const run = async (o) => {
    during = { marker: JSON.parse(read(markerFile(PR, reviewsDir()))), out: stillOut(reviewsDir(), PR, 'gemini') };
    return runAgy(o);
  };
  const list = { keys: ['sonnet', 'gemini'], level: 'project', error: null, due: ['gemini'], off: [] };
  const r = await inProcess(s, [], { run, then: (dir) => ({ marker: JSON.parse(read(markerFile(PR, dir))), byHead: JSON.parse(read(path.join(dir, `gemini-${PR}-${s.head}.json`))), report: buildCar({ pr: PR, view: s.view, car: list }) }) });
  assert.equal(r.error, null, r.error?.stack);
  assert.equal(r.code, 0);
  const { marker } = during;
  assert.deepEqual(marker, { execution: runKey(PR, s.head, marker.startedAt), head: s.head, startedAt: marker.startedAt, timeoutSeconds: 1800, pid: process.pid, car: 2096 });
  assert.equal(during.out, true, "the lane's stillOut reads it as out");
  assert.deepEqual(r.seen.marker, { ...marker, ended: 'verdict' });

  const v = r.line;
  assert.deepEqual([v.kind, v.harness, v.runner, v.model, v.effort, v.agyVersion, v.execution, v.head, v.carIssue], ['gemini-review', 'agentic', 'agy', 'gemini-4-neon', 'high', VERSION, marker.execution, s.head, 2096]);
  assert.equal(v.gate, 'PASS');
  assert.deepEqual(v.kept.map((k) => [k.severity, k.where]), [['P2', 'src/example-setup.mjs:3']]);
  assert.deepEqual([v.changedRead, v.diffFiles, v.unreadChanged], [2, 2, []]);
  assert.deepEqual(v.tokens, { ...RUN_1, total: 2_741_415 }, 'input without cache reads, cached, output with thinking');
  assert.equal(v.costUsd, 1.846);
  assert.deepEqual(r.verdict, v);
  assert.deepEqual([v.executionFailed, v.stale, r.seen.byHead], [false, false, v], "the per-head copy is the same line, as keepVerdict keeps the job's");

  assert.deepEqual(r.writes.map((w) => Object.keys(w)), [['car_events'], ['gemini_runs', 'car_events']]);
  assert.deepEqual(r.writes.flatMap((w) => w.car_events).map((e) => [e.stage, e.reviewer, e.source]), [['review_start', 'gemini', 'gemini-agy'], ['review_landed', 'gemini', 'gemini-agy']]);
  const [row] = r.writes[1].gemini_runs;
  assert.deepEqual([row.source, row.execution, row.pr, row.head, row.model, row.gate, row.input_tokens, row.cached_tokens, row.output_tokens, row.cost_usd, row.car_issue], ['agy', v.execution, PR, s.head, 'gemini-4-neon', 'PASS', 276_584, 2_421_275, 43_556, 1.846, 2096]);
  assert.match(r.comments, /^### Cloud review \(Gemini\): ` PASS `/);
  assert.match(r.comments, /A second tap on Next finishes the setup twice/);

  const body = r.seen.report.body;
  assert.match(body, /^\| \| Sonnet 5\.6 \| Gemini \|$/m);
  assert.match(body, /^\| model \| – \| ` gemini-4-neon ` \|$/m);
  assert.match(body, /^\| cost \| – \| \$1\.85 \(credits\) \|$/m);
  assert.match(body, /^\| G1 \| Gemini \| P2 \| ` A second tap on Next finishes the setup twice ` \|/m);
  assert.deepEqual(postedData(body).gemini.tokens, { ...RUN_1, total: 2_741_415 });
});

// protects: a review that never ran read as found nothing, or a missing install that starts agy anyway
test('[2096-887d52] a model with no price, no bubblewrap or no RT_AGY_BIN: a FAIL verdict kept and commented, agy never started, and the run billed nothing', async () => {
  const s = standIn();
  const enoent = Object.assign(new Error('spawnSync bwrap ENOENT'), { code: 'ENOENT' });
  const cases = [
    ['no price', ['--model', 'gemini-9-nowhere'], {}, {}, 'FAIL (gemini-9-nowhere has no price in quality/rates/catalog.json: agy was not started)'],
    ['no bubblewrap', [], { status: null, error: enoent }, {}, 'FAIL (no isolation: bubblewrap (bwrap) is not installed)'],
    ['no RT_AGY_BIN', [], undefined, { bin: null }, 'FAIL (RT_AGY_BIN is not set: this machine has no Antigravity install)'],
  ];
  for (const [name, argv, probe, given, gate] of cases) {
    const fake = fakeSpawn(probe ? { probe } : {});
    const r = await inProcess(s, argv, { spawn: fake.spawn, given });
    assert.match(String(r.error?.message), /kept as Gemini's verdict, and not run again$/, name);
    assert.deepEqual([r.line.gate, r.verdict.gate, r.line.tokens, r.line.costUsd], [gate, gate, null, null], name);
    assert.equal(fake.calls.some((cmd) => cmd.includes('-p')), false, `${name}: agy -p never started`);
    const [row] = r.writes[1].gemini_runs;
    assert.deepEqual([row.source, row.gate, row.cost_usd, row.input_tokens], ['agy', gate, 0, null], `${name}: refused before Gemini started, billed nothing`);
    assert.ok(r.comments.startsWith(`### Cloud review (Gemini): \` ${gate} \``), name);
  }
});


// protects: C1, two runs of one PR at once sharing its checkout, the first to land wiping the second's, and billing twice
test('[2096-887d52] two starts of one PR at once: one runs, holding the lock to its end, the other is refused before any checkout; a dead holder\'s lock is set aside', async () => {
  const s = standIn();
  const fake = fakeSpawn();
  let held = null;
  const run = async (o) => {
    held = JSON.parse(read(lockFile(PR, reviewsDir())));
    return runAgy(o);
  };
  const r = await within(s, async (dir) => {
    const deps = depsOf(dir, [], { spawn: fake.spawn, run });
    const both = await Promise.allSettled([main(['--pr', String(PR)], deps, () => {}), main(['--pr', String(PR)], deps, () => {})]);
    const lockAfter = fs.existsSync(lockFile(PR, dir));
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    fs.writeFileSync(lockFile(PR, dir), JSON.stringify({ owner: 'gone', pid: gone, startedAt: new Date().toISOString(), timeoutSeconds: 1800 }));
    return { both, lockAfter, afterDead: await main(['--pr', String(PR)], depsOf(dir, [], { spawn: fake.spawn }), () => {}), lockLast: fs.existsSync(lockFile(PR, dir)) };
  });
  const [ran, refused] = r.both;
  assert.deepEqual([ran.status, ran.value], ['fulfilled', 0]);
  assert.equal(refused.status, 'rejected');
  assert.match(refused.reason.message, /^a Gemini review of PR #7 is still out \(pid-\d+-\d+, started [^)]+\): it lands by itself, and a second would share its checkout and bill twice$/);
  assert.deepEqual([held.pid, held.timeoutSeconds, held.owner.startsWith(`pid-${process.pid}-`)], [process.pid, 1800, true], 'the lock names the run that holds it');
  assert.equal(r.lockAfter, false, 'given back once its verdict landed');
  assert.equal(r.afterDead, 0, "a lock whose process is gone holds nothing");
  assert.equal(r.lockLast, false);
  assert.equal(fake.calls.filter((cmd) => cmd.includes('-p')).length, 2, 'agy ran once for the pair, once after the dead holder');
});

// protects: a round-1 Gemini that holds the lane's review step for the 5 to 11 minutes agy takes, or never starts
test("[2096-e346cf] --detach returns once the start marker is written and the run it started lands its verdict; round 1's reviewCommands starts it when the car's list names gemini", async () => {
  const s = standIn();
  const env = { ...process.env, PATH: `${s.bin}${path.delimiter}${process.env.PATH}`, XDG_CACHE_HOME: tmp('agy-wire-cache-'), AGY_WIRE_GH: s.gh };
  delete env.RT_AGY_BIN;
  const dir = cacheDir('reviews', { env });
  const r = spawnSync(process.execPath, [SCRIPT, '--pr', String(PR), '--detach'], { cwd: s.repo, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const said = JSON.parse(r.stdout);
  assert.deepEqual(said, { execution: said.execution, pr: PR, head: s.head });
  const marker = JSON.parse(read(markerFile(PR, dir)));
  assert.deepEqual([marker.execution, marker.head, marker.timeoutSeconds, marker.car, marker.execution], [said.execution, s.head, 1800, 2096, runKey(PR, s.head, marker.startedAt)]);
  assert.ok(Number.isInteger(marker.pid) && marker.pid !== r.pid, 'the review runs in a process of its own');

  const done = await until(() => !fs.existsSync(lockFile(PR, dir)) && JSON.parse(read(markerFile(PR, dir))).ended && JSON.parse(read(markerFile(PR, dir))), 60_000, 'the detached run did not end and give its lock back');
  assert.equal(done.ended, 'verdict');
  const verdict = JSON.parse(read(path.join(dir, `gemini-${PR}.json`)));
  assert.deepEqual([verdict.execution, verdict.runner, verdict.head, verdict.gate, verdict.tokens], [said.execution, 'agy', s.head, 'FAIL (RT_AGY_BIN is not set: this machine has no Antigravity install)', null]);
  assert.equal(runRow({ execution: verdict.execution, payload: verdict, source: 'agy' }).cost_usd, 0);
  assert.match(read(path.join(s.gh, 'comments.md')), /^### Cloud review \(Gemini\): ` FAIL \(RT_AGY_BIN is not set/);
  assert.match(read(logFile(PR, dir)), /^gemini-agy: no review ran \(exit 1\)$/m);
  assert.equal(read(path.join(s.gh, 'bwrap.log')), '', 'no namespace was even probed');

  const out = { owner: 'gemini-agy-7-out', pid: process.pid, startedAt: new Date().toISOString(), timeoutSeconds: 1800 };
  fs.writeFileSync(lockFile(PR, dir), JSON.stringify(out));
  const again = spawnSync(process.execPath, [SCRIPT, '--pr', String(PR), '--detach'], { cwd: s.repo, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^gemini-agy: a Gemini review of PR #7 is still out \(gemini-agy-7-out, started .*\): it lands by itself, and a second would share its checkout and bill twice\ngemini-agy: no review ran \(exit 1\)\n$/);
  assert.deepEqual([JSON.parse(read(lockFile(PR, dir))), JSON.parse(read(markerFile(PR, dir))).execution], [out, said.execution], 'the run that is out keeps its lock, and the last marker stands');

  assert.deepEqual(reviewCommands({ pr: PR, round: 1, reviewers: ['sonnet', 'gemini'], effort: 'high' }).at(-1), ['cloud-reviewer/gemini-agy.mjs', '--pr', String(PR), '--detach']);
  assert.deepEqual(reviewCommands({ pr: PR, round: 2, reviewers: ['sonnet', 'gemini'], effort: 'high' }).map(([rel]) => rel), ['cloud-reviewer/claude-pr.mjs']);
  assert.deepEqual(reviewCommands({ pr: PR, round: 1, reviewers: ['sonnet', 'codex'], effort: null }).map(([rel]) => rel), ['cloud-reviewer/claude-pr.mjs', 'cloud-reviewer/codex-pr.mjs']);
});

// protects: a car reviewed on Neon or Hydrogen whose telemetry is refused, or sent as other
test('[2096-3be3ce] the telemetry model list takes gemini-4-neon and gemini-4-hydrogen', () => {
  const sample = JSON.parse(sampleText(setupOf(true)));
  for (const model of ['gemini-4-neon', 'gemini-4-hydrogen']) {
    assert.ok(FIELDS.lists.model.includes(model), model);
    assert.deepEqual(validateTelemetry({ ...sample, reviews: [{ ...sample.reviews[0], model }] }), [], model);
  }
});
