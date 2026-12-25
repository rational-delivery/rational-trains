import { centsOf, iconOf, indexOf, isGrill, median, nowOf, num, pctOf, readOf, rosterOf, round, STAGE_ORDER, stageOf, sumKnown, trainSummary, trainYield, vnum, whole, whoOf } from './base.mjs';
import { isFinished } from '../../train-states.mjs';
import { carTable, knownOf, reviewerFacts } from './cars.mjs';
import { sourceOf, unmeasuredOf } from './telemetry.mjs';

const GUARD_FIELDS = Object.freeze(['Status', 'Rounds', 'Test runs', 'Passed (%)', 'Flaky runs', 'Findings real', 'Findings false', 'Dev Time (min)', 'Release Time (min)', 'PR to live (min)', 'Cost (USD)', 'To Pay (USD)', 'API price (USD)', 'Human equivalent (h)']);
const SUMMED = new Set(['Rounds', 'Test runs', 'Flaky runs', 'Findings real', 'Findings false', 'Dev Time (min)', 'Release Time (min)', 'Cost (USD)', 'To Pay (USD)', 'API price (USD)', 'Human equivalent (h)']);
const newestFirst = (a, b) => vnum(b.version) - vnum(a.version);

export function guardList(raw, ix = indexOf(raw)) {
  return [...(ix.board?.trains ?? [])].map((b) => (ix.trainOf.get(b.train) ? trainSummary(ix, ix.trainOf.get(b.train)) : { n: b.train, state: b.state, version: null, name: '', icon: iconOf(null), tail: false })).sort(newestFirst);
}

const guardCar = (c, titleOf) => ({
  n: c.car, title: titleOf(c.car),
  values: Object.fromEntries(GUARD_FIELDS.map((f) => [f, c.values?.[f] ?? null])),
  why: Object.fromEntries(GUARD_FIELDS.filter((f) => c.values?.[f] == null && c.why?.[f]).map((f) => [f, c.why[f]])),
});

function boardTrain(ix, n) {
  const b = ix.boardOf.get(Number(n));
  const t = b ? ix.trainOf.get(b.train) : null;
  const cars = t ? (rosterOf(t) ?? b.cars) : [];
  return b ? { b, t, titleOf: (c) => cars.find((x) => x.car === c)?.title ?? '' } : null;
}

/** One train as Train Guard shows it, from the journal: a null is unknown, with its reason. */
export function guardView(raw, n, ix = indexOf(raw)) {
  const one = boardTrain(ix, n);
  if (!one) return null;
  const { b, t, titleOf } = one;
  const totals = Object.fromEntries(GUARD_FIELDS.filter((f) => SUMMED.has(f)).map((f) => [f, sumKnown(b.cars.map((c) => num(c.values?.[f])))]));
  return { n: b.train, label: b.label ?? null, label_why: b.label_why ?? null, live: b.live ?? null, fields: GUARD_FIELDS, kept_from: raw?.calls?.board?.kept_from ?? null, cars: b.cars.map((c) => guardCar(c, titleOf)), totals };
}

function passedOf(cars) {
  const pairs = cars.map((c) => [num(c.values?.['Test runs']), num(c.values?.['Passed (%)'])]).filter(([r, p]) => r != null && p != null);
  const w = pairs.reduce((s, [r]) => s + r, 0);
  return w ? Math.round(pairs.reduce((s, [r, p]) => s + r * p, 0) / w) : null;
}

/** A tool's answer read whole: a budget's "not measured" (#1599) is no rows, never zero findings. */
const measured = (c) => !!c?.ok && unmeasuredOf(c) == null;

/** The close-out's reviewers over the whole train, summed as each counts it; none read is unknown, never 0. */
function closeoutRealOf(raw, ix, n) {
  const own = raw?.calls?.yield_by_train?.[n] ?? raw?.calls?.train_quality?.[n]?.review_yield;
  const read = measured(own);
  const rows = read ? (own.data.reviewers ?? []) : (ix.yieldRows ?? []).filter((y) => y.train_issue === n);
  if (!read && !rows.length) return null;
  return rows.filter((y) => /close-out/i.test(y.reviewer)).reduce((a, y) => a + (num(y.verified_real) ?? 0), 0);
}

