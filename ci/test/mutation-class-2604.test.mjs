// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main as nightly } from '../mutation-nightly.mjs';
import { writeReport } from '../report.mjs';
import { surveyStatic } from '../survey.mjs';
import { wrapped } from '../static/declare.mjs';
import { nightOf, run as mutator } from '../static/mutator.mjs';
import { formatBaseline, readBaseline, releaseLowering, update, verdict } from '../static/ratchet.mjs';
import { mutationRun, productAdapters } from '../static/registry.mjs';
import { nightTools, recordClasses, runStage } from '../static/run.mjs';
import { profileIn, scoreOf } from '../../lib/seams/mutation.mjs';
import { ANALYSIS_CLASSES, declarationProblems } from '../../lib/seams/validate.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { runNight } from '../../lib/test-executor/schedule.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { staticRows } from '../../quality/testRuns.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';

const FOLDER = 'quality/analysers';
const SHA = 'a'.repeat(40);
const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2604-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};
const source = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const PROFILE = { caught: 3, survived: 1, unviable: 2, timed_out: 1, skipped: 4, failed: 1, sample: 'changed', complete: true, baseline: 'passed' };
const SAID = 'caught 3, survived 1, unviable 2, timed out 1, skipped 4, failed 1';
const served = (id, metric, unit = 'findings', direction = 'lower') => ({ class: id, metric, unit, direction });
const FACTS = { RT_TEST_COMMAND: 'cmd:pytest', RT_SYSTEM_LANES: 'skip', RT_GCP_PROJECT: 'none', RT_STATIC_ADAPTERS: FOLDER, RT_GATES: 'mutmut stryker' };

/** A Python product's mutation tool: it notes each scope it is asked, and answers what answer.json holds. */
const ADAPTER = `import json, os
asked = json.load(open(os.environ['RT_SEAM_INVOCATION']))
with open('asked.jsonl', 'a') as log:
    log.write(json.dumps(asked['scope']) + '\\n')
answer = json.load(open('answer.json'))
keep = {k: asked[k] for k in ('contract', 'seam', 'adapter', 'source', 'scope', 'component', 'target', 'environment', 'channel')}
json.dump({**keep, 'kind': 'result', 'tool': {'version': '2.1', 'config': None}, **answer}, open(os.environ['RT_SEAM_RESULT'], 'w'))
`;
const SERVES = [served('mutation', 'score_pct', '%', 'higher'), served('mutation', 'mutant-survived')];
const declaration = (tool, spec, script = './lib/mutate.py') => ({ contract: 1, kind: 'declaration', seam: 'static', adapter: { id: tool, version: '1' }, invoke: { profile: 'command', argv: ['python3', script] }, enforcement: 'enforce', spec: { tool, format: 'findings', ...spec } });
const MUTMUT = declaration('mutmut', { sources: ['src/**/*.py'], classes: SERVES });

