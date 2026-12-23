// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { summaryLines, writeReport } from '../report.mjs';
import { classRecord, classesLine } from '../static/classes.mjs';
import { BASELINE_DIRS, formatBaseline, listTools, logLines, lowerBaselines, parseBaseline, readBaseline, releaseLines, releaseLowering, update, verdict } from '../static/ratchet.mjs';
import { productAdapters } from '../static/registry.mjs';
import { classTools, recordClasses, runStage } from '../static/run.mjs';
import { drafts } from '../survey.mjs';
import { recommendationLines, testsLine } from '../../cloud-reviewer/lib/report-tests.mjs';
import { productFact } from '../../lib/product.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { crapHeld } from '../../train/queue-crap.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RATCHET = path.join(systemRoot(), 'ci/static/ratchet.mjs');
const RUN = '2026-12-22T09-00-00Z_feat-2603-class-policy_abc1234_0a1b2c';
const APPROVAL = 'https://github.com/example-owner/example-repo/issues/2603#issuecomment-4242';
const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2603-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};
const served = (id, metric = '*', unit = 'findings', direction = 'lower') => ({ class: id, metric, unit, direction });
const by = (list, key = 'class') => Object.fromEntries(list.map((x) => [x[key], x]));
const NO_ADAPTERS = { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] };
const ENV = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', VITEST_STATUS: '0', SUITE_COMMAND: 'test', SUITE_REPORT: 'none' };

/** A stand-in tree: each tool's answer, the classes it serves, its baseline. `ran.<tool>` marks an adapter that was run. */
function tree(tools) {
  const root = scratch();
  const at = { root, staticDir: path.join(root, 'static'), baselineDir: [path.join(root, 'baseline')], reportDir: path.join(root, 'report'), appDir: '.' };
  for (const dir of [at.staticDir, at.baselineDir[0], at.reportDir]) fs.mkdirSync(dir);
  const answer = (tool, { rules = {}, metrics = {}, version = '1', drift = {} }) =>
    write(path.join(at.staticDir, `${tool}.answer.json`), { version, metrics: { files: 3, ...metrics }, findings: Object.entries(rules).map(([rule, count]) => ({ rule, count, file: 'src/a.x', line: 1, ...(drift[rule] ? { drift: true } : {}) })) });
  for (const [tool, { classes = [], more = '', baseline = {}, ...first }] of Object.entries(tools)) {
    write(path.join(at.staticDir, `${tool}.mjs`), `import fs from 'node:fs';\nexport const CLASSES = ${JSON.stringify(classes)};\n${more}\nexport async function run() { fs.writeFileSync(new URL('./ran.${tool}', import.meta.url), ''); return JSON.parse(fs.readFileSync(new URL('./${tool}.answer.json', import.meta.url), 'utf8')); }\n`);
    answer(tool, first);
    write(path.join(at.baselineDir[0], `${tool}.json`), formatBaseline({ tool, mode: 'enforce', rules: {}, reportOnly: {}, ...baseline }));
  }
  const run = async (classes = {}) => {
    await recordClasses(at.reportDir, { root, staticDir: at.staticDir, appDir: '.', adapters: NO_ADAPTERS, checks: [] });
    return runStage({ ...at, adapters: NO_ADAPTERS, changed: null, log: () => {}, limitMs: 20_000, record: classes });
  };
  const judge = (classes = {}, options = {}) => verdict({ reportDir: at.reportDir, baselineDir: at.baselineDir, adapters: NO_ADAPTERS, missing: 'warn', record: { classes, problem: null }, ...options });
  const file = (tool) => path.join(at.baselineDir[0], `${tool}.json`);
  return { ...at, answer, run, judge, file, held: (tool) => ({ ...readBaseline(at.baselineDir, tool).rules }), ran: (tool) => fs.existsSync(path.join(at.staticDir, `ran.${tool}`)) };
}

const MUTATED = { caught: 0, survived: 0, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'whole', complete: true, baseline: 'passed' };
const CONFIGURED = { classes: [served('lint')], more: "export const FROM_ROOT = ['probe.toml'];" };
const READING = { commit: 'abc1234', date: '2026-12-22', version: '1', scope: { mode: 'full' } };