/** A car with no PR did no work in this train: it is outside a per-car figure, never unknown. */
const noPr = (c) => /^a car with no PR/.test(c.why?.['Cost (USD)'] ?? '');

function speedOf(ix, n) {
  const rg = (ix.rail?.trains ?? []).find((r) => r.train_issue === n);
  return rg ? { lead_h: round(rg.hours, 1), lines: rg.lines ?? null, lines_per_h: whole(rg.speed) } : { lead_h: null, lines: null, lines_per_h: null };
}

const trainHead = (b, t) => ({ n: b.train, version: t?.version ?? null, name: t?.short_name ?? '', kind: t?.kind ?? b.kind ?? 'standard', icon: iconOf(t?.kind ?? b.kind), state: t?.state ?? b.state ?? null, arrived_at: t?.arrived_at ?? b.arrived_at ?? null });

function qualityRow(raw, ix, b) {
  const v = (f) => b.cars.map((c) => num(c.values?.[f]));
  const sum = (f) => sumKnown(v(f));
  const worked = b.cars.filter((c) => !noPr(c));
  const split = costSplit(raw, b.train)?.train;
  return {
    ...trainHead(b, ix.identityOf(b.train)),
    cars: b.cars.length, cars_done: b.cars.filter((c) => c.values?.Status === 'Done').length,
    ...speedOf(ix, b.train),
    dev_min: sum('Dev Time (min)'), release_min_median: median(v('Release Time (min)')),
    rounds: sum('Rounds'), test_runs: sum('Test runs'), passed_pct: passedOf(b.cars), flaky: sum('Flaky runs'),
    real: sum('Findings real'), false: sum('Findings false'),
    tests_usd: split?.test ?? null, tests_unknown: split?.unknown.test ?? null,
    cars_worked: worked.length, cost_unpriced: worked.filter((c) => num(c.values?.['Cost (USD)']) == null).length, closeout_real: closeoutRealOf(raw, ix, b.train),
    api_worked: sumKnown(worked.map((c) => num(c.values?.['API price (USD)']))), api_unpriced: worked.filter((c) => num(c.values?.['API price (USD)']) == null).length,
    cost: sum('Cost (USD)'), cost_unknown: worked.filter((c) => num(c.values?.['Cost (USD)']) == null).length, to_pay: sum('To Pay (USD)'), to_pay_unknown: worked.filter((c) => num(c.values?.['To Pay (USD)']) == null).length, api: sum('API price (USD)'), human_h: sum('Human equivalent (h)'),
  };
}

function reviewersOverTrains(ix) {
  const reviewers = new Map();
  for (const r of ix.yieldRows ?? []) {
    const k = `${r.reviewer}${r.model ? ` (${r.model})` : ''}`;
    const a = reviewers.get(k) ?? { who: k, reviews: 0, real: 0, false: 0, costs: [], cost_unknown: 0, paid: 0, paid_real: 0, trains: new Set() };
    const [cost, real] = [num(r.cost_usd), num(r.verified_real)];
    a.reviews += num(r.reviews) ?? 0;
    a.real += real ?? 0;
    a.false += num(r.verified_false) ?? 0;
    a.costs.push(cost);
    a.cost_unknown += num(r.cost_unknown) ?? (cost == null ? 1 : 0);
    // #1370: a row's sums cover different reviews once one has no cost or no verdicts, so only a whole row enters the quotient.
    const known = cost != null && real != null && !num(r.cost_unknown) && !num(r.verdicts_unknown);
    if (known) [a.paid, a.paid_real] = [a.paid + cost, a.paid_real + real];
    a.trains.add(r.train_issue);
    reviewers.set(k, a);
  }
  return [...reviewers.values()].map((a) => ({ who: a.who, trains: a.trains.size, reviews: a.reviews, real: a.real, false: a.false, precision: a.real + a.false ? Math.round((100 * a.real) / (a.real + a.false)) : null, cost: sumKnown(a.costs), cost_unknown: a.cost_unknown, per_real: a.paid_real ? round(a.paid / a.paid_real) : null })).sort((p, q) => q.real - p.real);
}

function reviewersRead(raw, ix) {
  const y = raw?.calls?.review_yield;
  if (y?.pending) return { reviewers_pending: true, reviewers_error: null, reviewers_source: null };
  const unmeasured = unmeasuredOf(y);
  return { reviewers_pending: false, reviewers_error: unmeasured ? `not measured: ${unmeasured}` : ix.yieldRows ? null : y?.error ?? 'not fetched (press Full)', reviewers_source: sourceOf(y) };
}

