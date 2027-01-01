// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import { postedData, renderCar, renderTrain } from '../car-report.mjs';
import { findingsOf } from '../lib/report-findings.mjs';
import { carList, withRequested } from '../lib/report-reviewers.mjs';
import { roundsByRule } from '../../quality/summary.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const tests = { commit: H1.slice(0, 7), run: '2026_x_1111111_ff', verdict: 'PASSED', tests: { passed: 10, total: 10 }, files: { failed: 0, total: 2 }, lint: { errors: 0, warnings: 0 }, seconds: 10, wallSeconds: 20, costUsd: 0.1, report: null };
const sonnet = { kind: 'claude-review', model: 'claude-sonnet-5-5', effort: 'high', head: H1, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60, costUsd: 0.2 };
const NONE_STARTED = { codex: false, gemini: false, gemini_toolless: false, deepseek: false, deepseek_agentic: false, kimi_agentic: false };

/** The list a deployment's RT_CAR_REVIEWERS gives, as the report's own loader reads it in a process of its own. */
function deploymentList(value) {
  const code = `const { DEPLOYMENT_LIST } = await import(${JSON.stringify(new URL('../lib/report-reviewers.mjs', import.meta.url).href)}); process.stdout.write(JSON.stringify(DEPLOYMENT_LIST));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, RT_CAR_REVIEWERS: value }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

/** A round-1 report where Sonnet reviewed and nobody started anybody else. */
const report = (list) => renderCar({ pr: 7, head: H1, tests, sonnet, rows: findingsOf({ sonnet }), version: null, due: list.due, dueFrom: list, started: NONE_STARTED });

/** A car issue's body by its number; the issue gh view answers. */
const issues = (bodies) => (args) => issueSaid(bodies[args[2]] ?? '**Developer effort:** high\n');

// protects: an empty "did not run" Gemini column, and a Gemini "not run" line, on every car of a deployment that never asked for it
test("[2096-5a6e63] with RT_CAR_REVIEWERS=sonnet the car report has no Gemini column and roundsByRule owes no Gemini line; with sonnet,gemini it has the column", () => {
  const alone = deploymentList('sonnet');
  assert.deepEqual([alone.keys, alone.due, alone.level], [['sonnet'], [], 'env']);
  const body = report(alone);
  assert.match(body, /^\| \| Sonnet 5\.6 \(high\) \|$/m);
  assert.match(body, /^\*\*Reviews\*\*: the same PR, the same review task and quote gate\. Sonnet has no shell, and its prompt says so\. /m);
  assert.match(body, /^\| gate \| ` PASS \(no findings\) ` \|$/m);
  assert.deepEqual(['reviewers', 'requested', 'notStarted'].map((k) => postedData(body)[k]), [['sonnet'], ['sonnet'], []]);

  const both = deploymentList('sonnet,gemini');
  const listed = report(both);
  assert.match(listed, /^\| \| Sonnet 5\.6 \(high\) \| Gemini \|$/m);
  assert.match(listed, /^\| gate \| ` PASS \(no findings\) ` \| not started \|$/m);
  assert.deepEqual(['reviewers', 'requested', 'notStarted'].map((k) => postedData(listed)[k]), [['sonnet', 'gemini'], ['sonnet', 'gemini'], ['gemini']]);

  const r = (round, head, reviewer) => ({ round: String(round), head, reviewer, gate: 'PASS', kept: '0', changed_read: 1, changed_files: 1 });
  assert.deepEqual(roundsByRule([r(1, H1, 'sonnet'), r(2, H2, 'sonnet')]), []);
  assert.deepEqual(roundsByRule([r(1, H1, 'sonnet'), r(1, H1, 'gemini'), r(2, H2, 'sonnet')]), [{ round: 2, head: H2, reviewer: 'gemini' }]);
});

// protects: rt#1985's "0 (not started on 16)" for a Gemini no car asked for, from reports saved before the fix
test('[2096-fff6df] with RT_CAR_REVIEWERS=sonnet the train report has no Gemini column and no "not started" for it, also over a report saved with gemini in notStarted', () => {
  const alone = deploymentList('sonnet');
  const now = postedData(report(alone));
  const { requested, ...before } = { ...now, pr: 8, notStarted: ['gemini'] };
  assert.deepEqual(requested, ['sonnet']);
  const cars = withRequested([now, before], (car) => 2000 + car.pr, { gh: issues({}), deployment: alone });
  assert.deepEqual(cars.map((c) => c.requested), [['sonnet'], ['sonnet']], "the older report's request is read again from its car's settings");
  for (const train of [renderTrain(cars), renderTrain([before])]) {
    assert.match(train, /^\| \| Sonnet 5\.6 \(high\) \|$/m);
    assert.match(train, /^\| cars reviewed \| \d \|$/m);
    assert.doesNotMatch(train, /Gemini|not started/);
  }
});

// protects: a car that asked for Gemini on its own line losing its column, or its "not started" count, under a Sonnet-only deployment
test("[2096-fff6df] a car whose own **Reviewers:** line names gemini under a Sonnet-only deployment keeps its Gemini column in its report and in the train report, saved or read again", () => {
  const alone = deploymentList('sonnet');
  const gh = issues({ 2097: '**Developer effort:** high\n**Reviewers:** sonnet, gemini\n' });
  const own = carList(2097, { gh, deployment: alone });
  assert.deepEqual([own.keys, own.due, own.from], [['sonnet', 'gemini'], ['gemini'], 2097]);
  assert.equal(carList(2098, { gh, deployment: alone }), alone, "no line of its own: the deployment's list");
  const said = [];
  assert.equal(carList(2099, { gh: () => { throw new Error('gh: not found'); }, deployment: alone, err: (s) => void said.push(s) }), alone);
  assert.match(said.join(''), /^== #2099's \*\*Reviewers:\*\* line not read \(gh: not found\): RT_CAR_REVIEWERS's list stands for it$/m);

  const body = report(own);
  assert.match(body, /^\| \| Sonnet 5\.6 \(high\) \| Gemini \|$/m);
  assert.match(body, /^\| gate \| ` PASS \(no findings\) ` \| not started \|$/m);
  assert.match(body, /^\*\*Round 1's reviewers:\*\* Sonnet, Gemini, from #2097's own \*\*Reviewers:\*\* line, which wins over `RT_CAR_REVIEWERS`\.$/m);
  const data = postedData(body);
  assert.deepEqual([data.requested, data.notStarted], [['sonnet', 'gemini'], ['gemini']]);

  const { requested, ...before } = { ...data, pr: 10 };
  const cars = withRequested([{ ...data, pr: 9 }, before], () => 2097, { gh, deployment: alone });
  assert.deepEqual(cars.map((c) => c.requested), [requested, ['sonnet', 'gemini']]);
  const train = renderTrain(cars);
  assert.match(train, /^\| \| Sonnet 5\.6 \(high\) \| Gemini \|$/m);
  assert.match(train, /^\| cars reviewed \| 2 \| 0 \(not started on 2\) \|$/m);
});
