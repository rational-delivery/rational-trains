// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ENVELOPE_VERSION, envelope, FIELDS, fileName, KINDS, OPTIONAL_FIELDS, resultEventId, SCHEMA_DIR, SUPPORTED_ENVELOPES, upgrade, validate } from '../../lib/result-file.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { runRow } from '../../quality/testRuns.mjs';
import { testsEndEvent } from '../../quality/write-test-run.mjs';

const REPO = 'acme/widgets';
const RUN = '2026-10-30T02-48-09Z_feat-1849-result-file_a95f3d39_496eaa';
const AT = '2026-10-30T02:50:00.000Z';
const runRows = () => ({ test_runs: [{ run_id: RUN, recorded_at: AT, source: 'build', verdict: 'PASSED', from_summary: true, tests_total: 10 }] });
const testRun = (over = {}) => envelope({ kind: 'test-run', repo: REPO, subject: { run_id: RUN, source: 'build' }, rows: runRows(), producer: 'write-test-run.mjs', version: '0.4.0', now: new Date(AT), ...over });

test('the kinds and their modes are one table, and test-run and car-review are shadow', () => {
  assert.equal(KINDS['test-run'].mode, 'shadow');
  assert.equal(KINDS['car-review'].mode, 'shadow');
  for (const [kind, { mode, tables }] of Object.entries(KINDS)) {
    assert.ok(mode === 'append' || mode === 'shadow', `${kind}: ${mode}`);
    assert.ok(tables.length, `${kind} names its tables`);
    for (const table of tables) assert.ok(fs.existsSync(path.join(SCHEMA_DIR, `${table}.json`)), `${kind}: ${table} is a journal table`);
  }
  assert.ok(Object.isFrozen(KINDS) && Object.isFrozen(KINDS['test-run']) && Object.isFrozen(KINDS['test-run'].tables));
});

test('the same subject gives the same event_id, at any time and in any key order; another subject, repo or kind another', () => {
  const first = testRun();
  const later = testRun({ now: new Date('2026-11-02T09:00:00.000Z') });
  assert.equal(first.event_id, later.event_id);
  assert.notEqual(first.produced_at, later.produced_at);
  assert.equal(fileName(first), fileName(later));
  const review = (subject) => envelope({ kind: 'car-review', repo: REPO, subject, rows: { review_runs: [{ head: 'abc1234', reviewer: 'sonnet', recorded_at: AT, source: 'car-report' }] }, producer: 'claude-pr.mjs', version: null });
  assert.equal(review({ reviewer: 'sonnet', pr: 2045, head: 'abc1234' }).event_id, review({ head: 'abc1234', pr: 2045, reviewer: 'sonnet' }).event_id);
  assert.equal(resultEventId('test-run', REPO, { source: 'build', run_id: RUN }), `test-run:${REPO}:run_id=${RUN}:source=build`);
  const wrapper = testRun({ subject: { run_id: RUN, source: 'wrapper' }, rows: { test_runs: [{ ...runRows().test_runs[0], source: 'wrapper' }] } });
  assert.notEqual(fileName(wrapper), fileName(first), "the wrapper's file never replaces the build's");
  const ids = [first.event_id, wrapper.event_id, testRun({ subject: { run_id: `${RUN}x`, source: 'build' } }).event_id, testRun({ repo: 'acme/gadgets' }).event_id, resultEventId('sweep-run', REPO, { run_id: RUN })];
  assert.equal(new Set(ids).size, ids.length);
  assert.match(fileName(first), /^test-run\.[0-9a-f]{32}\.json$/);
  assert.notEqual(fileName(first), fileName(testRun({ subject: { run_id: `${RUN}x`, source: 'build' } })));
});

