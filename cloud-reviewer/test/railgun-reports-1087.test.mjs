// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountSaid, COMMENTED, commentsSaid } from '../../ci/test/fixtures/issue-gh.mjs';
import { fileURLToPath } from 'node:url';

import {
  DISCOVERY_LABEL,
  NOT_MEASURED,
  SLICES_MARK,
  WHAT_IT_IS,
  carsSql,
  discoveryComment,
  formatNote,
  inMedian,
  historySection,
  median,
  pickDiscoveryIssue,
  postDiscovery,
  readRailgun,
  sliceOf,
  sliceRows,
  trainReportSection,
  trainsSql,
} from '../../quality/railgun-report.mjs';
import { updateHistory } from '../../quality/history.mjs';
import { HISTORY_MARK, speedLine } from '../../quality/summary.mjs';
import { renderTrainReport } from '../car-report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOW = '2026-10-16T12:00:00.000Z';

const car = (over = {}) => ({
  car_issue: 1084,
  first_pr: 1133,
  train_issue: 1093,
  release_pr: false,
  developer_model: 'claude-opus-5-5',
  developer_effort: 'high',
  slice: 'claude-opus-5-5 · high',
  go_to_merged_min: 90,
  code_add: 600,
  tests_add: 300,
  rg_net: 400,
  rg_gross: 600,
  rework: 0.2,
  refactor_heavy: false,
  findings_real: 3,
  findings_false: 1,
  real_critical: 1,
  test_runs: 3,
  test_runs_passed: 2,
  api_price_usd: 20,
  to_pay_usd: 1,
  to_pay_unknown: 0,
  ...over,
});
const train = (over = {}) => ({
  train_issue: 1093,
  cars: 3,
  cars_with_go: 3,
  cars_with_lines: 3,
  hours: 2,
  lines: 1800,
  speed: 900,
  peak_cars: 2,
  release_version: '0.5.19.2',
  findings_real: 9,
  findings_false: 2,
  real_critical: 1,
  test_runs: 9,
  test_runs_passed: 8,
  api_price_usd: 60,
  api_price_unknown: 0,
  to_pay_usd: 3,
  to_pay_unknown: 0,
  manual_releases_after: 0,
  known_issues_left: 2,
  ...over,
});

const HEADCOUNT = /\b(equals?|equal to|worth|like|as fast as)\s+(\d+|N)\s+(human\s+)?(developers|engineers|people)\b/i;

test('#1087 a car with no effort is sliced by its model alone, never folded into a level', () => {
  assert.equal(sliceOf(car({ slice: null, developer_effort: null })), 'claude-opus-5-5');
  assert.equal(sliceOf(car({ slice: null, developer_effort: null, developer_model: null })), 'no model data');
  assert.equal(sliceOf(car({ slice: null })), 'claude-opus-5-5 · high');
  const rows = sliceRows([car({ developer_effort: 'medium', slice: 'claude-opus-5-5 · medium' }), car({ developer_effort: null, slice: 'claude-opus-5-5', rg_net: 9999 })]);
  assert.deepEqual(rows.map((r) => [r.slice, r.cars, r.net]), [['claude-opus-5-5', 1, 9999], ['claude-opus-5-5 · medium', 1, 400]].sort((a, b) => a[0].localeCompare(b[0])));
  const comment = discoveryComment([car({ developer_effort: null, slice: 'claude-opus-5-5' })], { now: NOW });
  assert.match(comment, /\| claude-opus-5-5 \(no effort data\) \| 1 \| 1 \|/);
  assert.doesNotMatch(comment, /· medium/);
  // Tests as counts, never a rounded rate that hides a failure (399 of 400 is not 100%).
  const many = discoveryComment([car({ test_runs: 400, test_runs_passed: 399 })], { now: NOW });
  assert.match(many, /\| 399 of 400 runs \|/);
  assert.doesNotMatch(many, /100%/);
});

