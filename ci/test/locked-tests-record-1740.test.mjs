import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { testAuthors } from '../../lib/execution-identity.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { ConfigError, loadSettings, REGISTRY } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { ID_OF, query, SYSTEM_VERSION_TABLES, writersColumns } from '../../quality/journal.mjs';
import { installTables, installViews, tableDescriptions, VIEWS } from '../../quality/journal-install.mjs';
import { record } from '../../quality/record.mjs';
import { eventRow, STAGES } from '../../quality/reviews.mjs';
import { ensureTables, INDEXES, journalFile, SCHEMA_DIR, tableSchema } from '../../quality/sqlite-schema.mjs';
import { LATEST_TWINS } from '../../quality/sqlite-views.mjs';
import { readJunitXml, readVitestJson, testOne, verdictOf } from '../../train/one-test-run.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const ON = { ...process.env, RT_QUALITY_OFF: '0' };
const CAR = 1748;
const AUTHOR = 'codex:0f1e2d3c-4b5a-4968-8776-655443322110';
const AT = '2026-11-28T10:00:00.000Z';
const [C1, C2, B1, B2, B3] = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(40));
const run = { author: AUTHOR, author_model: 'gpt-5.5-codex', harness: 'codex', seconds: 300, tokens_input: 90_000, tokens_cached: 60_000, tokens_output: 7_000, cost_usd: '0.210', billing: 'subscription' };
const row = (revision, p, o = {}) => ({ car_issue: CAR, revision, path: p, recorded_at: AT, source: 'locked-test', state: 'locked', train_issue: 1751, commit: C1, blob: B1, ...run, ...o });
const write = (rows) => record({ locked_tests: rows }, { env: {} });
const asked = async (sql) => (await query(sql, { token: 'sqlite', from: 'write' })).map((r) => ({ ...r }));
const latest = () => asked('SELECT car_issue, revision, path, state, "commit", blob, author, reason, UNIX_MILLIS(recorded_at) AS recorded_ms FROM `{{project}}.{{dataset}}.locked_tests_latest` ORDER BY car_issue, revision, path');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `rt-1740-${name}-`));
const here = (env = {}) => loadSettings({ env, root: null, localDir: null, repoRoot: systemRoot() });
const valid = (variable, value) => REGISTRY.find((e) => e.variable === variable).valid(value);
const NODE_ONE = 'node-tap node --test --import ./lib/test-names.mjs --test-reporter=tap --test-reporter-destination={report} {file}';

// protects: a release whose journal has no locked_tests until someone runs setup.sh by hand, or an older journal that loses its rows to it
test('[1740-be1dcf] an existing SQLite journal takes locked_tests and locked_tests_latest from the activation step, its rows kept', async () => {
  const old = tmp('schema');
  fs.cpSync(SCHEMA_DIR, old, { recursive: true });
  fs.rmSync(path.join(old, 'locked_tests.json'));
  fs.mkdirSync(path.dirname(journalFile()), { recursive: true });
  const before = openDatabase(journalFile());
  assert.ok(!ensureTables(before, { dir: old }).created.includes('locked_tests'));
  before.prepare('INSERT INTO car_costs (pr, recorded_at, source, car_issue) VALUES (?, ?, ?, ?)').run(1795, Date.parse(AT) / 1000, 'project-fields', CAR);

  const tables = await installTables({ env: ON, log: () => {} });
  assert.equal(tables.ok, true, tables.left.join('\n'));
  assert.ok(tables.plan.changes.includes('locked_tests: created'), tables.plan.changes.join('\n'));
  const views = await installViews({ env: ON, log: () => {} });
  assert.equal(views.ok, true, views.left.join('\n'));
  const made = openDatabase(journalFile());
  const kinds = Object.fromEntries(made.prepare("SELECT name, type FROM sqlite_master WHERE name IN ('locked_tests', 'locked_tests_latest')").all().map((r) => [r.name, r.type]));
  assert.deepEqual(kinds, { locked_tests: 'table', locked_tests_latest: 'view' });
  assert.deepEqual(made.prepare('PRAGMA table_info(locked_tests)').all().map((c) => c.name), tableSchema('locked_tests').map((f) => f.name));
  assert.deepEqual(await asked('SELECT pr, car_issue FROM `{{project}}.{{dataset}}.car_costs`'), [{ pr: '1795', car_issue: String(CAR) }]);
  assert.deepEqual(await latest(), []);
});