// protects: [2603-04d3d4] counts whose origin nobody can tell, so a moved pin or scope reads as the same measurement
test("[2603-04d3d4] a survey's draft and an approved raise carry the reading, a lowering keeps the one it found, and a baseline without one still reads", async () => {
  const t = tree({ probe: { ...CONFIGURED, rules: { style: 3 }, baseline: { mode: 'report', rules: { style: 5 } } } });
  write(path.join(t.root, 'probe.toml'), 'level = 1\n');
  const [result] = await t.run();
  assert.match(result.config, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual([result.version, result.scope], ['1', { mode: 'full' }]);

  const [draft] = drafts([result], { root: t.root, dir: 'drafts', date: '2026-12-22', commit: 'abc1234' });
  assert.deepEqual(parseBaseline(draft.text, 'probe').reading, { ...READING, config: result.config });

  assert.equal(readBaseline(t.baselineDir, 'probe').reading, null, 'a baseline from before #2603 reads as ever');
  update({ reportDir: t.reportDir, baselineDir: t.baselineDir });
  assert.deepEqual([t.held('probe'), readBaseline(t.baselineDir, 'probe').reading], [{ style: 3 }, null], 'a lowering takes no reading');
  t.answer('probe', { rules: { style: 7 }, version: '2' });
  await t.run();
  update({ reportDir: t.reportDir, baselineDir: t.baselineDir, raise: true, run: RUN });
  assert.deepEqual(readBaseline(t.baselineDir, 'probe').reading, { ...READING, version: '2', config: result.config });
  assert.equal(JSON.parse(fs.readFileSync(t.file('probe'), 'utf8')).reading.commit, 'abc1234', 'in the file, as the run names it');

  t.answer('probe', { rules: { style: 6 }, version: '3' });
  await t.run();
  const lowered = update({ reportDir: t.reportDir, baselineDir: t.baselineDir });
  assert.deepEqual([lowered.ok, t.held('probe'), readBaseline(t.baselineDir, 'probe').reading.version], [true, { style: 6 }, '2'], 'a lowering keeps the reading it found');
  const cli = spawnSync(process.execPath, [RATCHET, '--update', 'probe', '--report', t.reportDir, '--baseline', t.baselineDir[0], '--raise', '--approved', APPROVAL], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_FACTS: 'off' } });
  assert.equal(cli.status, 0, cli.stderr);
  const taken = readBaseline(t.baselineDir, 'probe').reading;
  assert.deepEqual([taken.version, taken.date], ['3', new Date().toISOString().slice(0, 10)], 'a new version accepted with nothing to raise is a new reading');
  assert.doesNotMatch(cli.stdout, /Ratchet-Raise-Approved/, 'and no raise');

  const refused = (reading) => () => parseBaseline(JSON.stringify({ tool: 'probe', mode: 'report', reading }), 'probe');
  for (const [bad, named] of [[{ ...READING, config: null, host: 'x' }, 'host'], [{ ...READING, config: 'md5:1' }, 'config'], [{ commit: 'a' }, 'date, version, config, scope'], ['yesterday', 'commit, date, version, config, scope']]) assert.throws(refused(bad), new RegExp(`"reading" is not \\{ commit, date, version, config, scope \\} .*: ${named}$`));
  assert.doesNotThrow(refused({ commit: null, date: '2026-12-22', version: null, config: null, scope: null }));
});

// protects: [2603-04d3d4] a product's own analyser rewritten, or the folders ESLint reads narrowed, with the reading unmoved
test("[2603-04d3d4] a product's declaration is digested with the files its argv names, and the static scope is in the reading of a tool that reads it", async () => {
  const root = scratch();
  fs.mkdirSync(path.join(root, '.git'));
  const [folder, script] = ['quality/analysers', 'quality/analysers/lib/adapter.mjs'];
  write(path.join(root, script), fs.readFileSync(path.join(here, 'fixtures/seams/adapter.mjs'), 'utf8'));
  write(path.join(root, folder, 'lib/result.json'), { kind: 'result', seam: 'static', tool: { version: '1', config: null }, state: 'passed', payload: { rules: { style: { count: 1 } }, total: 1, metrics: {} } });
  write(path.join(root, folder, 'clippy.json'), { contract: 1, kind: 'declaration', seam: 'static', adapter: { id: 'clippy', version: '1' }, invoke: { profile: 'command', argv: [process.execPath, './lib/adapter.mjs', './lib/result.json'] }, enforcement: 'enforce', spec: { tool: 'clippy', format: 'findings', classes: [served('lint')] } });
  write(path.join(root, 'baseline/clippy.json'), formatBaseline({ tool: 'clippy', mode: 'report', rules: {}, reportOnly: {} }));
  const sha = 'a'.repeat(40);
  const digest = async () => {
    const adapters = productAdapters({ root, folder, record: null, git: () => Buffer.from(`${sha}\n${sha}\n`) });
    const [r] = await runStage({ root, baselineDir: [path.join(root, 'baseline')], reportDir: path.join(root, 'report'), adapters, changed: null, log: () => {}, record: {} });
    assert.equal(r.status, 'ok', r.reason);
    return r.config;
  };
  const first = await digest();
  assert.equal(await digest(), first);
  fs.appendFileSync(path.join(root, script), '\n// another rule\n');
  assert.notEqual(await digest(), first, 'the script its argv names is its configuration');

  const t = tree({ eslint: { rules: { x: 1 } }, depcruise: { rules: { x: 1 } } });
  const scopes = by(await t.run(), 'tool');
  const [source, extensions] = [productFact('staticSource'), productFact('staticExtensions')];
  assert.deepEqual([scopes.eslint.scope, scopes.depcruise.scope], [{ mode: 'full', source, extensions }, { mode: 'full', source }]);
});