test('#1087 medians over the cars that have the figure, never a 0 nobody measured', () => {
  assert.equal(median([3, null, 1, '2']), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([null, undefined, '']), null);
  const [r] = sliceRows([car({ rg_net: 100 }), car({ rg_net: null, rg_gross: null }), car({ rg_net: 300 }), car({ rg_net: 5000, horizon: 'H2' })]);
  assert.equal(r.cars, 4);
  assert.equal(r.measured, 2);
  assert.equal(r.net, 200);
  const none = discoveryComment([car({ rg_net: null, rg_gross: null, rework: null, api_price_usd: null })], { now: NOW });
  assert.match(none, new RegExp(`\\| 0 \\| ${NOT_MEASURED} / ${NOT_MEASURED} \\| ${NOT_MEASURED} \\|`));
  assert.match(none, new RegExp(`${NOT_MEASURED} over 0 \\|$`, 'm'));
});

test('#1566 the reports: a reformat beside the figure, a format-only car in no median', () => {
  const fmt = car({ car_issue: 1540, first_pr: 1556, code_add: 70, tests_add: 30, rg_net: 5, rg_gross: 8, format_add: 44000, format_del: 43000, format_only: true });
  const mixed = car({ car_issue: 1541, rg_net: 300, format_add: 100, format_del: 100, format_only: false });
  assert.equal(formatNote(fmt), ', format-only: 44,000 lines of reformat commits apart');
  assert.equal(formatNote(mixed), ', 100 lines of reformat commits apart');
  assert.equal(formatNote(car()), '', 'a row with no format column reads as before');
  assert.equal(formatNote(car({ format_add: 0, format_del: 0, format_only: false })), '');
  assert.ok(!inMedian(fmt) && inMedian(mixed) && inMedian(car()));
  const [r] = sliceRows([fmt, mixed, car({ rg_net: 100 })]);
  assert.equal(r.cars, 3);
  assert.equal(r.measured, 2);
  assert.equal(r.net, 200, 'the reformat car is out of the median, the mixed car in it');
  const t = train({ format_cars: 1, format_add: 44100 });
  const out = trainReportSection({ trains: [t], cars: [fmt, mixed] });
  assert.match(out, /2 cars at once at the most; 44,100 lines of reformat commits apart \(1 format-only car\)/);
  assert.match(out, /\| #1540 \| .* \| 70 \+ 30, format-only: 44,000 lines of reformat commits apart \|/);
  assert.doesNotMatch(trainReportSection({ trains: [train()], cars: [car()] }), /reformat|undefined/);
  const history = historySection({ trains: [t], cars: [fmt, mixed] });
  assert.match(history, /peak 2; 44,100 lines of reformat commits apart \(1 format-only car\)\)/);
  assert.match(history, /\| 300 \/ 600 \|/, "the cars' medians are the mixed car's alone");
  assert.match(speedLine({ go_at: 'x', code_add: 70, tests_add: 30, rg_net: 5, rg_gross: 8, ready_at: 'y', go_to_ready_min: 60, go_to_merged_min: 90, refactor_heavy: false, format_add: 44000, format_del: 43000, format_only: true }), / · format-only, 44000 \+ \/ 43000 − lines of reformat commits apart$/);
  assert.doesNotMatch(speedLine({ go_at: 'x', code_add: 70, tests_add: 30, rg_net: 5, rg_gross: 8, ready_at: 'y', go_to_ready_min: 60, go_to_merged_min: 90, refactor_heavy: false }), /reformat/);
});