const isStandard = (kind) => (kind ?? 'standard') === 'standard';
const arrivalMs = (r) => {
  const ms = Date.parse(r.arrived_at ?? '');
  return Number.isFinite(ms) ? ms : null;
};

/** #1864: the newest arrival first; a train with no arrival after every timed one; the version breaks ties and orders the untimed. */
export function byArrival(a, b) {
  const [x, y] = [arrivalMs(a), arrivalMs(b)];
  if (x != null && y != null && x !== y) return y - x;
  if ((x == null) !== (y == null)) return x == null ? 1 : -1;
  return vnum(b.version) - vnum(a.version);
}

export const TREND_TRAINS = 10;

const trendPick = (rows) => rows.filter((r) => isFinished(r.state) && isStandard(r.kind) && r.cars > 0).sort(byArrival).slice(0, TREND_TRAINS);

/** #1864: the trains the Trends draw, newest arrival first, each board row read through the status's train as the table reads it. */
export function trendTrains(rows, statusTrains) {
  const ofStatus = new Map(statusTrains.map((t) => [t.train, t]));
  return trendPick(rows.map((b) => ({ ...trainHead(b, ofStatus.get(b.train) ?? b), cars: b.cars?.length ?? 0 }))).map((r) => r.n);
}

export const OPEN_FINISHED = 5;
export const NOT_CLOSED_DAYS = 7;
const ON_THE_WAY = Object.freeze({ running: 0, ready: 1, draft: 2 });
const DAY_MS = 24 * 60 * 60 * 1000;
const wayFirst = (a, b) => (ON_THE_WAY[a.state] ?? 3) - (ON_THE_WAY[b.state] ?? 3) || newestFirst(a, b);

/** Arrived long ago, its manual tail read and done (#1858 closes them): the date it arrived; an unread or unlisted tail, null. */
function notClosedSince(ix, r) {
  const ms = arrivalMs(r);
  return r.state === 'arrived' && ms != null && nowOf(ix) - ms > NOT_CLOSED_DAYS * DAY_MS && ix.depotOf.get(r.n)?.depot === 'done' ? r.arrived_at.slice(0, 10) : null;
}

/** On the way first, then the finished by arrival, the first OPEN_FINISHED shown and the rest `earlier`. */
function block(ix, rows, group) {
  const way = rows.filter((r) => !isFinished(r.state)).sort(wayFirst);
  const done = rows.filter((r) => isFinished(r.state)).sort(byArrival);
  return [...way.map((r) => ({ ...r, group, earlier: false, not_closed_since: null })), ...done.map((r, i) => ({ ...r, group, earlier: i >= OPEN_FINISHED, not_closed_since: notClosedSince(ix, r) }))];
}

/** #1864: the trains, then the carts (every kind but standard) apart. */
const tableOf = (ix, rows) => [...block(ix, rows.filter((r) => isStandard(r.kind)), 'trains'), ...block(ix, rows.filter((r) => !isStandard(r.kind)), 'carts')];

export function qualityView(raw, ix = indexOf(raw)) {
  return {
    kept_from: raw?.calls?.board?.kept_from ?? null, yield_from: raw?.calls?.review_yield?.kept_from ?? null, pending: !!raw?.calls?.board?.pending,
    trains: tableOf(ix, [...(ix.board?.trains ?? [])].map((b) => qualityRow(raw, ix, b))),
    reviewers: reviewersOverTrains(ix),
    ...reviewersRead(raw, ix),
  };
}

const CAR_METRICS = Object.freeze([['dev_min', 'Dev Time (min)'], ['release_min', 'Release Time (min)'], ['rounds', 'Rounds'], ['test_runs', 'Test runs'], ['passed_pct', 'Passed (%)'], ['real', 'Findings real'], ['false', 'Findings false'], ['cost', 'Cost (USD)'], ['api', 'API price (USD)'], ['human_h', 'Human equivalent (h)']]);

