// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mergeParts } from '../merge-parts.mjs';
import { failedGatesOf, summaryLines, writeReport } from '../report.mjs';
import { classMatrix, classRecord, classesLine } from '../static/classes.mjs';
import { classesOnDisk, classesVerdict } from '../static/class-files.mjs';
import { formatBaseline, logLines, missingOnly, verdict } from '../static/ratchet.mjs';
import { productAdapters } from '../static/registry.mjs';
import { recordClasses, runStage } from '../static/run.mjs';
import { CLASSES as MUTATOR } from '../static/mutator.mjs';
import { secretsIn } from '../static/semgrep.mjs';
import { CLASS_STATE, saidOf } from '../../lib/seams/classes.mjs';
import { ANALYSIS_CLASSES, declarationProblems } from '../../lib/seams/validate.mjs';
import { GATE_NAMES, loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { checkDeployment, MARK } from '../../train/deployment.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TWELVE = ['mutation', 'coverage', 'complexity', 'boundaries', 'dependency-hygiene', 'vulnerabilities', 'secrets', 'patterns', 'duplication', 'dead-code', 'lint', 'types'];
const FOLDER = 'quality/analysers';
const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2589-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};
const read = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const served = (id, metric = '*', unit = 'findings', direction = 'lower') => ({ class: id, metric, unit, direction });
const by = (classes) => Object.fromEntries(classes.map((c) => [c.class, c]));

const FOUND = "export async function run() { return { version: '1', findings: [{ rule: 'r', file: 'a.x', line: 1 }], metrics: { files: 3, pct: 71.5 } }; }";
/** A stand-in tree: each tool's module text, its baseline's mode (null: none) and the classes it says it serves. */
function tree(tools, files = {}) {
  const root = scratch();
  const at = { root, staticDir: path.join(root, 'static'), baselineDir: [path.join(root, 'baseline')], reportDir: path.join(root, 'report'), appDir: '.' };
  for (const dir of [at.staticDir, at.baselineDir[0], at.reportDir]) fs.mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) write(path.join(root, name), text);
  for (const [tool, { classes, module = FOUND, mode = 'report' }] of Object.entries(tools)) {
    write(path.join(at.staticDir, `${tool}.mjs`), `${module}\nexport const CLASSES = ${JSON.stringify(classes)};\n`);
    if (mode) write(path.join(at.baselineDir[0], `${tool}.json`), formatBaseline({ tool, mode, rules: { r: 1 }, reportOnly: {} }));
  }
  return at;
}
const NO_ADAPTERS = { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] };
/** The stage over the tree, its record of the classes, then the verdict by the options given. */
async function ran(at, { adapters = NO_ADAPTERS, checks = [], has, ...judge } = {}) {
  await recordClasses(at.reportDir, { root: at.root, staticDir: at.staticDir, appDir: at.appDir, adapters, checks, ...(has ? { has } : {}) });
  await runStage({ ...at, adapters, changed: null, log: () => {}, limitMs: 20_000, ...(has ? { has } : {}) });
  return (options = {}) => verdict({ reportDir: at.reportDir, baselineDir: at.baselineDir, adapters, missing: 'warn', record: { classes: {}, problem: null }, ...judge, ...options });
}
const recorded = (classes) => ({ record: { classes, problem: null } });

// protects: [2589-cc6c61] a vendor's name, a tool's or a threshold becoming part of what a class means
test('[2589-cc6c61] the catalogue holds the twelve classes and nothing of a tool, and a declaration naming another is refused by name', () => {
  const catalogue = JSON.parse(read('lib/seams/analysis-classes.json'));
  assert.deepEqual([ANALYSIS_CLASSES.map((c) => c.id), catalogue.$defs.id.enum], [TWELVE, TWELVE]);
  for (const c of catalogue.classes) {
    assert.deepEqual(Object.keys(c), ['id', 'measures', 'result'], c.id);
    assert.ok(c.result.kind === 'count' ? !c.result.direction : ['lower', 'higher'].includes(c.result.direction), c.id);
    assert.doesNotMatch(JSON.stringify(c), /\d/, `${c.id} holds no figure`);
    for (const tool of [...GATE_NAMES.tools, ...GATE_NAMES.system, 'clippy', 'cargo', 'sonar']) assert.ok(!JSON.stringify(c).toLowerCase().includes(tool), `${c.id} names ${tool}`);
  }
  const declaration = (classes) => ({ contract: 1, kind: 'declaration', seam: 'static', adapter: { id: 'clippy', version: '1' }, invoke: { profile: 'command', argv: ['clippy'] }, enforcement: 'enforce', spec: { tool: 'clippy', format: 'findings', classes } });
  assert.deepEqual(declarationProblems(declaration([{ ...served('lint'), pin: '1.83.0' }])), []);
  const [fuzz] = declarationProblems(declaration([served('fuzzing')]));
  assert.match(fuzz, /^\$\.spec\.classes\[0\]\.class: "fuzzing", not one of "mutation", /);
  assert.match(declarationProblems(declaration([{ class: 'lint' }])).join('\n'), /classes\[0\]\.metric: missing\n.*unit: missing\n.*direction: missing/);
  const root = scratch();
  fs.mkdirSync(path.join(root, '.git'));
  write(path.join(root, FOLDER, 'clippy.json'), declaration([served('fuzzing')]));
  assert.match(productAdapters({ root, folder: FOLDER, record: null, git: () => Buffer.from('') }).tools.get('clippy').refused, /"fuzzing", not one of/);
});