// protects: [2603-2413fb] another version's count shown against the old one's as if one tool had taken both
test('[2603-2413fb] a run of another version, configuration or scope says so on its line, in the report, in summary.json and in the matrix, and is judged all the same', async () => {
  const t = tree({ probe: { ...CONFIGURED, rules: { style: 4 }, baseline: { rules: { style: 4 } } } });
  write(path.join(t.root, 'probe.toml'), 'level = 1\n');
  const [{ config }] = await t.run();
  const reading = { ...READING, config };
  const read = (moved) => {
    write(t.file('probe'), formatBaseline({ tool: 'probe', mode: 'enforce', rules: { style: 4 }, reportOnly: {}, reading: { ...reading, ...moved } }));
    return t.judge();
  };
  const [same] = read({}).tools;
  assert.equal('notComparable' in same, false);
  assert.equal(by(read({}).classes).lint.reason, 'probe: 4 findings');
  assert.equal('notComparable' in read({ version: null, config: null, scope: null, commit: null }).tools[0], false, 'what a reading does not know is not compared');
  for (const [moved, said] of [
    [{ version: '0.9' }, 'version 0.9 → 1'],
    [{ config: `sha256:${'0'.repeat(64)}` }, 'its configuration changed'],
    [{ scope: { mode: 'full', source: 'src' } }, 'its scope changed'],
    [{ version: '0.9', scope: { mode: 'affected' } }, 'version 0.9 → 1, its scope changed'],
  ]) {
    const v = read(moved);
    const words = `not comparable since the reading of abc1234: ${said}`;
    assert.deepEqual([v.verdict, v.tools[0].notComparable], ['PASSED', words]);
    assert.ok(logLines(v).some((l) => l.startsWith('   probe ') && l.endsWith(`; ${words}`)), logLines(v).join('\n'));
    assert.equal(by(v.classes).lint.reason, `probe: 4 findings, ${words}`);
    assert.match(classesLine(v.classes), /^classes: 1 measured \(not comparable\) \(lint\), /);
  }

  t.answer('probe', { rules: { style: 5 }, version: '2' });
  await t.run();
  read({});
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'vitest']) write(path.join(t.reportDir, `${name}.txt`), '');
  writeReport(t.reportDir, ENV, { baselineDir: t.baselineDir, adapters: NO_ADAPTERS, changed: null, release: false, typingContext: null, record: { classes: {}, problem: null } });
  const summary = JSON.parse(fs.readFileSync(path.join(t.reportDir, 'summary.json'), 'utf8'));
  const words = 'not comparable since the reading of abc1234: version 1 → 2';
  assert.equal(summary.staticAnalysis.tools[0].notComparable, words);
  assert.ok(summaryLines(summary).includes(`   STATIC probe ${words}`));
  assert.deepEqual([summary.verdict, summary.staticAnalysis.tools[0].increases], ['FAILED', [{ rule: 'style', count: 5, baseline: 4 }]], 'no rule loosens on it');
  const html = fs.readFileSync(path.join(t.reportDir, 'report.html'), 'utf8');
  assert.ok(html.includes(`<td class="bad">above its baseline; ${words}</td>`), 'the tool, in the report');
  assert.ok(html.includes('<td>lint</td><td>measured (not comparable)</td>'), 'its class, in the report');
});

// protects: [2603-1407cb] a baseline rewritten across a moved pin with nobody told until it is done
test('[2603-1407cb] --update and the release say a run does not compare before they write', async () => {
  const t = tree({ probe: { classes: [served('lint')], rules: { style: 2 }, version: '2', baseline: { rules: { style: 4 }, reading: { ...READING, config: null } } } });
  await t.run();
  const said = '== probe: not comparable since the reading of abc1234: version 1 → 2';
  const before = fs.readFileSync(t.file('probe'), 'utf8');
  const heard = [];
  const say = (line) => heard.push([line, fs.readFileSync(t.file('probe'), 'utf8') === before]);
  update({ reportDir: t.reportDir, baselineDir: t.baselineDir, say });
  assert.deepEqual(heard, [[said, true]], 'the file was still as it was');
  assert.deepEqual(t.held('probe'), { style: 2 });

  write(t.file('probe'), before);
  const cli = spawnSync(process.execPath, [RATCHET, '--update', 'probe', '--report', t.reportDir, '--baseline', t.baselineDir[0]], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_FACTS: 'off' } });
  assert.match(cli.stdout, new RegExp(`^${said}\n {3}probe: lowered style 4 → 2 `));

  write(t.file('probe'), before);
  heard.length = 0;
  const loud = console.error;
  console.error = say;
  try {
    const copy = path.join(scratch(), 'run');
    fs.cpSync(t.reportDir, copy, { recursive: true });
    const release = lowerBaselines({ commit: 'a'.repeat(40), baselineDir: t.baselineDir, systemBaselineDir: path.join(t.root, 'none'), copy: false, findRunImpl: () => RUN, fetchRunImpl: () => copy });
    assert.deepEqual([heard, t.held('probe')], [[[said, true]], { style: 2 }]);
    assert.deepEqual(releaseLines(release).slice(0, 2), [said, `== static baselines, from the cloud run ${RUN}: lowered probe · style: 4 → 2`]);
    heard.length = 0;
    write(t.file('probe'), before);
    const held = releaseLowering({ reportDir: t.reportDir, baselineDir: t.baselineDir, write: false });
    assert.deepEqual([heard, releaseLines({ ...held, run: RUN })[0], fs.readFileSync(t.file('probe'), 'utf8')], [[], said, before], 'the release that writes later prints them first');
  } finally {
    console.error = loud;
  }
});

