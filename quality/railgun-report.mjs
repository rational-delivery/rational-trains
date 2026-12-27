#!/usr/bin/env node
//   node rational-trains/quality/railgun-report.mjs --train <issue>     the train report's section, printed
//   node rational-trains/quality/railgun-report.mjs --slices [--post]   the Discovery comment, printed or posted
// The speed is never shown alone (quality and cost beside it), never as "equal to N developers".
import { parseArgs } from 'node:util';

import { ofRepo, query, readToken } from './journal.mjs';
import { ghText as ghRetry } from './gh.mjs';
import { config } from '../lib/config.mjs';
import { isMain } from '../lib/main.mjs';
import { bqIso, utcMinute } from '../lib/time.mjs';
import { CAR_KEYS } from '../lib/reviewers.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { notReadLine } from './read-refusals.mjs';

const Q = '`{{project}}.{{dataset}}';
const gh = (args, input) => ghRetry(args, input);

export const NOT_MEASURED = 'not measured';
export const DISCOVERY_LABEL = 'review-discovery';
export const SLICES_MARK = '<!-- railgun-slices -->';
// The issue body is capped at 65,536 characters.
const HISTORY_TRAINS = 10;

export const WHAT_IT_IS =
  '**Lines an hour of verified work**: code (and, for gross and a train, tests) of merged cars, over the hours from the car\'s start (GO). Verified means a car merged after the reviews and the cloud tests its train ran, and what they found stands beside the figure; a car that had none says so in its row ("not reviewed", "no test run recorded"). ' +
  'It compares our own runs with each other. **It is not comparable to a human figure**: the 10–50 lines a day often quoted for a developer is a different measurement, and nothing here means "equal to N developers". ' +
  'It is never read alone: the quality and the cost of the same cars stand beside it. A missing figure reads "not measured", never 0.';

// Every view filtered by `repo`, every join on the repository and the number: a car key is its repository's.
const summed = (suffix) => CAR_KEYS.map((r) => `IFNULL(${r}_${suffix}, 0)`).join(' + ');

const QUALITY_COLUMNS = ['findings_real', 'findings_false', 'real_critical', 'test_runs', 'test_runs_passed', 'api_price_usd', 'to_pay_usd', 'to_pay_unknown'];

const quality = () => `  SELECT
    repo,
    IFNULL(car_issue, -pr) AS car_key,
    IF(COUNTIF(rounds IS NOT NULL) = 0, NULL, SUM(${summed('real')})) AS findings_real,
    IF(COUNTIF(rounds IS NOT NULL) = 0, NULL, SUM(${summed('false')})) AS findings_false,
    IF(COUNTIF(rounds IS NOT NULL) = 0, NULL, SUM(IFNULL(real_critical, 0))) AS real_critical,
    SUM(test_runs) AS test_runs,
    SUM(test_runs_passed) AS test_runs_passed,
    IF(COUNTIF(api_price_usd IS NULL) > 0, NULL, SUM(api_price_usd)) AS api_price_usd,
    SUM(to_pay_usd) AS to_pay_usd,
    SUM(to_pay_unknown) AS to_pay_unknown
  FROM ${Q}.v_cars\`
  WHERE NOT STARTS_WITH(IFNULL(branch, ''), 'train/') AND ${ofRepo()}
  GROUP BY repo, car_key`;