// protects: [2589-53ffdf] a product's tool read under a shipped tool's name because the core knows no other
test("[2589-53ffdf] a product's declared tools fill their classes, one tool two classes and two tools one class, each figure with its unit", async () => {
  const at = tree({}, { [`${FOLDER}/lib/adapter.mjs`]: fs.readFileSync(path.join(here, 'fixtures/seams/adapter.mjs'), 'utf8') });
  fs.mkdirSync(path.join(at.root, '.git'));
  const answers = {
    clippy: { rules: { style: { count: 7 }, complexity: { count: 2 } }, metrics: {}, classes: [{ ...served('lint'), pin: '1.83.0' }, served('complexity', 'complexity')] },
    tarpaulin: { rules: {}, metrics: { lines_bp: 8123 }, classes: [served('coverage', 'lines_bp', 'basis points', 'higher')] },
    grcov: { rules: {}, metrics: { lines_pct: 80.5 }, classes: [served('coverage', 'lines_pct', '%', 'higher')] },
  };
  for (const [tool, { rules, metrics, classes }] of Object.entries(answers)) {
    const total = Object.values(rules).reduce((n, r) => n + r.count, 0);
    write(path.join(at.root, FOLDER, `lib/${tool}.json`), { kind: 'result', seam: 'static', tool: { version: '1', config: null }, state: 'passed', payload: { rules, total, metrics } });
    write(path.join(at.root, FOLDER, `${tool}.json`), { contract: 1, kind: 'declaration', seam: 'static', adapter: { id: tool, version: '1' }, invoke: { profile: 'command', argv: [process.execPath, './lib/adapter.mjs', `./lib/${tool}.json`] }, enforcement: 'enforce', spec: { tool, format: 'findings', classes } });
    write(path.join(at.baselineDir[0], `${tool}.json`), formatBaseline({ tool, mode: 'report', rules: {}, reportOnly: {} }));
  }
  const digest = 'a'.repeat(40);
  const adapters = productAdapters({ root: at.root, folder: FOLDER, record: null, git: () => Buffer.from(`${digest}\n${digest}\n`) });
  const v = (await ran(at, { adapters }))();
  const c = by(v.classes);
  assert.deepEqual([c.lint.state, c.lint.reason, c.lint.tools[0].pin], ['measured', 'clippy: 9 findings', '1.83.0']);
  assert.deepEqual([c.complexity.state, c.complexity.reason], ['measured', 'clippy: 2 findings']);
  assert.deepEqual([c.coverage.state, c.coverage.reason], ['measured', 'grcov: 80.5%; tarpaulin: 8123 basis points']);
  assert.deepEqual(c.coverage.tools.flatMap((t) => t.readings), [{ metric: 'lines_pct', value: 80.5, unit: '%', direction: 'higher' }, { metric: 'lines_bp', value: 8123, unit: 'basis points', direction: 'higher' }]);
  assert.deepEqual(saidOf(c.coverage.reason), [{ tool: 'grcov', said: '80.5%' }, { tool: 'tarpaulin', said: '8123 basis points' }], 'the reason the journal keeps gives each tool back');
  assert.equal(v.classes.filter((x) => x.state === 'unmapped').length, 9);
});

const SIX = {
  quiet: { classes: [served('lint'), served('coverage', 'pct', '%', 'higher')] },
  elsewhere: { classes: [served('duplication')], module: `export const FROM_ROOT = ['.nothing.yml'];\n${FOUND}` },
  fresh: { classes: [served('dead-code')], mode: null },
  broken: { classes: [served('types')], module: "export async function run() { throw new Error('the compiler; it broke'); }" },
  slow: { classes: [served('patterns')], module: 'export const LIMIT_MS = 400;\nexport async function run() { await new Promise((r) => setTimeout(r, 60_000)); }' },
};