const DUPES = { classes: [served('duplication', 'lines', 'lines'), served('duplication', 'pct', '%')], rules: { lines: 12 }, metrics: { pct: 2.5 } };
const only = (v) => v.tools[0];

// protects: [2603-c24e3d] a policy that says one thing and holds another: an off tool run, a gate read from the baseline
test('[2603-c24e3d] off is not run, report is shown, recommend is said in the car report, ratchet holds the baseline and gate the limit, whatever the mode', async () => {
  const off = tree({ jscpd: { ...DUPES, baseline: { rules: { lines: 10 } } } });
  const [result] = await off.run({ duplication: { policy: 'off' } });
  assert.deepEqual([result.status, off.ran('jscpd')], ['off', false]);
  const switched = off.judge({ duplication: { policy: 'off' } });
  assert.deepEqual([only(switched).state, only(switched).mode, only(switched).reason], ['off', 'off', 'every class it serves is off (RT_ANALYSIS_CLASSES)']);
  assert.deepEqual([by(switched.classes).duplication.state, by(switched.classes).duplication.reason], ['unmapped', 'its policy is off']);

  for (const mode of ['enforce', 'report']) {
    const t = tree({ jscpd: { ...DUPES, baseline: { mode, rules: { lines: 10 } } } });
    await t.run();
    const at = (policy, limit) => t.judge({ duplication: { policy, ...(limit === undefined ? {} : { limit }) } });
    const shown = at('report');
    assert.deepEqual([shown.verdict, only(shown).mode, only(shown).rules[0].delta, only(shown).rules[0].held], ['PASSED', 'report', 2, false], mode);
    const advised = at('recommend');
    assert.equal(advised.verdict, 'PASSED');
    const held = at('ratchet');
    assert.deepEqual([held.verdict, only(held).mode], ['FAILED', 'enforce'], mode);
    assert.match(logLines(held).join('\n'), /^!! jscpd · lines: 12 findings, the baseline allows 10 \(held by duplication\) \(\+2\)$/m);

    const zero = at('gate', { lines: 11 });
    assert.deepEqual([zero.verdict, zero.counts.increases, zero.counts.gated], ['FAILED', 0, 1]);
    assert.match(logLines(zero).join('\n'), /^== static analysis: FAILED: 1 figure past its gate, 1 ran$[^]*^!! jscpd · lines: 12 lines, the gate of duplication allows 11 \(\+1\)\n {6}its places .*src\/a\.x:1$/m);
    assert.equal(at('gate', { lines: 12, pct: 3 }).verdict, 'PASSED', 'above the baseline, within the limit');
    assert.equal(at('gate', { pct: 2 }).verdict, 'FAILED', 'a metric no baseline counts');
    assert.equal(at('gate', 12).verdict, 'PASSED', 'one number is the limit of every figure');
  }

  const gate = tree({ mut: { classes: [served('mutation', 'score', '%', 'higher')], metrics: { ...MUTATED, caught: 398, survived: 102, score: 79.6 }, baseline: { mode: 'report' } } });
  await gate.run();
  const below = gate.judge({ mutation: { policy: 'gate', limit: 80 } });
  assert.match(logLines(below).join('\n'), /^!! mut · score: 79\.6%, the gate of mutation asks for at least 80 \(-0\.4\)$/m);
  assert.deepEqual([by(below.classes).mutation.failed, by(below.classes).mutation.reason], [true, 'mut: score 79.6% of the whole code, caught 398, survived 102, unviable 0, timed out 0, skipped 0, failed 0, the gate of mutation asks for at least 80']);
  assert.equal(gate.judge({ mutation: { policy: 'gate', limit: 79.6 } }).verdict, 'PASSED');
  assert.equal(gate.judge({ mutation: { policy: 'gate', limit: 80 } }, { survey: true }).verdict, 'PASSED', 'a survey gates nothing');
});

// protects: [2603-c24e3d] a recommendation nobody reads, or one that fails a car
test('[2603-c24e3d] one recommendation line per class whose count rose reaches the car report, the summary and the page showing policy and gate', async () => {
  const t = tree({ jscpd: { ...DUPES, baseline: { mode: 'report', rules: { lines: 10 } } }, knip: { classes: [served('dead-code')], rules: { unused: 1 }, baseline: { rules: { unused: 1 } } }, mut: { classes: [served('mutation', 'survived')], rules: { survived: 1 }, metrics: { ...MUTATED, survived: 1 } } });
  await t.run();
  const record = { classes: { duplication: { policy: 'recommend' }, 'dead-code': { policy: 'recommend' }, mutation: { required: true, policy: 'gate', limit: 0 } }, problem: null };
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'vitest']) write(path.join(t.reportDir, `${name}.txt`), '');
  writeReport(t.reportDir, ENV, { baselineDir: t.baselineDir, adapters: NO_ADAPTERS, changed: null, release: false, typingContext: null, record });
  const summary = JSON.parse(fs.readFileSync(path.join(t.reportDir, 'summary.json'), 'utf8'));
  const line = '**Recommendation:** duplication rose on this run: ` jscpd · lines ` 10 → 12. Its policy is `recommend`: nothing fails on it.';
  assert.deepEqual(recommendationLines(summary), [line], 'dead-code did not rise');
  assert.ok(testsLine({ tests: summary, stale: null, head: 'a'.repeat(40) }).endsWith(`\n\n${line}`));
  assert.equal(testsLine({ tests: { ...summary, staticAnalysis: null }, stale: null, head: 'a'.repeat(40) }).includes('\n'), false);
  assert.ok(summaryLines(summary).includes('   STATIC mut · survived: 1 finding, the gate of mutation allows 0'));
  const html = fs.readFileSync(path.join(t.reportDir, 'report.html'), 'utf8');
  assert.match(html, /<td>mutation \(required, gate at 0\)<\/td><td class="bad">measured, which fails the run<\/td>/);
  assert.match(html, /<td>duplication \(recommend\)<\/td>/);
  assert.match(html, /<td class="bad">past its class's gate<\/td>/);
  assert.match(html, /<div class="v">1 past a gate<\/div>/);
});

