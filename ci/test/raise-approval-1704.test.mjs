// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildContext, formatBaseline, isApproval, logLines, readContextFile, verdict } from '../static/ratchet.mjs';
import { summarise, summaryLines } from '../report.mjs';
import { copySystem } from './fixtures/product.mjs';

const APPROVAL = 'https://github.com/example-owner/example-repo/issues/1704#issuecomment-4242';

const made = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function greenReport(dir) {
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${name}.txt`), '');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100' };
}

test('a raised baseline holds only with the approval trailer on its commit', () => {
  const repo = scratch('static-raise-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const product = path.join(repo, '.rational/baseline');
  const system = path.join(repo, 'rational-trains/ci/static/system-baseline');
  const baselineDirs = [product, system];
  const write = (dir, tool, rules, reportOnly = {}, mode = 'enforce') => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, mode, note: null, rules, reportOnly }));
  };
  const commit = (...message) => {
    git(['add', '-A']);
    git(['commit', '-q', ...message.flatMap((m) => ['-m', m])]);
  };
  write(product, 'standin', { complexity: 1, lines: 10 }, { clones: 'counted, not held' });
  write(system, 'rt-standin', { 'max-lines': 1 });
  fs.writeFileSync(path.join(repo, 'a.js'), '// a\n');
  git(['init', '-q', '-b', 'main']);
  commit('base');
  const mergeBase = git(['rev-parse', 'HEAD']).trim();

  const reportDir = path.join(repo, 'report');
  const found = (tool, rules) => {
    fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
    fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ status: 'ok', rules: Object.fromEntries(Object.entries(rules).map(([rule, n]) => [rule, { count: n, places: [] }])) }));
  };
  fs.writeFileSync(path.join(repo, '.gitignore'), 'report/\n');
  const context = () => buildContext({ flagContext: { base: { ref: 'origin/train/0.5.34.3', mergeBase } }, git, root: repo, baselineDirs });
  const judge = () => verdict({ reportDir, baselineDir: baselineDirs, changed: context() });
  found('rt-standin', { 'max-lines': 1 });

  write(product, 'standin', { complexity: 1, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 1, lines: 8, clones: 50 });
  commit('lower the lines');
  assert.deepEqual(context().raises, []);
  assert.equal(judge().verdict, 'PASSED');

  write(product, 'standin', { complexity: 2, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 2, lines: 8, clones: 50 });
  assert.deepEqual(context().raises, [{ file: '.rational/baseline/standin.json', tool: 'standin', rule: 'complexity', before: 1, after: 2, approved: false, approval: null, why: 'uncommitted' }]);
  let v = judge();
  assert.equal(v.verdict, 'FAILED');
  const [t] = v.tools.filter((x) => x.tool === 'standin');
  assert.deepEqual([t.state, t.failed, v.counts.invalid, v.counts.unapproved], ['invalid', true, 1, 1]);
  const said = logLines(v).join('\n');
  assert.match(said, /^== static analysis: FAILED: 1 baseline raised with no approval, 1 ran$/m);
  assert.match(said, /^!! standin: a raise with no approval fails the run: \.rational\/baseline\/standin\.json raises complexity 1 → 2 \(not committed\) over the merge base's with no approval: .*the trailer "Ratchet-Raise-Approved: <the link to the approving comment>" on the commit of this branch that raises it \(ratchet\.mjs --update standin --raise --approved <link> prints it\)$/m);

  commit('raise complexity');
  assert.deepEqual(context().raises.map((r) => [r.rule, r.approved, r.why]), [['complexity', false, 'no trailer']]);
  git(['commit', '-q', '--amend', '-m', 'raise complexity', '-m', 'Ratchet-Raise-Approved: https://github.com/someone-else/repo/issues/1#issuecomment-1']);
  assert.equal(judge().verdict, 'FAILED', "another repository's comment approves nothing");

  git(['commit', '-q', '--amend', '-m', 'raise complexity', '-m', `Ratchet-Raise-Approved: ${APPROVAL}`]);
  assert.deepEqual(context().raises, [{ file: '.rational/baseline/standin.json', tool: 'standin', rule: 'complexity', before: 1, after: 2, approved: true, approval: APPROVAL }]);
  assert.equal(judge().verdict, 'PASSED');
  const file = path.join(repo, 'context.json');
  fs.writeFileSync(file, JSON.stringify(context()));
  assert.deepEqual(readContextFile(file).changed.raises.map((r) => [r.rule, r.approved]), [['complexity', true]]);
  assert.equal(summarise(reportDir, greenReport(reportDir), { baselineDir: baselineDirs, changed: readContextFile(file).changed }).verdict, 'PASSED');

  write(product, 'standin', { complexity: 2, lines: 8, 'new-rule': 3 }, { clones: 'counted, not held' });
  commit('a rule nobody approved');
  write(product, 'standin', { complexity: 2, lines: 7, 'new-rule': 3 }, { clones: 'counted, not held' });
  commit('lower the lines', `Ratchet-Raise-Approved: ${APPROVAL}`);
  assert.deepEqual(
    context().raises.map((r) => [r.rule, r.approved, r.why ?? null]),
    [
      ['complexity', true, null],
      ['new-rule', false, 'no trailer'],
    ]
  );

  write(product, 'standin', { complexity: 3, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 3, lines: 8, clones: 50 });
  assert.deepEqual(context().raises.map((r) => [r.rule, r.before, r.after, r.approved, r.why]), [['complexity', 1, 3, false, 'uncommitted']]);
  fs.writeFileSync(file, JSON.stringify(context()));
  const summary = summarise(reportDir, greenReport(reportDir), { baselineDir: baselineDirs, changed: readContextFile(file).changed });
  assert.equal(summary.verdict, 'FAILED');
  assert.match(summaryLines(summary).join('\n'), /STATIC standin: .*raises complexity 1 → 3 \(not committed\)/);
  write(product, 'standin', { complexity: 2, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 2, lines: 8, clones: 50 });

  write(system, 'rt-standin', { 'max-lines': 2 });
  write(product, 'standin', { complexity: 2, lines: 8, clones: 50 });
  found('rt-standin', { 'max-lines': 2 });
  commit('raise the system');
  v = judge();
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(context().raises.map((r) => [r.tool, r.rule, r.before, r.after, r.approved]), [['standin', 'complexity', 1, 2, true], ['rt-standin', 'max-lines', 1, 2, false]]);
  assert.deepEqual(v.tools.filter((x) => x.failed).map((x) => x.tool), ['rt-standin']);
  assert.match(logLines(v).join('\n'), /rational-trains\/ci\/static\/system-baseline\/rt-standin\.json raises max-lines 1 → 2 over the merge base's with no approval/);

  git(['commit', '-q', '--amend', '-m', 'raise the system', '-m', `Ratchet-Raise-Approved: ${APPROVAL}`]);
  fs.renameSync(path.join(product, 'standin.json'), path.join(system, 'standin.json'));
  write(product, 'fresh', { x: 1 });
  commit('move and add');
  assert.deepEqual(context().raises.map((r) => [r.file, r.rule, r.before, r.after, r.approved]).sort(), [
    ['rational-trains/ci/static/system-baseline/rt-standin.json', 'max-lines', 1, 2, true],
    ['rational-trains/ci/static/system-baseline/standin.json', 'complexity', 1, 2, true],
  ]);

  write(system, 'standin', { complexity: 2, clones: 50 }, { lines: 'not held any more' });
  write(system, 'rt-standin', { 'max-lines': 2 }, {}, 'report');
  const unheld = context().raises.filter((r) => !r.approved);
  assert.deepEqual(
    unheld.map((r) => [r.tool, r.rule, r.before, r.after, r.unheld, r.why]),
    [
      ['rt-standin', '(mode)', 0, null, 'the mode, enforce → report', 'uncommitted'],
      ['standin', 'lines', 10, null, 'moved under reportOnly', 'uncommitted'],
    ]
  );
  fs.writeFileSync(file, JSON.stringify(context()));
  assert.equal(readContextFile(file).changed.raises.length, 3, 'a rule no longer held is read back too (complexity, lines, the mode)');
  v = verdict({ reportDir, baselineDir: baselineDirs, changed: readContextFile(file).changed });
  assert.deepEqual(v.tools.filter((x) => x.failed).map((x) => x.tool), ['rt-standin', 'standin']);
  assert.match(logLines(v).join('\n'), /rt-standin\.json raises the mode, enforce → report \(not committed\) over the merge base's/);
  assert.match(logLines(v).join('\n'), /standin\.json raises lines 10 → not held \(moved under reportOnly\) \(not committed\)/);
  commit('the system is report only', `Ratchet-Raise-Approved: ${APPROVAL}`);
  assert.deepEqual(context().raises.filter((r) => !r.approved), [], 'the commit that unheld them carries the approval');
  write(system, 'standin', { complexity: 2, clones: 50, lines: 20 });
  write(system, 'rt-standin', { 'max-lines': 9 });
  commit('held again, higher');
  assert.deepEqual(
    context()
      .raises.filter((r) => !r.approved)
      .map((r) => [r.tool, r.rule, r.before, r.after]),
    [
      ['rt-standin', 'max-lines', 1, 9],
      ['standin', 'lines', 10, 20],
    ]
  );

  assert.deepEqual(buildContext({ flagContext: null, git, root: repo, baselineDirs }), { version: 1, error: 'no merge base to compare with' });

  const repoUrl = 'https://github.com/example-owner/example-repo';
  for (const ok of ['/issues/1#issuecomment-2', '/pull/3#discussion_r4', '/pull/3#pullrequestreview-5', '/discussions/6#discussioncomment-7']) assert.equal(isApproval(`${repoUrl}${ok}`, repoUrl), true, ok);
  for (const bad of ['/issues/1', '/issues/1#issue-2', '/commit/abc#issuecomment-2', '/issues/1#issuecomment-2 and more']) assert.equal(isApproval(`${repoUrl}${bad}`, repoUrl), false, bad);
  assert.equal(isApproval(null, repoUrl), false);
});

test('a deleted or relocated baseline, or an approval on top of an unapproved raise, is held', () => {
  const repo = scratch('static-raise-1803-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const product = path.join(repo, '.rational/baseline');
  const system = path.join(repo, 'rational-trains/ci/static/system-baseline');
  const write = (dir, tool, rules) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, mode: 'enforce', note: null, rules, reportOnly: {} }));
  };
  const commit = (...message) => {
    git(['add', '-A']);
    git(['commit', '-q', ...message.flatMap((m) => ['-m', m])]);
  };
  const SECOND = 'https://github.com/example-owner/example-repo/pull/1803#pullrequestreview-77';
  write(product, 'standin', { complexity: 1, lines: 10 });
  write(product, 'quiet', {});
  write(system, 'rt-standin', { 'max-lines': 1 });
  fs.writeFileSync(path.join(repo, 'rational-trains.product.conf'), 'RT_STATIC_BASELINES=.rational/baseline\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'report/\n');
  git(['init', '-q', '-b', 'main']);
  commit('base');
  const mergeBase = git(['rev-parse', 'HEAD']).trim();
  const reportDir = path.join(repo, 'report');
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const found = (tool, rules) => fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ status: 'ok', rules: Object.fromEntries(Object.entries(rules).map(([rule, n]) => [rule, { count: n, places: [] }])) }));
  let baselineDirs = [product, system];
  const raises = () => buildContext({ flagContext: { base: { ref: 'origin/train/0.5.34.3', mergeBase } }, git, root: repo, baselineDirs }).raises;
  const judge = () => verdict({ reportDir, baselineDir: baselineDirs, changed: { files: [], raises: raises() } });
  found('quiet', {});
  found('rt-standin', { 'max-lines': 1 });

  write(product, 'standin', { complexity: 2, lines: 10 });
  commit('raise complexity', `Ratchet-Raise-Approved: ${APPROVAL}`);
  write(product, 'standin', { complexity: 3, lines: 10 });
  commit('raise it again', `Ratchet-Raise-Approved: ${SECOND}`);
  assert.deepEqual(raises(), [{ file: '.rational/baseline/standin.json', tool: 'standin', rule: 'complexity', before: 1, after: 3, approved: true, approval: SECOND }]);
  write(product, 'standin', { complexity: 4, lines: 10 });
  commit('raise with no approval');
  write(product, 'standin', { complexity: 5, lines: 10 });
  commit('approve on top', `Ratchet-Raise-Approved: ${APPROVAL}`);
  found('standin', { complexity: 5, lines: 10 });
  assert.deepEqual(raises().map((r) => [r.rule, r.before, r.after, r.approved, r.why]), [['complexity', 1, 5, false, 'no trailer']]);
  let v = judge();
  assert.equal(v.verdict, 'FAILED');
  assert.match(logLines(v).join('\n'), /^!! standin: a raise with no approval fails the run: \.rational\/baseline\/standin\.json raises complexity 1 → 5 over the merge base's with no approval: .*the trailer "Ratchet-Raise-Approved: <the link to the approving comment>"/m);
  write(product, 'standin', { complexity: 3, lines: 10 });
  found('standin', { complexity: 3, lines: 10 });
  commit('back to what was approved');
  assert.deepEqual(raises().map((r) => [r.rule, r.approved, r.approval]), [['complexity', true, SECOND]]);
  assert.equal(judge().verdict, 'PASSED');

  fs.rmSync(path.join(product, 'quiet.json'));
  fs.rmSync(path.join(system, 'rt-standin.json'));
  const gone = (list) => list.filter((r) => r.unheld === 'deleted').map((r) => [r.file, r.tool, r.rule, r.before, r.after, r.approved, r.why ?? null]);
  assert.deepEqual(gone(raises()), [
    ['.rational/baseline/quiet.json', 'quiet', '(mode)', 0, null, false, 'uncommitted'],
    ['rational-trains/ci/static/system-baseline/rt-standin.json', 'rt-standin', 'max-lines', 1, null, false, 'uncommitted'],
  ]);
  v = judge();
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(v.tools.filter((t) => t.failed).map((t) => [t.tool, t.state, t.unapproved.length]), [['quiet', 'invalid', 1], ['rt-standin', 'invalid', 1]]);
  const said = logLines(v).join('\n');
  assert.match(said, /^== static analysis: FAILED: 2 baselines raised with no approval, 1 ran$/m);
  assert.match(said, /^!! quiet: a raise with no approval fails the run: \.rational\/baseline\/quiet\.json raises every rule \(the file deleted\) \(not committed\) over the merge base's with no approval: .*Ratchet-Raise-Approved: <the link/m);
  assert.match(said, /^!! rt-standin: .*system-baseline\/rt-standin\.json raises max-lines 1 → not held \(deleted\) \(not committed\) over the merge base's/m);
  commit('drop two tools');
  assert.deepEqual(gone(raises()).map((r) => r.at(-1)), ['no trailer', 'no trailer']);
  git(['commit', '-q', '--amend', '-m', 'drop two tools', '-m', `Ratchet-Raise-Approved: ${APPROVAL}`]);
  assert.deepEqual(gone(raises()).map((r) => r.at(-2)), [true, true]);
  assert.equal(judge().verdict, 'PASSED');

  const moved = path.join(repo, '.rational/calibration');
  fs.mkdirSync(moved, { recursive: true });
  fs.renameSync(path.join(product, 'standin.json'), path.join(moved, 'standin.json'));
  write(moved, 'standin', { complexity: 3, lines: 12 });
  fs.writeFileSync(path.join(repo, 'rational-trains.product.conf'), 'RT_STATIC_BASELINES=.rational/calibration\n');
  commit('move the folder');
  baselineDirs = [moved, system];
  found('standin', { complexity: 3, lines: 12 });
  assert.deepEqual(
    raises()
      .filter((r) => r.unheld !== 'deleted')
      .map((r) => [r.file, r.rule, r.before, r.after, r.approved]),
    [
      ['.rational/calibration/standin.json', 'complexity', 1, 3, true],
      ['.rational/calibration/standin.json', 'lines', 10, 12, false],
    ]
  );
  v = judge();
  assert.deepEqual(v.tools.filter((t) => t.failed).map((t) => t.tool), ['standin']);
  assert.match(logLines(v).join('\n'), /\.rational\/calibration\/standin\.json raises lines 10 → 12 over the merge base's with no approval/);
});

const count = (id, metric = '*', direction = 'lower') => ({ class: id, metric, unit: 'findings', direction });
const SERVED = {
  mutmut: [count('mutation', 'survived'), count('mutation', 'score', 'higher')],
  ruff: [count('lint'), count('complexity', 'complexity')],
  crap: [count('coverage', 'crap'), count('complexity', 'crap')],
  dupes: [count('duplication', 'pct')],
};

/** A repository whose record and baselines a branch moves; `raises` reads the class raises the working tree makes, `commit` commits it. */
function classRepo(record, baselines) {
  const repo = scratch('static-raise-2603-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const commit = (...message) => {
    git(['add', '-A']);
    git(['commit', '-q', '--allow-empty', ...message.flatMap((m) => ['-m', m])]);
  };
  const baseline = (tool, mode, rules = {}, reportOnly = {}) => put(`baseline/${tool}.json`, formatBaseline({ tool, mode, rules, reportOnly }));
  put('rational-trains.product.conf', 'RT_STATIC_BASELINES=baseline\nRT_ANALYSIS_CLASSES=ci/classes.json\n');
  put('ci/classes.json', record);
  put('.gitignore', 'report/\n');
  for (const [tool, args] of Object.entries(baselines)) baseline(tool, ...args);
  git(['init', '-q', '-b', 'main']);
  commit('base');
  const mergeBase = git(['rev-parse', 'HEAD']).trim();
  const baselineDirs = [path.join(repo, 'baseline')];
  const raises = () => buildContext({ flagContext: { base: { ref: 'origin/main', mergeBase } }, git, root: repo, baselineDirs, served: SERVED }).raises;
  const reset = () => git(['reset', '-q', '--hard', mergeBase]);
  return { repo, put, commit, baseline, baselineDirs, raises, reset, record: (value) => put('ci/classes.json', value) };
}
const [APPROVED, AGAIN] = [APPROVAL, 'https://github.com/example-owner/example-repo/pull/2603#pullrequestreview-9'].map((link) => `Ratchet-Raise-Approved: ${link}`);

// protects: [2603-c1812d] a car lowering the owner's own bar in the record, which no baseline shows
test("[2603-c1812d] a class whose policy moves down, whose limit loosens, or that is no longer required or applicable fails the run, naming the file, the class and both values, until the commit that did it is approved", () => {
  const r = classRepo({ mutation: { required: true, policy: 'gate', limit: 0 }, lint: { policy: 'ratchet' }, secrets: { policy: 'recommend' } }, { mutmut: ['report'], ruff: ['enforce', { unused: 2 }] });
  const moves = {
    'a looser limit': [{ mutation: { required: true, policy: 'gate', limit: 3 } }, ['mutation', 'required, gate at 0', 'required, gate at 3 (mutmut · survived 0 → 3)']],
    'a policy down': [{ mutation: { required: true, policy: 'recommend' } }, ['mutation', 'required, gate at 0', 'required, recommend (mutmut · survived 0 → not held, mutmut · score 0 → not held)']],
    'no longer required': [{ mutation: { policy: 'gate', limit: 0 } }, ['mutation', 'required, gate at 0', 'gate at 0']],
    'inapplicable': [{ mutation: { inapplicable: 'too slow' } }, ['mutation', 'required, gate at 0', 'inapplicable (mutmut · survived 0 → not held, mutmut · score 0 → not held)']],
    'a held class reported': [{ lint: { policy: 'report' } }, ['lint', 'ratchet', 'report (ruff · * 2 → not held, ruff · (any other rule) 0 → not held)']],
    'no recommendation': [{ secrets: { policy: 'report' } }, ['secrets', 'recommend', 'report']],
    'no measurement': [{ patterns: { policy: 'off' } }, ['patterns', 'no entry', 'off']],
  };
  const base = JSON.parse(fs.readFileSync(path.join(r.repo, 'ci/classes.json'), 'utf8'));
  for (const [name, [change, [rule, before, after]]] of Object.entries(moves)) {
    r.record({ ...base, ...change });
    assert.deepEqual(r.raises(), [{ file: 'ci/classes.json', tool: 'RT_ANALYSIS_CLASSES', rule, before, after, approved: false, approval: null, why: 'uncommitted' }], name);
    r.commit(name);
    assert.deepEqual(r.raises().map((x) => [x.rule, x.approved, x.why]), [[rule, false, 'no trailer']], name);
    r.reset();
    r.record({ ...base, ...change });
    r.commit(name, APPROVED);
    assert.deepEqual(r.raises().map((x) => [x.rule, x.approved, x.approval]), [[rule, true, APPROVAL]], name);
    r.reset();
  }

  r.record({ ...base, mutation: moves['a looser limit'][0].mutation });
  const file = path.join(r.repo, 'report/context.json');
  r.put('report/context.json', { files: [], raises: r.raises() });
  const v = verdict({ reportDir: path.join(r.repo, 'report'), baselineDir: r.baselineDirs, changed: readContextFile(file).changed, record: { classes: {}, problem: null } });
  assert.equal(v.verdict, 'FAILED');
  const said = logLines(v).join('\n');
  assert.match(said, /^== static analysis: FAILED: RT_ANALYSIS_CLASSES lowered with no approval, 2 did not run/m);
  assert.match(said, /^!! RT_ANALYSIS_CLASSES: a raise with no approval fails the run: ci\/classes\.json lowers mutation: required, gate at 0 → required, gate at 3 \(mutmut · survived 0 → 3\) \(not committed\) from the merge base's with no approval: .*the trailer "Ratchet-Raise-Approved: <the link to the approving comment>" on the commit of this branch that lowers it$/m);
  r.reset();
  r.put('rational-trains.product.conf', 'RT_STATIC_BASELINES=baseline\nRT_ANALYSIS_CLASSES=none\n');
  assert.deepEqual(r.raises().map((x) => [x.file, x.rule, x.after]), [['ci/classes.json', 'mutation', 'no entry (mutmut · survived 0 → not held, mutmut · score 0 → not held)'], ['ci/classes.json', 'secrets', 'no entry']], 'the record no longer named: lint alone asks as before, what its baseline enforces');
});

// protects: [2603-c1812d] policy names ranked in place of what they permit: a gate at 10 reads stricter than a ratchet at 0
test('[2603-c1812d] a ratchet and a gate are compared by what each permits, in the direction of its figure, and a tightening passes', () => {
  const r = classRepo({ lint: { policy: 'ratchet' }, mutation: { policy: 'gate', limit: { score: 80, survived: 5 } }, coverage: { policy: 'ratchet' }, complexity: { policy: 'gate', limit: 3 } }, { ruff: ['enforce', {}], mutmut: ['report'], crap: ['report', { crap: 5 }] });
  const base = JSON.parse(fs.readFileSync(path.join(r.repo, 'ci/classes.json'), 'utf8'));
  const said = (change) => (r.record({ ...base, ...change }), r.raises().map((x) => [x.rule, x.after]));
  assert.deepEqual(said({ lint: { policy: 'gate', limit: 10 } }), [['lint', 'gate at 10 (ruff · * 0 → 10, ruff · (any other rule) 0 → 10)']], 'a ratchet at 0 to a gate at 10');
  assert.deepEqual(said({ lint: { policy: 'gate', limit: 0 } }), []);
  assert.deepEqual(said({ mutation: { policy: 'gate', limit: { score: 70, survived: 5 } } }), [['mutation', 'gate at score 70, survived 5 (mutmut · score 80 → 70)']], 'a floor loosens downwards');
  assert.deepEqual(said({ mutation: { policy: 'gate', limit: { score: 90, survived: 0 } }, complexity: { policy: 'gate', limit: 2 }, duplication: { required: true, policy: 'recommend' } }), [], 'each a tightening');
  assert.deepEqual(said({ coverage: { policy: 'gate', limit: 4 } }), [], 'crap was allowed 5');
  assert.deepEqual(said({ coverage: { policy: 'gate', limit: 6 } }), [['coverage', 'gate at 6 (crap · crap 5 → 6)']], "though complexity's gate still holds it at 3: the class's own bar went down");
  assert.deepEqual(said({ complexity: { policy: 'ratchet' } }), [['complexity', 'ratchet (crap · crap 3 → 5)']], 'a gate at 3 to a baseline of 5');

  r.record({ ...base, lint: { policy: 'gate', limit: 4 } });
  r.commit('four', APPROVED);
  r.record({ ...base, lint: { policy: 'gate', limit: 6 } });
  r.commit('six');
  assert.deepEqual(r.raises().map((x) => [x.rule, x.approved, x.why]), [['lint', false, 'no trailer']], 'an approval covers what it approved, never the next step');
  r.record({ ...base, lint: { policy: 'gate', limit: 4 } });
  r.commit('back to four');
  assert.deepEqual(r.raises().map((x) => [x.rule, x.approved]), [['lint', true]]);
  r.record({ ...base, lint: { policy: 'gate', limit: 6 } });
  r.commit('six, approved', AGAIN);
  assert.deepEqual(r.raises().map((x) => x.approved), [true]);
});

// protects: an approval of one sample covering a later one, or a first sample un-holding every other run unseen (integration)
test("[2656-25b92e] a mutation baseline's sample is approved by the commit that moved it, a first one is a raise, and no other tool's reading is", () => {
  const read = (mode) => ({ reading: { commit: 'abc1234', date: '2026-12-22', version: '1', config: null, scope: { mode } } });
  const r = classRepo({}, { mutmut: ['enforce'], ruff: ['enforce'] });
  const put = (tool, extra = {}, mode = 'enforce') => r.put(`baseline/${tool}.json`, formatBaseline({ tool, mode, rules: {}, reportOnly: {}, ...extra }));
  const said = () => r.raises().map((x) => [x.tool, x.rule, x.before, x.after, x.approval ?? x.why]);
  put('ruff', read('full'));
  put('mutmut', read('full'));
  assert.deepEqual(said(), [['mutmut', '(the sample)', 'any', 'full', 'uncommitted']]);
  r.commit('a sample');
  assert.deepEqual(said(), [['mutmut', '(the sample)', 'any', 'full', 'no trailer']]);
  put('mutmut', read('affected'));
  r.commit('another, approved', APPROVED);
  assert.deepEqual(said(), [['mutmut', '(the sample)', 'any', 'affected', 'no trailer']], 'an approval over an unapproved sample approves nothing');
  put('mutmut');
  r.commit('back to none');
  assert.deepEqual(said(), []);
  put('mutmut', read('affected'));
  r.commit('from none, approved', AGAIN);
  assert.deepEqual(said().map((x) => x.at(-1)), [AGAIN.split(': ')[1]]);
  const file = path.join(r.repo, 'context.json');
  put('mutmut', read('full'));
  fs.writeFileSync(file, JSON.stringify({ files: [], raises: r.raises() }));
  assert.deepEqual(readContextFile(file).changed.raises.map((x) => [x.rule, x.approved]), [['(the sample)', false]], 'the uploaded context keeps it');
  put('mutmut', read('full'), 'report');
  assert.deepEqual(r.raises().map((x) => x.rule), ['(mode)'], 'a baseline that holds nothing has no sample to hold');
});

// protects: a baseline the record holds raised, or switched off, while its own mode says report
test('a baseline is judged under the policies that read it: a report-mode count a ratchet holds, a tool a gate needs', () => {
  const r = classRepo({ complexity: { policy: 'ratchet' }, mutation: { policy: 'gate', limit: 0 } }, { ruff: ['report', { complexity: 5, unused: 2 }], mutmut: ['report'], dupes: ['enforce'] });
  const said = () => r.raises().map((x) => [x.tool, x.rule, x.before, x.after, x.unheld ?? null]);
  r.baseline('ruff', 'report', { complexity: 9, unused: 7 });
  assert.deepEqual(said(), [['ruff', 'complexity', 5, 9, null]], 'lint asks what the mode does: report');
  r.baseline('ruff', 'enforce', { complexity: 5, unused: 7 });
  assert.deepEqual(said(), [], 'held for the first time is a tightening');
  r.baseline('ruff', 'report', { complexity: 5, unused: 2 });
  r.baseline('mutmut', 'off');
  assert.deepEqual(said(), [['mutmut', '(mode)', 0, null, 'the mode, report → off']], 'the gate goes with the tool');
  fs.rmSync(path.join(r.repo, 'baseline/mutmut.json'));
  assert.deepEqual(said(), [['mutmut', '(mode)', 0, null, 'deleted']]);
  r.reset();
  r.baseline('dupes', 'report');
  assert.deepEqual(said().map((x) => x.slice(0, 2)), [['dupes', '(mode)']]);

  const both = classRepo({ complexity: { policy: 'gate', limit: 4 } }, { ruff: ['enforce'] });
  both.baseline('ruff', 'report');
  assert.deepEqual(both.raises().map((x) => [x.tool, x.rule, x.unheld]), [['ruff', '(any other rule)', 'the mode, enforce → report']], 'lint let go behind the gate that keeps its tool held');
});

// protects: a gate put on a percentage read as a raise, since the ratchet was taken to hold it at 0
test('a gate on a figure the run gives as a metric is no raise: no baseline ever held it', () => {
  const r = classRepo({}, { dupes: ['enforce'] });
  r.record({ duplication: { policy: 'gate', limit: 3 } });
  const raises = r.raises();
  assert.deepEqual(raises.map((x) => [x.rule, x.figures]), [['duplication', [{ tool: 'dupes', metric: 'pct', settledBy: 'metrics' }]]]);
  const reportDir = path.join(r.repo, 'report');
  const judged = (result) => (r.put('report/static/dupes.json', { status: 'ok', rules: {}, metrics: {}, ...result }), verdict({ reportDir, baselineDir: r.baselineDirs, changed: { files: [], raises }, missing: 'warn' }).verdict);
  assert.equal(judged({ metrics: { pct: 2 } }), 'PASSED');
  assert.equal(judged({ rules: { pct: { count: 2 } } }), 'FAILED', 'a rule at 0 was held');
  assert.equal(judged({}), 'FAILED', 'and a figure the run did not give is not known');
  const gated = classRepo({ duplication: { policy: 'gate', limit: 3 } }, { dupes: ['enforce'] });
  gated.record({ duplication: { policy: 'gate', limit: 5 } });
  assert.deepEqual(gated.raises().map((x) => [x.after, x.figures]), [['gate at 5 (dupes · pct 3 → 5)', undefined]], 'a gate held it, metric or not');
});

// protects: a gate on a percentage dropped for a ratchet, which holds no percentage, with nobody asked (R1 S1)
test('[2603-c1812d] a gate given up for a ratchet that may not hold its figure is a raise, unless the run gives the figure as a rule', () => {
  const r = classRepo({ duplication: { policy: 'gate', limit: { pct: 3 } } }, { dupes: ['report', { lines: 140 }] });
  r.record({ duplication: { policy: 'ratchet' } });
  const raises = r.raises();
  assert.deepEqual(raises.map((x) => [x.rule, x.after, x.figures]), [['duplication', 'ratchet (dupes · pct 3 → not held)', [{ tool: 'dupes', metric: 'pct', settledBy: 'rules' }]]]);
  const judged = (result) => (r.put('report/static/dupes.json', { status: 'ok', rules: {}, metrics: {}, ...result }), verdict({ reportDir: path.join(r.repo, 'report'), baselineDir: r.baselineDirs, changed: { files: [], raises }, missing: 'warn' }).verdict);
  assert.deepEqual([judged({ metrics: { pct: 50 } }), judged({ rules: { pct: { count: 0 } } }), judged({})], ['FAILED', 'PASSED', 'FAILED']);
  r.commit('a ratchet in its place', APPROVED);
  assert.deepEqual(r.raises().map((x) => x.approved), [true]);
  r.reset();
  r.record({ duplication: { required: true, policy: 'gate', limit: { pct: 3 } } });
  assert.deepEqual(r.raises(), []);

  const both = classRepo({ duplication: { required: true, policy: 'ratchet' } }, { dupes: ['enforce'] });
  both.record({ duplication: { policy: 'ratchet' } });
  assert.deepEqual(both.raises().map((x) => [x.after, x.figures]), [['ratchet', undefined]], 'a figure open on both sides moved nowhere');
});

// protects: the record read past a line that unsets it, or a limit loosened where no tool reads its class yet (R1 C2, SK1)
test('[2603-c1812d] an empty RT_ANALYSIS_CLASSES unsets the record as the loader reads it, and a class with no tool keeps its per-figure limits', () => {
  const r = classRepo({ mutation: { policy: 'gate', limit: 0 }, boundaries: { policy: 'gate', limit: { cycles: 0 } } }, { mutmut: ['report'] });
  fs.appendFileSync(path.join(r.repo, 'rational-trains.product.conf'), 'RT_ANALYSIS_CLASSES=\n');
  assert.deepEqual(r.raises().map((x) => [x.rule, x.before, x.after.split(' (')[0]]), [['boundaries', 'gate at cycles 0', 'no entry'], ['mutation', 'gate at 0', 'no entry']]);
  r.reset();
  const said = (limit) => (r.record({ mutation: { policy: 'gate', limit: 0 }, boundaries: { policy: 'gate', limit } }), r.raises().map((x) => [x.before, x.after]));
  assert.deepEqual(said({ cycles: 100 }), [['gate at cycles 0', 'gate at cycles 100']]);
  assert.deepEqual(said({ other: 0 }), [['gate at cycles 0', 'gate at other 0']]);
  assert.deepEqual([said({ cycles: 0, other: 5 }), said(0)], [[], []]);
});

// protects: the launcher's own command blind to the record: the classes come from the adapters, which it loads beside itself
test('[2603-c1812d] cloud-test.sh\'s command reads each tool\'s classes and hands the class raise up, and the verdict it is handed to fails', () => {
  const root = path.join(scratch('static-raise-cli-'), 'product');
  copySystem(path.join(root, 'rational-trains'));
  const put = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), value);
  };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  put('package.json', '{"name":"p"}');
  put('rational-trains.product.conf', 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_STATIC_BASELINES=baseline\nRT_ANALYSIS_CLASSES=classes.json\n');
  put('baseline/jscpd.json', formatBaseline({ tool: 'jscpd', mode: 'enforce', rules: { 'duplicated-lines': 4 }, reportOnly: {} }));
  put('classes.json', '{ "duplication": { "policy": "ratchet" } }');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  put('flags.json', JSON.stringify({ base: { ref: 'origin/main', mergeBase: git('rev-parse', 'HEAD') } }));
  const ratchet = (...args) => spawnSync(process.execPath, ['rational-trains/ci/static/ratchet.mjs', ...args], { cwd: root, encoding: 'utf8', timeout: 120_000, env: { PATH: process.env.PATH, HOME: root, STATIC_CONTEXT: path.join(root, 'context.json') } });
  const context = () => {
    const r = ratchet('--changed', '--flag-context', 'flags.json', '--out', 'context.json');
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(fs.readFileSync(path.join(root, 'context.json'), 'utf8')).raises;
  };
  assert.deepEqual(context(), []);
  put('classes.json', '{ "duplication": { "policy": "gate", "limit": { "duplicated-lines": 9 } } }');
  git('commit', '-aqm', 'nine');
  assert.deepEqual(context().map((r) => [r.rule, r.after, r.why]), [['duplication', 'gate at duplicated-lines 9 (jscpd · duplicated-lines 4 → 9)', 'no trailer']]);
  const judged = ratchet('--report', 'report');
  assert.equal(judged.status, 1, judged.stdout + judged.stderr);
  assert.match(judged.stdout, /RT_ANALYSIS_CLASSES lowered with no approval/);

  // R1 C1: a declaration's own change of its figure's name hiding the limit the run still judges by.
  const declared = (metric) => put('tools/mutmut.json', JSON.stringify({ contract: 1, kind: 'declaration', seam: 'static', adapter: { id: 'mutmut', version: '1' }, invoke: { profile: 'command', argv: ['mutmut'] }, enforcement: 'enforce', spec: { tool: 'mutmut', format: 'findings', classes: [count('mutation', metric, 'higher')] } }));
  fs.appendFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_STATIC_ADAPTERS=tools\n');
  put('baseline/mutmut.json', formatBaseline({ tool: 'mutmut', mode: 'report', rules: {}, reportOnly: {} }));
  put('classes.json', '{ "mutation": { "policy": "gate", "limit": { "score": 80 } } }');
  declared('score');
  git('add', '-A');
  git('commit', '-qm', 'a new base');
  put('flags.json', JSON.stringify({ base: { ref: 'origin/main', mergeBase: git('rev-parse', 'HEAD') } }));
  declared('score_v2');
  put('classes.json', '{ "mutation": { "policy": "gate", "limit": { "score": 70 } } }');
  git('commit', '-aqm', 'seventy, by another name');
  assert.deepEqual(context().map((r) => [r.rule, r.after]), [['mutation', 'gate at score 70 (mutmut · score 80 → 70)']]);
});