// protects: [2589-797af9] a class whose tool never ran read as anything but why it did not
test('[2589-797af9] each of the six states on a stand-in tree, and only the record makes a class inapplicable', async () => {
  const v = (await ran(tree(SIX), recorded({ secrets: { inapplicable: 'no secret can be in it; it is public' } })))();
  const c = by(v.classes);
  assert.deepEqual([c.lint.state, c.lint.reason, c.coverage.reason], ['measured', 'quiet: 1 finding', 'quiet: 71.5%']);
  assert.deepEqual([c.duplication.state, c.duplication.reason], ['unmapped', 'elsewhere: the repository has no .nothing.yml'], 'a tool turned away never makes its class inapplicable');
  assert.deepEqual([c.boundaries.state, c.boundaries.reason, c.boundaries.tools], ['unmapped', 'no tool declares it', []]);
  assert.deepEqual([c.secrets.state, c.secrets.reason], ['inapplicable', 'no secret can be in it; it is public']);
  assert.deepEqual([c['dead-code'].state, c['dead-code'].reason], ['awaiting first reading', 'fresh: it has no baseline, so no run reads it']);
  assert.deepEqual([c.types.state, c.types.reason], ['failed to run', 'broken: the compiler, it broke']);
  assert.deepEqual([c.patterns.state, c.patterns.reason], ['out of budget', 'slow: timed out after 0 s']);
  assert.ok(v.classes.every((x) => Object.values(CLASS_STATE).includes(x.state)));
  assert.equal(classesLine(v.classes), 'classes: 2 measured, 6 unmapped (mutation, complexity, boundaries, dependency-hygiene, vulnerabilities, duplication), 1 awaiting first reading (dead-code), 1 failed to run (types), 1 out of budget (patterns), 1 inapplicable');
});

// protects: [2589-797af9] one tool's failure hiding another's reading, or a class read as due where its tool waits for a coverage build
test('[2589-797af9] several tools: one reading measures the class; none, the worst says why; a tool that waits for the tests is mapped, never failed', () => {
  const tools = ['a', 'b'].map((tool) => ({ tool, classes: [served('lint')] }));
  const state = (...rows) => by(classMatrix({ tools, rows })).lint.state;
  const [ok, late, broke] = [{ state: 'ok', total: 3 }, { state: 'did not run', cause: 'timed out', reason: 'late' }, { state: 'unavailable', reason: 'gone' }];
  assert.equal(state({ tool: 'a', ...ok }, { tool: 'b', ...broke }), 'measured');
  assert.equal(state({ tool: 'a', ...late }, { tool: 'b', ...broke }), 'failed to run');
  assert.equal(state({ tool: 'a', ...late }, { tool: 'b', ...late }), 'out of budget');
  assert.equal(state({ tool: 'a', state: 'off' }, { tool: 'b', state: 'off' }), 'unmapped', 'a switched-off tool serves nothing');
  const waits = (row, t = {}) => by(classMatrix({ tools: [{ tool: 'crap', classes: [served('coverage')], waits: true, ...t }], rows: [{ tool: 'crap', state: 'not applicable', reason: 'no coverage on this run', notDue: true, ...row }] })).coverage;
  assert.deepEqual([waits().state, waits().reason], ['mapped', 'crap: no coverage on this run']);
  assert.deepEqual([waits({}, { missing: 'crap' }).state, waits({}, { missing: 'crap' }).reason], ['unmapped', 'crap: not installed on this machine: crap']);
  assert.equal(waits({ notDue: undefined, reason: 'the changed lines are not known' }).state, 'failed to run', 'asked, and it could not look');
  assert.equal(waits({ state: 'did not run', reason: 'crap broke' }).state, 'failed to run');
});

// protects: [2589-629fd0] a green class nothing measured, the defect of #2589
test('[2589-629fd0] no class is measured from an empty set: no tool, a tool that read no file, a figure the tool did not give', async () => {
  assert.ok(classMatrix({ tools: [], rows: [] }).every((c) => c.state === 'unmapped'));
  const empty = "export async function run() { return { version: '1', findings: [], metrics: { files: 0 } }; }";
  const bare = "export async function run() { return { version: '1', findings: [], metrics: { files: 4 } }; }";
  const c = by((await ran(tree({ nothing: { classes: [served('lint'), served('types')], module: empty }, bare: { classes: [served('coverage', 'pct', '%', 'higher'), served('patterns')], module: bare } })))().classes);
  assert.deepEqual([c.lint.state, c.lint.reason, c.types.state], ['awaiting first reading', 'nothing: it read no file', 'awaiting first reading']);
  assert.deepEqual([c.coverage.state, c.coverage.reason], ['awaiting first reading', 'bare: it gave no pct']);
  assert.deepEqual([c.patterns.state, c.patterns.reason], ['measured', 'bare: 0 findings'], 'a tool that read files and found nothing did measure');
});