// protects: [2655-ba94fa] a column added amid 0.8.8's, which bq update refuses; a lock that reads a superseded file, loses a none answer that has no file, or counts a retried write twice
test('[1740-be1dcf] the fields §3 names, one row per revision and file: a write, a revision, a keep and a none, each kept, a retried write one row', async () => {
  assert.deepEqual(tableSchema('locked_tests').map((f) => f.name), ['car_issue', 'revision', 'path', 'recorded_at', 'source', 'state', 'train_issue', 'pr', 'commit', 'blob', 'author', 'author_model', 'harness', 'reason', 'seconds', 'tokens_input', 'tokens_cached', 'tokens_output', 'cost_usd', 'billing', 'repo', 'rt_version', 'plugin_version', 'node_version', 'settings_digest', 'none_cause']);
  const rows = [
    row(1, 'ci/test/bug-1748.test.mjs'),
    row(1, 'ci/test/bug-1748-more.test.mjs', { blob: B2 }),
    row(2, 'ci/test/bug-1748.test.mjs', { commit: C2, blob: B3, pr: 1795, reason: 'the message the fix rightly changes' }),
    row(2, 'ci/test/bug-1748-more.test.mjs', { commit: C2, blob: B2, pr: 1795, reason: 'the message the fix rightly changes' }),
    row(3, 'ci/test/bug-1748.test.mjs', { state: 'kept', commit: C2, blob: B3, pr: 1795, reason: 'the assertion is the bug report' }),
    row(3, 'ci/test/bug-1748-more.test.mjs', { state: 'kept', commit: C2, blob: B2, pr: 1795, reason: 'the assertion is the bug report' }),
    { car_issue: 1750, revision: 1, path: null, recorded_at: AT, source: 'locked-test', state: 'none', reason: 'codex: plan limit reached; claude-other: no answer; claude-same: no answer', billing: 'none' },
  ];
  assert.deepEqual(await write(rows), { ok: true, written: { locked_tests: 7 } });
  const want = [
    [CAR, 1, 'ci/test/bug-1748-more.test.mjs', 'locked', C1, B2, AUTHOR, null],
    [CAR, 1, 'ci/test/bug-1748.test.mjs', 'locked', C1, B1, AUTHOR, null],
    [CAR, 2, 'ci/test/bug-1748-more.test.mjs', 'locked', C2, B2, AUTHOR, 'the message the fix rightly changes'],
    [CAR, 2, 'ci/test/bug-1748.test.mjs', 'locked', C2, B3, AUTHOR, 'the message the fix rightly changes'],
    [CAR, 3, 'ci/test/bug-1748-more.test.mjs', 'kept', C2, B2, AUTHOR, 'the assertion is the bug report'],
    [CAR, 3, 'ci/test/bug-1748.test.mjs', 'kept', C2, B3, AUTHOR, 'the assertion is the bug report'],
    [1750, 1, null, 'none', null, null, null, 'codex: plan limit reached; claude-other: no answer; claude-same: no answer'],
  ];
  const cells = (list) => list.map((r) => [Number(r.car_issue), Number(r.revision), r.path, r.state, r.commit, r.blob, r.author, r.reason]);
  assert.deepEqual(cells(await latest()), want);

  const raw = async () => (await asked(`SELECT COUNT(*) AS n FROM \`{{project}}.{{dataset}}.locked_tests\` WHERE car_issue = ${CAR} AND revision = 2`))[0].n;
  assert.deepEqual(await write([{ ...rows[2], recorded_at: '2026-11-28T10:00:30.000Z' }]), { ok: true, written: { locked_tests: 1 } });
  assert.equal(await raw(), '2', 'retried within the dedupe minute: the same file of the same revision');
  openDatabase(journalFile()).prepare("UPDATE _inserts SET at = at - 120 WHERE tbl = 'locked_tests'").run();
  const later = '2026-11-28T10:05:00.000Z';
  assert.equal((await write([{ ...rows[2], recorded_at: later }])).ok, true);
  assert.equal(await raw(), '3', 'past the minute the rewrite is a row of its own');
  const now = await latest();
  assert.deepEqual(cells(now), want, 'and the view still holds each file of each revision once');
  assert.equal(Number(now[3].recorded_ms), Date.parse(later), 'its newest write');
  const [force] = await asked(`SELECT MAX(revision) AS revision, COUNT(*) AS files FROM \`{{project}}.{{dataset}}.locked_tests_latest\` WHERE car_issue = ${CAR} AND revision = (SELECT MAX(revision) FROM \`{{project}}.{{dataset}}.locked_tests_latest\` WHERE car_issue = ${CAR})`);
  assert.deepEqual(force, { revision: '3', files: '2' }, 'the revision in force is the highest, with its files');
});

