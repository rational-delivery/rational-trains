// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { coveringTests } from '../covering-tests.mjs';
import { measuredSources } from '../static/crapper.mjs';
import { AFTER_TESTS, FROM_PATH, LIMIT_MS, MARK, REPORT_ONLY, RESERVE_MS, RULE, changedPaths, copyTree, main, nightOf, reachFor, readSnapshots, run, testCommand, tonight } from '../static/mutator.mjs';
import { night } from '../mutation-nightly.mjs';
import { MAX_LIMIT_MS, NO_COVERAGE, context, runStage, runTool } from '../static/run.mjs';
import { verdict, withoutPlaces } from '../static/ratchet.mjs';
import { renderReport, summarise } from '../report.mjs';
import { staticRows } from '../../quality/testRuns.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures/static/mutator');
const LCOV = path.join(FIXTURE, 'system-ci.lcov');
const BASE = { commit: 'c'.repeat(40), ref: 'main', from: 'main 24 hours before this build' };
const SINCE = 'cccccccc (main 24 hours before this build)';
const OPTIONS = { systemDir: '.', appDir: '.', workers: 2, tiers: { always: [], triggers: [] }, reach: { none: 'none in this test' } };
const installed = String(process.env.PATH ?? '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, 'mutator')));
const made = [];
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** The fixture repository with a dependency and a nested checkout, its changed paths `paths`. */
function repo(paths) {
  const dir = scratch('rt-744-repo-');
  fs.cpSync(path.join(FIXTURE, 'repo'), dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules/dep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/dep/index.js'), 'export const dep = 1;\n');
  fs.mkdirSync(path.join(dir, '.claude/worktrees/x/lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/worktrees/x/.git'), 'gitdir: elsewhere\n');
  fs.writeFileSync(path.join(dir, '.claude/worktrees/x/lib/calc.mjs'), 'export const copy = 1;\n');
  if (paths) fs.writeFileSync(path.join(dir, 'ci/changed-lines.json'), JSON.stringify({ version: 1, base: BASE, files: {}, paths }));
  return dir;
}

/** Every entry under `dir`, a file by its bytes' hash and a link by its target. */
function digest(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const next = rel ? `${rel}/${e.name}` : e.name;
    const full = path.join(dir, next);
    if (e.isSymbolicLink()) return [[next, `-> ${fs.readlinkSync(full)}`]];
    if (e.isDirectory()) return [[next, 'dir'], ...digest(dir, next)];
    return [[next, crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')]];
  });
}

/** A stand-in mutator first on the PATH: it logs each call, runs the baseline and writes the canned snapshot. */
function standIn() {
  const bin = scratch('rt-744-bin-');
  fs.writeFileSync(path.join(bin, 'mutator'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(FIXTURE, 'stand-in.cjs'))} "$@"\n`, { mode: 0o755 });
  const log = path.join(bin, 'log.jsonl');
  return { bin, log, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

async function withEnv(vars, fn) {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

const withStandIn = (s, fn, vars = {}) => withEnv({ PATH: `${s.bin}${path.delimiter}${process.env.PATH}`, MUTATOR_STANDIN_LOG: s.log, ...vars }, fn);
/** A coverage build's report folder holding the fixture's LCOV. */
function lcovReport() {
  const report = scratch('rt-2232-report-');
  fs.mkdirSync(path.join(report, 'coverage'));
  fs.copyFileSync(LCOV, path.join(report, 'coverage/system-ci.lcov'));
  return report;
}
const ctxOf = (dir) => context({ tool: 'mutator', root: dir, tmp: scratch('rt-744-tmp-'), lcov: [LCOV] });

const alive = (pid) => {
  try {
    return !/^\d+ \(.*\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
};
/** @param {() => unknown} busy @param {number} ms */
const settle = async (busy, ms) => {
  for (const end = Date.now() + ms; busy() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
};
// Run under an outer mutator (the system's own stage), this file and that run carry its mark: only nested runs count (#1084).
const inherited = process.env[MARK];
const marked = () =>
  fs.readdirSync('/proc').filter((pid) => {
    try {
      if (!/^\d+$/.test(pid) || Number(pid) === process.pid) return false;
      return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').some((e) => e.startsWith(`${MARK}=`) && e !== `${MARK}=${inherited}`);
    } catch {
      return false;
    }
  });

// protects: the adapter's contract with the stage: after the tests, report-only, mutator from the PATH, the stage's cap
test('#744 mutator waits for the tests, is report-only, names its binary and takes the whole cap', () => {
  assert.match(AFTER_TESTS, /LCOV/);
  assert.match(REPORT_ONLY, /rt#690/);
  assert.deepEqual([FROM_PATH, LIMIT_MS, RULE], [['mutator'], MAX_LIMIT_MS, 'mutant-survived']);
  assert.deepEqual(changedPaths({ files: { 'a.mjs': [[1, 1]] } }), ['a.mjs'], 'an older context, without paths, by its line ranges');
  assert.deepEqual(changedPaths({ files: { 'a.mjs': [[1, 1]] }, paths: ['a.mjs', 'b.mjs'] }), ['a.mjs', 'b.mjs']);
});

// protects: survivors read at their file and line with the mutation, and a snapshot of another shape never read as none
test('#744 the snapshots: a file\'s own counts, each survivor at its line with its mutation, a throw on another shape', () => {
  const dir = scratch('rt-744-snap-');
  fs.cpSync(path.join(FIXTURE, 'repo/lib'), path.join(dir, 'lib'), { recursive: true });
  fs.cpSync(path.join(FIXTURE, 'snapshots'), path.join(dir, '.metrics/mutate'), { recursive: true });
  assert.deepEqual(readSnapshots(dir, 'lib/calc.mjs'), { totals: { sites: 4, killed: 2, survived: 1, uncovered: 1 }, survivors: [{ line: 6, description: '> -> >= in isPositive' }] });
  assert.deepEqual(readSnapshots(dir, 'lib/greet.mjs'), { totals: { sites: 2, killed: 2, survived: 0, uncovered: 0 }, survivors: [] });
  assert.deepEqual(readSnapshots(dir, 'lib/shapes.mjs').totals, { sites: 0, killed: 0, survived: 0, uncovered: 0 }, 'a file with no snapshot of its own');
  fs.writeFileSync(path.join(dir, '.metrics/mutate/bad.edn'), '{:forms [{:file "lib/calc.mjs" :killed 1}] :outcomes {}}');
  assert.throws(() => readSnapshots(dir, 'lib/calc.mjs'), /form 0 has no whole sites/);
  fs.writeFileSync(path.join(dir, '.metrics/mutate/bad.edn'), '{:forms []}');
  assert.throws(() => readSnapshots(dir, 'lib/calc.mjs'), /bad\.edn is not \{:outcomes/);
  fs.writeFileSync(path.join(dir, '.metrics/mutate/bad.edn'), '{:forms [] :outcomes {"[\\"lib/calc.mjs\\",\\"m\\",\\"defn/f\\",999,1000,\\"+\\",\\"-\\"]" :survived}}');
  assert.throws(() => readSnapshots(dir, 'lib/calc.mjs'), /places a mutant outside lib\/calc\.mjs/);
});

// protects: every test that reaches a file, the one through a helper too, one test file at a time (#551's false 10.5%)
test('#744 the test command: every covering test, the one reached through a helper too, one file at a time, its session recorded', () => {
  const dir = repo();
  const files = copyTree(dir, scratch('rt-744-copy-'));
  assert.ok(files.includes('lib/calc.mjs') && !files.some((f) => f.startsWith('node_modules/') || f.startsWith('.claude/worktrees/')), 'node_modules linked, a nested checkout left out');
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  const shapes = coveringTests({ file: 'lib/shapes.mjs', suite: 'system', files, read, prefix: '' });
  assert.deepEqual(shapes.paths, ['ci/test/shapes.test.mjs'], 'shapes.test.mjs reaches it only through its helper; the tests that run other files never reach it (#1230)');
  const greet = coveringTests({ file: 'lib/greet.mjs', suite: 'system', files, read, prefix: '' });
  assert.deepEqual(greet.paths, ['ci/test/cli.test.mjs'], 'the test that runs the CLI importing it, by its name');
  assert.equal(
    testCommand(greet, { prefix: '', appDir: '.', sessions: "/t/it's" }),
    "echo $$ >> '/t/it'\\''s'; exec node --test --test-concurrency=1 --import ./lib/test-names.mjs 'ci/test/cli.test.mjs'"
  );
  const app = { suite: /** @type {const} */ ('app'), scope: 'covering', reason: '', paths: ['apps/web/src/a.js', 'apps/web/src/test/setup.js'] };
  assert.equal(testCommand(app, { prefix: 'rational-trains/', appDir: 'apps/web', sessions: '/s' }), "echo $$ >> '/s'; cd 'apps/web' && exec ./node_modules/.bin/vitest related 'src/a.js' 'src/test/setup.js' --run --maxWorkers=1");
  assert.match(testCommand({ ...app, scope: 'full', paths: [] }, { prefix: '', appDir: 'apps/web', sessions: '/s' }), /vitest run --maxWorkers=1$/);
});

/** What the mutation profile (#2604) adds to mutator's own counts. */
const profile = (caught, complete = true) => ({ caught, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'changed', complete, baseline: 'passed' });

// protects: the score, its survivors and their descriptions from the changed files only, and the tree left as it was
test('#744 the adapter with a stand-in: the changed source files mutated with their tests, the counts, the survivor, the tree unchanged', async () => {
  const dir = repo(['lib/calc.mjs', 'lib/greet.mjs', 'ci/test/calc.test.mjs', 'lib/gone.mjs', 'README.md']);
  const before = digest(dir);
  const s = standIn();
  const ctx = ctxOf(dir);
  const result = await withStandIn(s, () => run(ctx, OPTIONS), { RT_TEST_REAL_TOOLS: '' });
  assert.deepEqual(result.metrics, { files: 2, files_skipped: 0, sites: 6, killed: 4, survived: 1, uncovered: 1, ...profile(4), score_pct: 80 });
  assert.deepEqual(result.findings, [{ rule: RULE, severity: 'warning', file: 'lib/calc.mjs', line: 6, description: '> -> >= in isPositive' }]);
  assert.equal(result.reason, `2 source files changed since ${SINCE}; reach: no map (none in this test)`);
  const calls = s.calls();
  assert.deepEqual(calls.map((c) => c.args.at(-1)), ['lib/calc.mjs', 'lib/greet.mjs'], 'a test file, a deleted file and a non-module are not mutated');
  const scratchRoot = path.join(ctx.tmp, 'root');
  const tests = { 'lib/calc.mjs': "'ci/test/calc.test.mjs'", 'lib/greet.mjs': "'ci/test/cli.test.mjs'" };
  for (const c of calls) {
    assert.deepEqual(c.args.slice(0, 5), ['--root', scratchRoot, '--use-existing-coverage', '--max-workers', '2']);
    assert.equal(c.cwd, scratchRoot);
    assert.ok(c.args[6].endsWith(`exec node --test --test-concurrency=1 --import ./lib/test-names.mjs ${tests[c.args.at(-1)]}`), c.args[6]);
    assert.deepEqual([c.env.NODE_OPTIONS, c.env.RT_TEST_REAL_TOOLS], ['--preserve-symlinks --preserve-symlinks-main', 'pnpm'], "the lane's default where RT_TEST_REAL_TOOLS is empty");
    assert.match(c.env.mark, /^[0-9a-f-]{36}$/);
    assert.match(c.lcov, /^SF:lib\/calc\.mjs\n(?:.*\n)*SF:lib\/greet\.mjs\n/);
  }
  assert.deepEqual(digest(dir), before, 'the tree is byte for byte as it was');
  const all = await withStandIn(standIn(), () => run(ctxOf(repo(['lib/calc.mjs'])), OPTIONS), { RT_TEST_REAL_TOOLS: 'all' });
  assert.equal(all.metrics.files, 1);
});

// protects: [2232-9e3ad6] a whole-code pass that leaves a source file out, or mutates one twice, with no word said
test('[2232-9e3ad6] a rotation of N nights covers every source file once per pass, whatever changed, its survivors per file', async () => {
  const many = Array.from({ length: 300 }, (_, i) => `lib/m${i}.mjs`);
  for (const of of [1, 2, 7]) {
    const shares = Array.from({ length: of }, (_, night) => many.filter((f) => nightOf(f, of) === night));
    assert.deepEqual(shares.flat().toSorted(), many.toSorted(), `every file on exactly one of ${of} nights`);
  }
  const day = Date.UTC(2026, 11, 14);
  assert.equal(new Set(Array.from({ length: 7 }, (_, d) => tonight(7, day + d * 86_400_000))).size, 7, 'seven nights in a row take every share');

  const dir = repo();
  const sources = measuredSources(dir, { systemDir: '.', appDir: '.' });
  const report = lcovReport();
  const nightly = async (/** @type {string} */ night, /** @type {string[]} */ extra = []) => {
    const s = standIn();
    const printed = [];
    const code = await withStandIn(s, () => main(['--whole', '--report', report, '--share', '2', '--night', night, ...extra], { print: (l) => printed.push(l), root: dir, options: OPTIONS }), { RT_TEST_REAL_TOOLS: '' });
    return { code, printed: printed.join('\n'), files: fs.existsSync(s.log) ? s.calls().map((c) => c.args.at(-1)) : [] };
  };
  const mutated = [];
  for (const night of ['1', '2']) {
    const out = path.join(scratch('rt-2232-out-'), 'night.json');
    const { code, printed, files } = await nightly(night, ['--out', out]);
    assert.equal(code, 0);
    assert.deepEqual(files, sources.filter((f) => nightOf(f, 2) === Number(night) - 1), `night ${night}: its share alone, with no changed lines`);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(out, 'utf8')).perFile), files);
    assert.match(printed, new RegExp(`^== mutator: night ${night} of 2: ${files.length} source files of ${sources.length}`));
    if (files.includes('lib/calc.mjs')) assert.match(printed, /\n {3}lib\/calc\.mjs: 1 survived of 3 run \(1 uncovered\)\n {6}:6 > -> >= in isPositive/);
    mutated.push(...files);
  }
  assert.deepEqual(mutated.toSorted(), sources, 'the pass mutates every source file once');
  assert.equal((await nightly('3')).code, 64, 'a night outside the pass');
});

// protects: [2232-4a5c48] an unbounded test the reach map clears run against a file it never reaches, or one it no longer clears dropped
test("[2232-4a5c48] the reach map narrows each mutant's tests: an unbounded test it clears leaves the files it never reached", async () => {
  const dir = repo(['lib/calc.mjs', 'lib/greet.mjs']);
  fs.writeFileSync(path.join(dir, 'ci/test/helpers/listing.mjs'), "import fs from 'node:fs';\n\nexport const names = () => fs.readdirSync('lib');\n");
  fs.writeFileSync(path.join(dir, 'ci/test/listing.test.mjs'), "import assert from 'node:assert/strict';\nimport test from 'node:test';\n\nimport { names } from './helpers/listing.mjs';\n\ntest('a listing', () => assert.ok(names().length));\n");
  const entry = { path: 'ci/test/listing.test.mjs', suite: 'ci', component: null, target: null, files: ['lib/greet.mjs'], dirs: [], exit: 0, bounded: true };
  const reach = { commit: 'a'.repeat(40), tests: new Map([[entry.path, entry]]), differ: [], added: new Set() };
  const testsOf = async (/** @type {object} */ options) => {
    const s = standIn();
    const result = await withStandIn(s, () => run(ctxOf(dir), { ...OPTIONS, ...options }), { RT_TEST_REAL_TOOLS: '' });
    return { result, tests: Object.fromEntries(s.calls().map((c) => [c.args.at(-1), c.args[6].split(' ./lib/test-names.mjs ')[1]])) };
  };
  const listed = "'ci/test/listing.test.mjs'";
  const without = await testsOf({});
  assert.deepEqual(without.tests, { 'lib/calc.mjs': `'ci/test/calc.test.mjs' ${listed}`, 'lib/greet.mjs': `'ci/test/cli.test.mjs' ${listed}` }, 'a test that lists a folder can reach any file');
  const mapped = await testsOf({ reach });
  assert.deepEqual(mapped.tests, { 'lib/calc.mjs': "'ci/test/calc.test.mjs'", 'lib/greet.mjs': `'ci/test/cli.test.mjs' ${listed}` });
  assert.equal(mapped.result.reason, `2 source files changed since ${SINCE}; the reach map of aaaaaaaa skipped 1 unbounded test (for 1 of 2 files)`);
  const neither = await testsOf({ reach: { ...reach, tests: new Map([[entry.path, { ...entry, files: [] }]]) } });
  assert.match(neither.result.reason, /skipped 1 unbounded test \(for 2 of 2 files\)$/, 'one test left out of two files is one test');
  const stale = await testsOf({ reach: { ...reach, differ: ['ci/test/helpers/listing.mjs'] } });
  assert.equal(stale.tests['lib/calc.mjs'], `'ci/test/calc.test.mjs' ${listed}`, 'its helper changed since the map: the map no longer clears it');

  const git = (/** @type {string[]} */ args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });
  git(['init', '-q']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'the map\'s commit']);
  const file = path.join(scratch('rt-2232-map-'), 'test-reach.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, commit: git(['rev-parse', 'HEAD']).stdout.trim(), tests: [entry] }));
  assert.deepEqual(reachFor(dir, file).differ, [], 'a clean tree at the map\'s commit');
  fs.appendFileSync(path.join(dir, 'ci/test/helpers/listing.mjs'), 'export const more = 1;\n');
  fs.writeFileSync(path.join(dir, 'lib/fresh.mjs'), 'export const fresh = 1;\n');
  const dirty = reachFor(dir, file);
  assert.ok('tests' in dirty && dirty.differ.includes('ci/test/helpers/listing.mjs') && dirty.added.has('lib/fresh.mjs'), 'an uncommitted edit and an untracked file differ since the map');
  assert.equal((await testsOf({ reach: dirty })).tests['lib/calc.mjs'], `'ci/test/calc.test.mjs' ${listed}`, 'its helper edited in the working tree: kept');
});

// protects: a night's finished files lost to one file whose mutator exits with a code the stage cannot read
test('#2232 the whole-code mode goes past a file whose mutator exits oddly, saying so; the stage still stops on it', async () => {
  const s = standIn();
  fs.writeFileSync(path.join(s.bin, 'mutator'), `#!/bin/sh\ncase "$*" in *lib/calc.mjs) echo 'it broke' >&2; exit 7 ;; esac\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(FIXTURE, 'stand-in.cjs'))} "$@"\n`);
  const dir = repo(['lib/calc.mjs', 'lib/greet.mjs']);
  const night = await withStandIn(s, () => run(ctxOf(dir), { ...OPTIONS, whole: { night: 0, of: 1 } }), { RT_TEST_REAL_TOOLS: '' });
  assert.match(night.reason, /; mutator exited 7 on lib\/calc\.mjs: it broke(;|$)/);
  assert.equal(night.metrics.files_skipped, 1);
  assert.deepEqual(Object.keys(night.perFile), measuredSources(dir, { systemDir: '.', appDir: '.' }).filter((f) => f !== 'lib/calc.mjs'), 'every other file of the night finished');
  await assert.rejects(
    withStandIn(s, () => run(ctxOf(dir), OPTIONS), { RT_TEST_REAL_TOOLS: '' }),
    /mutator exited 7 on lib\/calc\.mjs: it broke/
  );
});

// protects: [2233-79cc59] a night's finished and unfinished files guessed from its totals, or lost with a run stopped part way
test('[2233-79cc59] the whole-code manifest: its commit, share and files, each finished or pending with its reason, after every file', async () => {
  const s = standIn();
  fs.writeFileSync(path.join(s.bin, 'mutator'), `#!/bin/sh\ncase "$*" in *lib/calc.mjs) echo 'it broke' >&2; exit 7 ;; esac\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(FIXTURE, 'stand-in.cjs'))} "$@"\n`);
  const dir = repo();
  const sources = measuredSources(dir, { systemDir: '.', appDir: '.' });
  const files = sources.filter((f) => f !== 'lib/greet.mjs');
  const out = path.join(scratch('rt-2233-out-'), 'manifest.json');
  const code = await withStandIn(s, () => main(['--whole', '--report', lcovReport(), '--share', '1', '--out', out, ...files.flatMap((f) => ['--file', f])], { print: () => {}, root: dir, options: OPTIONS }), { RT_TEST_REAL_TOOLS: '' });
  assert.equal(code, 0);
  const manifest = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual([manifest.commit, manifest.share, manifest.inventory, manifest.finished], [null, { night: 0, of: 1 }, files, true], 'the files its ledger named, never the whole share');
  assert.deepEqual(manifest.completed, files.filter((f) => f !== 'lib/calc.mjs'));
  assert.deepEqual(manifest.pending, { 'lib/calc.mjs': { kind: 'exit', reason: 'mutator exited 7 on lib/calc.mjs: it broke' } });

  const views = [];
  await withStandIn(standIn(), () => run(ctxOf(dir), { ...OPTIONS, whole: { night: 0, of: 1, files }, progress: (v) => views.push(structuredClone(v)) }), { RT_TEST_REAL_TOOLS: '' });
  assert.deepEqual(views.map((v) => v.completed.length + Object.keys(v.pending).length), files.map((_, i) => i + 1), 'its progress after every file');
  const none = await withEnv({ PATH: scratch('rt-2233-empty-') }, () => run(ctxOf(dir), { ...OPTIONS, whole: { night: 0, of: 1, files } }));
  assert.deepEqual(Object.values(none.pending), files.map(() => ({ kind: 'tool', reason: 'mutator cannot be started (ENOENT)' })), 'no mutator: every file pending, the night not thrown away');
});

// protects: [2233-e66f51] the ledger over the real whole-code mode: a pass that leaves a file out, or a night moved on unfinished
test('[2233-e66f51] the ledgered nights over the whole-code mode: each night its share, the pass every source file once', async () => {
  const dir = repo();
  const sources = measuredSources(dir, { systemDir: '.', appDir: '.' });
  const [report, ledger, s] = [lcovReport(), path.join(scratch('rt-2233-ledger-'), 'ledger.json'), standIn()];
  const mutate = (/** @type {string[]} */ argv) => main(argv, { print: () => {}, root: dir, options: OPTIONS });
  for (const n of [0, 1]) {
    const code = await withStandIn(s, () => night({ ledger, report, root: dir, share: 2, hours: 1, sources, mutate, print: () => {} }), { RT_TEST_REAL_TOOLS: '' });
    assert.equal(code, 0);
    assert.equal(JSON.parse(fs.readFileSync(ledger, 'utf8')).night, (n + 1) % 2);
  }
  assert.deepEqual(s.calls().map((c) => c.args.at(-1)).toSorted(), sources, 'every source file mutated once');
  assert.deepEqual(JSON.parse(fs.readFileSync(ledger, 'utf8')).passed.files, sources.length);
});

// protects: a run with nothing to mutate said as such, and one that cannot run never read as a clean score
test('#744 not applicable with no changed source file or no changed lines; did not run with no LCOV or no mutator', async () => {
  assert.deepEqual(await run(ctxOf(repo(['ci/test/calc.test.mjs', 'lib/gone.mjs'])), OPTIONS), { notApplicable: `no source file changed since ${SINCE}`, notDue: true });
  assert.deepEqual(await run(ctxOf(repo()), OPTIONS), { notApplicable: 'no changed lines on this run (ci/changed-lines.json)' });
  const errored = repo();
  fs.writeFileSync(path.join(errored, 'ci/changed-lines.json'), JSON.stringify({ version: 1, error: 'no base: the clone holds no commit before this one' }));
  assert.deepEqual(await run(ctxOf(errored), OPTIONS), { notApplicable: 'the changed lines are not known: no base: the clone holds no commit before this one' });
  const constants = await withStandIn(standIn(), () => run(ctxOf(repo(['lib/tools.mjs'])), OPTIONS));
  assert.deepEqual(constants, { notApplicable: `1 source file changed since ${SINCE}, with no mutation site`, notDue: true }, 'nothing to mutate is no reading, never one that is missing (#2589)');
  await assert.rejects(run({ ...ctxOf(repo(['lib/calc.mjs'])), lcov: [] }, OPTIONS), /no LCOV given/);
  await withEnv({ PATH: scratch('rt-744-empty-') }, () => assert.rejects(run(ctxOf(repo(['lib/calc.mjs'])), OPTIONS), /mutator cannot be started \(ENOENT\)/));
});

// protects: the survivor's place and mutation on the report a person reads, and the journal's rows counts only (#751)
test('#744 through the stage: ok in report mode, the survivor on the rendered report, the journal counts only, not applicable said', async () => {
  const s = standIn();
  const dir = repo(['lib/calc.mjs']);
  const baselineDir = scratch('rt-744-baseline-');
  fs.writeFileSync(path.join(baselineDir, 'mutator.json'), JSON.stringify({ tool: 'mutator', mode: 'report', rules: {}, reportOnly: {} }));
  const reportDir = scratch('rt-744-report-');
  const stage = (root, lcov) => withStandIn(s, () => runStage({ root, baselineDir, reportDir, afterTests: true, lcov, log: () => {}, changed: null }));
  const [result] = await stage(dir, [LCOV]);
  assert.deepEqual([result.status, result.reportOnly, result.total, result.metrics.score_pct], ['ok', REPORT_ONLY, 1, 66.7]);
  assert.deepEqual(result.rules[RULE].descriptions, [{ place: 'lib/calc.mjs:6', text: '> -> >= in isPositive' }]);
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [] };
  fs.writeFileSync(path.join(reportDir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(reportDir, `${name}.txt`), '');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '1', RUN_DIR: 'run-744' };
  const summary = summarise(reportDir, env, { baselineDir, changed: null, release: false });
  assert.match(renderReport(summary), /lib\/calc\.mjs:6: &gt; -&gt; &gt;= in isPositive/);
  assert.equal(verdict({ reportDir, baselineDir }).tools[0].failed, false, 'report mode holds nothing');
  const rows = staticRows(withoutPlaces(summary.staticAnalysis), { runId: 'run-744', commit: 'abc1234', branch: 'main' }, { recordedAt: '2026-11-09T10:00:00.000Z' });
  assert.ok(rows.some((r) => JSON.stringify(r).includes('score_pct')));
  assert.doesNotMatch(JSON.stringify(rows), /isPositive|-&gt;|-> /);

  const [none] = await stage(repo(['ci/test/calc.test.mjs']), [LCOV]);
  assert.deepEqual([none.status, none.reason, none.seconds], ['not applicable', `no source file changed since ${SINCE}`, null]);
  const [uncovered] = await stage(dir, []);
  assert.deepEqual([uncovered.status, uncovered.reason], ['not applicable', NO_COVERAGE]);
});

