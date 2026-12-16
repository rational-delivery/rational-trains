// @ts-check
// The status MCP's board tool (#1112): Train Guard as data, from the journal and the snapshot, never from the board itself.
import { bqIso } from '../../lib/time.mjs';
import { BOARD_FIELDS, STATUS_MOVES as MOVES, STATUS_OF, statusesOf } from '../../quality/board-fields.mjs';
import { combineCars, costTotals, manualCarValues } from '../../quality/board-values.mjs';
import { ofRepo, trainInputsSql } from '../../quality/journal.mjs';
import { local } from '../../quality/ride.mjs';
import { recordedFacts, trainLabel, versionRange } from '../../quality/train-options.mjs';
import { boardStatus, carPrs, carState, closedByHand } from './car-state.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {[string, import('../../quality/journal.mjs').Sql][]} Reads */
/** @typedef {(reads: Reads) => Promise<{ journal: Row, rows: Row[][] }>} AskAll */

const CAR_FIELDS = Object.freeze(BOARD_FIELDS.filter((f) => f.scope === 'car'));
const NO_PR = 'a car with no PR: the writer leaves it empty, never 0';
const PARTIAL_LABEL = "the board's Train name adds its 🚩 flags and 🫵⛏️ manual mark, from the flag registry and the manual tail, which this read leaves out";
const MANUAL = Object.freeze({
  Live: "a car with no PR is live when its issue closes, which only the tracker holds",
  'API price (USD)': "a car with no PR is priced from its session's transcripts, which only the writer's machine reads",
});
const T = (/** @type {string} */ table) => `\`{{project}}.{{dataset}}.${table}\``;
const inList = (/** @type {number[]} */ xs) => (xs.length ? [...new Set(xs)].join(', ') : '0');
const positive = (/** @type {unknown} */ v) => Number.isInteger(Number(v)) && Number(v) > 0;
/** @param {Row[]} rows @param {string[]} keys */
const moments = (rows, keys) => rows.map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, bqIso(r[k])])) }));

/** @param {number | null} train @returns {Reads} */
function trainReads(train) {
  const where = `WHERE ${ofRepo(null, { raw: true })}${train == null ? '' : ` AND train_issue = ${Number(train)}`}`;
  const views = /** @type {Reads} */ (['trains_latest', 'v_trains'].map((view) => [view, `SELECT train_issue, state, kind, short_name, version FROM ${T(view)} ${where}`]));
  // #1864: SNAPSHOT_SQL's arrival, a train's first `arrived` row; a train from before the journal has none, never its closing.
  return [...views, ['trains', `SELECT train_issue, MIN(recorded_at) AS arrived_at FROM ${T('trains')} ${where} AND state = 'arrived' GROUP BY train_issue`]];
}

/** @param {string} where @returns {[string, import('../../quality/journal.mjs').Sql]} */
const prRead = (where) => ['cars_latest', `SELECT pr, car_issue, train_issue, state, branch, version, opened_at, merged_at FROM ${T('cars_latest')} WHERE ${where} AND ${ofRepo(null, { raw: true })}`];

/** @param {number[]} trains @returns {Reads} */
const carReads = (trains) => [prRead(`train_issue IN (${inList(trains)})`), ['train_inputs', trainInputsSql(trains)]];

/** Every PR of the cars, whatever its train, as project-fields.mjs adds them (#1149). @param {number[]} cars @returns {Reads} */
const issueReads = (cars) => [prRead(`car_issue IN (${inList(cars)})`)];

/** Each PR once, oldest first. @param {Row[]} rows */
function uniquePrs(rows) {
  const out = new Map(rows.map((r) => [Number(r.pr), r]));
  return [...out.values()].sort((a, b) => String(a.opened_at ?? '').localeCompare(String(b.opened_at ?? '')));
}

/** The writer's own rows (car-summary.mjs readCar). @param {number[]} prs @param {number[]} cars @returns {Reads} */
function rideReads(prs, cars) {
  const [mine, list] = [ofRepo(null, { raw: true }), inList(prs)];
  const details = cars.length ? [...new Set(cars)].map((n) => `'#${n}'`).join(', ') : "''";
  return [
    ['review_runs_latest', `SELECT pr, round, reviewer, verified_real, verified_false, cost_usd, billing FROM ${T('review_runs_latest')} WHERE pr IN (${list}) AND ${mine}`],
    ['test_runs_cars', `SELECT car_pr, run_id, \`commit\`, started_at, verdict, tests_total, tests_passed, tests_skipped, wall_seconds, cost_usd FROM ${T('test_runs_cars')} WHERE car_pr IN (${list}) AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND ${mine}`],
    ['car_events_latest', `SELECT event_id, stage, pr, ts, detail FROM ${T('car_events_latest')} WHERE ((pr IN (${list}) AND stage != 'issue_opened') OR (stage IN ('${MOVES.join("', '")}') AND detail IN (${details}))) AND ${mine}`],
    ['car_costs_latest', `SELECT pr, api_price_usd, human_hours FROM ${T('car_costs_latest')} WHERE pr IN (${list}) AND ${mine}`],
  ];
}

