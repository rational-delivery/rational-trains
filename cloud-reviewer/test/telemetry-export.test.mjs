import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { config, KEYS } from '../../lib/config.mjs';
import { deploymentOf } from '../../lib/files.mjs';
import { FIRST } from '../../lib/inbox.mjs';
import { REVIEWER_KEYS } from '../../lib/reviewers.mjs';
import { EFFORTS, TEST_REAL_HOME } from '../../lib/settings.mjs';
import { append } from '../../quality/journal.mjs';
import { carKey, ERRORS_SINCE, FIELDS, main, normalizeTelemetry, OUTCOMES, outboxDir, saltOf, validateTelemetry } from '../../quality/telemetry.mjs';
import { STOP_CHECKS } from '../../train/gate-row.mjs';
import { QUEUE_STOPS } from '../../train/queue-stop.mjs';

process.env.RT_GCP_PROJECT = 'none';
process.env[KEYS.repoOwner.variable] = 'marker-owner-203';
process.env[KEYS.repoName.variable] = 'marker-repo-203';
process.env.RT_PREVIEW_PROJECT = 'acme-app';

const token = 'sqlite';
const NOW = Date.parse('2026-11-03T12:00:00Z');
const at = (/** @type {number} */ hoursAgo) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
const MARKERS = ['MARKER-TITLE', 'MARKER-PLACE', 'MARKER-NOTE', 'MARKER-BRANCH', 'MARKER-PATH', 'MARKER-DETAIL', 'MARKER-REASON', 'MARKER-ACCOUNT', 'MARKER-URL', 'marker-owner-203', 'marker-repo-203'];
const SCRIPT = fileURLToPath(new URL('../../quality/telemetry.mjs', import.meta.url));

/** One merged PR of a car, with rows in every table the exporter reads, its texts carrying markers. */
async function seed({ pr, issue, merged, opened = merged + 5, unread = false, priced = true, version = ERRORS_SINCE }) {
  const branch = `feat/${issue}-MARKER-BRANCH`;
  const head = `h${pr}`;
  const base = { pr, car_issue: issue, branch, head, title: 'MARKER-TITLE', url: 'https://MARKER-URL/pull', source: 'sync', opened_at: at(opened) };
  await append('cars', [{ ...base, recorded_at: at(opened), state: 'OPEN', developer_model: 'claude-opus-5-5', developer_effort: 'xhigh', developer_effort_turns: 'xhigh 40' }, { ...base, recorded_at: at(merged), state: 'MERGED', merged_at: at(merged), merge_commit: `m${pr}` }], { token });
  const diff = { pr, car_issue: issue, head, recorded_at: at(merged), source: 'sync' };
  await append('car_diffs', [{ ...diff, path: `quality/MARKER-PATH-${pr}.mjs`, additions: 100, deletions: 20, comment_additions: 10, comment_deletions: 2, blank_additions: 5, blank_deletions: 1 }, { ...diff, path: `cloud-reviewer/test/MARKER-PATH-${pr}.test.mjs`, additions: 50, deletions: 0 }, ...(unread ? [{ ...diff, path: `quality/generated-${pr}.mjs`, additions: 3000, deletions: 0 }] : [])], { token });
  const review = { pr, head, recorded_at: at(merged + 1), source: 'car-report', round: 1, kept: 2, verified_real: 1, verified_false: 1, real_critical: 0, dropped: 0, same_place: 1, changed_read: 2, changed_files: 2, seconds: 120, cost_usd: '0.5', harness: 'agentic', tokens_input: 1000, tokens_cached: 800, tokens_output: 200 };
  await append('review_runs', [{ ...review, reviewer: 'sonnet', model: 'claude-sonnet-5-5', effort: 'high', gate: 'FAIL (2 quotes not found in quality/MARKER-PATH.mjs)', billing: 'subscription', late: false }, { ...review, reviewer: 'gemini', model: 'mystery-model-9', gate: 'PASS', billing: 'credits', late: true }], { token });
  const finding = { pr, head, recorded_at: at(merged + 1), source: 'car-report', round: 1, reviewer: 'sonnet', kind: 'kept', title: 'MARKER-TITLE', place: 'quality/MARKER-PLACE.mjs:12', note: 'MARKER-NOTE' };
  await append('findings', [{ ...finding, finding_id: 'S1', severity: 'P2', verdict: 'real' }, { ...finding, finding_id: 'S2', severity: 'P3', verdict: 'false' }], { token });
  const run = { recorded_at: at(merged + 2), source: 'cloud-test', started_at: at(merged + 3), branch, pr, from_summary: true, report_url: 'https://MARKER-URL/report' };
  await append('test_runs', [{ ...run, run_id: `r${pr}`, verdict: 'PASSED', tests_total: 500, tests_failed: 0, run_seconds: 300, cost_usd: '0.2', scope: 'affected', files_selected: 12 }, { ...run, run_id: `c${pr}`, verdict: 'FAILED', coverage_build: true, tests_failed: 9 }], { token });
  const event = { recorded_at: at(merged), source: 'sync', pr, branch, head, detail: 'MARKER-DETAIL', link: 'https://MARKER-URL/event' };
  await append('car_events', [
    { ...event, event_id: `r${pr}:tests_start`, stage: 'tests_start', ts: at(merged + 3) },
    { ...event, event_id: `r${pr}:tests_end`, stage: 'tests_end', ts: at(merged + 2.9) },
    { ...event, event_id: `${pr}:merged`, stage: 'merged', ts: at(merged) },
    { ...event, event_id: `${pr}:live`, stage: 'live', ts: at(merged - 0.1) },
  ], { token, version });
  if (priced) await append('car_costs', [{ pr, car_issue: issue, recorded_at: at(merged), source: 'project-fields', review_cost_usd: '0.5', test_cost_usd: '0.2', session_cost_usd: '3.25' }], { token });
  const gate = { recorded_at: at(opened + 1), source: 'gate', train_issue: 230, car_issue: issue, account: 'MARKER-ACCOUNT', reason: 'MARKER-REASON' };
  await append('gate_runs', [{ ...gate, run_id: `g${pr}w`, verdict: 'WAIT', waited_s: 0 }, { ...gate, run_id: `g${pr}g`, verdict: 'GO', waited_s: 600 }], { token });
}