// protects: a limit reached mid-run counts whole files only, says how many were skipped, and leaves no test behind
test('#744 the limit mid-run: the finished file kept, the interrupted and unstarted ones skipped, no test process left', { skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const pids = path.join(scratch('rt-744-hang-'), 'pids');
  const result = await withStandIn(standIn(), () => run(ctxOf(repo(['lib/calc.mjs', 'lib/slow.mjs', 'lib/tools.mjs'])), { ...OPTIONS, budgetMs: 6000 }), { MUTATOR_FIXTURE_HANG: pids });
  assert.deepEqual(result.metrics, { files: 1, files_skipped: 2, sites: 4, killed: 2, survived: 1, uncovered: 1, ...profile(2, false) });
  assert.equal(result.findings.length, 1);
  assert.match(result.reason, /the limit was reached at lib\/slow\.mjs: it and 1 file after it skipped$/);
  const { givenMs, ...slow } = result.pending['lib/slow.mjs'];
  assert.deepEqual(slow, { kind: 'limit', reason: 'stopped by the limit' });
  assert.ok(givenMs > 0 && givenMs <= 6000, `the time the stopped file was given, which the ledger reads (#2474): ${givenMs}`);
  assert.equal(result.pending['lib/tools.mjs'].givenMs, undefined, 'a file never started was given nothing');
  const hung = fs.readFileSync(pids, 'utf8').trim().split('\n').map(Number);
  assert.equal(hung.length, 1, 'the blocked test started its own session');
  assert.deepEqual(hung.filter(alive), [], 'its detached child is gone');
  assert.deepEqual(marked(), [], 'no process of the run is left');
});