// protects: [2589-629fd0] a rule switched off, misnamed or not counted read as clean, so a required class passes a release unread
test('[2589-629fd0] a rule is read only from the result itself: one it does not name is no 0, not even where the baseline names it', async () => {
  const asked = [served('complexity', 'complexity'), served('dependency-hygiene', 'outdated', 'packages')];
  const module = (findings) => `export async function run() { return { version: '1', findings: ${JSON.stringify(findings)}, metrics: { files: 3 } }; }`;
  const at = tree({ off: { classes: asked, module: module([{ rule: 'other', file: 'a' }]) } });
  write(path.join(at.baselineDir[0], 'off.json'), formatBaseline({ tool: 'off', mode: 'report', rules: { outdated: 4 }, reportOnly: {} }));
  const judge = await ran(at, recorded({ complexity: { required: true }, 'dependency-hygiene': { required: true } }));
  const v = judge({ release: true });
  assert.ok(v.tools[0].rules.some((r) => r.rule === 'outdated' && r.count === 0), 'the ratchet adds the rule its baseline names');
  const said = (id) => ((c) => [c.state, c.reason, c.failed])(by(v.classes)[id]);
  assert.deepEqual([said('complexity'), said('dependency-hygiene')], [['awaiting first reading', 'off: it gave no complexity', true], ['awaiting first reading', 'off: it gave no outdated', true]]);
  const clean = by((await ran(tree({ clean: { classes: asked, module: module([{ rule: 'complexity', count: 0 }, { rule: 'outdated', count: 0 }]) } })))().classes);
  assert.deepEqual([clean.complexity.reason, clean['dependency-hygiene'].reason], ['clean: 0 findings', 'clean: 0 packages'], 'a tool that looked and found nothing says so with a 0');
  const secrets = (run) => secretsIn(run, [{ rule: 'generic.secrets.x' }, { rule: 'javascript.y' }]);
  for (const run of [['generic/secrets/security'], ['generic/secrets'], ['generic/secrets/'], ['generic'], ['javascript/lang', 'generic/secrets/gitleaks/a.yaml']]) assert.deepEqual(secrets(run), { secrets: 1 }, run.join());
  for (const run of [['javascript/lang'], ['generic/visual'], ['generic/secrets-like']]) assert.deepEqual(secrets(run), {}, "semgrep's secrets are a figure only where a secret rule ran");
});

// protects: [2589-53ffdf] a product whose lint is its own command read as unmapped, or a crashed one as measured
test("[2589-53ffdf] the app's lint and type check serve their classes by their exit and their count", async () => {
  const at = tree({});
  const checks = [{ name: 'lint', run: 'cmd:cargo clippy' }, { name: 'format', run: 'cmd:x' }, { name: 'typecheck', run: 'absent:RT_TYPECHECK=none' }];
  const judge = await ran(at, { checks });
  const put = (name, status, text = '') => (write(path.join(at.reportDir, `${name}.status`), `${status}\n`), write(path.join(at.reportDir, `${name}.txt`), text));
  assert.deepEqual([by(judge().classes).types.state, by(judge().classes).types.reason], ['unmapped', 'typecheck: RT_TYPECHECK=none'], 'a check the app does not declare is no check a run would run');
  const read2 = () => ((c) => [c.lint.state, c.lint.reason])(by(judge().classes));
  assert.deepEqual(read2(), ['mapped', 'lint: every run runs it, and this was none'], 'a stage started by hand has no check beside it');
  write(path.join(at.reportDir, 'checks.json'), [{ name: 'lint', declared: true }]);
  put('typecheck', 'absent');
  put('lint', 0);
  assert.deepEqual(read2(), ['measured', 'lint: passed, nothing counted']);
  assert.deepEqual([by(judge().classes).types.state, by(judge().classes).types.reason], ['unmapped', 'typecheck: RT_TYPECHECK=none']);
  put('lint', 127, 'cargo: not found');
  assert.deepEqual(read2(), ['failed to run', 'lint: it exited 127 and counted nothing']);
  write(path.join(at.reportDir, 'checks.json'), [{ name: 'lint', declared: true, count: '^error' }]);
  put('lint', 101, 'error: a\nerror: b\n');
  assert.deepEqual(read2(), ['measured', 'lint: 2 findings']);
});

