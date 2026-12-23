// @ts-check
// The facts of each car the board leaves out (#1267): its measured size, its developer's model and effort, each reviewer's runs.
import { ofRepo } from '../../quality/journal.mjs';
import { effortLevels } from '../ops/core/cars.mjs';
import { carPrs } from './car-state.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {import('./board-view.mjs').AskAll} AskAll */

const T = (/** @type {string} */ table) => `\`{{project}}.{{dataset}}.${table}\``;
const REVIEW = Object.freeze(['seconds', 'changed_read', 'changed_files', 'unique_real', 'unique_real_critical', 'kept']);
const NO_SIZE = 'no merged PR of it is in v_pr_size: the view measures merged PRs alone';

/** @param {number} train @returns {[string, string][]} */
function factReads(train) {
  const where = `WHERE train_issue = ${Number(train)} AND ${ofRepo(null, { raw: true })}`;
  return [
    ['cars_latest', `SELECT pr, car_issue, train_issue, branch, opened_at, developer_model, developer_effort, developer_effort_turns, set_developer_model, set_developer_effort FROM ${T('cars_latest')} ${where} ORDER BY opened_at, pr`],
    ['v_pr_size', `SELECT pr, bare_code_lines, bare_partial, large, max_code_lines FROM ${T('v_pr_size')} ${where} ORDER BY pr`],
    ['review_runs_facts', `SELECT pr, round, scope, reviewer, model, ${REVIEW.join(', ')} FROM ${T('review_runs_facts')} ${where} ORDER BY pr, round, reviewer`],
    ['turn_usage_latest', `SELECT car_issue, execution, turn, executor, model, effort, pr, outcome FROM ${T('turn_usage_latest')} ${where} AND executor <> 'command' ORDER BY car_issue, started_at, execution, turn`],
  ];
}

/** BigQuery's REST answer and a SQLite twin's bool column both give 'true' or 'false'. @param {unknown} v */
const bool = (v) => (v == null ? null : v === true || v === 'true' || v === 1);
/** Unknown when there is no row, or any row lacks it, never 0. @param {Row[]} rows @param {string} k */
const sum = (rows, k) => (rows.length && rows.every((r) => r[k] != null) ? rows.reduce((s, r) => s + Number(r[k]), 0) : null);
/** True on one true, false only when every row says false. @param {Row[]} rows @param {string} k */
const some = (rows, k) => (rows.some((r) => bool(r[k]) === true) ? true : rows.length && rows.every((r) => bool(r[k]) === false) ? false : null);

/** #1380: one entry per scope, reviewer and model, as cars.mjs joins them by `reviewer|model`. @param {Row[]} runs */
function reviewersOf(runs) {
  /** @type {Map<string, Row[]>} */
  const by = new Map();
  for (const r of runs) {
    const k = JSON.stringify([r.scope, r.reviewer, r.model ?? null]);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by.values()].map((rs) => ({
    reviewer: rs[0].reviewer,
    scope: rs[0].scope,
    model: rs[0].model ?? null,
    runs: rs.length,
    rounds: rs.map((r) => r.round ?? null),
    ...Object.fromEntries(REVIEW.map((k) => [k, sum(rs, k)])),
  }));
}

/** The one value across the turns, or none, by v_railgun's rule. @param {Row[]} turns @param {string} k */
const oneOf = (turns, k) => {
  const said = new Set(turns.map((t) => t[k]).filter((v) => v != null));
  return said.size === 1 ? [...said][0] : null;
};

/**
 * #2600: a Claude developer's transcript, else the driver's turns. Codex reports no effort of its own: `driver` is what
 * `codex exec` was given, never a level the provider confirmed.
 * @param {Row[]} prs oldest first @param {Row[]} turns
 */
function developerOf(prs, turns) {
  const newest = (/** @type {string} */ k) => prs.findLast((p) => p[k] != null)?.[k] ?? null;
  const mixed = effortLevels(newest('developer_effort_turns')).length > 1;
  const [seen, driven, set] = [mixed ? null : newest('developer_effort'), mixed ? null : oneOf(turns, 'effort'), newest('set_developer_effort')];
  const model = newest('developer_model');
  const unsaid = turns.every((t) => t.effort == null);
  return {
    model: model ?? oneOf(turns, 'model'),
    effort: seen ?? driven,
    effort_from: seen || mixed ? 'transcript' : driven ? 'driver' : set && unsaid ? 'set' : null,
    executor: seen || mixed || model ? 'claude' : oneOf(turns, 'executor'),
    turns,
    effort_turns: newest('developer_effort_turns'),
    set_model: newest('set_developer_model'),
    set_effort: set,
  };
}

/** @param {number} car @param {{ prs: Row[], sizes: Row[], runs: Row[], turns: Row[] }} o prs oldest first */
function carOf(car, { prs, sizes, runs, turns }) {
  const numbers = new Set(prs.map((p) => Number(p.pr)));
  const measured = sizes.filter((s) => numbers.has(Number(s.pr))).sort((a, b) => Number(a.pr) - Number(b.pr));
  return {
    car,
    prs: [...numbers],
    size: measured.length ? { bare_code_lines: sum(measured, 'bare_code_lines'), bare_partial: some(measured, 'bare_partial'), large: some(measured, 'large'), max_code_lines: measured.at(-1)?.max_code_lines ?? null } : null,
    developer: developerOf(prs, turns),
    reviewers: reviewersOf(runs.filter((r) => r.scope === 'car' && numbers.has(Number(r.pr)))),
    why: measured.length ? {} : { size: NO_SIZE },
  };
}

/**
 * The train's cars with their facts, one whose turns have no PR yet among them; the reviews that are no car's (the close-out's, a plan's grill, the release PR's) by their scope.
 * @param {{ askAll: AskAll, train: number }} o
 */
export async function carFacts({ askAll, train }) {
  const got = await askAll(factReads(train));
  const [rows, sizes, runs, turns = []] = got.rows;
  const prs = carPrs(rows, train);
  const of = (/** @type {Row[]} */ list, /** @type {number} */ car) => list.filter((r) => Number(r.car_issue) === car);
  const cars = [...new Set([...prs, ...turns].map((r) => Number(r.car_issue)))].map((car) => carOf(car, { prs: of(prs, car), sizes, runs, turns: of(turns, car) }));
  const ofCars = new Set(prs.map((p) => Number(p.pr)));
  return { journal: got.journal, train, cars, train_reviewers: reviewersOf(runs.filter((r) => r.scope !== 'car' || !ofCars.has(Number(r.pr)))) };
}