/** @param {Row[]} recorded @param {Row[]} legacy @param {Row[]} arrivals */
function trainsOf(recorded, legacy, arrivals) {
  const arrived = new Map(moments(arrivals, ['arrived_at']).map((r) => [Number(r.train_issue), r.arrived_at]));
  /** @type {Map<number, Row>} */
  const out = new Map();
  for (const [from, rows] of /** @type {[string, Row[]][]} */ ([['trains_latest', recorded], ['v_trains', legacy]])) for (const r of rows) if (positive(r.train_issue) && !out.has(Number(r.train_issue))) out.set(Number(r.train_issue), { ...r, train: Number(r.train_issue), from, arrived_at: arrived.get(Number(r.train_issue)) ?? null });
  return [...out.values()].sort((a, b) => b.train - a.train);
}

/**
 * @param {{ car: number, prs: Row[], rows: { reviews: Row[], tests: Row[], events: Row[], costs: Row[] }, status: string, state: string }} o
 */
function carOf({ car, prs, rows, status, state }) {
  const moves = rows.events.filter((e) => MOVES.includes(String(e.stage)) && e.detail === `#${car}`);
  const ofPr = (/** @type {Row[]} */ list, /** @type {string} */ key, /** @type {Row} */ c) => list.filter((r) => Number(r[key]) === Number(c.pr));
  const datas = prs.map((c) => ({ car: c, events: [...ofPr(rows.events, 'pr', c), ...moves], reviews: ofPr(rows.reviews, 'pr', c), tests: ofPr(rows.tests, 'car_pr', c) }));
  const costs = prs.flatMap((c) => ofPr(rows.costs, 'pr', c));
  /** @type {Record<string, unknown>} */
  const got = prs.length ? { ...combineCars(datas), ...costTotals(costs, { unpriced: prs.some((c) => !ofPr(rows.costs, 'pr', c).length) }) } : manualCarValues({ events: moves });
  const values = Object.fromEntries(CAR_FIELDS.map((f) => [f.name, f.name === 'Car #' ? car : f.name === 'Status' ? status : (got[f.name] ?? null)]));
  const why = Object.fromEntries(CAR_FIELDS.filter((f) => values[f.name] == null).map((f) => [f.name, prs.length || f.name === 'Dev Time (min)' ? f.unknown : (/** @type {Record<string, string>} */ (MANUAL)[f.name] ?? NO_PR)]));
  return { car, prs: prs.map((c) => Number(c.pr)), state, values, why, known_issue_filed: filedOf(rows.events, prs) };
}

/** #1517: a closed train's backlog, from its PRs' events. @param {Row[]} events @param {Row[]} prs */
const filedOf = (events, prs) => events.filter((e) => e.stage === 'known_issue_filed' && prs.some((c) => Number(c.pr) === Number(e.pr))).map((e) => ({ stage: 'known_issue_filed', pr: Number(e.pr), detail: e.detail ?? null, at: e.ts ?? null }));

/** @param {Row[]} cars oldest first @param {number} train */
const prsOf = (cars, train) => ({ all: cars.filter((c) => Number(c.train_issue) === train), prs: carPrs(cars, train) });

/** @param {Row[]} rows @returns {Map<number, Map<string, string>>} */
function inputsBy(rows) {
  /** @type {Map<number, Map<string, string>>} */
  const out = new Map();
  for (const r of rows) out.set(Number(r.train_issue), (out.get(Number(r.train_issue)) ?? new Map()).set(String(r.input), String(r.value)));
  return out;
}

/** A `none` is a line no longer there. @param {Map<string, string>} mine @param {Row[]} prs */
function rosterOf(mine, prs) {
  const roster = mine.get('roster');
  const lines = [...mine].filter(([, v]) => v !== 'none').map(([k]) => /^car:(\d+):/.exec(k)?.[1]);
  return [...new Set([...(roster == null || roster === 'none' ? [] : roster.split(' ')), ...lines, ...prs.map((c) => c.car_issue)].filter(positive).map(Number))];
}

/**
 * The snapshot's road for the live state and Status, the journal's moves for every other train.
 * @param {{ trains: Row[], cars: Row[], inputs: Map<number, Map<string, string>>, reviews: Row[], tests: Row[], events: Row[], costs: Row[] }} rows
 * @param {{ status: Row | null, why: string | null }} snap
 */