// `r.*` so a column a later view adds is read when it exists and nothing breaks when it does not.
// #2111: SQLite 3.54 refuses a CTE read after v_railgun's cursors, so its form reads v_railgun alone, its rows marked APART,
// and carQualitySql apart.
const APART = 'quality_apart';
export function carsSql({ train = null } = {}) {
  const only = train == null ? '' : ` AND r.train_issue = ${trainNumber(train)}`;
  const tail = `FROM ${Q}.v_railgun\` AS r
LEFT JOIN quality AS q ON q.repo = r.repo AND q.car_key = IFNULL(r.car_issue, -r.first_pr)
WHERE NOT r.release_pr AND r.merged_at IS NOT NULL${only} AND ${ofRepo('r')}
ORDER BY r.go_at, r.first_pr`;
  return {
    bigquery: `WITH quality AS (\n${quality()}\n)\nSELECT r.* EXCEPT (prs), q.* EXCEPT (repo, car_key)\n${tail}`,
    sqlite: `SELECT r.*, 1 AS ${APART}\n${tail.replace(/^LEFT JOIN quality .*\n/m, '')}`,
  };
}

/** The quality rows carsSql's BigQuery text joins, one per repository and car key. */
export const carQualitySql = () => {
  const text = quality().replace(/^ {2}/gm, '');
  return { bigquery: text, sqlite: text };
};

/** @param {import('./journal.mjs').Row[]} cars @param {import('./journal.mjs').Row[]} rows carQualitySql's */
function withQuality(cars, rows) {
  const by = new Map(rows.map((q) => [`${q.repo}\n${q.car_key}`, q]));
  return cars.map(({ [APART]: _apart, ...c }) => {
    const q = c.repo == null ? undefined : by.get(`${c.repo}\n${c.car_issue ?? -Number(c.first_pr)}`);
    return { ...c, ...Object.fromEntries(QUALITY_COLUMNS.map((k) => [k, q?.[k] ?? null])) };
  });
}

export function trainsSql({ train = null } = {}) {
  const where = [...(train == null ? [] : [`g.train_issue = ${trainNumber(train)}`]), ofRepo('g')].join(' AND ');
  const text = (scorecard) => `SELECT
  g.*,
  t.version, t.release_version, t.started_at, t.state,
  -- v_trains sums findings with IFNULL, so a train nobody reviewed reads 0: its rounds say whether anyone did.
  IF(t.rounds IS NULL, NULL, t.findings_real) AS findings_real,
  IF(t.rounds IS NULL, NULL, t.findings_false) AS findings_false,
  IF(t.rounds IS NULL, NULL, t.real_critical) AS real_critical,
  t.test_runs, t.test_runs_passed,
  t.api_price_usd, t.api_price_unknown, t.to_pay_usd, t.to_pay_unknown,
  ${scorecard ? 's.manual_releases_after, s.known_issues_left' : 'NULL AS manual_releases_after, NULL AS known_issues_left'}
FROM ${Q}.v_railgun_trains\` AS g
LEFT JOIN ${Q}.v_trains\` AS t ON t.repo = g.repo AND t.train_issue = g.train_issue AND ${ofRepo('t')}${scorecard ? `
LEFT JOIN ${Q}.v_train_scorecard\` AS s ON s.repo = g.repo AND s.train_issue = g.train_issue AND ${ofRepo('s')}` : ''}
WHERE ${where}
ORDER BY t.started_at, g.train_issue`;
  // No v_train_scorecard twin on SQLite yet: its two columns read NULL, "not measured".
  return { bigquery: text(true), sqlite: text(false) };
}

function trainNumber(train) {
  const n = Number(train);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not a train issue: ${train}`);
  return n;
}

const carRow = ({ prs: _prs, ...r }) => ({ ...r, go_at: bqIso(r.go_at), ready_at: bqIso(r.ready_at), merged_at: bqIso(r.merged_at), pr_opened_at: bqIso(r.pr_opened_at) });
const trainRow = (r) => ({ ...r, started_at: bqIso(r.started_at), first_go_at: bqIso(r.first_go_at), last_merged_at: bqIso(r.last_merged_at) });

