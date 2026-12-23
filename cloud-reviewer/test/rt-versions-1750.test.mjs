import '../../lib/test-names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { addedOf, asFiles, IDENTITY_COLUMNS, missingOf, PENDING_COLUMNS, pendingColumnsSql, pendingIn, haveOf, readsOf } from '../../quality/check-views/unchanged.mjs';
import { SYSTEM_VERSIONS_CASE, SYSTEM_VERSIONS_COLUMNS, SYSTEM_VERSIONS_WANT, rtVersionsRow, rtVersionsSql } from '../../quality/check-views/rt-versions.mjs';
import { SYSTEM_VERSION_TABLES } from '../../quality/bigquery.mjs';
import { systemVersion } from '../../quality/history.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const quality = path.join(systemRoot(), 'quality');
const sql = Object.fromEntries(
  fs
    .readdirSync(path.join(quality, 'views'))
    .filter((f) => f.endsWith('.sql'))
    .map((f) => [f.replace(/\.sql$/, ''), fs.readFileSync(path.join(quality, 'views', f), 'utf8')]),
);
const TABLES = fs.readdirSync(path.join(quality, 'schema')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
const ALL = new Set(TABLES);
const NOT_DELIVERY = ['benchmark_runs', 'car_proofs', 'inbox_ledger', 'train_inputs', 'settings_snapshots', 'journal_identity', 'deployment_health', 'notifications', 'review_rounds', 'finding_status', 'turn_usage', 'locked_tests', 'owner_messages', 'policy_moments', 'read_refusals', 'finding_actions'];
/** `have` as pendingColumnsSql reads it: every pending name on `names`. @param {string[]} names */
const haveOn = (names) => haveOf([...PENDING_COLUMNS.flatMap((e) => [...e.columns, ...e.views]), ...IDENTITY_COLUMNS].flatMap((c) => names.map((n) => ({ table_name: n, column_name: c }))));

test('#1750 the views carry the system version and v_rt_versions reads every stamped table', () => {
  for (const view of ['v_cars', 'v_trains']) for (const col of ['rt_version', 'rt_versions', 'rt_version_mixed']) assert.match(sql[view], new RegExp(`AS ${col},?\\n|\\.${col},\\n`), `${view} carries ${col}`);
  assert.deepEqual(readsOf(sql.v_rt_versions).filter((t) => TABLES.includes(t)).sort(), SYSTEM_VERSION_TABLES.filter((t) => !NOT_DELIVERY.includes(t)).sort());
  assert.equal(VIEWS.at(-1), 'v_rt_versions');
  assert.ok(VIEWS.indexOf('v_cost_per_car') < VIEWS.indexOf('v_rt_versions'));
});

test('#1750 a pending column is NULL in the files chain until setup.sh adds it, and compared once deployed', () => {
  const before = asFiles('v_cars', sql, { tables: TABLES, haveRepo: ALL, have: new Map() });
  assert.ok(before.ctes.includes('t_car_events AS (SELECT *, CAST(NULL AS STRING) AS rt_version, CAST(NULL AS INT64) AS car_issue FROM `{{project}}.{{dataset}}.car_events`)'), before.ctes.join('\n'));
  assert.match(before.ctes.find((c) => c.startsWith('t_test_runs')), /CAST\(NULL AS ARRAY<STRING>\) AS failed_gates, CAST\(NULL AS BOOL\) AS typing_failed/);
  const after = asFiles('v_cars', sql, { tables: TABLES, haveRepo: ALL, have: haveOn(TABLES) });
  assert.ok(!after.ctes.some((c) => c.startsWith('t_')), 'every table has its columns: nothing added');
  assert.deepEqual(asFiles('v_cars', sql, { tables: TABLES, haveRepo: ALL }).ctes.filter((c) => c.startsWith('t_')), [], 'no `have`: as before #1750');
  const live = asFiles('v_rt_versions', sql, { tables: TABLES, haveRepo: new Set([...TABLES, ...Object.keys(sql)]), have: new Map([...haveOn(TABLES), ['car_issue', new Set([...TABLES, 'v_cars', 'v_cost_per_car', 'v_railgun'])]]), shallow: true });
  assert.ok(live.ctes.includes('l_v_cars AS (SELECT *, CAST(NULL AS STRING) AS rt_version FROM `{{project}}.{{dataset}}.v_cars`)'), 'a deployed view without it, read as NULL');
  assert.ok(live.ctes.includes('l_v_railgun AS (SELECT *, CAST(NULL AS STRING) AS rt_version FROM `{{project}}.{{dataset}}.v_railgun`)'));
  assert.ok(!live.ctes.some((c) => /failed_gates/.test(c)), 'only what the view names');
  assert.deepEqual(addedOf('v_cars', new Map()), ['failed_gates', 'typing_failed', 'format_status', 'typecheck_errors', 'services_status', 'rt_version', 'rt_versions', 'rt_version_mixed', 'set_feature_flag', 'coverage_changed_lines_pct', 'coverage_changed_branches_pct', 'coverage_changed_base', 'survey', 'prod_availability_state', 'prod_outages', 'prod_mttr_min', 'scope', 'files_selected', 'cpu_cores', 'cpu_busy_avg', 'tests_retried', 'set_max_code_lines', 'max_code_lines', 'large_cap_min', 'large_cap_max', 'session_input_tokens', 'session_cache_write_tokens', 'session_cache_read_tokens', 'session_output_tokens', 'test_author_cost_usd', 'suite', 'component', 'target', 'set_size_lines', 'set_size_captured', 'set_developer_executor', 'car_issue', 'runner', 'runner_location', 'fell_back_from', 'fallback_reason', 'reply_text', 'replied_at', 'reply_url', 'none_cause', 'arm_off', 'none_reason', 'train_issue']);
  assert.deepEqual(addedOf('v_cars', haveOn(['v_cars'])), []);
  assert.equal(addedOf('v_cars', haveOn(['v_cars']), { against: true }).length, 48, 'against other files: every one');
  assert.match(pendingColumnsSql(), /column_name IN \('failed_gates', .*'rt_version', 'rt_versions', 'rt_version_mixed', 'set_feature_flag', 'coverage_changed_lines_pct', 'coverage_changed_branches_pct', 'coverage_changed_base', 'survey', 'prod_availability_state', 'prod_outages', 'prod_mttr_min', 'scope', 'files_selected', 'cpu_cores', 'cpu_busy_avg', 'tests_retried', 'set_max_code_lines', 'max_code_lines', 'large_cap_min', 'large_cap_max', 'session_input_tokens', 'session_cache_write_tokens', 'session_cache_read_tokens', 'session_output_tokens', 'test_author_cost_usd', 'suite', 'component', 'target', 'set_size_lines', 'set_size_captured', 'set_developer_executor', 'car_issue', 'runner', 'runner_location', 'fell_back_from', 'fallback_reason', 'reply_text', 'replied_at', 'reply_url', 'none_cause', 'arm_off', 'none_reason', 'train_issue'\)/);
});

test('#1750 one entry declares a new column; an error is pending only while something lacks the column', () => {
  const entries = [...PENDING_COLUMNS, { by: '#1843', columns: ['set_runs_alone'], tables: ['cars'], views: [] }];
  assert.deepEqual(missingOf('cars', new Map(), { entries }).at(-1), ['set_runs_alone', 'BOOL']);
  assert.deepEqual(missingOf('cars', haveOn(TABLES), { entries }), [['set_runs_alone', 'BOOL']]);
  assert.deepEqual(missingOf('v_cars', new Map()), [], 'a name no entry names gets nothing');
  assert.deepEqual(missingOf('test_files', new Map()), [['rt_version', 'STRING'], ...['suite', 'component', 'target'].map((c) => [c, 'STRING'])], 'a table stamped since #937 too, and the test identity (#1197)');
  assert.equal(pendingIn('Unrecognized name: rt_versions at [3:4]', haveOn(TABLES), sql), 'rt_versions', 'the tables have it, the deployed v_cars not yet');
  assert.equal(pendingIn('Name rt_version not found inside e at [12:5]', new Map(), sql), 'rt_version');
  assert.equal(pendingIn('Unrecognized name: rt_versions at [3:4]', haveOn([...TABLES, ...Object.keys(sql)]), sql), null, 'deployed everywhere: a real error');
  assert.equal(pendingIn('Syntax error: Unexpected keyword', new Map(), sql), null);
});

test('#1750 the system-version fixture reads no journal table, and each car counts once', () => {
  for (const view of Object.keys(SYSTEM_VERSIONS_WANT)) {
    const text = rtVersionsSql(sql, view);
    assert.ok(!text.includes('{{project}}.{{dataset}}'), `${view}: a production table is still read`);
    assert.match(text, /fx_car_events AS \(SELECT \* FROM UNNEST/);
  }
  const [a, b, c] = SYSTEM_VERSIONS_WANT.v_rt_versions;
  assert.deepEqual(Object.keys(SYSTEM_VERSIONS_CASE).filter((t) => SYSTEM_VERSIONS_CASE[t].some((r) => r.rt_version === c[0])), ['gemini_runs'], 'one version only a table stamped since #937 saw');
  assert.deepEqual([c[4], c[5], c[15]], [0, 0, 0], 'listed, with nothing counted under it');
  const cars = SYSTEM_VERSIONS_CASE.cars.filter((c) => !c.branch.startsWith('train/') && c.rt_version !== null).length;
  assert.equal(a[5] + b[5], cars, 'every stamped car once (9602, opened on A, counted on B), 9605 in none');
  assert.equal(a[4] + b[4], 3, 'every train once');
  const v = SYSTEM_VERSIONS_COLUMNS.v_cars;
  assert.deepEqual(rtVersionsRow({ pr: '9702', rt_version: '0.2.0', rt_versions: [{ v: '0.1.0' }, { v: '0.2.0' }], rt_version_mixed: 'true' }, 'v_cars'), [9702, '0.2.0', ['0.1.0', '0.2.0'], true]);
  assert.equal(v.length, 4);
});

test('#1750 the Quality history names the system version of each train', () => {
  assert.equal(systemVersion({ rt_version: '0.2.0', rt_versions: [{ v: '0.1.0' }, { v: '0.2.0' }] }), 'RT 0.1.0, 0.2.0');
  assert.equal(systemVersion({ rt_version: '0.2.0', rt_versions: ['0.2.0'] }), 'RT 0.2.0');
  assert.equal(systemVersion({ rt_version: null, rt_versions: [] }), '');
  assert.equal(systemVersion({}), '');
  assert.equal(systemVersion(undefined), '');
});