test('an envelope has exactly its fields, the producer version and repo among them, and survives JSON', () => {
  const file = testRun();
  assert.deepEqual(Object.keys(file), [...FIELDS]);
  assert.deepEqual(FIELDS, ['v', 'kind', 'repo', 'subject', 'event_id', 'produced_at', 'producer', 'rt_version', 'rows']);
  assert.equal(file.v, ENVELOPE_VERSION);
  assert.equal(file.rt_version, '0.4.0');
  assert.equal(file.repo, REPO);
  assert.equal(file.produced_at, AT);
  assert.deepEqual(validate(JSON.parse(JSON.stringify(file))), []);
  assert.equal(envelope({ kind: 'test-run', repo: REPO, subject: { run_id: RUN, source: 'build' }, rows: runRows(), producer: 'x' }).rt_version, rtVersion());
  assert.deepEqual(validate({ ...file, prompt: 'review this' }), ['prompt is not a field of the envelope']);
  assert.deepEqual(validate({ ...file, rows: { test_runs: [{ ...runRows().test_runs[0], diff: '+ a line' }] } }), ['rows.test_runs[0] has diff, not a column of test_runs']);
  for (const stamp of ['repo', 'rt_version']) {
    assert.deepEqual(validate({ ...file, rows: { test_runs: [{ ...runRows().test_runs[0], [stamp]: 'x' }] } }), [`rows.test_runs[0] sets ${stamp}, which the envelope carries`]);
  }
});

test("today's writers' rows go in as they are: a test run's row and its tests_end event", () => {
  const recordedAt = new Date(AT);
  const run = runRow({ kind: 'app-tests', verdict: 'PASSED', branch: 'feat/1849-result-file', commit: 'a95f3d39', run: RUN, tests: { total: 10, passed: 10, failed: 0, skipped: 0 }, seconds: 120 }, { runId: RUN, recordedAt });
  const end = testsEndEvent({ run: RUN, verdict: 'PASSED', exit: 0, branch: 'feat/1849-result-file', commit: 'a95f3d39', report: 'https://example.test/report.html' }, { pr: 2045, recordedAt });
  const file = envelope({ kind: 'test-run', repo: REPO, subject: { run_id: RUN, source: 'build' }, rows: { test_runs: [run], car_events: [end] }, producer: 'write-test-run.mjs', now: recordedAt });
  assert.equal(run.failed_gates, null);
  const { failed_gates: _none, ...sent } = run;
  assert.deepEqual(file.rows, JSON.parse(JSON.stringify({ test_runs: [sent], car_events: [end] })), 'unchanged but for the null list, which BigQuery refuses');
  assert.deepEqual(envelope({ kind: 'test-run', repo: REPO, subject: { run_id: RUN, source: 'build' }, rows: { test_runs: [{ ...run, failed_gates: ['static'] }] }, producer: 'x', now: recordedAt }).rows.test_runs[0].failed_gates, ['static']);
});

test('validate names what is wrong: an unknown table, kind or field, a forged id, a missing column', () => {
  const file = testRun();
  assert.deepEqual(validate({ ...file, rows: { ...file.rows, review_runs: [{ head: 'h', reviewer: 'sonnet', recorded_at: AT, source: 's' }] } }), [
    'rows.review_runs: a test-run file carries rows for test_runs, test_files, coverage_dirs, static_findings, car_events only',
  ]);
  assert.deepEqual(validate({ ...file, rows: { secrets: [{ a: 1 }] } }), ['rows.secrets: a test-run file carries rows for test_runs, test_files, coverage_dirs, static_findings, car_events only']);
  assert.throws(() => testRun({ rows: { nonsense: [{ a: 1 }] } }), /rows\.nonsense: a test-run file carries rows for/);
  assert.match(validate({ ...file, kind: 'mystery' }).join('\n'), /kind "mystery" is not one of car-result, car-review, finding-action, owner-message, push-request, sweep-run, test-run/);
  assert.deepEqual(validate({ ...file, event_id: `${file.event_id}:2026-10-30` }), [`event_id "${file.event_id}:2026-10-30" is not the one its kind, repo and subject make`]);
  assert.deepEqual(validate({ ...file, rows: { test_runs: [{ run_id: RUN, recorded_at: AT, source: 'build', from_summary: true }] } }), ['rows.test_runs[0] lacks verdict, which test_runs requires']);
  assert.deepEqual(validate({ ...file, rows: { test_runs: [] } }), ['rows holds no row']);
  assert.deepEqual(validate({ ...file, rows: { test_runs: [{ ...runRows().test_runs[0], tests_total: { n: 10 } }] } }), ['rows.test_runs[0].tests_total is not a scalar']);
  assert.deepEqual(validate({ ...file, rows: { test_runs: [{ ...runRows().test_runs[0], tests_total: [10] }] } }), ['rows.test_runs[0].tests_total is not a scalar']);
  for (const gates of [null, 'static', [{ g: 1 }]]) {
    assert.deepEqual(validate({ ...file, rows: { test_runs: [{ ...runRows().test_runs[0], failed_gates: gates }] } }), ['rows.test_runs[0].failed_gates is not a list of scalars, which test_runs takes there'], JSON.stringify(gates));
  }
  const { producer: _p, ...noProducer } = file;
  assert.deepEqual(validate(noProducer), ['producer is missing', 'producer is not a non-empty string']);
  assert.deepEqual(validate({ ...file, v: 2 }), ['v is 2, and this reader knows 1']);
  assert.deepEqual(validate([]), ['the file is not a JSON object']);
  assert.deepEqual(validate({ ...file, repo: 'widgets' }), ['repo "widgets" is not owner/name']);
  assert.deepEqual(validate({ ...file, produced_at: '30 Oct 2026' }), ['produced_at "30 Oct 2026" is not an ISO timestamp']);
  assert.deepEqual(validate({ ...file, rt_version: 'v0.4' }), ['rt_version "v0.4" is neither a semver (major.minor.patch) nor null']);
  assert.deepEqual(validate({ ...file, subject: { run_id: '' } }), ["subject's run_id not a non-empty string, number or boolean"]);
  assert.deepEqual(validate({ ...file, subject: RUN }), ['subject is not an object of key parts']);
  const many = { test_runs: Array.from({ length: 30 }, () => ({ run_id: RUN, recorded_at: AT, source: 'build', from_summary: true })) };
  const capped = validate({ ...file, rows: many });
  assert.equal(capped.length, 21);
  assert.equal(capped.at(-1), 'and 10 more');
});

