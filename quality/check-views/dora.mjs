// The app's live time counts, never the marketing site's: 9151, live only on the site, is no deploy.
import { OLD_PRODUCTION } from '../../lib/product.mjs';
import { body, rowsOf, wall } from './fixture.mjs';

const APP = OLD_PRODUCTION.project;
const SITE = 'the-site';

const T = (at) => (at == null ? null : wall(`2026-${at}`));
const of = (keys, rows) => rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, /_at$|^ts$/.test(k) ? T(r[i]) : (r[i] ?? null)])));
const EV = ['pr', 'stage', 'ts', 'detail', 'reviewer', 'head', 'event_id'];
const ev = (pr, stage, at, detail, reviewer, head, key) => [pr, stage, at, detail, reviewer, head, `${pr}:${stage}:${reviewer ?? ''}:${head ?? ''}:${key ?? at}`];
// [table, its columns and their types, its rows]
/** @type {Record<string, [string, string, unknown[][]]>} */
const TABLES = {
  cars_latest: ['pr car_issue train_issue version branch merged_at opened_at', 'INT64 INT64 INT64 STRING STRING TIMESTAMP TIMESTAMP', [
    [9091, 9090, null, '0.9.0.0', 'feat/9090-alone', '10-26T11:00'], [9101, 9100, null, '0.9.1.0', 'train/0.9.1', '11-02T11:00'],
    [9102, 9111, 9100, null, 'feat/9111-car', '11-01T09:00'], [9103, 9111, 9100, null, 'fix/9111-again', '11-01T13:00'],
    [9104, 9112, 9100, null, 'feat/9112-car', '11-01T16:00', '11-01T14:30'], [9121, 9120, 9100, '0.9.1.1', 'fix/9120-hotfix', '11-02T16:00'],
    [9131, 9130, null, '0.9.1.2', 'train/0.9.1.2', '11-04T11:00'], [9132, 9133, 9130, null, 'feat/9133-car', '11-04T09:00'],
    [9141, 9140, null, '0.9.2.0', 'train/0.9.2', '11-10T11:00'], [9142, 9143, 9140, null, 'feat/9143-car', '11-10T10:00'],
    [9151, 9150, null, '0.9.3.0', 'train/0.9.3', '11-11T11:00'],
    [9161, 9160, null, '0.9.4.0', 'train/0.9.4', '11-17T11:00'], [9171, 9170, null, '0.9.4.1', 'feat/9170-planned', '11-17T12:11'],
    [9201, 9200, null, '0.9.5.0', 'train/0.9.5', '11-23T11:00'], [9211, 9210, null, '0.9.5.1', null, '11-23T13:00'],
    [9221, 9220, null, '0.9.6.0', 'train/0.9.6', '11-24T11:00'], [9231, 9230, null, '0.9.6.1', 'fix/9230-primary-follows-main', '11-24T13:00'],
    [9241, 9240, null, '0.9.7.0', 'train/0.9.7', '11-25T11:00'], [9251, 9250, null, '0.9.7.1', 'fix/9250-mixed', '11-25T13:00'],
    [9261, 9260, null, '0.9.8.0', 'train/0.9.8', '11-26T11:00'], [9271, 9270, null, '0.9.8.1', 'fix/9270-unrecorded', '11-26T13:00'],
    [9281, 9280, null, '0.9.9.0', 'train/0.9.9', '12-01T22:00']]],
  trains_latest: ['train_issue kind', 'INT64 STRING', [[9100, 'standard'], [9130, 'cart'], [9140, 'standard'], [9160, 'standard']]],
  car_events_latest: [EV.join(' '), 'INT64 STRING TIMESTAMP STRING STRING STRING STRING', [
    ev(9091, 'live', '10-26T11:05', APP), ev(9091, 'issue_opened', '10-25T11:05', '#9090'),
    ev(9101, 'live', '11-02T11:04', SITE), ev(9101, 'live', '11-02T11:05', APP), ev(9101, 'production_verified', '11-02T11:06', '0.9.1.0'),
    ev(9102, 'issue_opened', '10-30T11:00', '#9111'), ev(9103, 'issue_opened', '10-30T11:00', '#9111'), ev(9104, 'issue_opened', '11-01T13:00', '#9112'),
    ev(9121, 'live', '11-02T16:10', APP), ev(9131, 'live', '11-04T11:01', SITE), ev(9131, 'production_verified', '11-04T11:03', '0.9.1.2'),
    ev(9132, 'issue_opened', '11-04T08:03', '#9133'), ev(9141, 'production_verified', '11-10T11:01', '0.9.2.0: no production'), ev(9151, 'live', '11-11T11:02', SITE),
    ev(9161, 'live', '11-17T11:05', APP), ev(9171, 'live', '11-17T12:16', APP),
    ...[9201, 9221, 9241, 9261].flatMap((pr, i) => [ev(pr, 'live', `11-${23 + i}T11:05`, APP), ev(pr + 10, 'live', `11-${23 + i}T13:05`, APP)]),
    // #2607: no production, and published the day after its merge.
    ev(9281, 'production_verified', '12-01T22:01', '0.9.9.0: no production'), ev(9281, 'published', '12-02T09:00', '0.9.9.0: published on fx-owner/public'),
    ev(9104, 'review_start', '11-01T14:40', null, 'sonnet', 'h1', 'k1'), ev(9104, 'review_landed', '11-01T14:42', null, 'sonnet', 'h1', 'k1'),
    ev(9104, 'review_start', '11-01T14:41', null, 'kimi_agentic', 'h1', 'k2'), ev(9104, 'review_landed', '11-01T15:11', null, 'kimi_agentic', 'h1', 'k2'),
    ev(9104, 'review_start', '11-01T14:45', null, 'gemini', 'h1', 'k3'), ev(9104, 'fix_pushed', '11-01T15:20', null, null, 'h2'),
    ev(9104, 'review_start', '11-01T15:30', null, 'sonnet', 'h2', 'k4'), ev(9104, 'review_landed', '11-01T15:33', null, 'sonnet', 'h2', 'k4')]],
  // A file's row (path set) is not the commit: 9102's first commit is 10-31, never its file row's 10-29.
  car_commits_latest: ['pr head committed_at path', 'INT64 STRING TIMESTAMP STRING', [
    [9102, 'h9102', '10-31T09:00'], [9102, 'h9102', '10-29T09:00', 'x.js'], [9103, 'h9103', '11-01T10:00'], [9104, 'h9104', '11-01T14:00'], [9121, 'h9121', '11-02T15:00'], [9142, 'h9142', '11-10T08:00'],
    [9211, 'h9211', '11-23T12:05'], [9231, 'h9231', '11-24T12:05'], [9251, 'h9251', '11-25T12:05']]],
  // #873, as railgun_lines classes them: 9211 a copy update with no branch recorded (0.5.42.11), 9231 fix/2281's
  // build-machine files (0.5.42.12) fail nothing; 9121 a product fix, 9251 a mixed one and 9271's unrecorded diff do.
  railgun_lines: ['kind pr head path class', 'STRING INT64 STRING STRING STRING', [
    ['diff', 9121, 'h9121', 'src/pay.js', 'code'],
    ...[['rational-trains/train/update.mjs', 'copy'], ['rational-trains.copy', 'copy'], ['.github/ISSUE_TEMPLATE/train-close-out.md', 'docs'], ['CHANGELOG.md', 'release'], ['VERSION', 'release']].map(([f, c]) => ['diff', 9211, 'h9211', f, c]),
    ...[['rational-trains.product.conf', 'code'], ['scripts/primary-busy.sh', 'code'], ['docs/designs/working-in-the-repo.md', 'docs'], ['CHANGELOG.md', 'release']].map(([f, c]) => ['diff', 9231, 'h9231', f, c]),
    ...[['rational-trains.product.conf', 'code'], ['src/main.js', 'code'], ['CHANGELOG.md', 'release']].map(([f, c]) => ['diff', 9251, 'h9251', f, c]),
    ['diff', 9271, 'h9271', 'rational-trains.copy', 'copy'], ['diff', 9271, 'h9271', 'CHANGELOG.md', 'release']]],
  main_commits_latest: ['committed_at subject path', 'TIMESTAMP STRING STRING', [['11-04T11:00', 'Merge pull request #9131 from o/train/0.9.1.2'], ['11-05T10:00', 'Revert "Merge pull request #9132 from o/feat/9133-car"']]],
  // 9101's $9 review and $0.35 run are its train's; 9103's run of uncommitted changes ($5) is no cost.
  review_runs_latest: ['pr head reviewer round cost_usd late', 'INT64 STRING STRING INT64 NUMERIC BOOL', [
    [9102, 'p1', 'sonnet', 1, '1.00'], [9103, 'p2', 'sonnet', 1, '0.50'], [9103, 'p2', 'gemini', 1],
    [9104, 'h1', 'sonnet', 1, '0.10'], [9104, 'h1', 'kimi_agentic', 1, '0.05', true],
    [9104, 'h2', 'sonnet', 2, '0.15'], [9101, 'r1', 'sonnet', 1, '9.00']]],
  test_runs_cars: ['car_pr cost_usd dirty', 'INT64 NUMERIC BOOL', [[9102, '0.20'], [9103, '0.30'], [9103, '5.00', true], [9101, '0.35']]],
  car_costs_latest: ['pr session_cost_usd', 'INT64 NUMERIC', [[9102, '2.00'], [9103, '3.00']]],
};
const MINE = ['v_dora_deploys', 'v_dora_lead_time'];
/** The case's rows by view, as doraSql writes them. @returns {Record<string, Record<string, unknown>[]>} */
export const doraRows = () => Object.fromEntries(Object.entries(TABLES).map(([name, [keys, , rows]]) => [name, of(keys.split(' '), rows)]));
const swap = (text) => body(text).replace(/`\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/g, (whole, name) => (name in TABLES || MINE.includes(name) ? `dx_${name}` : whole));
export const DORA_COLUMNS = {
  v_dora_deploys: ['pr version kind train_era no_production production_at day week deploys_day deploys_week', 'merged_at'],
  v_dora_lead_time: ['car_issue release_pr prs commit_to_production_h issue_to_production_h release_median_commit_h release_median_issue_h week_median_commit_h week_median_issue_h', 'release_pr, car_issue'],
  v_dora_change_failure: ['pr kind train_era failed failed_by_hotfix_pr reverted_at settled releases_week failed_week rate_week', 'merged_at'],
  v_review_latency: ['reviewer head round late wait_min run_min week week_median_wait_min week_median_run_min', 'started_at'],
  v_cost_per_car: ['car_issue train_issue prs review_cost_usd test_cost_usd session_cost_usd total_usd unknown_parts', 'car_issue'],
};
const column = (c) => (/_at$/.test(c) ? `FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', ${c}) AS ${c}` : c === 'prs' ? "ARRAY_TO_STRING(ARRAY(SELECT CAST(x AS STRING) FROM UNNEST(prs) AS x ORDER BY x), ',') AS prs" : ['day', 'week'].includes(c) ? `CAST(${c} AS STRING) AS ${c}` : c);

/** @param {Record<string, string>} sql  view name -> file text */
export function doraSql(sql, view) {
  const [columns, order] = DORA_COLUMNS[view];
  const fx = Object.entries(TABLES).map(([name, [keys, types, rows]]) => {
    const k = keys.split(' ');
    const t = types.split(' ');
    return `dx_${name} AS (${rowsOf(of(k, rows), Object.fromEntries(k.map((key, i) => [key, t[i]])))})`;
  });
  const ctes = [...fx, ...MINE.map((name) => `dx_${name} AS (\n${swap(sql[name])}\n)`)];
  return `WITH ${ctes.join(',\n')}\nSELECT ${columns.split(' ').map(column).join(', ')} FROM (${swap(sql[view])}) ORDER BY ${order}`;
}
export const doraRow = (r, view) =>
  DORA_COLUMNS[view][0].split(' ').map((k) => {
    const v = r[k];
    if (v == null || v === true || v === false) return v ?? null;
    if (v === 'true' || v === 'false') return v === 'true';
    return /^-?[\d.]+(e-?\d+)?$/.test(String(v)) && !['version', 'prs'].includes(k) ? Math.round(Number(v) * 1e4) / 1e4 : String(v);
  });
const N = null;
// Hours between two wall clock times, as the zone's instants are apart: a day that changes the clock is 23 or 25 hours.
const H = (/** @type {string} */ from, /** @type {string} */ to) => Math.round(((Date.parse(String(T(to))) - Date.parse(String(T(from)))) / 36e5) * 1e4) / 1e4;
const C9111 = H('10-31T09:00', '11-02T11:05');
const I9111 = H('10-30T11:00', '11-02T11:05');
const C9112 = H('11-01T14:00', '11-02T11:05');
const I9112 = H('11-01T13:00', '11-02T11:05');
const MEDIAN_C = Math.round(((C9111 + C9112) / 2) * 1e4) / 1e4;
const MEDIAN_I = Math.round(((I9111 + I9112) / 2) * 1e4) / 1e4;
export const DORA_WANT = {
  v_dora_deploys: [
    [9091, '0.9.0.0', 'car', false, false, T('10-26T11:05'), '2026-10-26', '2026-10-26', 1, 1],
    [9101, '0.9.1.0', 'standard', true, false, T('11-02T11:05'), '2026-11-02', '2026-11-02', 2, 3],
    [9121, '0.9.1.1', 'hotfix', true, false, T('11-02T16:10'), '2026-11-02', '2026-11-02', 2, 3],
    [9131, '0.9.1.2', 'cart', true, false, T('11-04T11:03'), '2026-11-04', '2026-11-02', 1, 3],
    [9141, '0.9.2.0', 'standard', true, true, N, N, N, N, N],
    [9151, '0.9.3.0', 'train', true, false, N, N, N, N, N],
    [9161, '0.9.4.0', 'standard', true, false, T('11-17T11:05'), '2026-11-17', '2026-11-16', 2, 2],
    [9171, '0.9.4.1', 'hotfix', true, false, T('11-17T12:16'), '2026-11-17', '2026-11-16', 2, 2],
    ...[9201, 9211, 9221, 9231, 9241, 9251, 9261, 9271].map((pr, i) => [pr, `0.9.${5 + (i >> 1)}.${i % 2}`, i % 2 ? 'hotfix' : 'train', true, false, T(`11-${23 + (i >> 1)}T${i % 2 ? 13 : 11}:05`), `2026-11-${23 + (i >> 1)}`, '2026-11-23', 2, 8]),
    [9281, '0.9.9.0', 'train', true, true, T('12-02T09:00'), '2026-12-02', '2026-11-30', 1, 1],
  ],
  v_dora_lead_time: [
    [9090, 9091, '9091', N, H('10-25T11:05', '10-26T11:05'), N, H('10-25T11:05', '10-26T11:05'), N, H('10-25T11:05', '10-26T11:05')],
    [9111, 9101, '9102,9103', C9111, I9111, MEDIAN_C, MEDIAN_I, C9112, I9112],
    [9112, 9101, '9104', C9112, I9112, MEDIAN_C, MEDIAN_I, C9112, I9112],
    [9120, 9121, '9121', 1.1667, N, 1.1667, N, 21.0833, 22.0833],
    [9133, 9131, '9132', N, 3, N, 3, 21.0833, 22.0833],
    [9143, 9141, '9142', N, N, N, N, N, N],
    [9170, 9171, '9171', N, N, N, N, N, N],
    [9210, 9211, '9211', 1, N, 1, N, 1, N],
    [9230, 9231, '9231', 1, N, 1, N, 1, N],
    [9250, 9251, '9251', 1, N, 1, N, 1, N],
    [9270, 9271, '9271', N, N, N, N, 1, N],
  ],
  v_dora_change_failure: [
    [9091, 'car', false, N, N, N, N, 0, 0, N],
    [9101, 'standard', true, true, 9121, N, true, 3, 2, 0.6667],
    [9121, 'hotfix', true, false, N, N, true, 3, 2, 0.6667],
    [9131, 'cart', true, true, N, T('11-05T10:00'), true, 3, 2, 0.6667],
    // A planned direct release (feat/) after a train is no hotfix: the train did not fail (rt#168).
    [9161, 'standard', true, false, N, N, true, 2, 0, 0],
    [9171, 'hotfix', true, false, N, N, true, 2, 0, 0],
    // #873: a follower that changes nothing of the product (9211, 9231) fails nothing; 9251 and 9271 do.
    [9201, 'train', true, false, N, N, true, 8, 2, 0.25],
    [9211, 'hotfix', true, false, N, N, true, 8, 2, 0.25],
    [9221, 'train', true, false, N, N, true, 8, 2, 0.25],
    [9231, 'hotfix', true, false, N, N, true, 8, 2, 0.25],
    [9241, 'train', true, true, 9251, N, true, 8, 2, 0.25],
    [9251, 'hotfix', true, false, N, N, true, 8, 2, 0.25],
    [9261, 'train', true, true, 9271, N, true, 8, 2, 0.25],
    [9271, 'hotfix', true, false, N, N, true, 8, 2, 0.25],
    [9281, 'train', true, false, N, N, false, 1, 0, 0],
  ],
  v_review_latency: [
    ['sonnet', 'h1', 1, N, 10, 2, '2026-10-26', 10, 2.5],
    ['kimi_agentic', 'h1', 1, true, 11, 30, '2026-10-26', 11, 30],
    ['gemini', 'h1', N, N, 15, N, '2026-10-26', 15, N],
    ['sonnet', 'h2', 2, N, 10, 3, '2026-10-26', 10, 2.5],
  ],
  v_cost_per_car: [
    // unknown_parts: 9103's Gemini review with no cost; every PR with no session cost (9112's total is short by one).
    [9090, N, '9091', N, N, N, N, 1],
    [9111, 9100, '9102,9103', 1.5, 0.5, 5, 7, 1],
    [9112, 9100, '9104', 0.3, N, N, 0.3, 1],
    [9120, 9100, '9121', N, N, N, N, 1],
    [9133, 9130, '9132', N, N, N, N, 1],
    [9143, 9140, '9142', N, N, N, N, 1],
    [9170, N, '9171', N, N, N, N, 1],
    ...[9210, 9230, 9250, 9270].map((issue) => [issue, N, String(issue + 1), N, N, N, N, 1]),
  ],
};