// Throws when the journal cannot be read: the callers say so.
/** @param {{ train?: number | string | null, token?: string, queryImpl?: typeof query }} [opts] */
export async function readRailgun({ train = null, token, queryImpl = query } = {}) {
  const t = token ?? readToken();
  const [cars, trains] = await Promise.all([queryImpl(carsSql({ train }), { token: t }), queryImpl(trainsSql({ train }), { token: t })]);
  const joined = cars.length && Object.hasOwn(cars[0], APART) ? withQuality(cars, await queryImpl(carQualitySql(), { token: t })) : cars;
  return { cars: joined.map(carRow), trains: trains.map(trainRow) };
}

const known = (v) => v != null && v !== '' && Number.isFinite(Number(v));
const yes = (v) => v === true || v === 'true';
// A measured figure under a half never reads 0: it reads "< 1" (0 stays 0).
const whole = (v) => (!known(v) ? NOT_MEASURED : Number(v) > 0 && Number(v) < 0.5 ? '< 1' : Math.round(Number(v)).toLocaleString('en-US'));
const money = (v) => (known(v) ? `$${Number(v).toFixed(2)}` : NOT_MEASURED);
const pct = (v) => (known(v) ? `${Math.round(Number(v) * 100)}%` : NOT_MEASURED);
const hours = (v) => (known(v) ? `${Number(v).toFixed(1)} h` : NOT_MEASURED);

// A row outside H1 is a different measurement and never joins a median.
const inSample = (car) => car.horizon == null || car.horizon === 'H1';

// A mostly-reformat car's few lines over its whole clock would drag every median it joined.
export const inMedian = (car) => inSample(car) && !(car.format_only === true || car.format_only === 'true');

