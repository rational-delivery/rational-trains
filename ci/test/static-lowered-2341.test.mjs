// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { brief, buildContext, formatBaseline, logLines, readBaseline, readContextFile, update, updateLines, verdict } from '../static/ratchet.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { crapRefusal } from '../../train/queue-crap.mjs';

const TRAIN = 'origin/train/0.8.10';
const FOLDER = '.rational/baseline';
const SYSTEM = 'rational-trains/ci/static/system-baseline';
const ROUTE = "only the train's release lowers a baseline, on the merged tree (#2341): put the count back";
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

/** A repository whose merge base holds `baselines`, by path without `.json`; `run(ref, now, o)` is the verdict of a car that wrote `now`, by the context alone, as the cloud reads it. */
function repoWith(baselines) {
  const root = scratch('lowered-2341-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (files) => {
    for (const [name, b] of Object.entries(files)) {
      const file = path.join(root, `${name}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, formatBaseline({ tool: path.basename(name), mode: 'enforce', note: null, reportOnly: {}, ...b }));
    }
  };
  write(baselines);
  git(['init', '-q', '-b', 'main']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  const mergeBase = git(['rev-parse', 'HEAD']).trim();
  const dirs = [...new Set(Object.keys(baselines).map((name) => path.join(root, path.dirname(name))))];
  const reportDir = scratch('lowered-2341-report-');
  const found = (tool, data) => {
    fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
    fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ status: 'ok', ...data }));
  };
  const contextOf = (ref, now, copy = null, baselineDirs = dirs) => {
    write(now);
    const file = path.join(scratch('lowered-2341-context-'), 'static-context.json');
    fs.writeFileSync(file, JSON.stringify(buildContext({ flagContext: { base: { ref, mergeBase } }, git, root, baselineDirs, copy })));
    return readContextFile(file).changed;
  };
  const run = (ref, now, { copy = null, baselineDir = dirs, ...o } = {}) => verdict({ reportDir, baselineDir, changed: contextOf(ref, now, copy, baselineDir), kept: [], record: { classes: {} }, ...o });
  return { root, dirs, reportDir, found, contextOf, run };
}
const counts = (rules) => ({ rules: Object.fromEntries(Object.entries(rules).map(([rule, count]) => [rule, { count }])) });
const loweredIn = (v) => v.tools.filter((t) => t.lowers).map((t) => t.tool);

function greenReport(dir) {
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${name}.txt`), '');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100' };
}

// protects: [2341-e71502] a baseline lowered on a car's tree, wrong once another car merges first (integration)
test('[2341-e71502] a car\'s run fails on a baseline it lowered, read from the context alone, naming the file, the rule and both counts', () => {
  const p = repoWith({ [`${FOLDER}/standin`]: { rules: { complexity: 5, lines: 9 } }, [`${SYSTEM}/other`]: { rules: { max: 2 } } });
  p.found('standin', counts({ complexity: 3, lines: 0 }));
  p.found('other', counts({ max: 2 }));
  const lowered = { [`${FOLDER}/standin`]: { rules: { complexity: 3 } } };
  const v = p.run(TRAIN, lowered);
  const row = `${FOLDER}/standin.json`;
  const said = `it lowers complexity 5 → 3, lines 9 → 0 below the merge base's: ${ROUTE}`;
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(v.tools.filter((t) => t.failed).map((t) => [t.tool, t.reason]), [[row, said]]);
  assert.deepEqual([v.counts.lowered, v.counts.invalid, brief(v).base], [1, 1, TRAIN]);
  const log = logLines(v);
  assert.equal(log[0], '== static analysis: FAILED: 1 lowered baseline refused, 2 ran');
  assert.ok(log.includes(`!! ${row}: ${said}`), log.join('\n'));

  const summary = summarise(p.reportDir, greenReport(p.reportDir), { baselineDir: p.dirs, changed: p.contextOf(TRAIN, lowered), release: false, record: { classes: {} } });
  assert.deepEqual([summary.verdict, summary.onlyStaticFailed], ['FAILED', true]);
  const printed = summaryLines({ ...summary, staticAnalysis: brief(summary.staticAnalysis) });
  assert.ok(printed.includes(`   STATIC ${row}: ${said}`), printed.join('\n'));
  const page = renderReport(summary);
  assert.match(page, /1 baseline lowered/);
  assert.doesNotMatch(page, /baseline unreadable/);
});

// protects: [2341-e71502] the release's own lowering, a hotfix or a copy's refresh failed as a car's (integration)
test('[2341-e71502] a release, a survey, a base of main, a copy and an unchanged baseline pass', () => {
  const base = { [`${SYSTEM}/standin`]: { rules: { complexity: 5 } } };
  const lower = { [`${SYSTEM}/standin`]: { rules: { complexity: 3 } } };
  const p = repoWith(base);
  p.found('standin', counts({ complexity: 3 }));
  assert.equal(p.run(TRAIN, lower).verdict, 'FAILED');
  assert.equal(p.run(TRAIN, lower, { release: true }).verdict, 'PASSED');
  assert.equal(p.run(TRAIN, lower, { survey: true }).verdict, 'PASSED');
  assert.equal(p.run('origin/main', lower).verdict, 'PASSED');
  assert.equal(p.run(TRAIN, lower, { copy: 'rational-trains/' }).verdict, 'PASSED');
  assert.equal(p.run(TRAIN, base).verdict, 'PASSED');
});

// protects: [2341-e71502] a car held for a count no release would lower, so that putting it back never helps (integration)
test('[2341-e71502] a baseline no release lowers passes: not enforced, a rule out of depcruise\'s config, a mutation one of the whole code', () => {
  const rules = { rules: { survived: 9 } };
  const p = repoWith({ [`${FOLDER}/depcruise`]: { rules: { gone: 2, kept: 4 } }, [`${FOLDER}/draft`]: { mode: 'report', ...rules }, [`${FOLDER}/mut`]: rules });
  const metrics = { caught: 8, survived: 2, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'whole', complete: true, baseline: 'passed' };
  p.found('depcruise', counts({ kept: 4 }));
  p.found('draft', counts({ survived: 2 }));
  p.found('mut', { ...counts({ survived: 2 }), metrics });
  const now = { [`${FOLDER}/depcruise`]: { rules: { kept: 4 } }, [`${FOLDER}/draft`]: { mode: 'report', rules: { survived: 2 } }, [`${FOLDER}/mut`]: { rules: { survived: 2 } } };
  assert.deepEqual(loweredIn(p.run(TRAIN, now)), []);

  p.found('depcruise', counts({ gone: 0, kept: 4 }));
  assert.deepEqual(loweredIn(p.run(TRAIN, now)), [`${FOLDER}/depcruise.json`], 'the config still names it');
  fs.rmSync(path.join(p.reportDir, 'static', 'mut.json'));
  fs.writeFileSync(path.join(p.reportDir, 'static-classes.json'), JSON.stringify([{ tool: 'mut', classes: [{ class: 'mutation', metric: 'survived' }] }]));
  p.found('depcruise', counts({ kept: 4 }));
  assert.deepEqual(loweredIn(p.run(TRAIN, now)), [], 'a mutation tool that left no result');
});

// protects: [2341-e71502] a lowering hidden by a move of the baseline's folder (integration)
test('[2341-e71502] a baseline moved to another folder is compared with itself where it was', () => {
  const p = repoWith({ [`${FOLDER}/standin`]: { rules: { complexity: 5 } }, [`${FOLDER}/other`]: { rules: {} } });
  p.found('standin', counts({ complexity: 3 }));
  fs.writeFileSync(path.join(p.root, 'rational-trains.product.conf'), 'RT_STATIC_BASELINES=moved\n');
  fs.rmSync(path.join(p.root, FOLDER, 'standin.json'));
  const dirs = [path.join(p.root, 'moved'), ...p.dirs];
  assert.deepEqual(loweredIn(p.run(TRAIN, { 'moved/standin': { rules: { complexity: 5 } } }, { baselineDir: dirs })), []);
  assert.deepEqual(loweredIn(p.run(TRAIN, { 'moved/standin': { rules: { complexity: 3 } } }, { baselineDir: dirs })), ['moved/standin.json']);
});

// protects: [2341-e71502] a car held for a count its class's gate judges, which the release leaves as it is (integration)
test('[2341-e71502] a rule a gate holds passes, and one a ratchet holds fails, whatever the baseline\'s own mode', () => {
  const classes = [{ class: 'complexity', metric: 'complexity', unit: 'findings', direction: 'lower' }];
  for (const mode of ['enforce', 'report']) {
    const p = repoWith({ [`${FOLDER}/standin`]: { mode, rules: { complexity: 5 } } });
    p.found('standin', { ...counts({ complexity: 3 }), classes });
    const under = (complexity) => loweredIn(p.run(TRAIN, { [`${FOLDER}/standin`]: { mode, rules: { complexity: 3 } } }, { record: { classes: { complexity } } }));
    assert.deepEqual(under({ policy: 'gate', limit: 5 }), [], mode);
    assert.deepEqual(under({ policy: 'ratchet' }), [`${FOLDER}/standin.json`], mode);
  }
});

// protects: [2341-e71502] the command a raise names writing lowerings the car's next run fails on (integration)
test("[2341-e71502] a car's --update writes the approved raise and leaves the slack to the release", () => {
  const p = repoWith({ [`${FOLDER}/standin`]: { rules: { complexity: 5, lines: 2 } } });
  p.found('standin', counts({ complexity: 3, lines: 4 }));
  const raise = (keepSlack) => update({ reportDir: p.reportDir, baselineDir: p.dirs, tools: ['standin'], raise: true, write: keepSlack, keepSlack, record: {} });
  assert.deepEqual(raise(false).entries[0].lowered.map((r) => r.rule), ['complexity'], 'outside a car it lowers');
  const done = raise(true);
  assert.deepEqual({ ...readBaseline(p.dirs, 'standin').rules }, { complexity: 5, lines: 4 });
  assert.match(updateLines(done).join('\n'), /standin: RAISED lines 2 → 4; left complexity 5 → 3 to the train's release/);
});

// protects: [2341-e71502] the check marking crapper itself, whose state the queue's CRAP gate reads (integration)
test('[2341-e71502] a rule no longer held is the raise check\'s, and the tool\'s own row keeps its state', () => {
  const p = repoWith({ [`${FOLDER}/crapper`]: { rules: { 'crap-over-30': 9, 'crap-over-30:excess': 40, other: 3 } } });
  p.found('crapper', counts({ 'crap-over-30': 7, other: 3 }));
  const v = p.run(TRAIN, { [`${FOLDER}/crapper`]: { rules: { 'crap-over-30': 7 }, reportOnly: { other: 'counted' } } });
  const lowers = v.tools.find((t) => t.lowers)?.lowers;
  assert.deepEqual(lowers.map((l) => [l.rule, l.before, l.after]), [['crap-over-30', 9, 7]]);

  p.found('crapper', counts({ 'crap-over-30': 7, 'crap-over-30:excess': 40, other: 3 }));
  const only = p.run(TRAIN, { [`${FOLDER}/crapper`]: { rules: { 'crap-over-30': 7, 'crap-over-30:excess': 40, other: 3 } } });
  assert.deepEqual([only.verdict, only.tools.find((t) => t.tool === 'crapper').state], ['FAILED', 'ok']);
  const head = 'abcdef0123456789abcdef0123456789abcdef01';
  assert.equal(crapRefusal({ run: 'r', commit: 'abcdef01', coverageBuild: true, staticAnalysis: brief(only) }, head), null);
});

// protects: [2341-e71502] a context from another hand failing or passing a run by a list of the wrong shape (unit)
test('[2341-e71502] the context keeps a lowering of its shape alone', () => {
  const file = path.join(scratch('lowered-2341-shape-'), 'context.json');
  const good = { file: `${FOLDER}/a.json`, tool: 'a', rule: 'x', before: 3, after: 1, mode: 'enforce', sample: null };
  const read = (lowers) => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, files: [], lowers }));
    return readContextFile(file).changed.lowers;
  };
  assert.deepEqual(read([good, { ...good, after: 3 }, { ...good, before: '3' }, { ...good, rule: null }, { ...good, sample: 4 }, null, 'x']), [good]);
  assert.equal(read('none'), undefined);
});