// protects: [2603-7421ef] an upgrade that judges a repository with no policy otherwise than the day before
test('[2603-7421ef] with no policy in the record, a tool that says its classes is judged as one that says none: enforce holds, report shows, off is off', async () => {
  const classes = [served('complexity', 'complexity'), served('duplication', 'pct', '%'), served('lint')];
  const one = (mode) => ({ classes, rules: { complexity: 2, 'max-lines': 1, clones: 9 }, metrics: { pct: 3 }, baseline: { mode, rules: { complexity: 1, 'max-lines': 4, gone: 2 }, reportOnly: { clones: 'shown' } } });
  const t = tree({ enforced: one('enforce'), reported: one('report'), switched: one('off') });
  await t.run();
  const records = [{}, { lint: { required: true }, duplication: { inapplicable: 'none' } }];
  const judged = () => records.flatMap((record) => [false, true].map((release) => t.judge(record, { release }).tools));
  const [now, atRelease] = judged();
  assert.deepEqual(now.map((x) => [x.tool, x.state, x.mode, x.failed, x.increases.map((r) => r.rule), x.lowerable.length]), [['enforced', 'ok', 'enforce', true, ['complexity'], 2], ['reported', 'ok', 'report', false, [], 0], ['switched', 'off', 'off', false, [], 0]]);
  const said = judged();
  for (const tool of ['enforced', 'reported']) {
    const file = path.join(t.reportDir, 'static', `${tool}.json`);
    write(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), classes: [] });
  }
  assert.deepEqual([said, judged()], [[now, atRelease, now, atRelease], [now, atRelease, now, atRelease]]);
});

// protects: [2603-7421ef] this repository's own bar moved by the car that made the bar the owner's
test("[2603-7421ef] the factory's own baselines give the same verdict with each adapter's classes as without: at the baseline, one above it, and with no result", { skip: BASELINE_DIRS.length ? false : 'this checkout has no baselines' }, async () => {
  const says = Object.fromEntries((await classTools({ has: null, checks: [] })).map((t) => [t.tool, t.classes]));
  const own = listTools();
  assert.ok(own.filter((tool) => says[tool]?.length).length >= 10, own.join());
  const verdicts = (over, classesOf) => {
    const reportDir = scratch();
    for (const tool of over === null ? [] : own) {
      const rules = Object.fromEntries(Object.entries(readBaseline(BASELINE_DIRS, tool).rules).map(([rule, n]) => [rule, { count: n + over }]));
      write(path.join(reportDir, 'static', `${tool}.json`), { status: 'ok', version: '1', seconds: 1, metrics: {}, rules, classes: classesOf(tool) });
    }
    return [false, true].map((release) => verdict({ reportDir, release, missing: 'warn' }));
  };
  for (const [over, said] of [[0, 'PASSED'], [1, 'FAILED'], [null, 'NOT MEASURED']]) {
    const silent = verdicts(over, () => []);
    assert.equal(silent[0].verdict, said);
    assert.deepEqual(verdicts(over, (tool) => says[tool] ?? []), silent, `counts ${over}`);
  }
});

const LINTER = { classes: [served('lint'), served('complexity', 'complexity')], rules: { complexity: 4, 'complexity:excess': 9, unused: 2 } };

// protects: [2603-e566a6] one tool's two classes held or let go together
test('[2603-e566a6] a tool serving two classes is held for the one at ratchet and only reported for the one at report', async () => {
  const t = tree({ eslint: { ...LINTER, baseline: { rules: { complexity: 3, 'complexity:excess': 5, unused: 2 } } } });
  await t.run();
  const split = { lint: { policy: 'ratchet' }, complexity: { policy: 'report' } };
  const v = t.judge(split);
  assert.deepEqual([v.verdict, only(v).mode, only(v).rules.map((r) => [r.rule, r.held])], ['PASSED', 'enforce', [['complexity', false], ['complexity:excess', false], ['unused', true]]], "a rule's excess goes with its rule");
  assert.equal(t.judge({ complexity: { policy: 'report' } }).verdict, 'PASSED', 'the other class at its baseline mode');
  t.answer('eslint', { rules: { complexity: 4, 'complexity:excess': 9, unused: 3, fresh: 1 } });
  await t.run();
  const over = t.judge(split);
  assert.deepEqual(only(over).increases.map((r) => [r.rule, r.baseline, r.by]), [['fresh', 0, ['lint']], ['unused', 2, ['lint']]], 'and `*` holds a rule nobody named at 0');
  assert.deepEqual(only(t.judge({ lint: { policy: 'report' }, complexity: { policy: 'ratchet' } })).increases.map((r) => r.rule), ['complexity', 'complexity:excess']);
  assert.equal(t.judge({ lint: { policy: 'report' }, complexity: { policy: 'recommend' } }).verdict, 'PASSED');
});

