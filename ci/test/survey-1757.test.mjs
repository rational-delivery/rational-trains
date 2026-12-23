// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { COVERAGE_SCOPE, METRICS } from '../coverage.mjs';
import { summarise } from '../report.mjs';
import { drafts, journal, reportText, surveyStatic } from '../survey.mjs';
import { formatBaseline, parseBaseline, SURVEY_BASELINES } from '../static/ratchet.mjs';
import { runRow } from '../../quality/testRuns.mjs';
import { ANALYSIS_CLASSES } from '../../lib/seams/validate.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { TEST_CHECKOUT, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { copySystem } from './fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = productRoot();
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const DATE = '2026-10-30';

async function fixture() {
  const root = path.join(tmp('rt-survey-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/survey-product'), root, { recursive: true });
  copySystem(path.join(root, 'rational-trains'));
  git(root, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Survey Test'], ['user.email', 'survey@example.invalid'], ['commit.gpgsign', 'false']]) git(root, 'config', key, value);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'a repository nobody measured');
  return { root, survey: await import(pathToFileURL(path.join(root, 'rational-trains/ci/survey.mjs')).href) };
}

test('#1757 the fixture: every collector with its reason, the coverage figures, the report on a branch of its own', async () => {
  const { root, survey } = await fixture();
  const work = tmp('rt-survey-work-');
  const results = await survey.surveyStatic({ reportDir: work, local: true, has: () => false });
  const by = Object.fromEntries(results.map((r) => [r.tool, r]));
  assert.ok(results.length >= 8 && results.every((r) => r.status !== 'ok' && r.reason), 'nothing of the first product is installed here, and each says why');
  assert.ok(!by['rt-jscpd'] && !by['rt-max-lines'], "the system's own tools are not the product's");
  assert.deepEqual([by.eslint.status, by.eslint.reason], ['not applicable', 'the app (.) does not install eslint, eslint-plugin-sonarjs']);
  assert.deepEqual([by.osv.status, by.osv.reason], ['not applicable', 'osv-scanner not installed'], 'the npm lockfile is there: only the binary is missing');
  assert.deepEqual([by.gitleaks.status, by.gitleaks.reason], ['not applicable', 'the repository has no .gitleaks.toml; gitleaks not installed']);
  assert.equal(by.deps.status, 'did not run', 'the network is the cloud run’s (NOT_LOCAL)');

  const coverage = await survey.surveyCoverage({ dir: work, limitMs: 120_000 });
  assert.equal(coverage.exit, 0);
  assert.deepEqual(METRICS.map((m) => coverage.totals[m].pct), [75, 75, 50, 80]);

  const commit = git(root, 'rev-parse', '--short', 'HEAD');
  const head = git(root, 'rev-parse', 'HEAD');
  const g = survey.gitIn(root);
  const branch = survey.freeBranch(DATE, g);
  assert.equal(branch, `survey/${DATE}`);
  const list = survey.drafts(results, { dir: survey.DRAFT_DIR, date: DATE, commit });
  const report = survey.reportText({ date: DATE, commit, where: 'on this machine', results, coverage, drafts: list, branch, dir: survey.DRAFT_DIR, none: true });
  assert.match(report, /^\| osv \| not applicable \| osv-scanner not installed \|$/m);
  assert.match(report, /^\| eslint \| not applicable \| the app \(\.\) does not install eslint, eslint-plugin-sonarjs \|$/m);
  assert.match(report, /^\| coverage \| measured \| lines 75%, statements 75%, branches 50%, functions 80% \|$/m);
  assert.match(report, /^- `osv`: not applicable: osv-scanner not installed$/m);
  assert.match(report, /None: no collector ran\./);

  const at = survey.writeBranch({ branch, files: [[`${branch}/report.md`, report]], message: 'the survey', git: g });
  assert.equal(git(root, 'show', `${branch}:${branch}/report.md`), report.trim());
  assert.equal(git(root, 'rev-parse', `${at}^`), head, 'the branch starts at HEAD');
  assert.deepEqual([git(root, 'rev-parse', 'HEAD'), git(root, 'branch', '--show-current'), git(root, 'status', '--porcelain')], [head, 'main', ''], 'HEAD, the index and the working tree as they were');
  assert.equal(survey.freeBranch(DATE, g), `survey/${DATE}-2`);
  assert.throws(() => survey.writeBranch({ branch, files: [], message: 'again', git: g }));
  assert.equal(git(root, 'rev-parse', branch), at, 'a branch already there is never moved');

  const late = await survey.surveyCoverage({ dir: tmp('rt-survey-late-'), limitMs: 1 });
  assert.match(late.reason, /^timed out after /);
  assert.equal(survey.coverageLimitMs(), 20 * 60_000, 'RT_SURVEY_COVERAGE_MINUTES, 20 by default');
});

test("#2005 the cloud survey's static stage: run.mjs under RUN_SURVEY=1 over the fixture", async () => {
  const { root, survey } = await fixture();
  const staticDir = path.join(root, 'rational-trains/ci/static');
  for (const tool of ['deps', 'gitleaks', 'osv', 'semgrep']) {
    const file = path.join(staticDir, `${tool}.mjs`);
    const text = fs.readFileSync(file, 'utf8').replace('export async function run(', 'async function replaced(');
    fs.writeFileSync(file, `${text}\nexport async function run() { return { version: 'stand-in', findings: [{ rule: '${tool}-rule', file: 'suite.mjs', line: 1 }] }; }\n`);
  }
  const work = tmp('rt-survey-cloud-');
  const r = spawnSync(process.execPath, [path.join(staticDir, 'run.mjs'), '--report', work], { cwd: root, env: { ...process.env, RUN_SURVEY: '1' }, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const every = await survey.collectors();
  const tools = every.map((c) => c.tool);
  const first = every.filter((c) => !c.afterTests).map((c) => c.tool);
  assert.ok(first.length >= 8 && first.includes('deps'));
  assert.deepEqual([fs.readdirSync(path.join(work, SURVEY_BASELINES)).sort(), fs.readdirSync(path.join(work, 'static')).sort()], [tools, first].map((list) => list.map((t) => `${t}.json`)));
  const by = Object.fromEntries(first.map((t) => [t, JSON.parse(fs.readFileSync(path.join(work, 'static', `${t}.json`), 'utf8'))]));
  assert.deepEqual([by.deps.status, by.deps.mode, by.deps.total], ['ok', 'report', 1], 'a collector that ran is in report mode');
  assert.deepEqual([by.eslint.status, by.eslint.reason], ['not applicable', 'the app (.) does not install eslint, eslint-plugin-sonarjs']);
});

// protects: [2589-c07c4a] a repository nobody measured shown a list of tools that do not apply, and never what it does not measure
test('[2589-c07c4a] the report opens with the classes, each unmapped one under what to map first, with what it expects', async () => {
  const { root, survey } = await fixture();
  const write = (file, value) => (fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }), fs.writeFileSync(path.join(root, file), value));
  write('rational-trains/ci/static/quiet.mjs', "export const CLASSES = [{ class: 'secrets', metric: '*', unit: 'findings', direction: 'lower' }];\nexport async function run() { return { version: '1', findings: [] }; }\n");
  fs.appendFileSync(path.join(root, 'rational-trains.product.conf'), '\nRT_ANALYSIS_CLASSES=classes.json\n');
  write('classes.json', JSON.stringify({ patterns: { inapplicable: 'plain JavaScript' } }));
  const work = tmp('rt-survey-2589-');
  const script = `const survey = await import(${JSON.stringify(pathToFileURL(path.join(root, 'rational-trains/ci/survey.mjs')).href)});
const taken = await survey.surveyHere({ reportDir: ${JSON.stringify(work)}, has: () => false, limitMs: 120_000 });
console.log(survey.reportText({ ...taken, date: '${DATE}', commit: 'abc1234', where: 'on this machine', drafts: [], branch: 'survey/${DATE}', dir: 'b', none: true }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  const sections = r.stdout.split(/^(?=## )/m);
  assert.match(sections[1], /^## By class\n/, 'the first section');
  const cells = Object.fromEntries([...sections[1].matchAll(/^\| ([a-z-]+) \| ([a-z ]+) \| (.*) \|$/gm)].filter((m) => m[1] !== 'class').map((m) => [m[1], [m[2], m[3]]]));
  assert.deepEqual(Object.keys(cells), ANALYSIS_CLASSES.map((c) => c.id));
  assert.deepEqual([cells.secrets, cells.patterns], [['measured', 'quiet: 0 findings'], ['inapplicable', 'plain JavaScript']]);
  assert.deepEqual(cells.types, ['unmapped', 'typecheck: no typecheck script in package.json'], 'a check nobody declared is no reading a run would take');
  assert.deepEqual(cells.coverage, ['measured', 'the suite: lines 75%, statements 75%, branches 50%, functions 80%'], "the survey's own coverage measures the class where no tool did");
  assert.deepEqual(cells.duplication, ['unmapped', 'jscpd: the app (.) does not install jscpd, the repository has no .jscpd.json']);
  const first = sections[1].slice(sections[1].indexOf('### What to map first'));
  const unmapped = Object.keys(cells).filter((id) => cells[id][0] === 'unmapped');
  assert.ok(unmapped.length >= 6, r.stdout);
  assert.deepEqual([...first.matchAll(/^- `([a-z-]+)`, /gm)].map((m) => m[1]), unmapped);
  assert.match(first, /^- `duplication`, copied code: a figure, lower is better$/m);
  assert.match(survey.reportText({ date: DATE, commit: 'a', where: 'x', results: [], coverage: { reason: 'none' }, drafts: [], branch: 'b', dir: 'd', none: true }), /## By class\n\nNot read: /);
});

// protects: a generic collector that reads coverage (a system baseline beside it) dropped from a survey, or run before the LCOV exists
test('#741 both survey paths: the first pass, the coverage with its LCOV, then the AFTER_TESTS collector over it, every result kept', async () => {
  const { root, survey } = await fixture();
  const staticDir = path.join(root, 'rational-trains/ci/static');
  fs.copyFileSync(path.join(here, 'fixtures/static/after-tests/covers.mjs'), path.join(staticDir, 'covers.mjs'));
  fs.writeFileSync(path.join(staticDir, 'system-baseline/covers.json'), formatBaseline({ tool: 'covers', mode: 'report', rules: {}, reportOnly: {} }));
  fs.appendFileSync(path.join(root, 'suite.mjs'), "if (process.argv.includes('--coverage.reporter=lcovonly')) fs.writeFileSync(path.join(dir, 'lcov.info'), 'SF:suite.mjs\\nend_of_record\\n');\n");
  const tools = await survey.collectors();
  assert.deepEqual(tools.find((c) => c.tool === 'covers'), { tool: 'covers', fromPath: [], afterTests: true });
  assert.ok(!tools.some((c) => c.tool.startsWith('rt-')), 'SYSTEM_ONLY tools stay out');

  const work = tmp('rt-survey-741-');
  const { results, coverage } = await survey.surveyHere({ reportDir: work, has: () => false, limitMs: 120_000 });
  assert.equal(coverage.exit, 0);
  assert.ok(fs.existsSync(path.join(work, 'coverage/lcov.info')), 'the local coverage writes LCOV');
  const covers = results.find((r) => r.tool === 'covers');
  assert.deepEqual([covers.status, covers.rules['lcov-file'].places], ['ok', ['lcov.info']]);
  assert.deepEqual(fs.readdirSync(path.join(work, 'static')).sort(), tools.map((c) => `${c.tool}.json`).sort(), 'both passes are in the folder the report and the journal read');

  const cloud = tmp('rt-survey-741-cloud-');
  fs.mkdirSync(path.join(cloud, 'static'));
  const earlier = JSON.stringify({ tool: 'eslint', mode: 'report', status: 'not applicable', reason: 'the first pass' });
  fs.writeFileSync(path.join(cloud, 'static/eslint.json'), earlier);
  const afterTests = () => {
    const r = spawnSync(process.execPath, [path.join(staticDir, 'run.mjs'), '--report', cloud, '--after-tests'], { cwd: root, env: { ...process.env, RUN_SURVEY: '1' }, encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    return JSON.parse(fs.readFileSync(path.join(cloud, 'static/covers.json'), 'utf8'));
  };
  const none = afterTests();
  assert.deepEqual([none.status, none.reason], ['not applicable', 'no coverage on this run']);
  fs.mkdirSync(path.join(cloud, 'coverage'));
  fs.writeFileSync(path.join(cloud, 'coverage/lcov.info'), 'SF:suite.mjs\nend_of_record\n');
  const ran = afterTests();
  assert.deepEqual([ran.status, ran.total], ['ok', 1]);
  assert.deepEqual(fs.readdirSync(path.join(cloud, 'static')).sort(), [...tools.filter((t) => t.afterTests).map((t) => `${t.tool}.json`), 'eslint.json'].sort());
  assert.equal(fs.readFileSync(path.join(cloud, 'static/eslint.json'), 'utf8'), earlier, "the first pass's results stay");
});

test('#1757 drafts: every tool that ran at its counts in report mode, a baseline already there kept, fewest findings first', async () => {
  const dir = tmp('rt-survey-drafts-');
  const staticDir = path.join(dir, 'static');
  fs.mkdirSync(staticDir);
  const adapters = {
    found: "export async function run() { return { version: '1.0', findings: [{ rule: 'a', count: 3, file: 'x.js', line: 1 }, { rule: 'b' }] }; }",
    quiet: "export async function run() { return { version: '2.0', findings: [] }; }",
    kept: "export async function run() { return { findings: [{ rule: 'c' }] }; }",
    telemetry: "export const REPORT_ONLY = 'counted, never held'; export async function run() { return { findings: [{ rule: 'old' }] }; }",
    binary: "export const FROM_PATH = ['rt-survey-no-such-binary']; export async function run() { throw new Error('never started'); }",
    helper: 'export const NOT_AN_ADAPTER = true;',
  };
  for (const [tool, text] of Object.entries(adapters)) fs.writeFileSync(path.join(staticDir, `${tool}.mjs`), `${text}\n`);
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.mkdirSync(path.join(dir, 'baselines'));
  fs.writeFileSync(path.join(dir, 'baselines/kept.json'), JSON.stringify({ tool: 'kept', mode: 'enforce', rules: { c: 1 } }));

  const results = await surveyStatic({ reportDir: path.join(dir, 'report'), root: dir, staticDir, appDir: '.', local: true });
  assert.deepEqual(results.map((r) => [r.tool, r.status]), [['binary', 'not applicable'], ['found', 'ok'], ['kept', 'ok'], ['quiet', 'ok'], ['telemetry', 'ok']]);
  assert.equal(results[0].reason, 'rt-survey-no-such-binary not installed');

  const list = drafts(results, { root: dir, dir: 'baselines', date: DATE, commit: 'abc1234' });
  const found = parseBaseline(list.find((d) => d.tool === 'found').text, 'found');
  assert.deepEqual([found.mode, { ...found.rules }], ['report', { a: 3, b: 1 }]);
  assert.match(found.note, new RegExp(`draft of rt-survey's, ${DATE} at abc1234`));
  assert.deepEqual(list.find((d) => d.tool === 'kept'), { tool: 'kept', file: 'baselines/kept.json', kept: true });
  assert.ok(!list.some((d) => d.tool === 'binary'), 'a tool that did not run has no draft');

  const report = reportText({ date: DATE, commit: 'abc1234', where: 'on this machine', results, coverage: { reason: 'timed out after 20 min' }, drafts: list, branch: `survey/${DATE}`, dir: 'baselines', none: true });
  assert.match(report, /mode `report`: a pull request that merges the branch accepts them, with `RT_STATIC_BASELINES=baselines` in place of `none`/);
  assert.match(report, /^- `baselines\/found.json`: a 3, b 1$/m);
  assert.match(report, /^- `baselines\/kept.json`: the product has it already, and keeps it$/m);
  assert.match(report, /^- coverage: not measured: timed out after 20 min$/m);
  const first = report.split('## What to switch to enforce first')[1];
  assert.match(first, /^1\. `quiet`, 0 findings: enforcing it holds nothing back, and fails every new finding\n2\. `found`, 4 findings\n- `telemetry` stays in report: counted, never held$/m);
});

// protects: the survey and the stage disagreeing on what this machine has (#745: one onPath, the survey's `has` passed on)
test('#745 the survey and the stage read one onPath', async () => {
  const dir = tmp('rt-survey-745-');
  const staticDir = path.join(dir, 'static');
  fs.mkdirSync(staticDir);
  fs.writeFileSync(path.join(staticDir, 'scanner.mjs'), "export const FROM_PATH = ['rt-745-scanner'];\nexport async function run() { return { version: '1', findings: [] }; }\n");
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const survey = (has) => surveyStatic({ reportDir: path.join(dir, `report-${has()}`), root: dir, staticDir, appDir: '.', local: true, has });
  assert.deepEqual((await survey(() => true)).map((r) => [r.tool, r.status]), [['scanner', 'ok']]);
  assert.deepEqual((await survey(() => false)).map((r) => [r.status, r.reason]), [['not applicable', 'rt-745-scanner not installed']]);
  const { onPath } = await import('../static/on-path.mjs');
  assert.deepEqual([onPath('node'), onPath('rt-745-scanner')], [true, false]);
});

test("#1757 a survey's run: marked on its row and judged by its own report-mode baselines", () => {
  const row = runRow({ run: `${DATE}T10-00-00Z_main_abc1234_0a0b0c`, label: 'survey', verdict: 'PASSED', coverageBuild: true, survey: true, coverage: null });
  assert.deepEqual([row.label, row.survey, row.coverage_build], ['survey', true, true]);
  assert.equal(runRow({ run: 'r', verdict: 'PASSED' }).survey, null, 'null on every other run');
  assert.match(fs.readFileSync(path.join(systemRoot(), 'quality/views/test_runs_latest.sql'), 'utf8'), /LOGICAL_OR\(survey\) AS survey/);

  const dir = tmp('rt-survey-run-');
  fs.mkdirSync(path.join(dir, 'static'));
  fs.mkdirSync(path.join(dir, SURVEY_BASELINES));
  fs.writeFileSync(path.join(dir, SURVEY_BASELINES, 'found.json'), formatBaseline({ tool: 'found', mode: 'report', rules: {}, reportOnly: {} }));
  fs.writeFileSync(path.join(dir, 'static', 'found.json'), JSON.stringify({ tool: 'found', mode: 'report', status: 'ok', reason: null, version: '1', seconds: 1, total: 9, rules: { a: { count: 9, severity: null, places: [] } }, metrics: {} }));
  const s = summarise(dir, { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', VITEST_COVERAGE: '1', RUN_SURVEY: '1' }, { changed: null, release: false });
  assert.equal(s.survey, true);
  assert.deepEqual(s.staticAnalysis.tools.map((t) => [t.tool, t.mode, t.state, t.failed]), [['found', 'report', 'ok', false]]);
  assert.equal(summarise(dir, { VITEST_STATUS: '0' }, { changed: null, release: false }).survey, undefined, 'any other run is the summary it was');

  assert.match(fs.readFileSync(path.join(systemRoot(), 'ci/cloudbuild-tests.yaml'), 'utf8'), /'RUN_SURVEY=\$\{_SURVEY\}'/);
  const scope = [...fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8').matchAll(/'(--coverage\.(?:include|exclude)=[^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(scope, [...COVERAGE_SCOPE]);
  assert.match(fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8'), /limit=\(timeout -k 10 "\$\(\(survey_minutes \* 60\)\)"\)/);
});

// protects: a local survey with Google Cloud off answering "not written" and never reaching the SQLite journal
test('#269 a local survey with RT_GCP_PROJECT=none writes its run to the SQLite journal', () => {
  const work = tmp('rt-survey-269-');
  for (const dir of ['static', SURVEY_BASELINES]) fs.mkdirSync(path.join(work, dir));
  const home = tmp('rt-survey-269-home-');
  const url = (f) => JSON.stringify(pathToFileURL(path.join(systemRoot(), f)).href);
  const script = `import { journal } from ${url('ci/survey.mjs')};
import { query } from ${url('quality/journal.mjs')};
const said = await journal({ work: ${JSON.stringify(work)}, coverage: { exit: 0, totals: ${JSON.stringify(Object.fromEntries(METRICS.map((m) => [m, { pct: 50 }])))} }, branch: 'main', commit: 'abc1234' });
const rows = await query('SELECT run_id, label FROM test_runs', { token: 'sqlite' });
console.log(JSON.stringify({ said, rows }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: systemRoot(), env: { ...process.env, RT_GCP_PROJECT: 'none', HOME: home, RT_TEST_REAL_HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { said, rows } = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.match(said, /^written as \S+_main_abc1234_[0-9a-f]{6}$/);
  assert.deepEqual(rows, [{ run_id: said.slice('written as '.length), label: 'survey' }]);
});

// protects: [1818-6bbaa6] a local survey with no coverage read by freshness as a nightly coverage build for days
test('[1818-6bbaa6] a local survey with no coverage totals writes no coverage-build row, and says why', async () => {
  const work = tmp('rt-survey-1087-');
  const said = await journal({ work, coverage: { reason: "the suite is not Vitest's own", exit: null }, branch: 'main', commit: 'abc1234' });
  assert.equal(said, "not written (no coverage was measured: a survey's row is a coverage build, and freshness would count this one as the nightly's)");
  assert.deepEqual(fs.readdirSync(work), [], 'no summary for the journal was written');
});

test("#2015 a survey's limit set on the launcher's machine crosses the Cloud Build boundary", () => {
  const CLOUD_TEST = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8');
  const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
  const BUILD = fs.readFileSync(path.join(systemRoot(), 'ci/cloudbuild-tests.yaml'), 'utf8');
  const launcher = CLOUD_TEST.split('\n').filter((l) => /^survey_minutes=$|^if \[ "\$survey" = 1 \]; then survey_minutes=\$\(node \$rt\/lib\/settings\.mjs RT_SURVEY_COVERAGE_MINUTES\) \|\| exit 1; fi$/.test(l));
  assert.equal(launcher.length, 2, 'cloud-test.sh resolves the limit for a survey');
  const runner = RUN_TESTS.split('\n')
    .filter((l) => /^\s*survey_minutes=\$\(/.test(l))
    .map((l) => l.trim());
  assert.deepEqual(runner, ['survey_minutes=$(RT_SURVEY_COVERAGE_MINUTES=${RUN_SURVEY_MINUTES:-} node $rt/lib/settings.mjs RT_SURVEY_COVERAGE_MINUTES) || exit 1']);
  const home = tmp('rt-2015-home-');
  const rt = systemPrefix().replace(/\/$/, '') || '.';
  const sh = (code, env) => spawnSync('bash', ['-c', `set -uo pipefail\nrt=${rt}\n${code}`], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, [TEST_CHECKOUT]: process.env[TEST_CHECKOUT], ...env } });
  const across = (env, survey = 1) => {
    const launched = sh(`survey=${survey}\n${launcher.join('\n')}\nprintf '%s' "$survey_minutes"`, env);
    assert.equal(launched.status, 0, launched.stderr);
    const ran = sh(`${runner[0]}\nprintf '%s' "$survey_minutes"`, { RUN_SURVEY_MINUTES: launched.stdout });
    assert.equal(ran.status, 0, ran.stderr);
    return { launched: launched.stdout, ran: ran.stdout };
  };
  assert.deepEqual(across({ RT_SURVEY_COVERAGE_MINUTES: '25' }), { launched: '25', ran: '25' });
  fs.mkdirSync(path.join(home, `.config/${OLD_MACHINE_NAMES.dir}`), { recursive: true });
  fs.writeFileSync(path.join(home, `.config/${OLD_MACHINE_NAMES.dir}/dispatch.env`), 'RT_SURVEY_COVERAGE_MINUTES=7\n');
  assert.deepEqual(across({}), { launched: '7', ran: '7' });
  fs.rmSync(path.join(home, '.config'), { recursive: true });
  assert.deepEqual(across({}), { launched: '20', ran: '20' });
  assert.deepEqual(across({ RT_SURVEY_COVERAGE_MINUTES: '25' }, 0), { launched: '', ran: '20' });
  const refused = sh(`survey=1\n${launcher.join('\n')}\necho went-up`, { RT_SURVEY_COVERAGE_MINUTES: '30' });
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stdout, /went-up/);
  assert.match(CLOUD_TEST, /~_SURVEY_MINUTES=\$survey_minutes[~"]/);
  assert.match(BUILD, /- 'RUN_SURVEY_MINUTES=\$\{_SURVEY_MINUTES\}'/);
  assert.match(BUILD, /^ {2}_SURVEY_MINUTES: ''$/m);
  assert.doesNotMatch(BUILD, /- 'RT_SURVEY_COVERAGE_MINUTES/, 'the lanes never see the setting from the step');
});
