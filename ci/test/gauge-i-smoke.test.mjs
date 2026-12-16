// #842 Gauge I on stand-ins: Gauge II's removal of the core's JavaScript assumptions and Gauge III's targets are not run here.
// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV, PRODUCT_FACTS_ENV, REAL_ENV } from '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { main as carEvidence } from '../car-evidence.mjs';
import { github } from '../ci-status.mjs';
import { buildDiff } from '../../cloud-reviewer/lib/diff.mjs';
import { commentRule, lineKind } from '../../lib/line-kinds.mjs';
import { pathsIn } from '../../lib/product-paths.mjs';
import { tableProblems } from '../../lib/seams/validate.mjs';
import { rowsFor } from '../../quality/write-test-run.mjs';
import { treeSource, treeTests } from '../../train/queue-ci.mjs';
import { carLastRun, passedOnHead } from '../../train/queue-skip.mjs';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/gauge-i');
const TOOLS = ['uv', 'protoc', 'pytest', 'ruff', 'mypy', 'bandit'];
const BRANCH = 'feat/gauge-i';
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rt-gauge-i-${name}-`));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Gauge I', '-c', 'user.email=gauge@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** @type {string} */
let shop;
/** @type {string} */
let base;
/** @type {Record<string, string>} */
let env;
before(() => {
  const bin = scratch('bin');
  for (const tool of TOOLS) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec '${process.execPath}' '${path.join(FIXTURE, 'tools.mjs')}' ${tool} "$@"\n`, { mode: 0o755 });
  const outer = Object.entries(process.env).filter(([k, v]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|REPORTS_BUCKET$|BUILD_ID$)/.test(k) && !Object.hasOwn(PRODUCT_FACTS_ENV, k) && !(Object.hasOwn(REAL_ENV, k) && REAL_ENV[k] === v && !Object.hasOwn(NAMES_ENV, k)));
  env = { ...Object.fromEntries(outer), PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: scratch('home'), TMPDIR: scratch('tmp') };
  shop = path.join(scratch('checkout'), 'shop');
  fs.cpSync(path.join(FIXTURE, 'product'), shop, { recursive: true });
  copySystem(path.join(shop, 'rational-trains'), { tests: false, skip: (rel) => rel === 'quality/write-test-run.mjs' });
  for (const lane of ['ci', 'cloud-reviewer']) {
    fs.mkdirSync(path.join(shop, `rational-trains/${lane}/test`), { recursive: true });
    fs.writeFileSync(path.join(shop, `rational-trains/${lane}/test/a.test.mjs`), "import { test } from 'node:test';\ntest('a', () => {});\n");
  }
  git(shop, 'init', '-q', '-b', 'main');
  git(shop, 'add', '-A');
  git(shop, 'commit', '-q', '-m', 'the shop');
  base = git(shop, 'rev-parse', 'HEAD');
});