// protects: [2603-e566a6] the looser of two policies on one rule deciding it
test('[2603-e566a6] a rule two classes name satisfies both: the ratchet of one and the gate of the other, each named', async () => {
  const both = [served('coverage', 'crap', 'functions'), served('complexity', 'crap', 'functions')];
  const t = tree({ crapper: { classes: both, rules: { crap: 6 }, baseline: { rules: { crap: 5 } } } });
  await t.run();
  const failing = (record) => only(t.judge(record)).increases.map((r) => [r.gate ?? r.by, r.baseline]);
  assert.deepEqual(failing({ coverage: { policy: 'ratchet' }, complexity: { policy: 'gate', limit: 4 } }), [[['coverage'], 5], ['complexity', 4]]);
  assert.deepEqual(failing({ coverage: { policy: 'ratchet' }, complexity: { policy: 'gate', limit: 9 } }), [[['coverage'], 5]]);
  assert.deepEqual(failing({ coverage: { policy: 'report' }, complexity: { policy: 'gate', limit: 4 } }), [['complexity', 4]]);
  assert.deepEqual(failing({ coverage: { policy: 'gate', limit: 7 }, complexity: { policy: 'gate', limit: 3 } }), [['complexity', 3]]);
  assert.deepEqual(failing({ coverage: { policy: 'gate', limit: 7 }, complexity: { policy: 'gate', limit: 6 } }), [], 'gates alone: whatever the baseline');
});

// protects: a total's gate counting a rule another class was told to report, or a new advisory stopping every car
test("a gate on a tool's total counts the rules its class names, and what no car changed is drift until a release", async () => {
  const t = tree({ eslint: { ...LINTER } });
  await t.run();
  const at = (limit, options) => t.judge({ lint: { policy: 'gate', limit }, complexity: { policy: 'report' } }, options);
  assert.deepEqual([at(2).verdict, only(at(1)).gates.map((g) => [g.rule, g.count, g.change])], ['PASSED', [['*', 2, 'increase']]]);
  const osv = tree({ osv: { classes: [served('vulnerabilities')], rules: { high: 1 }, drift: { high: true } } });
  await osv.run();
  const gated = (release) => osv.judge({ vulnerabilities: { policy: 'gate', limit: 0 } }, { release });
  assert.deepEqual([gated(false).verdict, only(gated(false)).drifts[0].gate, gated(true).verdict], ['PASSED', 'vulnerabilities', 'FAILED']);
});

// protects: a class held by its policy alone let through where its tool's baseline still says report
test('a policy holds the tool as `enforce` would: missing at a release, slack at a release, lowered by the release', async () => {
  const t = tree({ probe: { classes: [served('lint')], rules: { style: 2 }, baseline: { mode: 'report', rules: { style: 4 } } }, other: { classes: [served('types')], rules: { t: 1 }, baseline: { rules: { t: 5 } } } });
  await t.run();
  const record = { lint: { policy: 'ratchet' }, types: { policy: 'report' } };
  assert.equal(t.judge(record).verdict, 'PASSED');
  const release = t.judge(record, { release: true });
  assert.deepEqual([release.verdict, release.tools.map((x) => [x.tool, x.lowerable.length])], ['FAILED', [['other', 0], ['probe', 1]]]);
  releaseLowering({ reportDir: t.reportDir, baselineDir: t.baselineDir, record });
  assert.deepEqual([t.held('probe'), t.held('other')], [{ style: 2 }, { t: 5 }], 'a reported class is left as it is');
  assert.equal(t.judge(record, { release: true }).verdict, 'PASSED');
  fs.rmSync(path.join(t.reportDir, 'static/probe.json'));
  const gate = { lint: { policy: 'gate', limit: 9 } };
  assert.deepEqual([only({ tools: t.judge(gate).tools.filter((x) => x.tool === 'probe') }).state, t.judge(gate).verdict, t.judge(gate, { release: true }).verdict], ['did not run', 'PASSED', 'FAILED']);
  assert.match(logLines(t.judge(gate))[0], /1 did not run \(enforced: probe\)/);
  assert.equal(t.judge({}, { release: true }).tools.find((x) => x.tool === 'probe').failed, false, 'with no policy its report baseline fails nothing');
});