// protects: a Ctrl-C of the stage mid-mutation, whose kill of the adapter's group cannot reach mutator's own groups
test('#823 C8 the stage stopped from outside mid-run: mutator, its test sessions and their detached children stopped with it', { skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const pids = path.join(scratch('rt-823-hang-'), 'pids');
  const running = new Set();
  const hung = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').map(Number).filter(alive) : []);
  const pending = withStandIn(standIn(), () => runTool('mutator', { root: repo(['lib/calc.mjs', 'lib/slow.mjs']), lcov: [LCOV], running }), { MUTATOR_FIXTURE_HANG: pids });
  try {
    await settle(() => !(fs.existsSync(pids) && fs.readFileSync(pids, 'utf8').trim()), 120_000);
    assert.ok(marked().length > 1, 'mutator and its tests are running');
    for (const kill of running) kill();
    // An exiting process reads an empty environ before its stat says zombie: wait on both (#974).
    await settle(() => marked().length || hung().length, 60_000);
    assert.deepEqual(marked(), [], 'no process of the run is left');
    assert.deepEqual(hung(), []);
    assert.equal((await pending).ok, false);
  } finally {
    for (const pid of [...marked(), ...hung()]) {
      try {
        process.kill(Number(pid), 'SIGKILL');
      } catch {
        // Gone already: the restore below must still run.
      }
    }
    // Its environment (MUTATOR_FIXTURE_HANG, the stand-in's PATH) stays set until the run ends: #974
    for (const kill of running) kill();
    await pending.catch(() => {});
  }
});