// protects: [2589-26bd8f] a required class nothing measured passing a gate or a release unsaid, or one not required failing a run
test('[2589-26bd8f] a required class not measured is named under warn, fails a car under fail and a release under either; every tool reads as before', async () => {
  const judge = await ran(tree(SIX));
  const required = recorded({ duplication: { required: true }, lint: { required: true }, types: { required: true } });
  const plain = judge();
  assert.equal(plain.verdict, 'PASSED');
  const warned = judge({ ...required, missing: 'warn' });
  assert.deepEqual([warned.verdict, warned.classes.filter((c) => c.failed)], ['PASSED', []]);
  assert.match(logLines(warned)[0], /; required and not measured: duplication \(unmapped\), types \(failed to run\)$/);
  const failed = judge({ ...required, missing: 'fail' });
  assert.deepEqual([failed.verdict, failed.classes.filter((c) => c.failed).map((c) => c.class)], ['FAILED', ['duplication', 'types']]);
  assert.match(logLines(failed)[0], /types \(failed to run\), which fails the run$/);
  for (const missing of ['warn', 'fail']) assert.equal(judge({ ...required, release: true, missing }).verdict, 'FAILED', `a release under ${missing}`);
  assert.equal(judge({ missing: 'fail', ...recorded({ lint: { required: true } }) }).verdict, 'PASSED', 'a measured one holds nothing');
  assert.deepEqual([warned.tools, failed.tools], [plain.tools, plain.tools], "every tool's row as before");
  const gates = (staticAnalysis) => failedGatesOf({ suite: { ran: false }, vitestStatus: null, wroteReport: false, lint: { status: 0 }, format: { present: false }, typecheck: { status: 0 }, typing: null, reviewer: { present: false }, ci: { present: false }, productLanes: null, staticAnalysis, gates: 'tests lint' });
  assert.deepEqual([gates(failed), gates(warned)], [['static'], []], 'a class required by name holds whatever RT_GATES leaves out');
  assert.equal(missingOnly({ verdict: 'FAILED', onlyStaticFailed: true, staticAnalysis: failed }), null);
});

// protects: [2589-26bd8f] a required class only a coverage build reads failing every car, or passing the build that could not read it
test('[2589-26bd8f] a class whose tool waits for the tests holds nothing on a run with no coverage, and is held where the tool could not look', async () => {
  const waits = (answer) => ({ mutate: { classes: [served('mutation', 'pct', '%', 'higher')], module: `export const AFTER_TESTS = 'it reads the LCOV';\nexport async function run() { return ${JSON.stringify(answer)}; }` } });
  const judged = async (answer, lcov) => {
    const at = tree(waits(answer));
    const judge = await ran(at, recorded({ mutation: { required: true } }));
    await runStage({ ...at, adapters: NO_ADAPTERS, changed: null, log: () => {}, afterTests: true, lcov });
    const c = by(judge({ release: true }).classes).mutation;
    return [c.state, c.reason, c.failed];
  };
  assert.deepEqual(await judged({}, []), ['mapped', 'mutate: no coverage on this run', false]);
  assert.deepEqual(await judged({ notApplicable: 'no source file changed', notDue: true }, ['lcov.info']), ['mapped', 'mutate: no source file changed', false]);
  assert.deepEqual(await judged({ notApplicable: 'the changed lines are not known' }, ['lcov.info']), ['failed to run', 'mutate: the changed lines are not known', true]);
  const mutated = (metrics) => by(classMatrix({ tools: [{ tool: 'mutator', classes: MUTATOR, waits: true }], rows: [{ tool: 'mutator', state: 'ok', total: 0, rules: {}, metrics: { caught: 0, survived: 0, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'changed', complete: !metrics.files_skipped, baseline: 'passed', ...metrics } }] })).mutation;
  assert.deepEqual([mutated({ files: 1, sites: 5, uncovered: 5 }).state, mutated({ files: 1, sites: 5, uncovered: 5 }).reason], ['measured', 'mutator: no score of the changed files (no mutant ran), caught 0, survived 0, unviable 0, timed out 0, skipped 0, failed 0, 5 uncovered sites'], 'no test reaches any site: that is the reading, with no score');
  assert.equal(mutated({ files: 1, files_skipped: 2, sites: 0 }).state, 'awaiting first reading', 'files left over, and none finished with a site');
});

// protects: [2589-26bd8f] a stage that died before it recorded anything, or a record nobody can read, passing a required class
test('[2589-26bd8f] a required class fails where the stage left no record, not in a part whose stage is another\'s; a broken record fails the run', () => {
  const reportDir = scratch();
  const judge = (options = {}) => verdict({ reportDir, baselineDir: [], adapters: NO_ADAPTERS, missing: 'fail', noBaselines: false, ...options });
  assert.equal('classes' in judge({ record: { classes: {}, problem: null } }), false);
  const lost = judge(recorded({ lint: { required: true } }));
  assert.deepEqual([lost.verdict, by(lost.classes).lint.reason], ['FAILED', 'static-stage: it left no record of its tools']);
  write(path.join(reportDir, 'part.json'), { part: 2, parts: 2 });
  assert.equal('classes' in judge(recorded({ lint: { required: true } })), false, 'the merge judges it');
  const root = scratch();
  const problem = (value) => (write(path.join(root, 'classes.json'), value), classRecord(root, 'classes.json').problem);
  assert.equal(problem({ lint: { required: true }, types: { inapplicable: 'no types in it' } }), null);
  assert.match(problem({ fuzzing: { required: true } }), /fuzzing is no analysis class/);
  for (const own of [{ inapplicable: ' ' }, { required: false }, { required: true, inapplicable: 'x' }, 'no']) assert.match(problem({ lint: own }), /lint is neither/);
  assert.match(problem('{'), /classes\.json cannot be read as JSON/);
  assert.match(classRecord(root, 'gone.json').problem, /ENOENT/);
  assert.deepEqual([classRecord(root, 'none'), classRecord(root, null)], [{ classes: {}, problem: null }, { classes: {}, problem: null }]);
  const refused = judge({ record: classRecord(root, 'gone.json') });
  assert.deepEqual([refused.verdict, refused.counts.classRecord], ['FAILED', 1]);
  assert.match(logLines(refused).join('\n'), /RT_ANALYSIS_CLASSES refused\n(.*\n)*!! RT_ANALYSIS_CLASSES: gone\.json cannot be read/);
});