// protects: an owner's ratchet or gate that can hold nothing passing as if it held
test('a ratchet or a gate that can hold nothing fails the run and says why; a metric under a ratchet is said', async () => {
  const t = tree({ mut: { classes: [served('mutation', 'survived')], rules: { survived: 3 }, metrics: { ...MUTATED, survived: 3 }, more: "export const REPORT_ONLY = 'two weeks first';", baseline: { mode: 'report' } }, cov: { classes: [served('coverage', 'pct', '%', 'higher')], metrics: { pct: 80 } } });
  await t.run();
  const idle = t.judge({ mutation: { policy: 'gate', limit: 0 } });
  assert.equal(idle.verdict, 'FAILED');
  assert.match(logLines(idle)[0], /; the gate of mutation holds nothing, which fails the run: mut read it, report-only or the app's own check, and no tool the ratchet holds serves it$/);
  assert.equal(t.judge({ mutation: { policy: 'recommend' } }).verdict, 'PASSED');
  const strange = t.judge({ coverage: { policy: 'gate', limit: { percent: 80 } } });
  assert.deepEqual([strange.verdict, by(strange.classes).coverage.idle], ['FAILED', 'no tool the ratchet holds gives percent, which its limit names (they give pct)']);
  const metric = t.judge({ coverage: { policy: 'ratchet' } });
  assert.deepEqual([metric.verdict, by(metric.classes).coverage.reason], ['PASSED', 'cov: 80%, no baseline counts it, so its ratchet holds nothing (a gate would)']);
  assert.equal(by(t.judge().classes).coverage.reason, 'cov: 80%', 'said of a ratchet the record asks for, never of a baseline mode');
  const part = tree({ mut: { classes: [served('mutation', 'survived'), served('mutation', 'score', '%', 'higher')], rules: { survived: 0 }, metrics: { ...MUTATED, caught: 1, complete: false } } });
  await part.run();
  const incomplete = 'mut: no score of the whole code (incomplete: mutants left with no outcome), caught 1, survived 0, unviable 0, timed out 0, skipped 0, failed 0';
  assert.equal(by(part.judge({ mutation: { policy: 'gate', limit: { score: 80 } } }).classes).mutation.reason, `${incomplete}, its gate was given no score`, 'a gate whose figure is missing is no gate passed in silence');
  assert.equal(by(part.judge({ mutation: { policy: 'gate', limit: { survived: 0 } } }).classes).mutation.reason, incomplete);
});

// protects: a gate on a figure only a report-only tool gives, passed because another tool reads the class; a page that calls it nothing new (R1 C3, S2)
test("a gate whose figure comes from a report-only tool alone fails, whatever else reads its class, and the page's tile names the class", async () => {
  const id = 'dependency-hygiene';
  const t = tree({ deps: { classes: [served(id, 'outdated')], rules: { outdated: 3 }, more: "export const REPORT_ONLY = 'telemetry';", baseline: { mode: 'report' } }, knip: { classes: [served(id, 'unused')], rules: { unused: 0 } } });
  await t.run();
  const lost = t.judge({ [id]: { policy: 'gate', limit: { outdated: 0 } } }, { release: true });
  assert.deepEqual([lost.verdict, by(lost.classes)[id].idle], ['FAILED', 'no tool the ratchet holds gives outdated, which its limit names (they give unused)']);
  assert.equal(t.judge({ [id]: { policy: 'gate', limit: { unused: 0 } } }).verdict, 'PASSED');
  assert.equal(t.judge({ [id]: { policy: 'gate', limit: 0 } }).verdict, 'PASSED', 'one number holds what can be held');
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'vitest']) write(path.join(t.reportDir, `${name}.txt`), '');
  writeReport(t.reportDir, ENV, { baselineDir: t.baselineDir, adapters: NO_ADAPTERS, changed: null, release: false, typingContext: null, record: { classes: { [id]: { policy: 'gate', limit: { outdated: 0 } } }, problem: null } });
  assert.match(fs.readFileSync(path.join(t.reportDir, 'report.html'), 'utf8'), /<div class="tile bad"><div class="v">dependency-hygiene: not held, or not measured<\/div><div class="l">static analysis<\/div>/);
});

// protects: a car failed for a policy that could hold nothing because its linter ran out of time (R2 S1)
test("a class only the app's own check read is idle where no held tool serves it, never where one did not run this time or was not due", async () => {
  const t = tree({ eslint: { ...LINTER }, crapper: { classes: [served('types')], more: "export const AFTER_TESTS = 'it reads the LCOV';" }, away: { classes: [served('patterns')], more: "export const FROM_ROOT = ['.nothing.yml'];" } });
  await t.run();
  await runStage({ ...t, adapters: NO_ADAPTERS, changed: null, log: () => {}, afterTests: true, lcov: [], record: {} });
  const stage = JSON.parse(fs.readFileSync(path.join(t.reportDir, 'static-classes.json'), 'utf8'));
  const check = (tool, id) => ({ tool, classes: [served(id)], absent: null });
  write(path.join(t.reportDir, 'static-classes.json'), [...stage, check('lint', 'lint'), check('typecheck', 'types'), check('lint', 'patterns')]);
  const checks = { lint: { status: 0, errors: 0, warnings: 0 }, typecheck: { status: 0, errors: 0 } };
  const policies = { lint: { policy: 'ratchet' }, types: { policy: 'gate', limit: 0 } };
  const lost = { tool: 'eslint', mode: 'enforce', status: 'did not run', reason: 'timed out after 120 s', cause: 'timed out', classes: LINTER.classes };
  write(path.join(t.reportDir, 'static/eslint.json'), lost);
  const v = t.judge(policies, { checks });
  assert.deepEqual([v.verdict, by(v.classes).lint.state, by(v.classes).types.state], ['NOT MEASURED', 'measured', 'measured']);
  assert.match(logLines(v)[0], /: 1 did not run \(enforced: eslint\), 2 not applicable$/, 'the missing tool is said as ever, and no policy');
  assert.deepEqual([t.judge(policies, { checks, missing: 'fail' }).verdict, t.judge(policies, { checks, release: true }).verdict], ['FAILED', 'FAILED']);
  const none = t.judge({ patterns: { policy: 'gate', limit: 0 } }, { checks });
  assert.deepEqual([none.verdict, by(none.classes).patterns.idle], ['FAILED', "lint read it, report-only or the app's own check, and no tool the ratchet holds serves it"], 'a tool this repository can never run holds nothing');
});