function boardOf(rows, { status, why }) {
  return rows.trains.map((t) => {
    const { all, prs } = prsOf(rows.cars, t.train);
    const mine = rows.inputs.get(t.train) ?? new Map();
    const cars = rosterOf(mine, prs);
    const road = status?.trains?.find((/** @type {Row} */ x) => x.train === t.train) ?? null;
    const journalMoves = statusesOf(rows.events.filter((e) => MOVES.includes(String(e.stage))), cars);
    const said = mine.get('subs_closed');
    const closed = new Set(said == null || said === 'none' ? [] : said.split(' ').filter(positive).map(Number));
    const facts = recordedFacts({ version: t.version, kind: t.kind, shortName: t.short_name });
    const opened = all.find((c) => c.opened_at)?.opened_at;
    const day = opened ? local(opened).slice(0, 10) : null;
    const version = facts.version ?? versionRange(all.map((c) => c.version).filter((v) => v != null).map(String));
    return {
      train: t.train,
      state: t.state ?? null,
      from: t.from,
      version,
      short_name: facts.shortName,
      kind: facts.kind,
      arrived_at: t.arrived_at,
      label: day && facts.shortName ? trainLabel({ kind: facts.kind, started: day, shortName: facts.shortName, version }) : null,
      label_why: !day ? "no PR's opening of it is recorded: the writer then dates it by its issue, which only the tracker holds" : facts.shortName ? PARTIAL_LABEL : 'no short name recorded: the writer takes its issue title, which only the tracker holds',
      live: road ? 'snapshot' : 'journal',
      live_why: road ? null : (why ?? "not on the snapshot's road: each car's state is its PR rows', its Status the journal's moves"),
      roster_why: mine.has('roster') ? null : 'the station recorded no roster for it: its cars are those with a PR row',
      cars: cars.map((car) => boardCar(car, { prs, rows, road, journalMoves, closed: closed.has(car) })),
    };
  });
}

/**
 * @param {number} car
 * @param {{ prs: Row[], rows: { cars: Row[], reviews: Row[], tests: Row[], events: Row[], costs: Row[] }, road: Row | null, journalMoves: ReturnType<typeof statusesOf>, closed: boolean }} o
 */
function boardCar(car, { prs, rows, road, journalMoves, closed }) {
  const own = prs.filter((c) => Number(c.car_issue) === car);
  const shown = road?.cars?.find((/** @type {Row} */ c) => c.car === car);
  const move = shown?.workflow ? (STATUS_OF[shown.workflow.stage] ?? 'Todo') : (journalMoves.get(car)?.status ?? 'Todo');
  // The board holds one item per issue, its figures over every PR of it (#1149); the state is this train's, as the snapshot's.
  const every = rows.cars.filter((c) => Number(c.car_issue) === car);
  const state = shown?.state ?? closedByHand(carState({ prs: own, lane: shown?.lane ?? null, hand: shown?.hand_back ?? null }), closed);
  return carOf({ car, prs: every, rows, status: boardStatus({ move, prs: every, closed }), state });
}

/** #2010: the board fields train/ops/core reads (quality.mjs GUARD_FIELDS, cars.mjs BOARD_OF); a car's other fields stay out of the pane's answer. */
const PANE_FIELDS = Object.freeze(['Status', 'Rounds', 'Test runs', 'Passed (%)', 'Flaky runs', 'Findings real', 'Findings false', 'Dev Time (min)', 'Release Time (min)', 'PR to live (min)', 'Cost (USD)', 'To Pay (USD)', 'API price (USD)', 'Human equivalent (h)']);
/** @param {Row | undefined} row @param {readonly string[]} keys */
const pick = (row, keys) => Object.fromEntries(keys.filter((k) => row != null && Object.hasOwn(row, k)).map((k) => [k, row[k]]));

/**
 * The pane's board (#2010), which hooks/train-pane.mjs widens back: each car's values of `pane.fields` in their order, and
 * each reason as its place in `pane.reasons`, said once for the whole answer; the rest of the answer as it is.
 * @param {Row} answer the board's answer @returns {Row}
 */
export function lightBoard(answer) {
  /** @type {Map<string, number>} */
  const reasons = new Map();
  const placeOf = (/** @type {string | null | undefined} */ why) => {
    if (why == null) return null;
    if (!reasons.has(why)) reasons.set(why, reasons.size);
    return reasons.get(why);
  };
  const car = (/** @type {Row} */ { values, why, ...c }) => ({ ...c, values: PANE_FIELDS.map((f) => values?.[f] ?? null), why: PANE_FIELDS.map((f) => placeOf(why?.[f])) });
  const trains = answer.trains.map((/** @type {Row} */ t) => ({ ...t, cars: t.cars.map(car) }));
  return { ...answer, trains, pane: { fields: PANE_FIELDS, reasons: [...reasons.keys()] } };
}