/** A product's tree with that tool. @param {{ mode?: string, reading?: any, rules?: Record<string, number> }} [baseline] */
function product({ mode = 'report', reading, rules = {} } = {}) {
  const root = scratch();
  fs.mkdirSync(path.join(root, '.git'));
  write(path.join(root, FOLDER, 'lib/mutate.py'), ADAPTER);
  write(path.join(root, FOLDER, 'mutmut.json'), MUTMUT);
  write(path.join(root, 'baseline/mutmut.json'), formatBaseline({ tool: 'mutmut', mode, rules, reportOnly: {}, ...(reading ? { reading } : {}) }));
  const [reportDir, baselineDir] = [path.join(root, 'report'), [path.join(root, 'baseline')]];
  const adapters = productAdapters({ root, folder: FOLDER, record: null, git: () => Buffer.from(`${SHA}\n${SHA}\n`) });
  const answer = (metrics, places = ['src/a.py:3']) => write(path.join(root, 'answer.json'), { state: 'passed', payload: { rules: { 'mutant-survived': { count: places.length, places } }, total: places.length, metrics } });
  const asked = () => fs.readFileSync(path.join(root, 'asked.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const stage = async ({ changed = { files: ['README.md', 'src/a.py', 'src/deep/b.py', 'tests/test_a.py'] }, ...o } = {}) => {
    await recordClasses(reportDir, { root, staticDir: path.join(root, 'baseline'), adapters, checks: [], appDir: '.', has: () => true });
    return (await runStage({ root, baselineDir, reportDir, adapters, changed, log: () => {}, record: {}, ...o })).find((r) => r.tool === 'mutmut');
  };
  const judge = (options = {}) => verdict({ reportDir, baselineDir, adapters, missing: 'warn', record: { classes: {}, problem: null }, ...options });
  const mutation = (options) => judge(options).classes.find((c) => c.class === 'mutation');
  return { root, reportDir, baselineDir, adapters, answer, asked, stage, judge, mutation };
}

/** A judged run's rows as the journal gives them back, in the Factory Center. */
const rowsOf = (v) => JSON.parse(JSON.stringify(staticRows(JSON.parse(JSON.stringify(v)), { runId: 'r1', commit: 'abc1234', branch: 'feat/7-x' })));
const center = (v) => telemetryView({ classes: ANALYSIS_CLASSES, calls: { static_analysers: { ok: true, data: { branch: 'main', run_id: 'r1', findings: rowsOf(v) }, ms: 1 } } }).act;

// protects: [2604-5a4b92] an outcome folded into another, or a result with no word of its sample read as a measurement
test('[2604-5a4b92] a result with the profile is measured, each outcome apart, through to the journal; one lacking a part is unavailable by name', async () => {
  const p = product();
  p.answer(PROFILE);
  const result = await p.stage();
  assert.deepEqual([result.status, result.metrics], ['ok', { ...PROFILE, score_pct: 75 }]);
  const c = p.mutation();
  assert.deepEqual([c.state, c.reason], ['measured', `mutmut: score 75% of the changed files, ${SAID}`]);
  const metrics = rowsOf(p.judge()).filter((r) => r.kind === 'metric');
  assert.deepEqual(metrics.map((r) => [r.rule, r.value]), [['caught', 3], ['survived', 1], ['unviable', 2], ['timed_out', 1], ['skipped', 4], ['failed', 1], ['sample:changed', 1], ['complete', 1], ['baseline:passed', 1], ['score_pct', 75]], 'numbers alone, as the table holds them');
  assert.deepEqual(profileIn(metrics), { ...PROFILE, score_pct: 75 }, 'and the profile read back');
  assert.equal(profileIn([{ rule: 'killed', value: 2 }, { rule: 'survived', value: 1 }]), null, "a run's rows from before the profile hold none");

  const { unviable: _u, sample: _s, ...short } = PROFILE;
  p.answer(short);
  const lacking = await p.stage();
  assert.deepEqual([lacking.status, lacking.reason], ['unavailable', 'its result does not hold the mutation profile: unviable: missing, sample: missing']);
  assert.equal(p.mutation().state, 'failed to run');
  p.answer({ ...PROFILE, sample: 'whole' });
  assert.match((await p.stage()).reason, /sample: whole, and it was asked for the changed files$/, 'a tool that did not keep to its scope');
  p.answer({ ...PROFILE, baseline: 'green' });
  assert.match((await p.stage()).reason, /baseline: "green", not one of "passed", "failed"/);
  assert.match(declarationProblems(declaration('mutmut', { classes: SERVES }))[0], /^\$\.spec\.sources: missing/);
  assert.deepEqual(declarationProblems(MUTMUT), []);
});

// protects: [2604-6dc0e6] mutants counted over a suite that was red before any, read as caught
test('[2604-6dc0e6] a failed unchanged suite reads failed to run, with no score, in the matrix, the envelope and the Factory Center', async () => {
  const p = product({ mode: 'enforce', rules: { 'mutant-survived': 5 } });
  p.answer({ ...PROFILE, baseline: 'failed', score_pct: 99 }, []);
  const result = await p.stage();
  assert.deepEqual([result.status, result.reason, 'score_pct' in result.metrics], ['failed', 'the unchanged suite failed before any mutant', false]);
  const v = p.judge();
  const c = p.mutation();
  assert.deepEqual([c.state, c.reason, v.tools[0].lowerable], ['failed to run', 'mutmut: the unchanged suite failed before any mutant', []]);
  const card = center(v).tools[0];
  assert.deepEqual([card.state, card.mutation], ['unmeasured', `no score of the changed files (the unchanged suite failed before any mutant), ${SAID}`]);

  const [staticDir, report] = [path.join(p.root, 'static'), path.join(p.root, 'wrapped')];
  write(path.join(staticDir, 'probe.mjs'), `export const CLASSES = ${JSON.stringify(SERVES)};\nexport async function run() { return { version: '1', findings: [], metrics: ${JSON.stringify({ ...PROFILE, baseline: 'failed' })} }; }\n`);
  write(path.join(p.root, 'probes/probe.json'), formatBaseline({ tool: 'probe', mode: 'report', rules: {}, reportOnly: {} }));
  const invocation = { contract: 1, kind: 'invocation', seam: 'static', adapter: { id: 'probe', version: '1' }, source: { commit: SHA, tree: SHA }, scope: { mode: 'full' }, component: null, target: null, environment: null, channel: null, dry: true, report };
  const answer = await wrapped('probe', invocation, { root: p.root, staticDir, baselineDir: [path.join(p.root, 'probes')], gates: null });
  assert.deepEqual([answer.state, answer.payload.metrics.baseline, answer.payload.metrics.sample], ['failed', 'failed', 'changed'], 'the declaration wrapping keeps the words');
});

// protects: [2604-e01e91] a score of 100% from no mutant, or one of the files the budget got to read as the car's
test('[2604-e01e91] no score for an empty sample nor an incomplete one, each with its reason, and unviable, timed-out and skipped mutants never enter it', async () => {
  assert.deepEqual(scoreOf({ ...PROFILE, unviable: 90, timed_out: 90, skipped: 90, failed: 90 }), { score: 75 });
  assert.deepEqual(scoreOf({ ...PROFILE, caught: 0, survived: 0 }), { score: null, why: 'no mutant ran' });
  const p = product({ mode: 'enforce', rules: { 'mutant-survived': 4 } });
  p.answer({ ...PROFILE, complete: false, files_skipped: 2, score: 75, score_pct: 75 });
  const cut = await p.stage();
  assert.deepEqual(['score' in cut.metrics, 'score_pct' in cut.metrics], [false, false], "the tool's own score is not taken");
  assert.equal(p.mutation().reason, `mutmut: no score of the changed files (incomplete: 2 files not finished), ${SAID}`);
  assert.deepEqual([p.judge({ release: true }).tools[0].lowerable, p.judge({ release: true }).tools[0].failed], [[], false], 'fewer survivors in part of the files are no slack');
  assert.match(update({ reportDir: p.reportDir, baselineDir: p.baselineDir }).entries[0].skipped, /its sample is incomplete/);
  assert.equal(center(p.judge()).tools[0].mutation, `no score of the changed files (incomplete: 2 files not finished), ${SAID}`);
  const none = Object.fromEntries(['caught', 'survived', 'unviable', 'timed_out', 'skipped', 'failed'].map((k) => [k, 0]));
  p.answer({ ...PROFILE, ...none }, []);
  await p.stage();
  assert.deepEqual([p.mutation().state, p.mutation().reason], ['mapped', 'mutmut: the source files it was asked for hold no mutant'], 'nothing to mutate in a car is no reading due');
  p.answer({ ...PROFILE, ...none, sample: 'whole' }, []);
  await p.stage({ whole: true });
  assert.deepEqual([p.mutation().state, p.mutation().reason], ['awaiting first reading', 'mutmut: no score of the whole code (no mutant ran)']);
});

// protects: [2604-ee7e84] a file the limit held back leaving a score that reads like a whole one
test("[2604-ee7e84] mutator's killed is caught, its uncovered stays apart, and a run the limit stopped has no score_pct", async () => {
  const root = scratch();
  const bin = path.join(scratch(), 'mutator');
  for (const f of ['one', 'two']) write(path.join(root, `lib/${f}.mjs`), 'export const add = (a, b) => a + b;\n');
  write(path.join(root, 'ci/test/all.test.mjs'), "import '../../lib/one.mjs';\nimport '../../lib/two.mjs';\n");
  write(path.join(root, 'tsconfig.json'), { include: ['lib/**/*.mjs'] });
  write(path.join(root, 'ci/changed-lines.json'), { base: { commit: SHA }, paths: ['lib/one.mjs', 'lib/two.mjs'] });
  write(path.join(root, 'system-ci.lcov'), 'SF:lib/one.mjs\nDA:1,1\nend_of_record\nSF:lib/two.mjs\nDA:1,1\nend_of_record\n');
  write(bin, `#!/usr/bin/env node
const fs = require('fs'), file = process.argv.at(-1), dir = process.argv[process.argv.indexOf('--root') + 1];
if (process.env.STAND_IN === 'red') { console.log('Baseline failed'); process.exit(2); }
if (process.env.STAND_IN === 'slow' && file.includes('two')) setTimeout(() => {}, 60000);
else { fs.mkdirSync(dir + '/.metrics/mutate', { recursive: true }); fs.writeFileSync(dir + '/.metrics/mutate/' + file.replaceAll('/', '.') + '.edn', '{:source "' + file + '" :outcomes {} :forms [{:file "' + file + '" :sites 5 :killed 3 :survived 1 :uncovered 1}]}'); }
`);
  fs.chmodSync(bin, 0o755);
  const kept = process.env.PATH;
  const ran = async (how, budgetMs) => {
    Object.assign(process.env, { PATH: `${path.dirname(bin)}:${kept}`, STAND_IN: how });
    try {
      const tmp = scratch();
      return mutationRun({ ok: true, ...(await mutator({ root, tmp, lcov: [path.join(root, 'system-ci.lcov')] }, { systemDir: '.', appDir: '.', reach: { none: 'none here' }, workers: 1, budgetMs, tiers: { always: [], triggers: [] } })) }, null);
    } finally {
      process.env.PATH = kept;
      delete process.env.STAND_IN;
    }
  };
  const words = { unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'changed', baseline: 'passed' };
  assert.deepEqual((await ran('', 20_000)).metrics, { files: 2, files_skipped: 0, sites: 10, killed: 6, survived: 2, uncovered: 2, caught: 6, ...words, complete: true, score_pct: 75 });
  assert.deepEqual((await ran('slow', 2500)).metrics, { files: 1, files_skipped: 1, sites: 5, killed: 3, survived: 1, uncovered: 1, caught: 3, ...words, complete: false });
  const red = await ran('red', 20_000);
  assert.deepEqual([red.state, red.metrics.baseline, 'score_pct' in red.metrics], ['failed', 'failed', false]);
  assert.match(red.reason, /^the unchanged suite failed before any mutant; /);
});

// protects: [2604-1bb05a] a car's mutation tool asked for the whole code, its budget spent on files nobody changed
test("[2604-1bb05a] a car asks a mutation tool for its changed sources, a release and the survey for everything, and every other tool for everything", async () => {
  const p = product();
  write(path.join(p.root, FOLDER, 'ruff.json'), declaration('ruff', { classes: [served('lint', '*')] }));
  write(path.join(p.root, FOLDER, 'factory.json'), declaration('factory', { classes: SERVES, module: { file: 'ci/static/mutator.mjs' } }));
  for (const tool of ['ruff', 'factory']) write(path.join(p.root, `baseline/${tool}.json`), formatBaseline({ tool, mode: 'report', rules: {}, reportOnly: {} }));
  const adapters = productAdapters({ root: p.root, folder: FOLDER, record: null, git: () => Buffer.from(`${SHA}\n${SHA}\n`) });
  const affected = { mode: 'affected', paths: ['src/a.py', 'src/deep/b.py'] };
  p.answer(PROFILE);
  write(path.join(p.root, 'ci/static-context.json'), { files: ['README.md', ...affected.paths] });
  const car = (await p.stage({ adapters, concurrency: 1 })).scope;
  assert.deepEqual(p.asked(), [{ mode: 'full' }, affected, { mode: 'full' }], "the factory's own, which picks its files, then mutmut's, then ruff's");
  const factory = JSON.parse(fs.readFileSync(path.join(p.reportDir, 'static/factory.json'), 'utf8'));
  assert.deepEqual([factory.status, factory.metrics.score_pct, factory.scope], ['ok', 75, { mode: 'affected' }]);
  const nightly = (facts = {}) => nightTools({ root: p.root, adapters, baselineDir: p.baselineDir, fact: (key) => facts[key] ?? null }).map((t) => t.tool);
  assert.deepEqual(nightly(), ['mutmut'], 'and no night asks it for a share');
  assert.deepEqual(car, affected, 'the result carries the scope it was asked');

  p.answer({ ...PROFILE, sample: 'whole' });
  assert.equal((await p.stage({ whole: true })).metrics.sample, 'whole');
  await surveyStatic({ reportDir: path.join(p.root, 'survey'), root: p.root, staticDir: scratch(), appDir: '.', adapters: p.adapters });
  assert.deepEqual(p.asked().slice(3), [{ mode: 'full' }, { mode: 'full' }]);
  const none = await p.stage({ changed: { files: ['README.md'] } });
  assert.deepEqual([none.status, none.notDue, p.mutation().state], ['not applicable', true, 'mapped']);
  const blind = await p.stage({ changed: null });
  assert.deepEqual([blind.status, blind.reason], ['did not run', 'the changed files are not known, and a car mutates those alone']);
  assert.equal(p.asked().length, 5, 'and neither ran it');
});

// protects: a mutation tool the owner switched off running for hours every night in mutator's place
test("[2604-6aa933] a night asks no tool its baseline, RT_GATES or the class's policy switches off, and asks one with no baseline yet", () => {
  const p = product();
  const asked = (facts = {}, o = {}) => nightTools({ root: p.root, adapters: p.adapters, baselineDir: p.baselineDir, fact: (key) => facts[key] ?? null, ...o }).map((t) => t.tool);
  assert.deepEqual([asked(), asked({}, { baselineDir: [scratch()] }), asked({ gates: 'tests mutmut' })], [['mutmut'], ['mutmut'], ['mutmut']]);
  assert.deepEqual(asked({ gates: 'tests lint' }), []);
  write(path.join(p.root, 'classes.json'), { mutation: { policy: 'off' } });
  assert.deepEqual(asked({ analysisClasses: 'classes.json' }), []);
  write(path.join(p.root, 'baseline/mutmut.json'), formatBaseline({ tool: 'mutmut', mode: 'off', rules: {}, reportOnly: {} }));
  assert.deepEqual(asked(), []);
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// protects: [2604-6aa933] a Python product's night held by an LCOV it never has, or its share read as a car's or the whole
test("[2604-6aa933] the whole-code night asks a product's Python tool for tonight's share, with no LCOV, and records it as a share", async () => {
  const p = product();
  fs.rmdirSync(path.join(p.root, '.git'));
  const files = Array.from({ length: 9 }, (_, i) => `src/m${i}.py`);
  for (const f of [...files, 'web/x.ts', 'tests/test_a.py']) write(path.join(p.root, f), '');
  p.answer(PROFILE, []);
  git(p.root, 'init', '-q', '-b', 'main');
  git(p.root, 'add', '-A');
  git(p.root, 'commit', '-qm', 'x');
  const at = { ledger: path.join(p.root, 'ledger-mutmut.json'), out: path.join(p.root, 'mutation.json') };
  const env = { ...process.env, ...FACTS, RT_MUTATION_SHARE: '2' };
  const printed = [];
  const night = () => nightly(['--ledger', path.join(p.root, 'ledger.json'), '--out', at.out], { root: p.root, env, print: (l) => printed.push(l) });
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(await night(), 0, printed.join('\n'));
  const first = files.filter((f) => nightOf(f, 2) === 0);
  assert.deepEqual(p.asked(), [{ mode: 'affected', paths: first }]);
  assert.deepEqual([read(at.out).metrics.sample, read(at.out).metrics.score_pct, read(at.out).complete, read(at.ledger).night], ['share', 75, true, 1]);
  assert.match(printed[0], /^== the mutation run: night 1 of 2, pass 1: mutmut over \d+ source files: score 75% of a night's share, caught 3[^]*\n {3}survived 1 more, their places not kept$/);

  p.answer({ ...PROFILE, complete: false });
  assert.equal(await night(), 75, 'an incomplete share is no pass');
  assert.deepEqual([read(at.ledger).last.metrics.score_pct, read(at.ledger).night, read(at.ledger).pass], [undefined, 0, 2], 'no score, and the pass goes on');
  assert.deepEqual([read(at.ledger).passed.files, read(at.ledger).passed.survived], [first.length, 1], "the pass sums the tool's count, never the places it was given");
  p.answer({ ...PROFILE, baseline: 'failed' });
  assert.equal(await night(), 1);
  assert.deepEqual([read(at.ledger).night, read(at.ledger).last.reason], [0, 'the unchanged suite failed before any mutant'], 'a broken run keeps its share');
  assert.equal(p.asked().flatMap((s) => s.paths).some((f) => !f.startsWith('src/')), false);

  const calls = [];
  const settings = loadSettings({ env });
  const exec = (cmd, args, o = {}) => {
    if (cmd === 'git') return { status: 0, stdout: args.includes('rev-parse') ? `${SHA}\n` : '' };
    calls.push([path.basename(args[0]), ...args.slice(1)]);
    if (args.includes('--night-mutation')) return { status: 0, stdout: 'mutmut\n' };
    return { status: 0, stdout: o.quiet ? 'none\n' : '' };
  };
  const said = [];
  assert.equal(runNight('coverage', { settings, env: { ...env, HOME: scratch() }, root: p.root, exec, say: (l) => said.push(l) }), 0, said.join('\n'));
  assert.deepEqual(calls.filter(([what]) => /cloud-test|mutation/.test(what)), [['cloud-test.sh', '--coverage', 'coverage-daily'], ['mutation-nightly.mjs']], 'one coverage build, run once, and the tool asked for no LCOV');

  write(path.join(p.root, FOLDER, 'stryker.json'), declaration('stryker', { sources: ['web/**'], classes: SERVES }));
  p.answer(PROFILE);
  assert.equal(await night(), 0);
  assert.deepEqual(['mutmut', 'stryker'].map((t) => read(path.join(p.root, `mutation-${t}.json`)).tool), ['mutmut', 'stryker'], 'each of two tools has its night');
  assert.deepEqual([read(at.ledger).night, read(path.join(p.root, 'ledger-stryker.json')).night], [1, 1], 'and its own ledger');
});

// protects: [2604-a71255] a car's score drawn beside the whole code's as if it had fallen, or its survivors lowering the whole's baseline
test('[2604-a71255] the report and the Factory Center show each score with its sample, and two kinds are never compared', async () => {
  const reading = { commit: 'abc1234', date: '2026-12-22', version: '2.1', config: null, scope: { mode: 'full' } };
  const p = product({ mode: 'enforce', reading, rules: { 'mutant-survived': 9 } });
  p.answer(PROFILE);
  await p.stage();
  const [t] = p.judge().tools;
  assert.deepEqual(t.rules.map((r) => [r.count, r.baseline, r.delta, r.held]), [[1, null, null, false]], "a car's survivors against the whole code's baseline");
  assert.deepEqual([t.lowerable, t.increases], [[], []]);
  assert.deepEqual(releaseLowering({ reportDir: p.reportDir, baselineDir: p.baselineDir, write: false, record: {} }).lowered, []);
  update({ reportDir: p.reportDir, baselineDir: p.baselineDir, tools: ['mutmut'] });
  assert.deepEqual({ ...readBaseline(p.baselineDir, 'mutmut').rules }, { 'mutant-survived': 9 });

  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'vitest']) write(path.join(p.reportDir, `${name}.txt`), '');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', VITEST_STATUS: '0', SUITE_COMMAND: 'test', SUITE_REPORT: 'none' };
  writeReport(p.reportDir, env, { baselineDir: p.baselineDir, adapters: p.adapters, changed: null, release: false, typingContext: null, record: { classes: {}, problem: null } });
  const html = fs.readFileSync(path.join(p.reportDir, 'report.html'), 'utf8');
  assert.match(html, /<tr><th>tool<\/th><th>sample<\/th><th>score<\/th><th>caught<\/th><th>survived<\/th><th>unviable<\/th><th>timed out<\/th><th>skipped<\/th><th>failed<\/th>/);
  assert.match(html, /<tr><td>mutmut<\/td><td>the changed files<\/td><td>75%<\/td><td>3<\/td><td>1<\/td><td>2<\/td><td>1<\/td><td>4<\/td><td>1<\/td>/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.reportDir, 'summary.json'), 'utf8')).staticAnalysis.tools[0].mutation.sample, 'changed');

  const act = center(p.judge());
  assert.match(act.classes.find((c) => c.id === 'mutation').tools[0].said, /^score 75% of the changed files, /);
  assert.deepEqual([act.tools[0].mutation, act.tools[0].rules[0].baseline], [`score 75% of the changed files, ${SAID}`, null]);
  assert.match(source('train/ops/index.html'), /\$\{t\.mutation \? `<div class="small">\$\{esc\(t\.mutation\)\}<\/div>` : ''\}/);

  update({ reportDir: p.reportDir, baselineDir: p.baselineDir, tools: ['mutmut'], raise: true, run: '2026-12-22T09-00-00Z_feat-7-x_abc1234_0a1b2c' });
  const taken = readBaseline(p.baselineDir, 'mutmut');
  assert.deepEqual([{ ...taken.rules }, taken.reading.scope], [{ 'mutant-survived': 1 }, { mode: 'affected' }], 'an approved raise takes the new kind');
  p.answer(PROFILE, ['src/a.py:3', 'src/a.py:9']);
  await p.stage({ changed: { files: ['src/other.py'] } });
  assert.deepEqual(p.judge().tools[0].increases.map((r) => [r.count, r.baseline]), [[2, 1]], 'two cars are one kind, whatever they changed');
});