const run = async (/** @type {string[]} */ argv) => {
  let out = '';
  let err = '';
  const code = await main(argv, { out: (s) => (out += s), err: (s) => (err += s), now: NOW });
  return { code, out, err };
};
const envelopes = (/** @type {string} */ text) => text.split(/\n(?=\{)/).filter((s) => s.trim()).map((s) => JSON.parse(s));
const keyOf = (/** @type {number} */ issue) => carKey(saltOf(), config().repo, issue);

// protects: a title, place, note, branch, path, repository or exact moment leaving the machine in an envelope
test('--print: no marker, no path, no repository and no moment finer than a day, and the car in numbers', async () => {
  await seed({ pr: 9401, issue: 9301, merged: 48 });
  const { code, out, err } = await run(['--print']);
  assert.equal(code, 0, err);
  for (const marker of MARKERS) assert.ok(!out.includes(marker), marker);
  assert.ok(!out.includes('/'), 'no path, no owner/name, no link');
  assert.doesNotMatch(out, /\d{2}:\d{2}|\b1[6-9]\d{8}\b/, 'no time of day, no epoch seconds');
  const [car] = envelopes(out).filter((e) => e.car_key === keyOf(9301));
  assert.deepEqual(validateTelemetry(car), []);
  assert.equal(car.day, '2026-11-01');
  assert.deepEqual(car.car, { prs: 1, code_added: 85, code_deleted: 17, files: 2, lead_seconds: 18000, developer_model: 'claude-opus-5-5', developer_effort: 'xhigh', review_rounds: 1 });
  assert.deepEqual(car.reviews.map((r) => [r.reviewer, r.model, r.gate, r.level, r.late, r.cost_usd]), [['gemini', 'other', 'PASS', 'car', true, 0.5], ['sonnet', 'claude-sonnet-5-5', 'FAIL', 'car', false, 0.5]]);
  assert.deepEqual([car.findings.by_severity.P2, car.findings.by_severity.P3, car.findings.by_verdict.real, car.findings.by_verdict.false], [1, 1, 1, 1]);
  assert.deepEqual(car.tests, { runs: 1, verdicts: { PASSED: 1, FAILED: 0, other: 0 }, tests_total: 500, tests_failed: 0, run_seconds: 300, cost_usd: 0.2, scope: 'affected', files_selected: 12 });
  assert.deepEqual([car.gate, car.stages, car.costs], [{ runs: 2, waits: 1, waited_s: 600 }, { tests: 360, review: null, merged_to_live: 360, live_to_verified: null }, { review_usd: 0.5, test_usd: 0.2, session_usd: 3.25 }]);
  assert.deepEqual(car.errors, { ...zeros(), review_fail: 1 }, "sonnet's FAIL; the coverage build's FAILED is no car's");
});

const zeros = () => Object.fromEntries([...FIELDS.lists.error_code, 'other'].map((k) => [k, 0]));

// protects: #956 G13 an error code read from a reason's or a detail's words, or a STOP or a queue stop not counted by its closed word
test('errors count the STOPs by their check, the failed runs, the FAIL reviews and the queue stops by their step; anything else is other', async () => {
  await seed({ pr: 9411, issue: 9309, merged: 2 });
  const gate = { recorded_at: at(4), source: 'gate', train_issue: 230, car_issue: 9309, reason: 'MARKER-REASON', verdict: 'STOP' };
  await append('gate_runs', [{ ...gate, run_id: 'g9411s1', stop_check: 'load' }, { ...gate, run_id: 'g9411s2', stop_check: 'load' }, { ...gate, run_id: 'g9411s3', stop_check: null }, { ...gate, run_id: 'g9411s4', verdict: 'WAIT', stop_check: null }], { token });
  const stop = { recorded_at: at(3), source: 'release-queue', pr: 9411, stage: 'queue_stopped' };
  await append('car_events', [{ ...stop, event_id: '9411:queue_stopped:1', ts: at(3), detail: 'tests' }, { ...stop, event_id: '9411:queue_stopped:2', ts: at(2.5), detail: 'MARKER-DETAIL' }], { token, version: ERRORS_SINCE });
  await append('test_runs', [{ recorded_at: at(3), source: 'cloud-test', started_at: at(3.5), branch: 'feat/9309-MARKER-BRANCH', pr: 9411, from_summary: true, run_id: 'f9411', verdict: 'FAILED', tests_failed: 2 }], { token });
  const { out } = await run(['--print']);
  for (const marker of MARKERS) assert.ok(!out.includes(marker), marker);
  const [car] = envelopes(out).filter((e) => e.car_key === keyOf(9309));
  assert.deepEqual(validateTelemetry(car), []);
  assert.deepEqual(car.errors, { ...zeros(), gate_load: 2, test_failed: 1, review_fail: 1, queue_tests: 1, other: 2 });
});

// protects: #1051 a car whose ride an older copy recorded sent as v 2, its unmeasured zeros replacing the receiver's NULLs
test('a car with one event an older copy wrote goes as v 1, its errors stored as NULL and nothing else changed', async () => {
  await seed({ pr: 9412, issue: 9312, merged: 2 });
  await seed({ pr: 9413, issue: 9313, merged: 2 });
  await append('car_events', [{ recorded_at: at(3), source: 'sync', pr: 9412, event_id: '9412:review_start:sonnet:h9412:t', stage: 'review_start', ts: at(3) }], { token, version: '0.7.25' });
  const out = envelopes((await run(['--print'])).out);
  const [older, newer] = [9312, 9313].map((issue) => out.find((e) => e.car_key === keyOf(issue)));
  assert.deepEqual([older.v, Object.hasOwn(older, 'errors'), validateTelemetry(older), newer.v], [1, false, [], 3]);
  assert.deepEqual(normalizeTelemetry(older).errors, Object.fromEntries(Object.keys(zeros()).map((k) => [k, null])));
  assert.deepEqual({ ...older, v: 3, car_key: newer.car_key, errors: newer.errors }, newer);
});

// protects: [2548-e3ff96] an envelope the deployed receiver refuses for its fourth digit, or a hotfix's errors sent as unmeasured
test('a car a hotfix recorded goes with no version, its errors measured', async () => {
  await seed({ pr: 9414, issue: 9314, merged: 2, version: '0.8.7.1' });
  await seed({ pr: 9415, issue: 9315, merged: 2, version: '0.8.8' });
  const out = envelopes((await run(['--print'])).out);
  const [hotfix, release] = [9314, 9315].map((issue) => out.find((e) => e.car_key === keyOf(issue)));
  assert.deepEqual([hotfix.rt_version, release.rt_version, validateTelemetry(hotfix)], [null, '0.8.8', []]);
  assert.deepEqual([hotfix.v, hotfix.errors], [release.v, release.errors]);
});

// protects: a value off its closed list sent as itself, or an envelope with a field fields.json does not name queued
test('a model outside the list is other; validateTelemetry refuses an extra field, a value off its list or bounds, and a missing field', async () => {
  const [sample] = envelopes((await run(['--sample'])).out);
  assert.deepEqual(validateTelemetry(sample), []);
  const odd = { ...sample, title: 'x', car: { ...sample.car, developer_model: 'mystery', prs: 0 }, reviews: [{ ...sample.reviews[0], branch: 'x' }] };
  delete odd.day;
  assert.deepEqual(validateTelemetry(odd).sort(), ['"title": is no field of fields.json', 'car.developer_model: is not in its list (model)', 'car.prs: is outside 1..1000', 'day: is missing', 'reviews[0]."branch": is no field of fields.json'].sort());
  assert.deepEqual(validateTelemetry({ ...sample, car: { ...sample.car, developer_model: 'other' } }), []);
});

// protects: a car exported twice as two files, or --sample reaching for a journal or a salt before consent
test('--export twice leaves one file per car, each byte for byte as --print prints it; --sample runs with no journal', async () => {
  fs.rmSync(outboxDir(), { recursive: true, force: true });
  for (const time of [1, 2]) assert.equal((await run(['--export'])).code, 0, `export ${time}`);
  const files = fs.readdirSync(outboxDir()).filter((f) => f !== OUTCOMES).sort();
  const exported = JSON.parse(fs.readFileSync(path.join(outboxDir(), OUTCOMES), 'utf8')).export;
  assert.deepEqual([exported.by, exported.outcome, exported.code, exported.line], ['cli', 'ok', 0, `${files.length} envelope(s) in ${outboxDir()}, nothing sent`], '#1111: the export says its outcome');
  const printed = (await run(['--print'])).out;
  assert.deepEqual(files, envelopes(printed).map((e) => `telemetry-car.${e.car_key}.json`).sort());
  assert.equal(fs.statSync(path.join(os.homedir(), '.config', 'rt-train', `telemetry-${deploymentOf() ?? FIRST}.salt`)).mode & 0o777, 0o600);
  assert.deepEqual(files.map((f) => fs.readFileSync(path.join(outboxDir(), f), 'utf8')).sort(), printed.split(/(?<=\n})\n(?=\{)/).map((s) => (s.endsWith('\n') ? s : `${s}\n`)).sort());
  const home = fs.mkdtempSync(path.join(os.homedir(), 'rt-203-'));
  const r = spawnSync(process.execPath, [SCRIPT, '--sample'], { encoding: 'utf8', env: { ...process.env, HOME: home, [TEST_REAL_HOME]: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(validateTelemetry(JSON.parse(r.stdout)), []);
  assert.deepEqual(fs.readdirSync(home), [], 'no journal, no salt, no outbox');
});

// protects: a car of several PRs split into one envelope per PR, or its second export missing the first PR
test('a car of two PRs, exported after each merge, has one key and one file, the second with both PRs', async () => {
  await seed({ pr: 9402, issue: 9302, merged: 30 });
  assert.equal((await run(['--export'])).code, 0);
  const file = path.join(outboxDir(), `telemetry-car.${keyOf(9302)}.json`);
  const first = JSON.parse(fs.readFileSync(file, 'utf8'));
  await seed({ pr: 9403, issue: 9302, merged: 10 });
  assert.equal((await run(['--export'])).code, 0);
  const second = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(fs.readdirSync(outboxDir()).filter((f) => f.includes(keyOf(9302))).length, 1);
  assert.deepEqual([first.car.prs, first.car.code_added, second.car.prs, second.car.code_added, second.car.code_deleted, second.car.files], [1, 85, 2, 170, 34, 4]);
  assert.deepEqual([second.day, second.car.lead_seconds, second.car.review_rounds, second.tests.runs, second.gate.waited_s], ['2026-11-03', 25 * 3600, 2, 2, 1200]);
});

// protects: a code file GitHub sent no patch for counted whole, its comments and blanks as code
test("a code file whose patch was not read makes that side's code lines null, never a guess", async () => {
  await seed({ pr: 9404, issue: 9304, merged: 20, unread: true });
  const [car] = envelopes((await run(['--print'])).out).filter((e) => e.car_key === keyOf(9304));
  assert.deepEqual([car.car.code_added, car.car.code_deleted, car.car.files], [null, 17, 3]);
});

// protects: a car's cost sent as a partial sum while one of its PRs has no car_costs row, or that row an unknown part
test("a cost is null unless every merged PR's car_costs row has it", async () => {
  await seed({ pr: 9405, issue: 9305, merged: 40 });
  await seed({ pr: 9406, issue: 9305, merged: 8, priced: false });
  await seed({ pr: 9407, issue: 9306, merged: 7 });
  await seed({ pr: 9410, issue: 9306, merged: 6 });
  await append('car_costs', [{ pr: 9410, car_issue: 9306, recorded_at: at(5), source: 'project-fields', review_cost_usd: null, test_cost_usd: '0.2', session_cost_usd: '3.25' }], { token });
  const out = envelopes((await run(['--print'])).out);
  const costsOf = (/** @type {number} */ issue) => out.find((e) => e.car_key === keyOf(issue)).costs;
  assert.deepEqual([costsOf(9305), costsOf(9306)], [{ review_usd: null, test_usd: null, session_usd: null }, { review_usd: null, test_usd: 0.4, session_usd: 6.5 }]);
});

// protects: merged_to_live and live_to_verified timed from the website's live when the product's came later
test("the stages time live by the product's own live event, not the first project's", async () => {
  await seed({ pr: 9408, issue: 9307, merged: 4 });
  const event = { recorded_at: at(3), source: 'sync', pr: 9408, branch: 'feat/9307-MARKER-BRANCH', head: 'h9408' };
  await append('car_events', [{ ...event, event_id: '9408:live:acme-app', stage: 'live', ts: at(4 - 0.2), detail: 'acme-app' }, { ...event, event_id: '9408:production_verified', stage: 'production_verified', ts: at(4 - 0.25) }], { token });
  const [car] = envelopes((await run(['--print'])).out).filter((e) => e.car_key === keyOf(9307));
  assert.deepEqual([car.stages.merged_to_live, car.stages.live_to_verified], [720, 180]);
});

// protects: a re-run's stale findings, a stray tag or a dropped claim counted as findings, which review_runs_facts never counts
test('the findings counts are the kept findings no older than their review', async () => {
  await seed({ pr: 9409, issue: 9308, merged: 3 });
  const finding = { pr: 9409, head: 'h9409', source: 'car-report', round: 1, reviewer: 'sonnet', title: 'MARKER-TITLE', place: 'quality/MARKER-PLACE.mjs:12', note: 'MARKER-NOTE' };
  await append('findings', [{ ...finding, finding_id: 'S3', recorded_at: at(3 + 1.5), kind: 'kept', severity: 'P2', verdict: 'real' }, { ...finding, finding_id: 'SS1', recorded_at: at(3 + 1), kind: 'stray', severity: 'P1', verdict: 'pending' }, { ...finding, finding_id: 'SD1', recorded_at: at(3 + 1), kind: 'dropped', severity: 'P1', verdict: 'pending' }], { token });
  const [car] = envelopes((await run(['--print'])).out).filter((e) => e.car_key === keyOf(9308));
  assert.deepEqual([car.findings.by_severity.P1, car.findings.by_severity.P2, car.findings.by_severity.P3, car.findings.by_verdict.real, car.findings.by_verdict.pending], [0, 1, 1, 1, 0]);
});

// protects: a schema column that reaches no decision on the page, or a closed list drifting from the registry
test('the page lists every column of every journal table, and fields.json takes reviewer and effort from the registry', () => {
  const page = fs.readFileSync(new URL('../../docs/designs/telemetry.md', import.meta.url), 'utf8');
  const sections = Object.fromEntries(page.split(/^### /m).slice(1).map((s) => [s.match(/^`(\w+)`/)?.[1], s]));
  const schema = new URL('../../quality/schema/', import.meta.url);
  const missing = [];
  for (const file of fs.readdirSync(schema).filter((f) => f.endsWith('.json'))) {
    const table = file.slice(0, -'.json'.length);
    for (const { name } of JSON.parse(fs.readFileSync(new URL(file, schema), 'utf8'))) if (!(sections[table] ?? '').includes(`\`${name}\``)) missing.push(`${table}.${name}`);
  }
  assert.deepEqual(missing, []);
  assert.deepEqual([FIELDS.lists.reviewer, FIELDS.lists.effort], [[...REVIEWER_KEYS], [...EFFORTS]]);
  assert.deepEqual(FIELDS.lists.error_code, [...STOP_CHECKS.map((c) => `gate_${c}`), 'test_failed', 'review_fail', ...QUEUE_STOPS.map(([step]) => `queue_${step}`)]);
});