// protects: an older envelope or a retired column rejecting a whole file, or a file from after the retirement let through
test('#562 upgrade: each older v in turn to the current one; a retired column dropped only from a file produced before it, or with no version; anything else as it is', () => {
  assert.deepEqual(SUPPORTED_ENVELOPES, [ENVELOPE_VERSION]);
  const file = testRun();
  const zero = { ...file, v: 0, runs: file.rows };
  delete zero.rows;
  const upgrades = { 0: ({ runs, ...rest }) => ({ ...rest, v: 1, rows: runs }) };
  assert.deepEqual(upgrade(zero, { upgrades }), { file, dropped: [], ahead: [] });
  assert.deepEqual(upgrade(zero), { file: zero, dropped: [], ahead: [] }, 'no upgrade for it: left for validate');
  assert.deepEqual(validate(upgrade({ ...file, v: 2 }).file), ['v is 2, and this reader knows 1']);

  const retired = { test_runs: { shard: '0.4.1' } };
  const carrying = (version) => ({ ...file, rt_version: version, rows: { test_runs: [{ ...runRows().test_runs[0], shard: 3 }] } });
  for (const version of ['0.4.0', '0.3.12', null]) {
    const up = upgrade(carrying(version), { retired });
    assert.deepEqual([up.dropped, up.file.rows.test_runs, validate(up.file)], [['test_runs.shard'], runRows().test_runs, []], String(version));
  }
  for (const version of ['0.4.1', '0.10.0']) assert.deepEqual(validate(upgrade(carrying(version), { retired, reader: '0.10.0' }).file), ['rows.test_runs[0] has shard, not a column of test_runs'], version);
  assert.deepEqual(upgrade(file, { retired }), { file, dropped: [], ahead: [] });
  assert.deepEqual(upgrade([], { retired }), { file: [], dropped: [], ahead: [] });
});