// protects: a locked_tests write refused as no table, stamped by its caller, or keyed so a retry is a second row; a test stage the ride refuses
test('[1740-be1dcf] locked_tests is registered as every table is, the writer stamps it, and car_events takes the four test stages', async () => {
  const [partition, ...clustering] = INDEXES.locked_tests;
  assert.deepEqual([partition, clustering], ['recorded_at', ['car_issue', 'revision']]);
  assert.match(tableDescriptions().get('locked_tests'), /#1740/);
  assert.ok(SYSTEM_VERSION_TABLES.includes('locked_tests'));
  assert.ok(VIEWS.includes('locked_tests_latest') && VIEWS.indexOf('turn_usage_latest') < VIEWS.indexOf('locked_tests_latest'));
  assert.deepEqual(LATEST_TWINS.locked_tests_latest.keys, ['car_issue', 'revision', "IFNULL(path, '')"]);
  assert.deepEqual(tableSchema('locked_tests').filter((f) => f.mode === 'REQUIRED').map((f) => f.name), ['car_issue', 'revision', 'recorded_at', 'source', 'state']);
  assert.ok(!writersColumns(tableSchema('locked_tests')).includes('repo'));

  const one = row(1, 'ci/test/stamp-1740.test.mjs', { car_issue: 1749 });
  assert.equal(ID_OF.locked_tests({ ...one, recorded_at: '2026-11-29T00:00:00.000Z' }), ID_OF.locked_tests(one), 'the id is the file of the revision, never its write moment');
  for (const other of [{ revision: 2 }, { path: 'ci/test/other.test.mjs' }, { path: null }, { repo: 'other/repo' }]) assert.notEqual(ID_OF.locked_tests({ ...one, ...other }), ID_OF.locked_tests(one), JSON.stringify(other));
  assert.deepEqual(await write([one]), { ok: true, written: { locked_tests: 1 } });
  const [back] = await asked('SELECT repo, rt_version, harness, billing FROM `{{project}}.{{dataset}}.locked_tests` WHERE car_issue = 1749');
  assert.deepEqual(back, { repo: REPO, rt_version: rtVersion(), harness: 'codex', billing: 'subscription' });
  const warned = [];
  const { revision: _none, ...noRevision } = one;
  assert.equal((await record({ locked_tests: [noRevision] }, { env: {}, warn: (l) => warned.push(l) })).ok, false);
  assert.match(warned[0], /locked_tests: row 0 refused: revision is REQUIRED and has no value/);

  for (const stage of ['test_written', 'test_flagged', 'test_revised', 'test_kept']) {
    assert.ok(STAGES.includes(stage), stage);
    assert.equal(eventRow({ id: `${CAR}:${stage}:1`, stage, ts: AT, detail: 'revision 1', source: 'locked-test' })?.stage, stage);
  }
  assert.match(tableSchema('car_events').find((f) => f.name === 'stage').description, /test_written, test_flagged, test_revised and test_kept/);
});

// protects: an author order with an unknown or repeated name, a default lost from the system's file, or claude-other on the developer's own model
test('[1740-fe7177] RT_TEST_AUTHORS: codex, claude-other, claude-same by default, a known name each once, and each name as its run', () => {
  const s = here();
  assert.equal(s.atLevel('testAuthors', 'system'), 'codex,claude-other,claude-same');
  assert.equal(s.get('testAuthors'), 'codex,claude-other,claude-same');
  assert.deepEqual(REGISTRY.find((e) => e.variable === 'RT_TEST_AUTHORS')?.levels, ['local', 'project', 'system']);
  assert.equal(valid('RT_TEST_AUTHORS', 'claude-same,codex'), true);
  for (const bad of ['', 'codex,codex', 'gemini', 'codex,,claude-same', 'claude']) assert.equal(valid('RT_TEST_AUTHORS', bad), false, bad);
  assert.throws(() => here({ RT_TEST_AUTHORS: 'codex,deepseek' }).get('testAuthors'), (e) => e instanceof ConfigError && /\(RT_TEST_AUTHORS\) is not a list of the test authors: codex, claude-other, claude-same/.test(e.message));

  assert.deepEqual(testAuthors('claude-opus-5-5', { settings: s }), [
    { author: 'codex', harness: 'codex', model: null, effort: 'high' },
    { author: 'claude-other', harness: 'claude-code', model: 'claude-sonnet-5-6', effort: 'high' },
    { author: 'claude-same', harness: 'claude-code', model: 'claude-opus-5-5', effort: 'high' },
  ]);
  assert.deepEqual(testAuthors('claude-sonnet-5-6', { settings: here({ RT_TEST_AUTHORS: 'claude-same,claude-other' }) }), [
    { author: 'claude-same', harness: 'claude-code', model: 'claude-sonnet-5-6', effort: 'high' },
    { author: 'claude-other', harness: 'claude-code', model: 'claude-opus-5-6', effort: 'high' },
  ]);
  for (const unknown of [null, '']) assert.throws(() => testAuthors(unknown, { settings: s }), /the developer's model is not known, so claude-other and claude-same of RT_TEST_AUTHORS cannot be placed on a model/, 'R1S1: never a guess that may be the developer\'s own model');
  assert.deepEqual(testAuthors(null, { settings: here({ RT_TEST_AUTHORS: 'codex' }) }), [{ author: 'codex', harness: 'codex', model: null, effort: 'high' }], 'Codex needs no developer model');
});

// protects: [2655-dd1b8e] claude-other put on the developer's own model, named by a short or a dotted form
test('[2655-dd1b8e] a Claude name that is no exact id may be any model of its family, an exact one only itself', () => {
  const other = (model, models = 'claude-sonnet-5-6,claude-opus-5-6') => testAuthors(model, { settings: here({ RT_TEST_AUTHORS: 'claude-other', RT_TEST_AUTHOR_MODELS: models }) })[0].model;
  for (const name of ['sonnet-5-6', 'Sonnet-5.6', 'claude-sonnet-5.6', 'sonnet', 'claude-sonnet-5-6[1m]', 'us.anthropic.claude-sonnet-5-6-v1:0']) assert.equal(other(name), 'claude-opus-5-6', name);
  assert.equal(other('sonnet-5-6', 'claude-sonnet-5-6'), null, 'none other: skipped, never the same');
  for (const name of ['claude-sonnet-5-5', 'opus-5-6', 'gpt-5.5-codex']) assert.equal(other(name), 'claude-sonnet-5-6', name);
});

// protects: this repository's locked tests run without the lanes' made-up names, or by a command the adapter cannot read
test("[1740-fe7177] this repository's RT_TEST_ONE runs one file as the node lanes do, lib/test-names.mjs first, its TAP report read", { skip: systemPrefix() === '' ? false : "the system is a product's copy: its rational-trains.product.conf is the product's" }, () => {
  assert.equal(here().get('testOne'), NODE_ONE);
});

// protects: a command the runner splits otherwise than written, a report the adapter cannot read, or a placeholder dropped or doubled
test('[1740-fe7177] RT_TEST_ONE is none, or a report, then plain words with {file} and {report} once each', () => {
  assert.deepEqual(REGISTRY.find((e) => e.variable === 'RT_TEST_ONE')?.levels, ['project']);
  assert.equal(here({ RT_TEST_ONE: 'none' }).get('testOne'), 'none');
  for (const good of ['vitest-json npx vitest run --reporter=json --outputFile={report} {file}', 'junit-xml pytest --junitxml={report} {file}']) assert.equal(valid('RT_TEST_ONE', good), true, good);
  for (const bad of ['node --test {file} {report}', 'tap node --test {report} {file}', 'node-tap node --test {report}', 'node-tap node {file} {file} {report}', 'node-tap node {file}{file} {report}', 'node-tap node {file} {report} {other}', 'node-tap --test {file} {report}', 'node-tap node "{file}" {report}', 'node-tap node {file} {report};rm', 'node-tap node  {file} {report}', 'node-tap {file}{report}', 'node-tap', `node-tap node {file} {report} ${'x'.repeat(400)}`]) {
    assert.equal(valid('RT_TEST_ONE', bad), false, bad);
  }
  assert.throws(() => here({ RT_TEST_ONE: 'node-tap node {file}' }).get('testOne'), (e) => e instanceof ConfigError && /\(RT_TEST_ONE\) is not none, .*names \{file\} and \{report\} once each/.test(e.message));
  assert.throws(() => testOne('x.test.mjs', { settings: here({ RT_TEST_ONE: 'none' }) }), /RT_TEST_ONE is none: the product names no command for one test file/);
});

// protects: a locked test accepted because its file did not load, or refused though a case ran and failed (#1748 requires the first)
test('[1740-fe7177] one file by node --test: an assertion that ran and failed is failed; a syntax, import, collection or hook error is broken, never by the exit alone', () => {
  const dir = tmp('node');
  const fixture = (name, body) => {
    fs.writeFileSync(path.join(dir, name), `import { describe, test } from 'node:test';\nimport assert from 'node:assert/strict';\n${body}\n`);
    return path.join(dir, name);
  };
  const files = {
    assertion: fixture('assertion.test.mjs', "describe('the bug', () => { test('keeps the message', () => assert.equal('old', 'new')); test('the rest', () => {}); });"),
    syntax: fixture('syntax.test.mjs', "test('x', () => { const y = ; });"),
    import: fixture('import.test.mjs', "import { fixed } from './not-written-yet.mjs';\ntest('x', () => assert.ok(fixed));"),
    collection: fixture('collection.test.mjs', "describe('the bug', () => { throw new Error('read the fixture first'); });"),
    hook: fixture('hook.test.mjs', "test.before(() => { throw new Error('no fixture'); });\ntest('x', () => assert.ok(false));"),
    passing: fixture('passing.test.mjs', "test('already fixed', () => assert.equal(1, 1));"),
    empty: fixture('empty.test.mjs', ''),
  };
  const settings = here({ RT_TEST_ONE: NODE_ONE });
  const ran = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, testOne(f, { settings, root: systemRoot() })]));
  assert.deepEqual([ran.assertion.verdict, ran.assertion.failed, ran.assertion.why, ran.assertion.exit], ['failed', ['keeps the message'], [], 1]);
  for (const k of ['syntax', 'import']) {
    assert.deepEqual([ran[k].verdict, ran[k].failed, ran[k].exit], ['broken', [], 1], k);
    assert.match(ran[k].why.join('\n'), /the file ended before its tests reported \(exit 1, signal ~\): it did not load/, k);
  }
  assert.match(ran.syntax.tail, /SyntaxError/, "the runner's last lines, for the author's one retry");
  assert.match(ran.import.tail, /not-written-yet\.mjs/);
  assert.deepEqual([ran.collection.verdict, ran.collection.failed, ran.collection.why], ['broken', [], ["suite the bug failed outside a test's body (testCodeFailure): read the fixture first"]], 'node 24.11 exits 0 here: the report says it, whatever the exit');
  assert.deepEqual([ran.hook.verdict, ran.hook.failed], ['broken', []]);
  assert.match(ran.hook.why.join('\n'), /failed outside a test's body \(hookFailed\): no fixture/);
  assert.deepEqual([ran.passing.verdict, ran.passing.why], ['passed', []]);
  assert.deepEqual([ran.empty.verdict, ran.empty.why], ['broken', ['no test case ran']]);
});