test('#1087 the train report: the triple for the train and for each car, never the speed alone', () => {
  const out = trainReportSection({ trains: [train()], cars: [car(), car({ car_issue: null, first_pr: 77, refactor_heavy: true, findings_real: null, test_runs: null })] });
  assert.ok(out.includes(WHAT_IT_IS));
  assert.match(out, /not comparable to a human figure/);
  assert.match(out, /- \*\*Speed:\*\* \*\*900 lines an hour\*\*: 1,800 lines over 2\.0 h from its first GO to its last merge, 2 cars at once at the most \(3 of 3 cars in the figure\)\./);
  assert.match(out, /- \*\*Quality:\*\* 9 real \(1 P0\/P1\), 2 false; tests 8 of 9 runs passed; escaped: manual releases after it 0, known issues left 2\./);
  assert.match(out, /- \*\*Cost:\*\* \$60\.00 at API prices, \$3\.00 paid\./);
  assert.match(out, /\| #1084 \| claude-opus-5-5 · high \| 1\.5 h \| 600 \+ 300 \| 400 \/ 600 \| 20% \| 3 real \(1 P0\/P1\), 1 false; tests 2 of 3 runs passed \| \$20\.00 at API prices, \$1\.00 paid \|/);
  assert.match(out, /\| PR #77 \| .* \| 600 \+ 300, refactor-heavy \| .* \| not reviewed; no test run recorded \|/);
  const slow = trainReportSection({ trains: [train({ speed: null, lines: null, cars_with_lines: 1 })], cars: [] });
  assert.match(slow, new RegExp(`\\*\\*Speed:\\*\\* \\*\\*${NOT_MEASURED}\\*\\*: lines recorded for 1 of its 3 cars with a GO`));
  assert.match(slow, /\*\*Quality:\*\*/);
  assert.match(slow, /\*\*Cost:\*\*/);
  assert.match(trainReportSection({ trains: [train({ speed: null, cars_with_go: 0 })], cars: [] }), /: no car of it has a GO/);
  assert.match(trainReportSection({ trains: [train({ speed: null, hours: 0.05 })], cars: [] }), /: under 5 minutes from its first GO to its last merge/);
  assert.match(trainReportSection({ trains: [train({ findings_real: null, findings_false: null, real_critical: null })], cars: [] }), /\*\*Quality:\*\* not reviewed;/);
  assert.match(trainReportSection({ trains: [train({ speed: 0.3 })], cars: [] }), /\*\*< 1 lines an hour\*\*/, 'a measured speed never reads 0');
  assert.match(trainReportSection(null), /_Not shown: name the train/);
  assert.match(trainReportSection(new Error('403 denied')), /\*\*Not shown: the journal could not be read\*\* \(403 denied\)/);
  const report = renderTrainReport([], null, { speed: { trains: [train()], cars: [car()] } });
  assert.ok(report.indexOf('### Speed, quality and cost') > report.indexOf('### Train-level reviews'));
  assert.ok(!renderTrainReport([], null).includes('### Speed, quality and cost'));
  assert.match(WHAT_IT_IS, /nothing here means "equal to N developers"/);
  for (const text of [out, report]) assert.doesNotMatch(text.replaceAll(WHAT_IT_IS, ''), HEADCOUNT);
});

test('#1087 the Quality history: speed, quality and cost by train, under the trains', async () => {
  const data = { trains: [train({ train_issue: 1043, release_version: '0.5.19.1', speed: null, cars_with_lines: 0 }), train({ release_version: null })], cars: [car(), car({ rg_net: 200, rg_gross: 400 }), car({ rg_net: 999, horizon: 'H2' })] };
  const out = historySection(data);
  const lines = out.split('\n');
  const rows = lines.filter((l) => l.startsWith('| ['));
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^\| \[#1093\]\([^)]+\) running \| 900 \(1,800 lines, 2\.0 h, peak 2\) \| 3 of 3 \| 300 \/ 500 \| 9 \(1\) \/ 2 \| 8 of 9 \| 0 \/ 2 \| \$60\.00, \$3\.00 paid \|$/);
  assert.match(rows[1], new RegExp(`^\\| \\[#1043\\]\\([^)]+\\) v0\\.5\\.19\\.1 \\| ${NOT_MEASURED}: lines recorded for 0 of its 3 cars with a GO \\|`));
  assert.match(out, /not comparable to a human figure/);
  assert.equal(historySection({ trains: [], cars: [] }), '');
  assert.match(historySection(null), /_The speed figures could not be read at this refresh\._/);
  assert.equal(historySection({ trains: Array.from({ length: 12 }, (_, i) => train({ train_issue: i + 1 })), cars: [] }, { limit: 10 }).split('\n').filter((l) => l.startsWith('| [')).length, 10);

  const queryImpl = async (q) => ((q.bigquery ?? q).includes('v_railgun_trains') ? [train()] : (q.bigquery ?? q).includes('v_railgun`') ? [car()] : []);
  const calls = [];
  const ghImpl = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list' && args.includes(DISCOVERY_LABEL)) return JSON.stringify([{ number: 773, labels: [{ name: DISCOVERY_LABEL }] }]);
    if (args[0] === 'issue' && args[1] === 'list' && args.includes('quality-history')) return JSON.stringify([{ number: 557, body: `${HISTORY_MARK}\nold` }]);
    if (args[0] === 'api' && args[1] === 'user') return accountSaid('me');
    if (args[0] === 'api' && args[1] === '--paginate') return '';
    if (args[1] === 'comment') return COMMENTED;
    return '[]';
  };
  const dry = await updateHistory({ token: 't', queryImpl, syncImpl: async () => ({ ok: true }), now: NOW, ghImpl });
  assert.equal(dry.ok, true);
  const at = (heading) => dry.body.split('\n').indexOf(heading);
  assert.ok(at('## Trains') >= 0 && at('## Speed, quality and cost, by train') > at('## Trains') && at('## Reviewers, by train') > at('## Speed, quality and cost, by train'));
  assert.ok(!calls.some((c) => c.startsWith('issue comment') || c.includes(DISCOVERY_LABEL)), 'a dry run posts nothing');
  const posted = await updateHistory({ post: true, token: 't', queryImpl, syncImpl: async () => ({ ok: true }), now: NOW, ghImpl });
  assert.deepEqual(posted.discovery, { ok: true, issue: 773, edited: false });
  calls.length = 0;
  const empty = await updateHistory({ post: true, token: 't', queryImpl: async () => [], syncImpl: async () => ({ ok: true }), now: NOW, ghImpl });
  assert.equal(empty.discovery, null);
  assert.ok(!calls.some((c) => c.includes(DISCOVERY_LABEL)), 'no cars: #773 is not looked for');
  const down = await updateHistory({ token: 't', queryImpl: async (q) => { if ((q.bigquery ?? q).includes('v_railgun')) throw new Error('query: 404 Not found'); return []; }, syncImpl: async () => ({ ok: true }), now: NOW, ghImpl });
  assert.equal(down.ok, true);
  assert.match(down.body, /## Speed, quality and cost, by train\n\n_The speed figures could not be read at this refresh\._/);
});

test("#1087 #773's comment: found by its label, never the history (told apart by labels, no body read), edited in place, never throwing", () => {
  const history = { name: 'quality-history' };
  const discovery = { name: DISCOVERY_LABEL };
  assert.deepEqual(pickDiscoveryIssue([{ number: 557, labels: [discovery, history] }, { number: 900, labels: [discovery] }, { number: 773, labels: [discovery] }]), { number: 773 });
  assert.match(pickDiscoveryIssue([{ number: 557, labels: [history] }]).skip, /no issue carries the label review-discovery/);
  assert.match(pickDiscoveryIssue(null).skip, /no issue/);

  const calls = [];
  const gh = (existing) => (args, input) => {
    calls.push({ args, input });
    if (args[1] === 'list') return JSON.stringify([{ number: 773, labels: [{ name: DISCOVERY_LABEL }] }]);
    if (args[1] === 'user') return accountSaid('me');
    if (args[1] === '--paginate') return commentsSaid(existing);
    return args[1] === 'comment' ? COMMENTED : '';
  };
  const body = `${SLICES_MARK}\nnew`;
  assert.deepEqual(postDiscovery(body, { ghImpl: gh([{ id: 5, login: 'someone', body: `${SLICES_MARK}\nnot mine` }, { id: 9, login: 'me', body: `${SLICES_MARK}\nold` }]) }), { ok: true, issue: 773, edited: true });
  assert.deepEqual(calls.at(-1), { args: ['api', '-X', 'PATCH', 'repos/example-owner/example-repo/issues/comments/9', '--input', '-'], input: JSON.stringify({ body }) });
  calls.length = 0;
  assert.deepEqual(postDiscovery(body, { ghImpl: gh([]) }), { ok: true, issue: 773, edited: false });
  assert.deepEqual(calls.at(-1), { args: ['issue', 'comment', '773', '--repo', 'example-owner/example-repo', '--body-file', '-'], input: body });
  assert.ok(!calls.some((c) => c.args.includes('edit')), 'never the issue body');
  const failed = postDiscovery(body, { ghImpl: () => { throw new Error('gh: HTTP 502'); } });
  assert.deepEqual(failed, { ok: false, error: 'gh: HTTP 502' });
});

test('#1087 the reads: the views, no release PR, a train only by its number', async () => {
  const cars = carsSql({ train: 1093 }).bigquery;
  for (const v of ['v_railgun`', 'v_cars`']) assert.ok(cars.includes(v), v);
  assert.match(cars, /WHERE NOT r\.release_pr AND r\.merged_at IS NOT NULL AND r\.train_issue = 1093/);
  assert.match(cars, /SELECT r\.\* EXCEPT \(prs\), q\.\* EXCEPT \(repo, car_key\)/);
  assert.match(cars, /WHERE NOT STARTS_WITH\(IFNULL\(branch, ''\), 'train\/'\)/);
  assert.doesNotMatch(cars, /rg_net|rg_gross|TIMESTAMP_DIFF/, 'no figure of the view is recomputed');
  const trains = trainsSql({ train: '1093' }).bigquery;
  for (const v of ['v_railgun_trains`', 'v_trains`', 'v_train_scorecard`']) assert.ok(trains.includes(v), v);
  assert.match(trains, /WHERE g\.train_issue = 1093/);
  assert.match(trains, /IF\(t\.rounds IS NULL, NULL, t\.findings_real\) AS findings_real/, 'a train nobody reviewed has no findings, never 0');
  assert.doesNotMatch(carsSql().bigquery, /train_issue = /);
  assert.throws(() => carsSql({ train: '1; DROP' }), /not a train issue/);
  assert.throws(() => trainsSql({ train: 0 }), /not a train issue/);
  const seen = [];
  const read = await readRailgun({ train: 1093, token: 't', queryImpl: async (q, opts) => (seen.push(opts.token), q.bigquery.includes('v_railgun_trains') ? [{ train_issue: 1093, first_go_at: '1760000000' }] : [{ car_issue: 1, go_at: '1760000000' }]) });
  assert.deepEqual(seen, ['t', 't']);
  assert.equal(read.trains[0].first_go_at, new Date(1760000000 * 1000).toISOString());
  assert.equal(read.cars[0].go_at, new Date(1760000000 * 1000).toISOString());
});

test("#1087 the speed is read only by the train report, never by a car's own report", () => {
  const src = fs.readFileSync(path.resolve(here, '../car-report.mjs'), 'utf8');
  const calls = [...src.matchAll(/readRailgun\(/g)].map((m) => m.index);
  assert.equal(calls.length, 1);
  const train = src.indexOf('if (a.train) {');
  const perCar = src.indexOf("if (!a.pr) throw new Error('--pr is required");
  assert.ok(train > 0 && perCar > train && calls[0] > train && calls[0] < perCar, 'readRailgun is called outside the --train block');
  assert.doesNotMatch(src.slice(src.indexOf('export function renderCar('), src.indexOf('function testsData(')), /trainReportSection|readRailgun/);
});