// protects: C8 run under the system's own mutator stage passes and never kills that outer run (#1084)
test('#1084 C8 under an inherited mark: it passes, and the outer run carrying that mark is left alive', { skip: process.platform !== 'linux' && 'reads /proc' }, () => {
  const env = { ...process.env, [MARK]: `outer-${crypto.randomUUID()}` };
  delete env.NODE_TEST_CONTEXT;
  const outer = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env, stdio: 'ignore' });
  try {
    const c8 = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^#823 C8 ', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 240_000 });
    assert.equal(c8.status, 0, c8.stdout + c8.stderr);
    assert.match(c8.stdout, /# pass 1\n/);
    assert.ok(alive(outer.pid), 'the outer run is not killed');
  } finally {
    outer.kill('SIGKILL');
  }
});

// protects: the pinned tool itself: the overlay's subprocesses, a helper's test and the lane's environment each kill a mutant
test('#744 the pinned mutator over the fixture: every mutant its tests can notice killed, one survivor, the tree unchanged', { skip: !installed && 'mutator is not installed (the runner image has it)' }, async () => {
  const dir = repo(['lib/calc.mjs', 'lib/greet.mjs', 'lib/shapes.mjs', 'lib/tools.mjs']);
  const before = digest(dir);
  // Its budget is not the cap less this file's age, nor its input an earlier test's hang hook: #863
  const result = await withEnv({ RT_TEST_REAL_TOOLS: '', MUTATOR_FIXTURE_HANG: undefined }, () => run(ctxOf(dir), { ...OPTIONS, budgetMs: LIMIT_MS - RESERVE_MS }));
  assert.deepEqual(result.metrics, { files: 4, files_skipped: 0, sites: 8, killed: 6, survived: 1, uncovered: 1, ...profile(6), score_pct: 85.7 }, result.reason);
  assert.deepEqual(result.findings, [{ rule: RULE, severity: 'warning', file: 'lib/calc.mjs', line: 6, description: '> -> >= in isPositive' }]);
  assert.deepEqual(digest(dir), before);
});

test('#744 the pinned mutator stopped mid-run: the first file kept, no test process left', { skip: (!installed && 'mutator is not installed (the runner image has it)') || (process.platform !== 'linux' && 'reads /proc') }, async () => {
  // protects: the real tool's sessions, which it starts apart from its own group, stopped with it
  const pids = path.join(scratch('rt-744-hang-'), 'pids');
  const result = await withEnv({ MUTATOR_FIXTURE_HANG: pids }, () => run(ctxOf(repo(['lib/calc.mjs', 'lib/slow.mjs', 'lib/tools.mjs'])), { ...OPTIONS, budgetMs: 20_000 }));
  assert.deepEqual([result.metrics.files, result.metrics.files_skipped, result.metrics.survived], [1, 2, 1], result.reason);
  assert.deepEqual(fs.readFileSync(pids, 'utf8').trim().split('\n').map(Number).filter(alive), []);
  assert.deepEqual(marked(), []);
});

// protects: the system's own repository runs it beside crapper, in report mode
test('#744 on for the system in report mode', () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'ci/static/system-baseline/mutator.json'), 'utf8'));
  assert.deepEqual([baseline.tool, baseline.mode], ['mutator', 'report']);
});