/** train/ops/core/road.mjs's pairing: a start and its end share their id but for the stage. @param {Row} e */
const pairOf = (e) => String(e.id ?? '').replace(`:${e.stage}`, ':');
const ENDS = Object.freeze({ tests_end: 'tests_start', tests_wait_expired: 'tests_start', review_landed: 'review_start' });
/** What road.mjs reads of each stage it reads, a run's wait with its reason (#2230); a known issue's filing is kept whole (cars.mjs). */
const ROAD = Object.freeze({ tests_start: ['id', 'stage', 'at', 'pr'], tests_end: ['id', 'stage', 'at', 'pr'], tests_waiting: ['id', 'stage', 'at', 'pr', 'detail'], tests_resumed: ['id', 'stage', 'at', 'pr'], tests_wait_expired: ['id', 'stage', 'at', 'pr', 'detail'], review_start: ['id', 'stage', 'at', 'pr', 'reviewer'], review_landed: ['id', 'stage', 'at', 'pr'], handed_back: ['stage', 'at', 'pr'], queue_stopped: ['stage', 'at', 'pr', 'detail'] });

/** The events road.mjs and cars.mjs read, in their order: an end only where a start of its own pairs with it. @param {Row} c */
function roadEvents(c) {
  const events = /** @type {Row[]} */ (c.events ?? []);
  const own = new Set(events.filter((e) => e.pr == null || e.pr === c.pr));
  const starts = new Set([...own].filter((e) => Object.values(ENDS).includes(e.stage)).map((e) => `${e.stage}|${pairOf(e)}`));
  const kept = (/** @type {Row} */ e) => (Object.hasOwn(ENDS, e.stage) ? starts.has(`${/** @type {Record<string, string>} */ (ENDS)[e.stage]}|${pairOf(e)}`) : Object.hasOwn(ROAD, e.stage));
  return events.flatMap((e) => {
    if (e.stage === 'known_issue_filed') return [e];
    return own.has(e) && kept(e) ? [pick(e, /** @type {Record<string, string[]>} */ (ROAD)[e.stage])] : [];
  });
}

/** livenessOf (train/ops/core/base.mjs) reads the newest moment alone. @param {Row[] | undefined} moments */
const newestMoment = (moments) => (moments ?? []).filter((m) => m.at).reduce((/** @type {Row[]} */ a, m) => (a.length && String(a[0].at) >= String(m.at) ? a : [m]), []);

/** @param {Row} status the snapshot's @returns {Row} the pane's: its cars' events, moments, test runs and diff cut to what the pane draws */
export const lightStatus = (status) => ({
  ...status,
  trains: status.trains.map((/** @type {Row} */ t) => ({ ...t, cars: t.cars.map(({ test_runs: _runs, diff: _diff, ...c }) => ({ ...c, events: roadEvents(c), moments: newestMoment(c.moments) })) })),
});

/**
 * @param {{ askAll: AskAll, train: number | null, status: Row | null, why: string | null }} o
 */
export async function readBoard({ askAll, train, status, why }) {
  const first = await askAll(trainReads(train));
  const trains = trainsOf(first.rows[0], first.rows[1], first.rows[2] ?? []);
  const second = await askAll(carReads(trains.map((t) => t.train)));
  const [ofTrains, inputs] = [uniquePrs(moments(second.rows[0], ['opened_at', 'merged_at'])), inputsBy(second.rows[1])];
  const numbers = trains.flatMap((t) => rosterOf(inputs.get(t.train) ?? new Map(), prsOf(ofTrains, t.train).prs));
  const third = await askAll(issueReads(numbers));
  const cars = uniquePrs([...ofTrains, ...moments(third.rows[0], ['opened_at', 'merged_at'])]);
  const fourth = await askAll(rideReads(cars.map((c) => Number(c.pr)).filter(positive), numbers));
  const [reviews, tests, events, costs] = [fourth.rows[0], moments(fourth.rows[1], ['started_at']), moments(fourth.rows[2], ['ts']), fourth.rows[3]];
  const groups = [first, second, third, fourth].map((g) => g.journal);
  // #1599: a group a heavy view's budget moved to BigQuery, or left unmeasured, says so in the board's answer.
  const moved = groups.filter((j) => j.measured === false || j.store !== fourth.journal.store);
  return {
    journal: { ...fourth.journal, ...(moved.length && { why: moved.map((j) => j.why).filter(Boolean).join('; ') || fourth.journal.why, ...(moved.some((j) => j.measured === false) && { measured: false }) }), read: groups.flatMap((j) => j.read) },
    fields: CAR_FIELDS.map((f) => f.name),
    trains: boardOf({ trains, cars, inputs, reviews, tests, events, costs }, { status, why }),
  };
}