// protects: [2589-5a3a55] a run that measured nothing by class and does not say so where its reader looks first
test('[2589-5a3a55] summary.json carries the classes, the log one line of them, and the Static analysis section opens with the table', async () => {
  const at = tree(SIX);
  await ran(at);
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'vitest']) write(path.join(at.reportDir, `${name}.txt`), '');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', VITEST_STATUS: '0', SUITE_COMMAND: 'test', SUITE_REPORT: 'none', RT_STATIC_MISSING: 'fail' };
  writeReport(at.reportDir, env, { baselineDir: at.baselineDir, adapters: NO_ADAPTERS, changed: null, release: false, typingContext: null, record: { classes: { duplication: { required: true } }, problem: null } });
  const summary = JSON.parse(fs.readFileSync(path.join(at.reportDir, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.staticAnalysis.classes.map((c) => c.class), TWELVE);
  const own = by(summary.staticAnalysis.classes).duplication;
  assert.deepEqual([own.state, own.required, own.failed, own.reason], ['unmapped', true, true, 'elsewhere: the repository has no .nothing.yml']);
  assert.deepEqual([summary.verdict, summary.failedGates], ['FAILED', ['static']]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(at.reportDir, 'static-verdict.json'), 'utf8')).classes, summary.staticAnalysis.classes, 'the store reads the same');
  const line = classesLine(summary.staticAnalysis.classes);
  assert.ok(summaryLines(summary).includes(`   STATIC ${line}`));
  const log = logLines(verdict({ reportDir: at.reportDir, baselineDir: at.baselineDir, adapters: NO_ADAPTERS, missing: 'warn' }));
  assert.match(log[0], /^== static analysis: /);
  assert.match(log[1], /^ {3}classes: \d measured, /, 'under the verdict');
  const html = fs.readFileSync(path.join(at.reportDir, 'report.html'), 'utf8');
  const section = html.slice(html.indexOf('<h2>Static analysis</h2>') + '<h2>Static analysis</h2>'.length).trimStart();
  assert.ok(section.startsWith('<h3>By class</h3>'), section.slice(0, 80));
  assert.match(section, /<td>duplication \(required\)<\/td><td class="bad">unmapped, which fails the run<\/td><td><code>elsewhere<\/code>: the repository has no \.nothing\.yml<\/td>/);
  assert.match(section, /<td>lint<\/td><td>measured<\/td><td><code>quiet<\/code>: 1 finding<\/td>/);
});

const ITEM = 'the analysis classes (RT_ANALYSIS_CLASSES)';
/** The item's line of the whole check, every other one refused what it asks for. @param {string} root */
const itemOf = async (root) => {
  const home = scratch();
  const refuse = () => {
    throw new Error('not asked here');
  };
  const io = { env: { HOME: home, RT_GCP_PROJECT: 'none' }, root, home, codeRoot: root, has: () => false, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gh: () => null, gcloud: () => null }, gh: refuse, run: () => null, query: async () => refuse(), secret: refuse, httpStatus: async () => 0, codexSandbox: () => ({ ok: true }) };
  return String((await checkDeployment(io)).lines.find((l) => l.includes(ITEM)));
};