// protects: a Vitest or JUnit product whose load error reads as its test failing, or whose run's exit and report disagree unseen
test('[1740-fe7177] Vitest JSON and JUnit XML: a failed case is failed, a file or a case that errored outside its body is broken, and an exit that disagrees is broken', () => {
  const dir = tmp('readers');
  const vitest = (results) => JSON.stringify({ numTotalTests: 1, testResults: results });
  const failedCase = vitest([{ name: '/app/src/bug.test.ts', status: 'failed', message: '', assertionResults: [{ fullName: 'the bug keeps the message', title: 'keeps the message', status: 'failed', failureMessages: ['AssertionError: expected "old" to be "new"'] }, { fullName: 'the bug the rest', status: 'passed' }] }]);
  const loadError = vitest([{ name: '/app/src/bug.test.ts', status: 'failed', message: 'Failed to load url ./fixed (resolved id: ./fixed) in /app/src/bug.test.ts. Does the file exist?', assertionResults: [] }]);
  assert.deepEqual(readVitestJson(failedCase), { cases: [{ name: 'the bug keeps the message', outcome: 'failed' }, { name: 'the bug the rest', outcome: 'passed' }], broken: [] });
  assert.deepEqual(readVitestJson(loadError), { cases: [], broken: ['bug.test.ts did not load or failed outside a test: Failed to load url ./fixed (resolved id: ./fixed) in /app/src/bug.test.ts. Does the file exist?'] });

  const junit = (cases) => `<?xml version="1.0" encoding="utf-8"?>\n<testsuites><testsuite name="pytest" tests="1">${cases}</testsuite></testsuites>\n`;
  assert.deepEqual(readJunitXml(junit('<testcase classname="tests.test_bug" name="test_message"><failure message="assert \'old\' == \'new\'">…</failure></testcase><testcase classname="tests.test_bug" name="test_rest"/>')), { cases: [{ name: 'test_message', outcome: 'failed' }, { name: 'test_rest', outcome: 'passed' }], broken: [] });
  assert.deepEqual(readJunitXml(junit('<testcase classname="" name="tests.test_bug"><error message="collection failure">ImportError</error></testcase>')), { cases: [], broken: ['tests.test_bug errored outside its assertions: collection failure'] });

  const failed = { cases: [{ name: 'a', outcome: 'failed' }], broken: [] };
  assert.equal(verdictOf({ read: failed, exit: 1 }).verdict, 'failed');
  assert.deepEqual(verdictOf({ read: failed, exit: 0 }).why, ['the runner exited 0 with a failed case: its report and its exit disagree']);
  assert.deepEqual(verdictOf({ read: { cases: [{ name: 'a', outcome: 'passed' }], broken: [] }, exit: 1 }).why, ['the runner exited 1 with no case failing: something outside the cases failed']);
  assert.deepEqual(verdictOf({ read: failed, exit: null, signal: 'SIGTERM' }).why, ['the run was stopped by SIGTERM']);

  const writer = path.join(dir, 'writer.mjs');
  fs.writeFileSync(writer, "import fs from 'node:fs';\nconst [report, file, exit] = process.argv.slice(2);\nfs.copyFileSync(file, report);\nprocess.exit(Number(exit));\n");
  const by = (report, text, exit) => {
    const file = path.join(dir, `case-${exit}-${report}.txt`);
    fs.writeFileSync(file, text);
    return testOne(file, { settings: here({ RT_TEST_ONE: `${report} node ${writer} {report} {file} ${exit}` }), root: dir });
  };
  assert.deepEqual([by('vitest-json', failedCase, 1).verdict, by('vitest-json', loadError, 1).verdict, by('junit-xml', junit('<testcase name="t"><failure message="m"/></testcase>'), 1).verdict], ['failed', 'broken', 'failed']);
  assert.deepEqual(by('vitest-json', '{ not json', 1).why, ["its vitest-json report could not be read: Expected property name or '}' in JSON at position 2 (line 1 column 3)"]);
  const none = testOne(path.join(dir, 'x.test.mjs'), { settings: here({ RT_TEST_ONE: `node-tap node ${path.join(dir, 'missing.mjs')} {report} {file}` }), root: dir });
  assert.deepEqual([none.verdict, none.why], ['broken', ['the run wrote no node-tap report']]);
});