/** A train's merged lines, code and tests apart (its cars through railgun), else its total, else unknown. */
function linesOf(raw, n, total) {
  const r = raw?.calls?.rail_by_train?.[n] ?? raw?.calls?.train_quality?.[n]?.railgun;
  const cars = r?.ok ? (r.data.cars ?? []) : [];
  if (!cars.length) return { v: num(total), parts: null };
  const code = cars.reduce((s, c) => s + (num(c.code_add) ?? 0), 0);
  const tests = cars.reduce((s, c) => s + (num(c.tests_add) ?? 0), 0);
  return { v: code + tests, parts: { code, tests } };
}

const per = (v, n) => (v == null || !n ? null : round(v / n, 2));

/** Averaged over the cars that worked and have a price; a car whose price is missing makes the point partial, said in it. */
function pricedPoint(r, sum, unpriced) {
  const worked = r.cars_worked ?? r.cars;
  const base = worked - (unpriced ?? 0);
  const partial = unpriced ? { priced: `${base}/${worked}`, partial: `${unpriced} of ${worked} cars have no price recorded; the average is over the ${base} that have one` } : { priced: null, partial: null };
  return { n: r.n, version: r.version, v: sum == null || base <= 0 ? null : round(sum / base, 2), ...partial };
}

function realPoint(r) {
  const cars = per(r.real, r.cars_worked ?? r.cars) ?? 0;
  const closeout = per(r.closeout_real, r.cars_worked ?? r.cars);
  return { n: r.n, version: r.version, v: r.real == null ? null : round(cars + (closeout ?? 0), 2), parts: { cars, closeout: closeout ?? 0 }, partial: closeout == null ? "the close-out's reviews of this train were not read" : null };
}

/** The running train's row counts its done cars only (#1517); a finished train's, every car. */
const counted = (r) => (c) => !r.only || r.only.includes(c.car);
const splitPer = (raw, part) => (r) => {
  const cars = costSplit(raw, r.n)?.cars.filter(counted(r)) ?? [];
  return pricedPoint({ n: r.n, version: r.version, cars: cars.length }, sumKnown(cars.map((x) => x[part])), cars.filter((x) => x[part] == null).length);
};
const failedPer = (r) => (r.test_runs == null || r.passed_pct == null ? null : per(Math.round(r.test_runs * (1 - r.passed_pct / 100)), r.cars));
/** A board car with no events read is unknown, never 0. */
const boardBacklog = (cars) => (cars.every((c) => Array.isArray(c.known_issue_filed)) ? cars.reduce((n, c) => n + c.known_issue_filed.length, 0) : null);
const backlogPer = (ix) => (r) => {
  const cars = rosterOf(ix.trainOf.get(r.n));
  return per(cars ? cars.filter(counted(r)).reduce((n, c) => n + knownOf(c).length, 0) : boardBacklog((ix.boardOf.get(r.n)?.cars ?? []).filter(counted(r))), r.cars);
};

function runningRow(raw, ix) {
  const t = ix.running.find((x) => isStandard(x.kind));
  const b = t ? ix.boardOf.get(t.train) : null;
  if (!b) return null;
  const done = b.cars.filter((c) => c.values?.Status === 'Done');
  return { ...qualityRow(raw, ix, { ...b, cars: done }), running: true, only: done.map((c) => c.car), total: b.cars.length };
}