// protects: [2589-d4a4e9] an installed repository that measures nothing passing its health check without a word
test("[2589-d4a4e9] the deployment check's item is ⚠️ on the blank product, naming its classes, and ✅ on this repository's own tree", async () => {
  const blank = path.join(scratch(), 'blank');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), blank, { recursive: true });
  const said = await itemOf(blank);
  assert.ok(said.trimStart().startsWith(MARK.warn), said);
  assert.match(said, /unmapped: mutation, coverage, .*lint, types; node .*ci\/survey\.mjs measures/);
  const at = (root) => ({ root, settings: loadSettings({ env: {}, root, repoRoot: root }) });
  const elsewhere = by((await classesOnDisk(at(blank))).classes);
  assert.equal(elsewhere.mutation.state, 'awaiting first reading', 'where the runs are in an image, every shipped tool is there');
  write(path.join(blank, 'classes.json'), { mutation: { inapplicable: 'no code yet' }, lint: { required: true } });
  fs.appendFileSync(path.join(blank, 'rational-trains.product.conf'), '\nRT_ANALYSIS_CLASSES=classes.json\n');
  assert.match((await classesVerdict({ ...at(blank), has: () => false })).note, /^unmapped: coverage, /);
  write(path.join(blank, 'classes.json'), { mutaton: { required: true } });
  const refused = await classesVerdict(at(blank));
  assert.equal(refused.ok, false);
  assert.match(refused.note, /^RT_ANALYSIS_CLASSES refused: classes\.json: mutaton is no analysis class/);
  write(path.join(blank, 'classes.json'), {});
  write(path.join(blank, FOLDER, 'clippy.json'), '{');
  fs.mkdirSync(path.join(blank, '.git'));
  fs.appendFileSync(path.join(blank, 'rational-trains.product.conf'), `RT_STATIC_ADAPTERS=${FOLDER}\n`);
  assert.match((await classesVerdict(at(blank))).note, /^quality\/analysers\/clippy\.json .*; unmapped: /, 'a declaration nobody can read is said, or its class would only read unmapped');

  const root = systemRoot();
  const own = await classesOnDisk(at(root));
  assert.deepEqual([own.problem, own.classes.filter((c) => c.state !== 'mapped')], [null, []], 'every class of the factory has a tool with a baseline, and none is read as measured from the files');
  assert.deepEqual(await classesVerdict(at(root)), { ok: true, note: '12 mapped' });
  const lacking = by((await classesOnDisk({ ...at(root), has: (bin) => bin !== 'gitleaks' && bin !== 'osv-scanner' })).classes);
  assert.deepEqual([lacking.vulnerabilities.state, lacking.vulnerabilities.reason], ['failed to run', 'osv: not installed on this machine: osv-scanner'], 'where the runs are on this machine, a tool it lacks is said');
});

const row = (tool, kind, o) => ({ tool, kind, rule: `(${kind})`, mode: null, ...o });
// protects: [2589-61503f] the page saying what a Rust lint looks for by ESLint's name, or a number with no unit
test('[2589-61503f] the Factory Center shows the matrix with each unit beside its number, the unmapped amber and first, a tool said by its classes', () => {
  const findings = [
    row('lint', 'class', { status: 'measured', reason: 'clippy: 9 findings' }),
    row('coverage', 'class', { status: 'measured', reason: 'tarpaulin: 8123 basis points' }),
    row('types', 'class', { status: 'failed to run', reason: 'cargo-check: it exited 127 and counted nothing', mode: 'required', failed: true }),
    row('mutation', 'class', { status: 'inapplicable', reason: 'note: nothing to mutate' }),
    row('duplication', 'class', { status: 'unmapped', reason: 'no tool declares it' }),
    row('clippy', 'tool', { status: 'ok', mode: 'enforce', count: 9 }),
    { tool: 'clippy', kind: 'rule', rule: 'style', status: 'ok', count: 9, baseline: 9, held: true },
  ];
  const act = telemetryView({ classes: ANALYSIS_CLASSES, calls: { static_analysers: { ok: true, data: { branch: 'main', run_id: 'r1', findings }, ms: 1 } } }).act;
  assert.deepEqual(act.classes.map((c) => [c.id, c.amber]), [['duplication', true], ['types', true], ['lint', false], ['coverage', false], ['mutation', false]]);
  assert.deepEqual([act.tools[0].tool, act.tools[0].says], ['clippy', 'lint rules broken'], "a product's tool says what its class measures");
  assert.match(read('train/ops/server.mjs'), /direction: direction\(\), classes: ANALYSIS_CLASSES \}\)/, 'the server hands the catalogue in: the core is pure, for the plugin that loads it');
  const page = read('train/ops/index.html');
  const src = page.match(/^const esc = .*$/m)[0] + page.slice(page.indexOf('function classesHtml(C) {'), page.indexOf('function actHtml(A) {'));
  const html = new Function(`${src}\nreturn classesHtml;`)()(act.classes);
  assert.match(html, /<tr class="camber" data-key="class:duplication">.*?unmapped.*?no tool declares it/s);
  assert.ok(html.indexOf('class:duplication') < html.indexOf('class:types') && html.indexOf('class:types') < html.indexOf('class:lint'));
  assert.match(html, /tarpaulin<\/span> 8123 basis points/);
  assert.match(html, /failed to run <span class="tag warn">required<\/span>/);
  assert.match(html, /note: nothing to mutate/, "the operator's reason whole, never read as a tool's");
  assert.ok(page.indexOf('${classesHtml(A.classes)}') < page.indexOf("${grid(of('unmeasured'))}"), 'the matrix first');
  assert.doesNotMatch(read('train/ops/core/telemetry.mjs'), /TOOL_SAYS|gitleaks|eslint:|knip/, 'no list of tool names gives the words');
});