// protects: a policy whose tool is switched off passing as unmapped, where nothing else reads its class (integration)
test('[2656-6add81] a held class whose only tool is off fails with nothing else reading it, and one another held tool serves passes', async () => {
  const t = tree({ probe: { classes: [served('lint')] }, other: { classes: [served('types')] }, twin: { classes: [served('types')] } });
  await t.run();
  const policies = { lint: { policy: 'ratchet' }, types: { policy: 'ratchet' } };
  assert.equal(t.judge(policies).verdict, 'PASSED');
  const off = t.judge(policies, { gates: 'tests other' });
  assert.deepEqual([off.verdict, by(off.classes).lint.state, by(off.classes).lint.idle, by(off.classes).types.idle], ['FAILED', 'unmapped', 'probe is off, and no tool the ratchet holds serves it', undefined]);
  assert.match(logLines(off)[0], /; the ratchet of lint holds nothing, which fails the run: probe is off, and no tool the ratchet holds serves it$/);
  assert.equal(t.judge({}, { gates: 'tests other' }).verdict, 'PASSED', 'with no policy a tool left out fails nothing');
  write(t.file('probe'), formatBaseline({ tool: 'probe', mode: 'off', rules: {}, reportOnly: {} }));
  assert.equal(by(t.judge(policies).classes).lint.idle, 'probe is off, and no tool the ratchet holds serves it', 'off by its baseline is off too');
});

// protects: a policy nobody wrote read into a record, or a typo opening a gate
test('the record takes a policy and its limit, and refuses each malformed one by the class', () => {
  const root = scratch();
  const problem = (own) => (write(path.join(root, 'classes.json'), { mutation: own }), classRecord(root, 'classes.json').problem);
  for (const ok of [{ policy: 'report' }, { required: true, policy: 'ratchet' }, { policy: 'gate', limit: 0 }, { policy: 'gate', limit: { score: 80.5, survived: 0 } }, { policy: 'off' }]) assert.equal(problem(ok), null, JSON.stringify(ok));
  for (const [bad, said] of [
    [{ policy: 'enforce' }, /mutation's policy is "enforce", not one of report, recommend, ratchet, gate, off/],
    [{ policy: 'gate' }, /mutation is at gate, and its limit is not a number/],
    [{ policy: 'gate', limit: -1 }, /its limit is not a number, 0 or more/],
    [{ policy: 'gate', limit: '5' }, /its limit is not a number/],
    [{ policy: 'gate', limit: {} }, /its limit is not a number/],
    [{ policy: 'ratchet', limit: 5 }, /mutation has a limit, which only the policy gate holds/],
    [{ required: true, policy: 'off' }, /mutation is required, and its policy is off/],
    [{ inapplicable: 'no', policy: 'report' }, /mutation is neither/],
    [{ limits: 5 }, /mutation is neither/],
    [{}, /mutation is neither/],
  ]) assert.match(problem(bad), said, JSON.stringify(bad));
});

// protects: the release queue asking a coverage build of a crapper the owner switched off, or none of one held by its policy
test("the queue holds crapper by its classes' policies as the ratchet does", () => {
  const root = scratch();
  const facts = { get: (key) => ({ analysisClasses: 'classes.json' })[key] ?? null, calibrationPlace: () => 'baseline', calibrationNone: () => false };
  const heldAt = (mode, classes) => {
    write(path.join(root, 'baseline/crapper.json'), { tool: 'crapper', mode, rules: { 'crap-over-30': 4 } });
    write(path.join(root, 'classes.json'), classes);
    return crapHeld({ root, facts, gates: null });
  };
  assert.deepEqual([heldAt('enforce', {}), heldAt('report', {})], [true, false]);
  assert.equal(heldAt('enforce', { coverage: { policy: 'off' }, complexity: { policy: 'off' } }), false);
  assert.equal(heldAt('enforce', { coverage: { policy: 'report' } }), true, 'complexity still asks what the baseline does');
  assert.equal(heldAt('report', { complexity: { policy: 'gate', limit: 4 } }), true);
});