/** @param {string} script @param {string[]} args */
const system = (script, args) => spawnSync(process.execPath, [path.join(shop, 'rational-trains', script), ...args], { cwd: shop, env, encoding: 'utf8' });
const fact = (...args) => {
  const r = system('lib/product.mjs', args);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test("#454 the envelope: each of the shop's declarations holds its seam's table, and its static adapters dry-run on its tree", () => {
  // protects: a product's declarations refused, or trusted unchecked, before any seam reads them
  const read = (rel) => json(path.join(shop, rel));
  assert.deepEqual(tableProblems(read('.rational/lanes.json'), 'tests.schema.json', 'lanes'), []);
  assert.deepEqual(tableProblems(read('.rational/ci.json'), 'tests.schema.json', 'ci'), []);
  assert.deepEqual(tableProblems(read('.rational/types.json'), 'checks.schema.json', 'declaration'), []);
  for (const tool of ['bandit', 'pyprint']) {
    const r = system('lib/seams/validate.mjs', [`.rational/static/${tool}.json`, '--tree', path.join(FIXTURE, 'product')]);
    assert.equal(r.status, 0, `${tool}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /hold the envelope/);
  }
});

test("#457 #456 the runner's image: the shop's Dockerfile, its install over the declared inputs, a tag only they move, npm with no lockfile", () => {
  // protects: an image that keeps a stale install when uv.lock changes, or a Python product asked for a lockfile
  const image = () => {
    const out = scratch('runner');
    const r = system('ci/runner-tag.mjs', ['--stage', path.join(out, 'manifests'), '--dockerfile', path.join(out, 'Dockerfile')]);
    assert.equal(r.status, 0, r.stderr);
    return { tag: r.stdout.trim(), staged: fs.readdirSync(path.join(out, 'manifests')).sort(), lines: fs.readFileSync(path.join(out, 'Dockerfile'), 'utf8').trimEnd().split('\n') };
  };
  const first = image();
  assert.deepEqual(first.staged, ['pyproject.toml', 'uv.lock']);
  assert.deepEqual([first.lines[0], ...first.lines.slice(-3)], ['FROM python:3.12-slim', 'WORKDIR /app', 'COPY manifests/ ./', 'RUN uv sync --frozen']);
  const kept = Object.fromEntries(['app/jobs.py', 'uv.lock'].map((rel) => [rel, fs.readFileSync(path.join(shop, rel), 'utf8')]));
  try {
    fs.appendFileSync(path.join(shop, 'app/jobs.py'), '\n');
    assert.equal(image().tag, first.tag, 'the source is no input');
    fs.appendFileSync(path.join(shop, 'uv.lock'), '\n');
    assert.notEqual(image().tag, first.tag, 'a declared input is');
  } finally {
    for (const [rel, text] of Object.entries(kept)) fs.writeFileSync(path.join(shop, rel), text);
  }
  assert.equal(fact('--fact', 'prepareCommand'), 'uv run protoc --python_out=gen proto/shop.proto');
  assert.equal(system('ci/runner-tag.mjs', ['--manager']).stdout, 'npm\n');
});

/** In cloud-test.sh's order, then local-run.sh. @param {string} name @param {Record<string, string>} [extra] files in the upload only */
function cloudStep(name, extra = {}) {
  const box = scratch(name);
  const upload = path.join(box, 'extra');
  const context = path.join(box, 'flag-context.json');
  fs.writeFileSync(context, JSON.stringify({ base: { mergeBase: base } }));
  const materialized = system('ci/static/registry.mjs', ['--materialize', '--flag-context', context, '--record', path.join(upload, 'rational-trains/ci/static-adapters.json')]);
  assert.equal(materialized.status, 0, materialized.stderr);
  for (const [rel, text] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(upload, rel)), { recursive: true });
    fs.writeFileSync(path.join(upload, rel), text);
  }
  const packed = spawnSync('bash', ['-c', '. rational-trains/ci/lib.sh && pack_source "$0" "$1"', box, upload], { cwd: shop, env, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const facts = Object.fromEntries(['testCommand', 'testReport', 'testLanes', 'installCommand', 'lint', 'formatCheck', 'formatFix', 'typecheck', 'importRoots', 'gates'].map((key) => [key, fact('--fact', key)]));
  const run = {
    RUN_TEST_COMMAND: facts.testCommand, RUN_TEST_REPORT: facts.testReport, RUN_TEST_LANES: facts.testLanes, RUN_SYSTEM_LANES: fact('--system-lanes'), RUN_INSTALL_COMMAND: facts.installCommand,
    RUN_LINT: facts.lint, RUN_FORMAT_CHECK: facts.formatCheck, RUN_FORMAT_FIX: facts.formatFix, RUN_TYPECHECK: facts.typecheck, RUN_IMPORT_ROOTS: facts.importRoots, RUN_GATES: facts.gates,
    RUN_BRANCH: BRANCH, RUN_COMMIT: base, RT_GCP_PROJECT: 'none', RUN_APP_ENV_SECRET: 'none',
  };
  const reports = path.join(box, 'reports');
  const r = spawnSync('bash', [path.join(shop, 'rational-trains/ci/local-run.sh'), '--source', path.join(box, 'source.tgz'), '--reports', reports, '--run', name, '--checkout', shop], { cwd: shop, env: { ...env, ...run }, encoding: 'utf8', timeout: 180_000 });
  const report = path.join(reports, name);
  return { status: r.status, out: `${materialized.stdout}${r.stdout}${r.stderr}`, report, summary: fs.existsSync(path.join(report, 'summary.json')) ? json(path.join(report, 'summary.json')) : null };
}

test('#456 to #1197 the cloud step: installed, prepared, checked, tested and judged by what the shop declares, in one tree', () => {
  // protects: the done-when, every seam of the run walked together: a seam that only works alone fails here
  const run = cloudStep('gauge-i');
  const s = run.summary;
  assert.equal(run.status, 0, run.out);
  assert.equal(s?.verdict, 'PASSED', run.out);
  assert.match(run.out, /^== prepare: uv sync --frozen, exit 0 in \d+s$/m);
  assert.match(run.out, /^== prepare: uv run protoc --python_out=gen proto\/shop\.proto, exit 0 in \d+s, outputs: gen$/m);

  assert.deepEqual([s.suite, s.tests, s.files, s.junit.state], [{ command: 'cmd:uv run pytest -q tests/unit --junitxml=reports/unit.xml', report: 'junit-xml:pytest:reports/unit.xml', ran: true }, { total: 3, passed: 3, failed: 0, skipped: 0 }, { total: 2, failed: 0 }, 'read']);
  assert.match(fs.readFileSync(path.join(run.report, 'vitest.txt'), 'utf8'), /^scope: full$/m, 'the scope handed to the command');
  assert.deepEqual(s.productLanes.map((l) => [l.name, l.status, l.pass, l.fail, l.junit?.state]), [['slow', 0, 1, 0, 'read']]);
  assert.deepEqual(['lint', 'format', 'typecheck'].map((c) => [c, s[c].status, s[c].declared]), [['lint', 0, true], ['format', 0, true], ['typecheck', 0, true]]);
  assert.deepEqual([s.typecheck.errors, s.format.fix], [0, 'run `ruff format .` and commit the result']);

  const { adapters, tools } = s.staticAnalysis;
  assert.deepEqual([s.staticAnalysis.verdict, adapters.folder, adapters.revision, adapters.tools], ['PASSED', '.rational/static', base, ['bandit', 'pyprint']]);
  assert.deepEqual(tools.map((t) => [t.tool, t.state, t.version, t.total, t.baseline]), [['bandit', 'ok', '1.7.10', 4, 4], ['pyprint', 'ok', '1.0.0', 1, 1]]);
  assert.deepEqual(json(path.join(run.report, 'static/raw/bandit/bandit.sarif')), json(path.join(FIXTURE, '../seams/static/bandit.sarif')));

  const { files } = rowsFor({ report: run.report, recordedAt: '2026-11-18T00:00:00Z' });
  assert.deepEqual(files.map((f) => [f.suite ?? null, f.component, f.target, f.path, f.tests, f.status, f.commit]), [
    [null, 'shop', 'py3.12', 'tests/unit/test_auth.py', 2, 'passed', base],
    [null, 'shop', 'py3.12', 'tests/unit/test_jobs.py', 1, 'passed', base],
    ['slow', 'reports', 'py3.13', 'tests/slow/test_reports.py', 1, 'passed', base],
    ['reviewer', undefined, undefined, 'rational-trains/cloud-reviewer/test/a.test.mjs', 1, 'passed', base],
    ['ci', undefined, undefined, 'rational-trains/ci/test/a.test.mjs', 1, 'passed', base],
  ]);
});

test('#461 a branch that adds an adapter named rt-tsc fails the run, and the shop\'s own analysers still run', () => {
  // protects: a product's adapter replacing a system check by taking its name
  const decl = { ...json(path.join(shop, '.rational/static/bandit.json')), adapter: { id: 'rt-tsc', version: '1' } };
  const run = cloudStep('gauge-i-shadow', { '.rational/static/rt-tsc.json': JSON.stringify({ ...decl, spec: { ...decl.spec, tool: 'rt-tsc' } }) });
  const s = run.summary;
  assert.equal(run.status, 1, run.out);
  assert.deepEqual([s?.verdict, s.failedGates], ['FAILED', ['static']], run.out);
  const row = s.staticAnalysis.tools.find((t) => t.tool === 'rt-tsc');
  assert.deepEqual([row?.state, row?.failed], ['invalid', true]);
  assert.match(row.reason, /^\.rational\/static\/rt-tsc\.json takes a name no product's tool may/);
  assert.deepEqual(s.staticAnalysis.tools.filter((t) => t.state === 'ok').map((t) => t.tool), ['bandit', 'pyprint']);
});

test("#475 the review reads the shop's path classes at its base: generated and lock files named, a test after its source, a .pyi comment", () => {
  // protects: a Python product's generated code and lockfile shown to the reviewers, or its stub comments counted as code
  const review = path.join(scratch('review'), 'shop');
  git(path.dirname(review), 'clone', '-q', shop, review);
  const change = { 'tests/unit/test_jobs.py': 'def test_more():\n    assert True\n', 'gen/shop_pb2.py': 'class Order:\n    pass\n', 'uv.lock': '\n', 'app/jobs.py': '\n' };
  for (const [rel, text] of Object.entries(change)) {
    fs.mkdirSync(path.dirname(path.join(review, rel)), { recursive: true });
    fs.appendFileSync(path.join(review, rel), text);
  }
  git(review, 'add', '-A');
  git(review, 'commit', '-q', '-m', 'a car');
  const diff = buildDiff(review, base, 'HEAD');
  assert.deepEqual([diff.included, diff.skipped.sort()], [['app/jobs.py', 'tests/unit/test_jobs.py'], ['gen/shop_pb2.py', 'uv.lock']]);
  const stub = '# hand-written: protoc makes no stub';
  assert.deepEqual([lineKind(commentRule('app/shop.pyi', pathsIn(shop).comments), stub), lineKind(commentRule('app/shop.pyi', []), stub)], ['comment', 'code']);
});

const CANDIDATE = 'c0ffee'.padEnd(40, '0');

/** @param {Record<string, Record<string, string>>} reported sha → check → conclusion; check runs of every sha are listed for any sha asked */
function standInGitHub(reported) {
  const asked = new Set();
  const answer = (url) => {
    if (/\/actions\/runs\?head_sha=[0-9a-f]{40}&/.test(url)) return { total_count: 0, workflow_runs: [] };
    const [, sha, kind] = /commits\/([0-9a-f]{40})\/(status|check-runs)\?/.exec(url) ?? assert.fail(`not a commit's checks: ${url}`);
    asked.add(sha);
    if (kind === 'status') return { sha, total_count: 1, statuses: Object.entries(reported[sha] ?? {}).filter(([n]) => n === 'bandit').map(([context, state]) => ({ context, state, target_url: `https://ci.example/${context}` })) };
    const runs = Object.entries(reported).flatMap(([on, checks]) => Object.entries(checks).filter(([n]) => n !== 'bandit').map(([name, conclusion]) => ({ name, head_sha: on, status: 'completed', conclusion, html_url: `https://ci.example/${name}` })));
    return { total_count: runs.length, check_runs: runs };
  };
  return { asked, gh: (/** @type {string[]} */ args) => answer(args[1]) };
}

const fakeClock = () => {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms), pollMs: 30_000 };
};

test("#1198 #1193 the CI source: the shop's required checks green on the PR head are the car's evidence, which the queue's skip reads", async () => {
  // protects: a ci product's car read as passed on another commit's checks, or its evidence written where the queue never reads it
  const head = git(shop, 'rev-parse', 'HEAD');
  const evidence = async (reported) => {
    const { gh } = standInGitHub(reported);
    const cache = path.join(scratch('cache'), 'feat-gauge-i.json');
    const said = [];
    const code = await carEvidence([], {
      source: () => treeSource(shop),
      git: (args) => ({ 'branch --show-current': BRANCH, 'rev-parse HEAD': head })[args.join(' ')],
      prOf: () => ({ number: 1195, head }),
      host: (sha) => github(sha, { gh, repo: 'acme/shop' }),
      clock: fakeClock(),
      cacheOf: () => cache,
      writeRun: async () => ({ ok: true, runId: 'r' }),
      say: (line) => said.push(line),
    });
    const last = await carLastRun(BRANCH, { cacheFile: cache, queryImpl: async () => [], token: () => 't' });
    return { code, said, last };
  };
  const green = await evidence({ [head]: { 'pytest (3.12)': 'success', bandit: 'success', size: 'failure' } });
  assert.deepEqual([green.code, green.last?.verdict, passedOnHead(green.last, head)], [0, 'PASSED', true], green.said.join('\n'));
  const elsewhere = await evidence({ [head]: { bandit: 'success' }, [CANDIDATE]: { 'pytest (3.12)': 'success' } });
  assert.deepEqual([elsewhere.code, elsewhere.last?.verdict, passedOnHead(elsewhere.last, head)], [1, 'MISSING', false]);
});

test("#1194 the queue's CI step: the candidate published, its CI read on that SHA alone, and only green there lets the merge go on", async () => {
  // protects: the queue merging on the PR's earlier head's checks, or on a red required check beside an informational green
  const prHead = git(shop, 'rev-parse', 'HEAD');
  const queue = async (reported) => {
    const { asked, gh } = standInGitHub(reported);
    const pushed = [];
    const said = [];
    const sh = (cmd, args) => {
      if (cmd === 'git' && args[0] === 'push') return (pushed.push(args.at(-1)), '');
      if (cmd === 'gh' && args[0] === 'pr') return `${BRANCH}\n`;
      if (cmd === 'gh' && args[0] === 'api') return JSON.stringify(gh(args));
      return assert.fail(`the queue's step called ${cmd} ${args.join(' ')}`);
    };
    const run = { carHead: prHead, made: null, pushing: false };
    const step = (/** @type {string} */ name, /** @type {() => Promise<unknown>} */ fn) => fn();
    const read = () => treeSource(shop);
    const outcome = await treeTests({ read, cloudTests: () => assert.fail('a ci product takes no cloud run'), step, sh, pr: 1195, head: CANDIDATE, run, log: (line) => said.push(line), skipped: null, dryRun: false, clock: fakeClock() }).then(
      () => 'goes on to the merge',
      (error) => error.message,
    );
    return { outcome, asked: [...asked], pushed, candidate: run.candidate };
  };
  const green = await queue({ [CANDIDATE]: { 'pytest (3.12)': 'success', bandit: 'success' } });
  assert.deepEqual([green.outcome, green.asked, green.pushed, green.candidate], ['goes on to the merge', [CANDIDATE], [`HEAD:refs/heads/${BRANCH}`], { sha: CANDIDATE, ref: BRANCH }]);
  const earlier = await queue({ [prHead]: { 'pytest (3.12)': 'success' }, [CANDIDATE]: { bandit: 'success' } });
  assert.match(earlier.outcome, /^the candidate c0ffee000000, published on feat\/gauge-i, reads missing in the product's CI: /);
  const red = await queue({ [CANDIDATE]: { 'pytest (3.12)': 'failure', bandit: 'success', size: 'success' } });
  assert.match(red.outcome, /reads failed in the product's CI: .*pytest \(3\.12\) failure/);
});