// protects: [2589-1a3713] a week's analysis read as clean where nothing was measured, or a car's run read as main's
test("[2589-1a3713] the weekly query gives the measured share of main's newest run and names the unmapped, and a week with no run is not measured", () => {
  const text = read('report/queries.sql').split(/\n(?=-- \d+\. )/).find((q) => q.startsWith('-- 29. '));
  // SQLite's own week: BigQuery's FORMAT_DATE has no twin here.
  const sql = text.replace("FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}'))", "strftime('%G-W%V', started_at, 'unixepoch')").replaceAll('{{journal_repo}}', 'a/b').replace(/;\s*$/, '');
  assert.ok(sql.includes("strftime('%G-W%V'"));
  const run = (run_id, started_at, branch) => ({ run_id, started_at, branch, repo: 'a/b', recorded_at: started_at, source: 'build', verdict: 'PASSED', from_summary: true, dirty: false });
  const cls = (run_id, tool, status) => ({ run_id, tool, kind: 'class', rule: '(class)', status, repo: 'a/b', recorded_at: '2026-12-20T00:00:00Z', started_at: '2026-12-20T00:00:00Z', source: 'build' });
  const db = fixtureJournal({
    rows: {
      test_runs: [run('old', '2026-12-14T08:00:00Z', 'main'), run('new', '2026-12-16T08:00:00Z', 'main'), run('car', '2026-12-17T08:00:00Z', 'feat/9-x'), run('bare', '2026-12-08T08:00:00Z', 'main')],
      static_findings: [
        cls('old', 'lint', 'unmapped'), cls('car', 'lint', 'unmapped'),
        cls('new', 'lint', 'measured'), cls('new', 'types', 'measured'), cls('new', 'mutation', 'unmapped'), cls('new', 'duplication', 'unmapped'), cls('new', 'coverage', 'mapped'), cls('new', 'secrets', 'inapplicable'),
        { ...cls('bare', 'eslint', 'ok'), kind: 'tool', rule: '(tool)' },
      ],
    },
  });
  try {
    const rows = db.query(sql);
    assert.deepEqual(rows.map((r) => ({ ...r })), [
      { wk: '2026-W50', run_id: null, reading: 'not measured', measured: null, applicable: null, measured_pct: null, unmapped: null, not_read: null },
      { wk: '2026-W51', run_id: 'new', reading: 'measured', measured: '2', applicable: '5', measured_pct: '40', unmapped: 'duplication, mutation', not_read: 'coverage (mapped)' },
    ]);
  } finally {
    db.close();
  }
  assert.match(read('skills/train-weekly-report/SKILL.md'), /analysis by class \(query 29, #2589\)[^\n]*`unmapped`[^\n]*"not measured"/);
});

// protects: the stage's record of its tools lost between the part that ran it and the merge that judges the whole run (#2225)
test("a run in parts: the merge reads the classes from the part that ran the stage, and a part without it judges none", async () => {
  const at = tree({ quiet: SIX.quiet });
  await ran(at);
  const parts = [at.reportDir, scratch()];
  parts.forEach((dir, i) => {
    for (const name of ['lint', 'format', 'typecheck', 'reviewer', 'ci', 'vitest']) (write(path.join(dir, `${name}.txt`), 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n'), write(path.join(dir, `${name}.status`), name === 'vitest' ? 'none\n' : '0\n'));
    write(path.join(dir, 'part.json'), { part: i + 1, parts: 2, inputs: 'd1g35t', owners: { static: 1 }, files: {} });
    write(path.join(dir, 'part-run.json'), { SUITE_COMMAND: 'none', SUITE_REPORT: '', PRODUCT_LANES: '', SYSTEM_LANES: 'run', APP_SRC: '', RT_GATES: '', RT_STATIC_MISSING: 'fail', app: '.', vitest: [], coverage: [] });
    write(path.join(dir, 'summary.json'), { commit: 'c0ffee1', seconds: 1, version: '0.8.8' });
  });
  const recordedThere = fs.readFileSync(path.join(at.reportDir, 'static-classes.json'), 'utf8');
  await recordClasses(at.reportDir, { root: at.root, staticDir: at.staticDir, adapters: NO_ADAPTERS, checks: [], appDir: '.', has: () => false, keep: true });
  assert.equal(fs.readFileSync(path.join(at.reportDir, 'static-classes.json'), 'utf8'), recordedThere, "the pass after the tests keeps the stage's record, never the merging machine's own");
  const report = { gates: null, baselineDir: at.baselineDir, adapters: NO_ADAPTERS, changed: null, release: false, record: { classes: { lint: { required: true } }, problem: null } };
  const merged = await mergeParts(parts, path.join(scratch(), 'merged'), { afterTests: () => {}, report });
  const lint = by(merged.staticAnalysis.classes).lint;
  assert.deepEqual([lint.state, lint.reason, lint.failed], ['measured', 'quiet: 1 finding', false]);
});