const GROWING = new Set(['lead_h', 'lines_per_h', 'lines_per_train']);
const ghostOf = (key, p, r) => ({ ...p, running: true, done: r.cars, of: r.total, label: `${r.version ?? `#${r.n}`} · running · ${r.cars}/${r.total}`, ...(GROWING.has(key) ? { v: null, parts: null, partial: 'still running' } : {}) });

/** The last ten finished standard trains by arrival, oldest first, then the running train's ghost point (#1517, #1864). */
export function qualityTrends(raw, ix = indexOf(raw), q = qualityView(raw, ix), onMachine = writesHere(raw)) {
  const done = trendPick(q.trains).reverse();
  const run = runningRow(raw, ix);
  const rows = run && !done.some((r) => r.n === run.n) ? [...done, run] : done;
  const series = (key, label, unit, pick) => ({ key, label, unit, points: rows.map((r) => ({ n: r.n, version: r.version, v: pick(r) })) });
  const speed = sourceOf(raw?.calls?.railgun);
  const ghosts = (s) => ({ ...s, points: s.points.map((p, i) => (rows[i] === run ? ghostOf(s.key, p, run) : p)) });
  return [
    { ...series('lead_h', 'Lead time (first GO → last merge)', 'h', (r) => r.lead_h), source: speed },
    { ...series('lines_per_h', 'Lines an hour', '', (r) => r.lines_per_h), source: speed },
    series('dev_per_car', 'Dev time per car', 'min', (r) => per(r.dev_min, r.cars)),
    series('release_med', 'Release time, median', 'min', (r) => (r.release_min_median == null ? null : Math.round(r.release_min_median))),
    series('rounds_per_car', 'Review rounds per car', '', (r) => per(r.rounds, r.cars)),
    series('passed_pct', 'Test runs passed', '%', (r) => r.passed_pct),
    { key: 'real_per_car', label: "Real findings per car (the close-out's reviewers may find the same)", unit: '', stacked: [{ key: 'cars', label: 'cars' }, { key: 'closeout', label: 'close-out' }], points: rows.map(realPoint) },
    { key: 'cost_per_car', label: 'Cost per car', unit: 'USD', points: rows.map((r) => pricedPoint(r, r.cost, r.cost_unpriced)) },
    { key: 'api_per_car', label: 'API-equivalent per car', unit: 'USD', points: rows.map((r) => pricedPoint(r, r.api_worked, r.api_unpriced)) },
    { key: 'tests_usd_per_car', label: onMachine ? 'Tests per car' : 'Cloud tests per car', unit: 'USD', points: rows.map(splitPer(raw, 'test')) },
    { key: 'reviews_usd_per_car', label: 'Reviews per car', unit: 'USD', points: rows.map(splitPer(raw, 'review')) },
    series('failed_runs_per_car', 'Failed test runs per car', '', failedPer),
    series('backlog_per_car', 'Findings sent to the backlog (P3 and below) per car', '', backlogPer(ix)),
    { key: 'lines_per_train', label: 'Lines merged per train', unit: '', stacked: [{ key: 'code', label: 'code' }, { key: 'tests', label: 'tests' }], points: rows.map((r) => ({ n: r.n, version: r.version, ...linesOf(raw, r.n, r.lines) })) },
  ].map(ghosts);
}

const STRIP = Object.freeze(['cost_per_car', 'dev_per_car', 'rounds_per_car']);
const ARROW = Object.freeze(['↓', '=', '↑']);

function stripFigure(s) {
  const v = s.points.find((p) => p.running)?.v ?? null;
  const m = round(median(s.points.filter((p) => !p.running).map((p) => p.v)));
  return { key: s.key, label: s.label, unit: s.unit, v, median: m, dir: v == null || m == null ? null : ARROW[Math.sign(v - m) + 1] };
}

/** The "Current run" strip: the running train's per-car figures against the finished trains' median; null with none running. */
export function currentRun(raw, trends) {
  const ghost = trends[0]?.points.find((p) => p.running);
  if (!ghost) return null;
  return { n: ghost.n, version: ghost.version, done: ghost.done, of: ghost.of, read: raw?.heavy_at ?? null, figures: STRIP.map((k) => stripFigure(trends.find((s) => s.key === k))) };
}

const reviewsOf = (r) => num(r.reviews) ?? 0;
const foundOf = (r) => (num(r.verified_real) ?? 0) + (num(r.verified_false) ?? 0) + (num(r.verdicts_unknown) ?? 0);

function reviewerTrend(rows, trains, ix, k) {
  const [reviewer, model] = k.split('\u0000');
  const mine = rows.filter((r) => r.reviewer === reviewer && (r.model ?? '') === model);
  const pts = (f) => trains.map((n) => {
    const r = mine.find((x) => x.train_issue === n) ?? null;
    return { n, version: ix.identityOf(n)?.version ?? null, v: r ? f(r) : null };
  });
  const real = pts((r) => (reviewsOf(r) > 0 ? num(r.verified_real) : null));
  return {
    key: `${reviewer}|${model}`, reviewer, who: whoOf(reviewer), model: model || null, stage: stageOf(reviewer), real,
    found: pts((r) => (reviewsOf(r) > 0 ? foundOf(r) : null)), false: pts((r) => num(r.verified_false)), per_real: pts((r) => centsOf(r.cost_per_real)),
    total_real: real.reduce((n, p) => n + (p.v ?? 0), 0), reviews: mine.reduce((n, r) => n + reviewsOf(r), 0),
  };
}

/** #1517: a train's own review_yield read, as the refresh selected it, over the newest rows' window. */
function trendRows(raw, ix) {
  const own = Object.entries(raw?.calls?.yield_by_train ?? {}).filter(([, y]) => measured(y));
  const read = new Set(own.map(([n]) => Number(n)));
  return [...own.flatMap(([n, y]) => (y.data.reviewers ?? []).map((r) => ({ ...r, train_issue: Number(n) }))), ...(ix.yieldRows ?? []).filter((r) => !read.has(r.train_issue))];
}

/** Each reviewer over the trains the rows cover, oldest first; one that never ran is not drawn. */
export function reviewerTrends(raw, ix = indexOf(raw)) {
  const read = trendRows(raw, ix).filter((r) => !isGrill(r.reviewer));
  const versionOf = (n) => ix.identityOf(n)?.version ?? null;
  const trains = [...new Set(read.map((r) => r.train_issue))].filter((n) => ix.identityOf(n)).sort((a, b) => vnum(versionOf(a)) - vnum(versionOf(b))).slice(-TREND_TRAINS);
  const drawn = new Set(trains);
  const rows = read.filter((r) => drawn.has(r.train_issue));
  const keys = [...new Set(rows.map((r) => `${r.reviewer}\u0000${r.model ?? ''}`))];
  const out = keys.map((k) => reviewerTrend(rows, trains, ix, k)).filter((x) => x.reviews > 0);
  return { trains: trains.map((n) => ({ n, version: versionOf(n) })), reviewers: out.sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || b.total_real - a.total_real), read: raw?.calls?.review_yield?.kept_from ?? raw?.heavy_at ?? null, source: sourceOf(raw?.calls?.review_yield) };
}

/** What the Quality history (#97) shows that the MCP does not serve yet: a gap per section, the view behind it and why. */
export const QUALITY_GAPS = Object.freeze([
  { section: 'Google Cloud cost per day', view: 'v_costs (its billing rows)', what: 'what the cloud charged, by day', why: "no MCP tool serves the billing export's rows; compute_costs is our estimate of test and build compute at list prices, not the bill" },
  { section: 'Gemini: estimate against the bill', view: 'v_gemini_reconcile', what: "our list-price estimate and Google's bill", why: 'no MCP tool serves v_gemini_reconcile' },
]);

/** A SQLite read can be a cloud deployment's cache: the write store decides (#1638). */
export const writesHere = (raw) => Object.values(raw?.calls ?? {}).find((c) => c?.data?.journal?.write)?.data.journal.write === 'sqlite';

export const qualityGaps = (onMachine) => (onMachine ? QUALITY_GAPS.map((g) => ({ ...g, why: "➖ not this deployment's: a journal written on this machine has no Google Cloud bill" })) : QUALITY_GAPS);

const yieldRow = (r) => ({ who: `${r.reviewer}${r.model ? ` (${r.model})` : ''}`, reviews: num(r.reviews), failed: num(r.failed_runs), real: num(r.verified_real), false: num(r.verified_false), unknown: num(r.verdicts_unknown), precision: pctOf(r.precision), cost: num(r.cost_usd), per_real: num(r.cost_per_real) });
const modelRow = (facts) => (r) => ({ key: `${r.reviewer}|${r.model ?? ''}`, who: whoOf(r.reviewer), stage: stageOf(r.reviewer), model: r.model ?? null, reviews: num(r.reviews), found: foundOf(r), real: num(r.verified_real) ?? 0, unique: facts?.get(`${r.reviewer}|${r.model ?? ''}`)?.unique ?? null, per_real: centsOf(r.cost_per_real), cost: num(r.cost_usd) });

const FINDINGS_SHOWN = 80;
const SEVERITY = Object.freeze({ P0: 0, P1: 1, P2: 2, P3: 3 });

/** A train's findings, the most severe first, at most 80; null when unread. */
function findingsOf(extra) {
  const f = extra?.findings;
  if (!f) return null;
  if (!f.ok) return { error: f.error, rows: [], total: 0 };
  const all = [...(f.data.findings ?? [])].sort((a, b) => (SEVERITY[a.severity] ?? 9) - (SEVERITY[b.severity] ?? 9));
  return { error: null, total: all.length, rows: all.slice(0, FINDINGS_SHOWN).map((x) => ({ car: x.car_issue ?? null, pr: x.pr ?? null, round: x.round ?? null, reviewer: whoOf(x.reviewer ?? ''), severity: x.severity ?? null, verdict: x.verdict ?? null, place: x.place ?? null, title: x.title ?? '' })) };
}

function qualityCar(c, titleOf, split) {
  /** @type {Record<string, any>} */
  const row = { n: c.car, title: titleOf(c.car), status: c.values?.Status ?? null, ...Object.fromEntries(CAR_METRICS.map(([k, f]) => [k, num(c.values?.[f])])) };
  const s = split?.cars.find((x) => x.car === c.car);
  const failed = row.test_runs != null && row.passed_pct != null ? Math.round(row.test_runs * (1 - row.passed_pct / 100)) : null;
  return { ...row, review_usd: s?.review ?? null, test_usd: s?.test ?? null, session_usd: s?.session ?? null, failed_runs: failed };
}

export function qualityDetail(raw, n, ix = indexOf(raw)) {
  const one = boardTrain(ix, n);
  if (!one) return null;
  const { b, t, titleOf } = one;
  const extra = raw?.calls?.train_quality?.[b.train] ?? null;
  const own = measured(extra?.review_yield);
  const rows = own ? extra.review_yield.data.reviewers : (ix.yieldRows ?? []).filter((r) => r.train_issue === b.train);
  const models = rows.filter((r) => reviewsOf(r) > 0 && !isGrill(r.reviewer)).map(modelRow(reviewerFacts(raw, b.train))).sort((a, z) => STAGE_ORDER[a.stage] - STAGE_ORDER[z.stage] || z.real - a.real);
  const split = costSplit(raw, b.train);
  return {
    n: b.train, version: ix.identityOf(b.train)?.version ?? null, name: ix.identityOf(b.train)?.short_name ?? '',
    metrics: CAR_METRICS.map(([k, f]) => ({ key: k, label: f })),
    cars: b.cars.map((c) => qualityCar(c, titleOf, split)),
    reviewers: rows.map(yieldRow), models, reviewers_read: readOf(own, rows),
    table: t ? carTable(raw, t, undefined, ix) : null,
    costs: split?.train ?? null, findings: findingsOf(extra),
    read_at: extra?.read_at ?? null,
  };
}

/** A train's cost by part (reviews, cloud tests, sessions), per car and summed, from the MCP's cost_per_car; null if unread. */
function costSplit(raw, n) {
  const c = raw?.calls?.costs_by_train?.[n] ?? raw?.calls?.train_quality?.[n]?.cost_per_car;
  if (!c?.ok) return null;
  const cars = (c.data.cars ?? []).filter((x) => x.car != null).map((x) => ({ car: x.car, review: num(x.review_cost_usd), test: num(x.test_cost_usd), session: num(x.session_cost_usd), api: num(x.api_price_usd) }));
  const sum = (k) => sumKnown(cars.map((x) => x[k]));
  const unknown = (k) => cars.filter((x) => x[k] == null).length;
  return { cars, train: { review: sum('review'), test: sum('test'), session: sum('session'), api: sum('api'), cars: cars.length, unknown: { review: unknown('review'), test: unknown('test'), session: unknown('session') } } };
}

export function rhythmView(raw, ix = indexOf(raw)) {
  const ofTrain = (n) => ix.trainOf.get(n);
  return {
    kept_from: raw?.calls?.railgun?.kept_from ?? null, source: sourceOf(raw?.calls?.railgun),
    trains: [...(ix.rail?.trains ?? [])].filter((r) => r.speed != null).reverse().map((r) => ({ n: r.train_issue, version: ofTrain(r.train_issue)?.version ?? null, name: ofTrain(r.train_issue)?.short_name ?? '', lines_per_h: Math.round(r.speed), lines: r.lines, hours: round(r.hours, 1) })),
    weeks: (ix.rail?.weeks ?? []).slice(0, 8).map((w) => ({ week: w.week, merges: w.merges, code: w.code_add, tests: w.tests_add, docs: w.docs_add, tests_share: pctOf(w.tests_share) })),
  };
}