// protects: a newer producer's provenance refused by an older station, or a secret's value or a malformed field let through
test('#928 the provenance fields are taken when present and well-formed, each refused by name when not', () => {
  const file = testRun();
  assert.deepEqual(OPTIONAL_FIELDS, ['plugin_version', 'node_version', 'settings_digest', 'settings']);
  const settings = [
    { key: 'inboxMaxFiles', level: 'system', source: 'settings.defaults.conf', value: '50' },
    { key: 'ntfyToken', level: 'local', source: 'rational-trains.env', set: true },
  ];
  const full = { ...file, plugin_version: '0.7.25', node_version: '22.11.0', settings_digest: 'a3f09c1e', settings };
  assert.deepEqual(validate(full), []);
  assert.deepEqual(validate({ ...file, plugin_version: null, node_version: null, settings_digest: null, settings: [] }), []);
  const one = (/** @type {Record<string, unknown>} */ over) => validate({ ...file, ...over });
  assert.deepEqual(one({ settings_digest: 'sha256:a3f0' }), ['settings_digest "sha256:a3f0" is neither hex nor null']);
  assert.deepEqual(one({ node_version: 'v22.11.0' }), ['node_version "v22.11.0" is neither a semver (major.minor.patch) nor null']);
  assert.deepEqual(one({ plugin_version: 7 }), ['plugin_version 7 is neither a semver (major.minor.patch) nor null']);
  assert.deepEqual(one({ settings: { key: 'x' } }), ['settings is not a list of entries']);
  assert.deepEqual(one({ settings: [{ ...settings[1], value: 'tk_live' }] }), ["settings[0] carries a value, and a secret's entry says only whether it is set"]);
  assert.deepEqual(one({ settings: [{ key: 'NTFY_TOKEN', level: 'local', source: 'notify.env', value: 'tk_live' }] }), ["settings[0] carries a value, and a secret's entry says only whether it is set"], 'a secret by its registry, under either name');
  assert.deepEqual(one({ settings: [{ ...settings[1], set: 'yes' }] }), ['settings[0].set is not true or false']);
  assert.deepEqual(one({ settings: [{ ...settings[0], value: { n: 50 } }] }), ['settings[0].value is not a scalar or null']);
  assert.deepEqual(one({ settings: [{ ...settings[0], note: 'x' }, 'x', { ...settings[0], level: '' }] }), [
    'settings[0] is not { key, level, source, value }',
    'settings[1] is not an object',
    "settings[2]'s level not a non-empty string",
  ]);
  assert.deepEqual(Object.keys(testRun()), [...FIELDS], 'envelope() writes none of them');
});

// protects: an older station rejecting a newer producer's file whole, or taking an unknown column from a file of its own version
test("#928 upgrade: a file newer than the reader drops and names the columns the reader's schema lacks; the same or an older version keeps them, for validate to refuse", () => {
  const file = testRun();
  const carrying = (/** @type {string | null} */ version, extra = { shard: 3 }) => ({ ...file, rt_version: version, rows: { test_runs: [{ ...runRows().test_runs[0], ...extra }] } });
  const up = upgrade(carrying('0.4.1'), { reader: '0.4.0' });
  assert.deepEqual([up.ahead, up.dropped, up.file.rows.test_runs, validate(up.file)], [['test_runs.shard'], [], runRows().test_runs, []]);
  assert.deepEqual(upgrade(carrying('0.10.0'), { reader: '0.9.3' }).ahead, ['test_runs.shard'], 'compared as numbers');
  for (const [version, reader] of [['0.4.0', '0.4.0'], ['0.3.9', '0.4.0'], [null, '0.4.0'], ['0.4.1', null]]) {
    const same = upgrade(carrying(version), { reader });
    assert.deepEqual([same.ahead, validate(same.file)], [[], ['rows.test_runs[0] has shard, not a column of test_runs']], `${version} read by ${reader}`);
  }
  const stamps = upgrade(carrying('0.4.1', { repo: 'x' }), { reader: '0.4.0' });
  assert.deepEqual([stamps.ahead, validate(stamps.file)], [[], ['rows.test_runs[0] sets repo, which the envelope carries']], 'a stamp is never a newer column');
  const table = upgrade({ ...carrying('0.4.1'), rows: { review_runs: [{ head: 'h', shard: 3 }] } }, { reader: '0.4.0' });
  assert.deepEqual([table.ahead, validate(table.file)], [[], ['rows.review_runs: a test-run file carries rows for test_runs, test_files, coverage_dirs, static_findings, car_events only']]);
  const both = upgrade(carrying('0.4.1', { shard: 3, lane: 2 }), { reader: '0.4.0', retired: { test_runs: { lane: '0.4.2' } } });
  assert.deepEqual([both.dropped, both.ahead], [['test_runs.lane'], ['test_runs.shard']]);
});

test('fileName refuses an unknown kind and a file with no event_id', () => {
  assert.throws(() => fileName({ kind: '../etc', event_id: 'x' }), /kind "\.\.\/etc" is not one of/);
  assert.throws(() => fileName({ kind: 'test-run', event_id: '' }), /without an event_id/);
});