// protects: [2604-20963a] a week's mutants counted twice, a night's share or main's among a car's, or an unmeasured week read as 0
test("[2604-20963a] the weekly query sums each car's newest result, scores the complete samples alone, and says not measured for a week with none", () => {
  const text = source('report/queries.sql').split(/\n(?=-- \d+\. )/).find((q) => q.startsWith('-- 31. ')) ?? '';
  // SQLite's own week: BigQuery's FORMAT_DATE has no twin here.
  const sql = text.replace("FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}'))", "strftime('%G-W%V', started_at, 'unixepoch')").replaceAll('{{journal_repo}}', 'a/b').replace(/;\s*$/, '');
  const run = (run_id, started_at, branch) => ({ run_id, started_at, branch, repo: 'a/b', recorded_at: started_at, source: 'build', verdict: 'PASSED', from_summary: true, dirty: false });
  const results = (run_id, metrics) => staticRows({ tools: [{ tool: 'mutmut', state: 'ok', mode: 'report', metrics: { ...PROFILE, ...metrics } }] }, { runId: run_id, commit: 'abc1234', branch: 'x' }, { recordedAt: '2026-12-20T00:00:00Z' }).map((r) => ({ ...r, repo: 'a/b', started_at: '2026-12-20T00:00:00Z' }));
  const db = fixtureJournal({
    rows: {
      test_runs: [
        run('older', '2026-12-14T08:00:00Z', 'feat/7-x'), run('newer', '2026-12-15T08:00:00Z', 'feat/7-x'), run('cut', '2026-12-16T08:00:00Z', 'fix/8-y'), run('red', '2026-12-16T09:00:00Z', 'fix/9-z'),
        run('main', '2026-12-17T08:00:00Z', 'main'), run('whole', '2026-12-17T09:00:00Z', 'feat/10-w'), run('bare', '2026-12-08T08:00:00Z', 'feat/6-v'),
      ],
      static_findings: [...results('older', { caught: 50 }), ...results('newer', { caught: 9 }), ...results('cut', { caught: 5, survived: 5, complete: false }), ...results('red', { baseline: 'failed' }), ...results('main', { caught: 70 }), ...results('whole', { sample: 'whole', caught: 90 })],
    },
  });
  try {
    assert.deepEqual(db.query(sql).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null || Number.isNaN(Number(v)) ? v : Number(v)]))), [
      { wk: '2026-W50', reading: 'not measured', cars: null, caught: null, survived: null, complete_samples: null, incomplete_samples: null, score_pct: null },
      { wk: '2026-W51', reading: 'measured', cars: 2, caught: 14, survived: 6, complete_samples: 1, incomplete_samples: 1, score_pct: 90 },
    ]);
  } finally {
    db.close();
  }
  for (const copy of ['skills', '.claude/skills']) assert.match(source(`${copy}/train-weekly-report/SKILL.md`), /mutation testing \(query 31, #2604\)[^\n]*`score_pct`[^\n]*"not measured"/);
});