export function median(values) {
  const xs = values.filter(known).map(Number).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

// No effort recorded: the model alone, never a `medium` it was not given.
export const sliceOf = (car) => (car.slice ? String(car.slice) : car.developer_effort ? `${car.developer_model ?? 'no model data'} · ${car.developer_effort}` : String(car.developer_model ?? 'no model data'));

function qualityCell(r) {
  const findings = known(r.findings_real) ? `${whole(r.findings_real)} real${known(r.real_critical) && Number(r.real_critical) ? ` (${whole(r.real_critical)} P0/P1)` : ''}, ${whole(r.findings_false)} false` : 'not reviewed';
  const tests = known(r.test_runs) && Number(r.test_runs) > 0 ? `tests ${whole(r.test_runs_passed)} of ${whole(r.test_runs)} runs passed` : 'no test run recorded';
  return `${findings}; ${tests}`;
}

function costCell(r) {
  const unknown = Number(r.api_price_unknown ?? 0);
  const api = known(r.api_price_usd) ? `${money(r.api_price_usd)}${unknown ? ` + ${unknown} unknown` : ''}` : NOT_MEASURED;
  const paid = known(r.to_pay_usd) ? `, ${money(r.to_pay_usd)}${Number(r.to_pay_unknown ?? 0) ? ` + ${r.to_pay_unknown} unknown` : ''} paid` : '';
  return `${api} at API prices${paid}`;
}

export const formatNote = (r) => (known(r.format_add) && Number(r.format_add) + Number(r.format_del ?? 0) > 0 ? `, ${yes(r.format_only) ? 'format-only: ' : ''}${whole(r.format_add)} lines of reformat commits apart` : '');

const trainFormatNote = (t) => (known(t.format_add) && Number(t.format_add) > 0 ? `; ${whole(t.format_add)} lines of reformat commits apart${Number(t.format_cars ?? 0) ? ` (${whole(t.format_cars)} format-only car${Number(t.format_cars) === 1 ? '' : 's'})` : ''}` : '');

const carLink = (c) => (known(c.car_issue) ? `#${c.car_issue}` : `PR #${c.first_pr}`);

function carsTable(cars) {
  if (!cars.length) return '_No merged car of this train is in `v_railgun` yet._';
  const rows = cars.map((c) => {
    const sample = inSample(c);
    const net = sample ? whole(c.rg_net) : NOT_MEASURED;
    const gross = sample ? whole(c.rg_gross) : NOT_MEASURED;
    const lines = known(c.code_add) ? `${whole(c.code_add)} + ${whole(c.tests_add)}${yes(c.refactor_heavy) ? ', refactor-heavy' : ''}${formatNote(c)}` : NOT_MEASURED;
    return `| ${carLink(c)} | ${sliceOf(c)} | ${hours(known(c.go_to_merged_min) ? Number(c.go_to_merged_min) / 60 : null)} | ${lines} | ${net} / ${gross} | ${pct(c.rework)} | ${qualityCell(c)} | ${costCell(c)} |`;
  });
  return ['| car | developer | GO → merged | lines added, code + tests | net / gross, lines an hour | rework | quality | cost |', '|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}

const whyNot = (t) =>
  !Number(t.cars_with_go ?? 0) ? ': no car of it has a GO' : Number(t.cars_with_lines ?? 0) < Number(t.cars_with_go) ? `: lines recorded for ${whole(t.cars_with_lines ?? 0)} of its ${whole(t.cars_with_go)} cars with a GO` : known(t.hours) && Number(t.hours) < 5 / 60 ? ': under 5 minutes from its first GO to its last merge' : '';

export function trainLine(t) {
  const speed = known(t.speed) ? `**${whole(t.speed)} lines an hour**: ${whole(t.lines)} lines over ${hours(t.hours)} from its first GO to its last merge, ${whole(t.peak_cars)} car${Number(t.peak_cars) === 1 ? '' : 's'} at once at the most${trainFormatNote(t)}` : `**${NOT_MEASURED}**${whyNot(t)}`;
  const counted = `${whole(t.cars_with_go)} of ${whole(t.cars)} cars in the figure`;
  const escaped = `manual releases after it ${whole(t.manual_releases_after)}, known issues left ${whole(t.known_issues_left)}`;
  return `- **Speed:** ${speed} (${counted}).\n- **Quality:** ${qualityCell(t)}; escaped: ${escaped}.\n- **Cost:** ${costCell(t)}.`;
}

// `data`: one train's { cars, trains }, an Error when the journal could not be read, or null with no train named.
export function trainReportSection(data) {
  const head = '### Speed, quality and cost';
  if (data == null) return `${head}\n\n_Not shown: name the train (\`--issue <train issue>\`) and its figures are read from the journal._`;
  const notRead = data instanceof Error ? notReadLine(data) : null;
  if (notRead) return `${head}\n\n**Not shown:** the speed figures were ${notRead}.`;
  if (data instanceof Error) return `${head}\n\n**Not shown: the journal could not be read** (${String(data.message).slice(0, 200)}).`;
  const t = data.trains[0];
  return [
    head,
    '',
    `_${WHAT_IT_IS} From \`v_railgun\`, \`v_railgun_trains\`, \`v_cars\`, \`v_trains\` and \`v_train_scorecard\`; net is code over GO → ready, gross code and tests over GO → merged._`,
    '',
    t ? trainLine(t) : '_No merged car of this train is in `v_railgun_trains` yet._',
    '',
    carsTable(data.cars),
  ].join('\n');
}

/** @param {any} data @param {{ limit?: number, why?: string }} [o] `why`: a refused or over-budget read's line */
export function historySection(data, { limit = HISTORY_TRAINS, why } = {}) {
  const head = '## Speed, quality and cost, by train';
  if (data == null) return [head, '', why ? `_The speed figures were ${why}._` : '_The speed figures could not be read at this refresh._'].join('\n');
  if (!data.trains?.length) return '';
  const byTrain = new Map();
  for (const c of data.cars ?? []) if (inMedian(c) && known(c.train_issue)) byTrain.set(Number(c.train_issue), [...(byTrain.get(Number(c.train_issue)) ?? []), c]);
  const shown = [...data.trains].reverse().slice(0, limit);
  const row = (t) => {
    const cars = byTrain.get(Number(t.train_issue)) ?? [];
    const label = `[#${t.train_issue}](${config().repoUrl}/issues/${t.train_issue}) ${t.release_version ? `v${t.release_version}` : 'running'}`;
    const speed = known(t.speed) ? `${whole(t.speed)} (${whole(t.lines)} lines, ${hours(t.hours)}, peak ${whole(t.peak_cars)}${trainFormatNote(t)})` : `${NOT_MEASURED}${whyNot(t)}`;
    const medians = `${whole(median(cars.map((c) => c.rg_net)))} / ${whole(median(cars.map((c) => c.rg_gross)))}`;
    const findings = known(t.findings_real) ? `${whole(t.findings_real)}${Number(t.real_critical ?? 0) ? ` (${whole(t.real_critical)})` : ''} / ${whole(t.findings_false)}` : NOT_MEASURED;
    const tests = known(t.test_runs) && Number(t.test_runs) > 0 ? `${whole(t.test_runs_passed)} of ${whole(t.test_runs)}` : NOT_MEASURED;
    return `| ${label} | ${speed} | ${whole(t.cars_with_go)} of ${whole(t.cars)} | ${medians} | ${findings} | ${tests} | ${whole(t.manual_releases_after)} / ${whole(t.known_issues_left)} | ${costCell(t).replace(' at API prices', '')} |`;
  };
  return [
    head,
    '',
    `_${WHAT_IT_IS} The last ${shown.length} of ${data.trains.length} trains, newest first. Speed is the train's wall clock (\`v_railgun_trains\`); its cars' medians are of net (code, GO → ready) and gross (code and tests, GO → merged), over the cars that have one._`,
    '',
    '| train | speed, lines an hour (lines, hours, peak cars) | cars in the figure | cars\' median net / gross | verified real (P0/P1) / false | tests passed | escaped: manual releases / known issues left | cost at API prices, paid |',
    '|---|---|---|---|---|---|---|---|',
    ...shown.map(row),
  ].join('\n');
}

export function sliceRows(cars) {
  const groups = new Map();
  for (const c of cars) {
    const key = sliceOf(c);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const sum = (xs, f) => xs.reduce((s, c) => s + (known(f(c)) ? Number(f(c)) : 0), 0);
  return [...groups.entries()]
    .map(([slice, xs]) => {
      const sample = xs.filter((c) => inMedian(c) && (known(c.rg_net) || known(c.rg_gross)));
      const reviewed = xs.filter((c) => known(c.findings_real));
      const priced = xs.filter((c) => known(c.api_price_usd));
      const runs = sum(xs, (c) => c.test_runs);
      return {
        slice,
        cars: xs.length,
        measured: sample.length,
        net: median(sample.map((c) => c.rg_net)),
        gross: median(sample.map((c) => c.rg_gross)),
        rework: median(sample.map((c) => c.rework)),
        refactorHeavy: sample.filter((c) => yes(c.refactor_heavy)).length,
        reviewed: reviewed.length,
        realPerCar: reviewed.length ? sum(reviewed, (c) => c.findings_real) / reviewed.length : null,
        critical: sum(reviewed, (c) => c.real_critical),
        // Counts, never a rounded rate: 399 of 400 must not read 100%.
        runs,
        passed: sum(xs, (c) => c.test_runs_passed),
        costPerCar: median(priced.map((c) => c.api_price_usd)),
        priced: priced.length,
      };
    })
    .sort((a, b) => b.cars - a.cars || a.slice.localeCompare(b.slice));
}

export function discoveryComment(cars, { now = new Date().toISOString() } = {}) {
  const rows = sliceRows(cars.filter((c) => !yes(c.release_pr)));
  const fixed1 = (v) => (known(v) ? Number(v).toFixed(1) : NOT_MEASURED);
  return [
    SLICES_MARK,
    '### Speed, quality and cost, by developer model and effort',
    '',
    `_${WHAT_IT_IS} Kept by \`${systemPrefix()}quality/railgun-report.mjs\` from \`v_railgun\` and \`v_cars\`, edited in place; refreshed ${utcMinute(now) ?? now}._`,
    '',
    '_A car whose effort was never recorded is in its model\'s own row, "no effort data": never folded into a level it was not given. Medians are over the cars that have the figure (a GO and its lines), and "cars with a figure" says how many that is; a format-only car (a reformat, its lines apart) is counted and never in a median._',
    '',
    '| developer | cars | with a figure | median net / gross, lines an hour | median rework | refactor-heavy | real findings a reviewed car (P0/P1 in all) | tests passed | median cost a car at API prices |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.slice}${r.slice.includes(' · ') ? '' : ' (no effort data)'} | ${r.cars} | ${r.measured} | ${whole(r.net)} / ${whole(r.gross)} | ${pct(r.rework)} | ${r.refactorHeavy} | ${fixed1(r.realPerCar)} (${r.critical}) over ${r.reviewed} | ${r.runs ? `${r.passed} of ${r.runs} runs` : 'no test run recorded'} | ${money(r.costPerCar)} over ${r.priced} |`),
  ].join('\n');
}

// Must match history.mjs's label: an issue carrying it is never the Discovery issue.
const HISTORY_LABEL = 'quality-history';

// The oldest labelled issue that is not the Quality history, told apart by labels, never by a body.
export function pickDiscoveryIssue(labelled) {
  const issues = (Array.isArray(labelled) ? labelled : []).filter((i) => Number.isInteger(i?.number) && i.number > 0 && !(i.labels ?? []).some((l) => l?.name === HISTORY_LABEL));
  if (!issues.length) return { skip: `no issue carries the label ${DISCOVERY_LABEL}` };
  return { number: issues.map((i) => i.number).sort((x, y) => x - y)[0] };
}

// Never throws: a failure warns and leaves the issue as it was.
export function postDiscovery(body, { ghImpl = gh } = {}) {
  try {
    const pick = pickDiscoveryIssue(JSON.parse(ghImpl(['issue', 'list', '--label', DISCOVERY_LABEL, '--state', 'all', '--limit', '20', '--json', 'number,labels']) || '[]'));
    if (pick.skip) {
      process.stderr.write(`== discovery: ${pick.skip}; nothing posted\n`);
      return { ok: false, skipped: pick.skip };
    }
    const me = ghImpl(['api', 'user', '--jq', '.login']);
    const comments = ghImpl(['api', '--paginate', `repos/{owner}/{repo}/issues/${pick.number}/comments?per_page=100`, '--jq', '.[] | {id, body, login: .user.login}'])
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const mine = comments.find((c) => c.login === me && String(c.body ?? '').startsWith(SLICES_MARK));
    if (mine) ghImpl(['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${mine.id}`, '-f', `body=${body}`]);
    else ghImpl(['issue', 'comment', String(pick.number), '--body-file', '-'], body);
    return { ok: true, issue: pick.number, edited: Boolean(mine) };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== discovery: not posted (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, slices: { type: 'boolean', default: false }, post: { type: 'boolean', default: false } } });
  if (!a.train && !a.slices) throw new Error('--train <issue> or --slices [--post]');
  if (a.train) {
    let data;
    try {
      data = await readRailgun({ train: a.train });
    } catch (error) {
      data = error instanceof Error ? error : new Error(String(error));
    }
    process.stdout.write(`${trainReportSection(data)}\n`);
  }
  if (a.slices) {
    const { cars } = await readRailgun();
    const body = discoveryComment(cars);
    if (a.post) {
      const r = postDiscovery(body);
      process.stdout.write(r.ok ? `== discovery: #${r.issue} ${r.edited ? 'edited' : 'commented'}\n` : '');
      process.exitCode = r.ok ? 0 : 1;
    } else process.stdout.write(`${body}\n`);
  }
}
