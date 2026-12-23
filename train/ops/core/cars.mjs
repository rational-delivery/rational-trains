import { agentless, centsOf, indexOf, isGrill, num, pctOf, rosterOf, round, STAGE_ORDER, stageOf, sumKnown, trainYield, whole, whoOf, yieldReadOf } from './base.mjs';
import { roadOf } from './road.mjs';

const closeoutRow = (r) => ({ who: String(r.reviewer).replace(/\s*close-out\s*/i, '').trim() || r.reviewer, model: r.model ?? null, reviews: num(r.reviews), real: num(r.verified_real), false: num(r.verified_false), unknown: num(r.verdicts_unknown), failed: num(r.failed_runs), cost: num(r.cost_usd) });

function closeoutState(t, read) {
  if (!read) return 'not read';
  if (t.closeout?.steps?.['1'] === 'skipped') return 'not needed';
  return t.state === 'running' || !t.closeout ? 'not run yet' : 'none recorded';
}

export function closeoutReviews(raw, t) {
  const { own, rows } = trainYield(raw, t.train);
  const list = rows.filter((r) => /close-out/i.test(r.reviewer)).map(closeoutRow);
  return { reviewers: list, state: list.length ? 'run' : closeoutState(t, own || rows.length > 0) };
}

/** A column unread until train_figures reads this train: its journal source, never a guess. */
const REVIEW_GAPS = Object.freeze({
  seconds: 'review_runs_facts.seconds: how long each review ran, read with this train\'s figures (train_figures)',
  files: 'review_runs_facts.changed_read of changed_files: the changed files the reviewer opened, read with this train\'s figures (train_figures)',
  unique: 'review_runs_facts.unique_real: real findings no other reviewer brought on the same commit, read with this train\'s figures (train_figures)',
});

/** car_facts of a train, as train_figures served it; null when unread. */
const factsOf =(raw, n) => (raw?.calls?.train_quality?.[n]?.car_facts?.ok ? raw.calls.train_quality[n].car_facts.data : null);

function reviewSums(runs) {
  const sum = (k) => sumKnown(runs.map((r) => num(r[k])), 0);
  const read = runs.filter((r) => num(r.changed_read) != null);
  return { seconds: sum('seconds'), files: sum('changed_read'), files_of: sumKnown(read.map((r) => num(r.changed_files)), 0), unique: sum('unique_real') };
}

/** By `reviewer|model` as review_yield keys them: review_runs_facts' reviewer is already the series (`claude close-out`); null when unread. */
export function reviewerFacts(raw, n) {
  const f = factsOf(raw, n);
  if (!f) return null;
  const by = new Map();
  for (const r of [...f.cars.flatMap((c) => c.reviewers), ...(f.train_reviewers ?? [])].filter((x) => x.scope !== 'planning')) {
    const k = `${r.reviewer}|${r.model ?? ''}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return new Map([...by].map(([k, runs]) => [k, reviewSums(runs)]));
}

function backlogByReviewer(t) {
  const cars = rosterOf(t);
  if (!cars) return null;
  const counts = new Map();
  for (const k of cars.flatMap(knownOf)) if (k.reviewer) counts.set(k.reviewer, (counts.get(k.reviewer) ?? 0) + 1);
  return counts;
}

const NO_FACTS = Object.freeze({ seconds: null, files: null, files_of: null, unique: null });

const reviewRow = (r, toBacklog, facts) => ({
  stage: stageOf(r.reviewer), who: whoOf(r.reviewer), model: r.model ?? null,
  reviews: num(r.reviews), failed: num(r.failed_runs), real: num(r.verified_real), false: num(r.verified_false), unknown: num(r.verdicts_unknown),
  precision: pctOf(r.precision), cost: num(r.cost_usd), cost_unknown: num(r.cost_unknown), per_real: centsOf(r.cost_per_real),
  ...(facts?.get(`${r.reviewer}|${r.model ?? ''}`) ?? NO_FACTS), to_backlog: toBacklog ? (toBacklog.get(whoOf(r.reviewer)) ?? 0) : null,
});

/** Every reviewer of a train in one small table, by stage, the close-out first; a plan's grill is not the train's work. */
export function reviewTable(raw, t) {
  const y = trainYield(raw, t.train);
  const toBacklog = backlogByReviewer(t);
  const facts = reviewerFacts(raw, t.train);
  const list = y.rows.filter((r) => !isGrill(r.reviewer)).map((r) => reviewRow(r, toBacklog, facts)).sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || (b.real ?? 0) - (a.real ?? 0));
  return { rows: list, read: yieldReadOf(y), read_at: raw?.calls?.train_quality?.[t.train]?.read_at ?? null, gaps: REVIEW_GAPS };
}

/** The board's figures a car row carries, by the row's field; Dev Time is GO → ready, the same moments. */
const BOARD_OF = Object.freeze({ test_runs: 'Test runs', passed_pct: 'Passed (%)', flaky: 'Flaky runs', real: 'Findings real', false: 'Findings false', cost: 'Cost (USD)', to_pay: 'To Pay (USD)', api: 'API price (USD)', human_h: 'Human equivalent (h)', pr_to_live_min: 'PR to live (min)', go_to_ready_min: 'Dev Time (min)' });
const mins = whole;

function railOfTrain(raw, t) {
  const q = raw?.calls?.train_quality?.[t.train];
  return { q, rail: q?.railgun?.ok ? q.railgun : raw?.calls?.rail_by_train?.[t.train] ?? q?.railgun };
}

/** Each reviewer's own findings sent to the backlog, beside its cell: they never hold a merge. */
function withBacklog(reviews, known) {
  for (const k of known) if (k.reviewer && reviews[k.reviewer]) reviews[k.reviewer] = { ...reviews[k.reviewer], backlog: [...(reviews[k.reviewer].backlog ?? []), k] };
  return reviews;
}

function chainOf(r, bv, bc) {
  const ready = mins(r?.go_to_ready_min) ?? mins(bv.go_to_ready_min);
  const release = num(bc?.values?.['Release Time (min)']);
  const sum = ready != null && release != null ? Math.round(ready + release) : null;
  return { go_to_pr_min: mins(r?.go_to_pr_min), go_to_ready_min: ready, go_to_merged_min: mins(r?.go_to_merged_min) ?? sum };
}

function boardOfCar(bc) {
  const bv = Object.fromEntries(Object.entries(BOARD_OF).map(([k, f]) => [k, num(bc?.values?.[f])]));
  const why = Object.fromEntries(Object.entries(BOARD_OF).filter(([k, f]) => bv[k] == null && bc?.why?.[f]).map(([k, f]) => [k, bc.why[f]]));
  return { bv, why };
}

const railFields = (r) => ({ rg_lph: whole(r?.rg_net), code_add: num(r?.code_add), tests_add: num(r?.tests_add) });
/** The words for a passed run whose tests nobody counted; null for any other. */
const testsUnknown = (c) => (c.tests?.verdict === 'PASSED' && num(c.tests.total) == null ? `PASSED, tests: count unknown${c.test_runs?.[0]?.id ? ` (run ${c.test_runs[0].id})` : ''}` : null);
const carFields = (c) => ({ n: c.car, place: c.place ?? null, state: c.state, title: c.title, depends: c.depends ?? [], size: sizeOf(c.size?.said), pr: c.pr ?? null, tests: c.tests?.verdict ?? null, tests_total: num(c.tests?.total), tests_passed: num(c.tests?.passed), tests_skipped: num(c.tests?.skipped), tests_unknown: testsUnknown(c), rounds: c.review?.rounds ?? null });

/** #1657: the development session and its reviews at API prices, test compute left out; either part unknown, the price is. */
export function devReviewUsd(cost) {
  const s = num(cost?.session_usd);
  const r = num(cost?.review_usd);
  return s == null || r == null ? null : round(s + r, 3);
}

/** #1657: never a partial sum; unknown with the unpriced merged cars named. */
export function mergedPrice(cars) {
  const merged = cars.filter((c) => c.state === 'merged');
  const unpriced = merged.filter((c) => c.dev_review_usd == null).map((c) => c.n);
  return { cars: merged.length, usd: merged.length && !unpriced.length ? round(merged.reduce((s, c) => s + c.dev_review_usd, 0), 3) : null, unpriced };
}

/** The size v_pr_size measured over the car's merged PRs; null with the reason when it is not measured. */
function measuredOf(f) {
  const z = f?.size;
  if (z?.bare_code_lines == null) return { lines: null, why: f?.why?.size ?? (f ? 'not measured' : "read with this train's figures (train_figures)") };
  return { lines: z.bare_code_lines, partial: !!z.bare_partial, large: !!z.large };
}

/** The station's word where it could read no effort set. */
const NO_EFFORT = Object.freeze(['refused', 'unread', 'none']);

/** The levels in a transcript's `high 40, medium 3` (quality/sessions.mjs turnsSaid). @param {string | null | undefined} said */
export const effortLevels = (said) => [...String(said ?? '').matchAll(/(\S+) \d+/g)].map((m) => m[1]);
const severalEfforts = (d) => {
  const levels = effortLevels(d.effort_turns);
  return levels.length > 1 ? levels : [...new Set((Array.isArray(d.turns) ? d.turns : []).map((t) => t.effort).filter(Boolean))];
};

/** #2600: what ran as recorded, else what was set, said so in effort_from; railgun's column, never its `no effort data` label. */
function developerOf(f, r, c, trainModel) {
  const d = f?.developer ?? {};
  const ran = effortLevels(d.effort_turns).length > 1 ? null : (d.effort ?? r?.developer_effort ?? null);
  const set = d.set_effort ?? (NO_EFFORT.includes(c.effort_set) ? null : c.effort_set) ?? null;
  const efforts = ran == null ? severalEfforts(d) : [];
  const shown = ran ?? (efforts.length ? null : set);
  const from = ran == null ? (shown && 'set') : d.effort == null ? r.effort_from : d.effort_from;
  return { model: d.model ?? d.set_model ?? trainModel, model_own: !!(d.model ?? d.set_model), effort: shown, effort_from: from ?? null, effort_set: set, efforts };
}

/** The close-out's findings by the car's PR, per reviewer, as tw's close-out column (#1276); null while `findings` is unread; kept findings leave a PR they lack unread (#1949). */
function closeoutByPr(raw, n) {
  const f = raw?.calls?.train_quality?.[n]?.findings;
  if (!f?.ok) return null;
  const by = new Map();
  // #1378: findings_latest keeps the raw reviewer (`codex`); only a train-level review sets train_run_at.
  for (const x of (f.data?.findings ?? []).filter((r) => r.train_run_at != null && r.car_issue == null && r.pr != null)) {
    const pr = Number(x.pr);
    if (!by.has(pr)) by.set(pr, {});
    const a = (by.get(pr)[whoOf(x.reviewer)] ??= { found: 0, real: 0, false: 0 });
    a.found += 1;
    if (x.verdict === 'real' || x.verdict === 'false') a[x.verdict] += 1;
  }
  return { by, kept: f.kept_from != null };
}

/** The pane's column is P1/P2: a P0 is drawn with the P1s. */
const SEVERE = Object.freeze({ P0: 'P1', P1: 'P1', P2: 'P2' });
const NO_REAL = Object.freeze({ P1: 0, P2: 0, backlog: [] });

/** Each known issue the car filed, by the report it names: its head and bare id, the id alone only for a filing that names no head. */
function backlogByReport(cars) {
  const by = new Map();
  for (const c of cars) {
    const filed = (c.events ?? []).filter((e) => e.stage === 'known_issue_filed');
    knownOf(c).forEach((k, i) => {
      if (!k.finding || !k.issue) return;
      const link = /^https:\/\/\S+$/.test(filed[i].link ?? '') ? filed[i].link : null;
      by.set(`${filed[i].pr ?? c.pr}|${filed[i].head ?? ''}|${k.finding}`, { issue: k.issue, link });
    });
  }
  return by;
}

function tally(list) {
  return { P1: list.filter((f) => f.severity === 'P1').length, P2: list.filter((f) => f.severity === 'P2').length, backlog: list.filter((f) => f.issue).map(({ severity, issue }) => ({ severity, ...issue })) };
}

const countsAsReal = (x) => x.train_run_at == null && x.verdict === 'real' && SEVERE[x.severity] != null;

/** One defect once, at its most severe report, with the known issue any of its reports went to. */
function addReal(one, x, filed) {
  const id = x.finding_key ?? `${x.pr}|${x.head}|${x.finding_id}`;
  const had = one.get(id);
  const issue = filed.get(`${x.pr}|${x.head ?? ''}|${x.finding_id}`) ?? filed.get(`${x.pr}||${x.finding_id}`) ?? null;
  one.set(id, { severity: had?.severity === 'P1' ? 'P1' : SEVERE[x.severity], issue: had?.issue ?? issue });
}

/**
 * #1648: each car's verified real P1 and P2, one per finding (#1584's finding_key; a report with none is its own), the
 * known issue a finding went to beside it; null while the findings are unread.
 */
function realByCar(raw, t) {
  const f = raw?.calls?.train_quality?.[t.train]?.findings;
  if (!f?.ok) return null;
  const carOfPr = new Map(t.cars.filter((c) => c.pr != null).map((c) => [Number(c.pr), c.car]));
  const filed = backlogByReport(t.cars);
  const by = new Map();
  for (const x of (f.data?.findings ?? []).filter(countsAsReal)) {
    const car = num(x.car_issue) ?? carOfPr.get(Number(x.pr));
    if (car != null) addReal(by.get(car) ?? by.set(car, new Map()).get(car), x, filed);
  }
  const real = new Map([...by].map(([car, m]) => [car, tally([...m.values()])]));
  // #1856: findings kept from an earlier read know nothing of a car merged after it.
  const kept = Date.parse(f.kept_from ?? '');
  for (const c of t.cars) if (Date.parse(c.merged_at ?? '') > kept) real.set(c.car, null);
  return real;
}

function carRow(c, x) {
  const r = x.railOf.get(c.car);
  const bc = x.boardCars.get(c.car);
  const f = x.facts?.get(c.car);
  const { bv, why } = boardOfCar(bc);
  const known = knownOf(c);
  const rev = f ? reviewSums(f.reviewers) : NO_FACTS;
  return {
    ...carFields(c), critical: x.cp.has(c.car),
    reviews: withBacklog(reviewsByReviewer(c.review?.verdicts ?? [], agentless), known),
    closeout: x.closeout ? (x.closeout.by.get(Number(c.pr)) ?? (x.closeout.kept ? null : {})) : null,
    ...railFields(r), ...chainOf(r, bv, bc), ...developerOf(f, r, c, x.model),
    measured: measuredOf(f), review_min: rev.seconds == null ? null : Math.round(rev.seconds / 60), files_read: rev.files, files_of: rev.files_of, unique: rev.unique,
    test_runs: bv.test_runs, passed_pct: bv.passed_pct, flaky: bv.flaky, real: bv.real, false: bv.false,
    cost: bv.cost, to_pay: bv.to_pay, api: bv.api, dev_review_usd: devReviewUsd(x.costOf.get(c.car)), human_h: bv.human_h, pr_to_live_min: bv.pr_to_live_min,
    known, why, lane: c.lane ?? null, merged_at: c.merged_at ?? null, road: roadOf(c, x.order),
    findings: x.real ? (x.real.has(c.car) ? x.real.get(c.car) : NO_REAL) : null,
  };
}

function mostCommon(values) {
  const counts = values.reduce((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {});
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** A reviewer failing on most cars is said once, not in every row. */
function reviewerOf(who, cars, yieldRows) {
  const runs = cars.map((c) => c.reviews[who]).filter(Boolean);
  const failed = runs.filter((x) => x.failed);
  const toBacklog = cars.reduce((n, c) => n + c.known.filter((k) => k.reviewer === who).length, 0);
  const model = yieldRows.find((r) => agentless(r.reviewer) === who)?.model ?? null;
  return { who, model, cars: runs.length, failed: failed.length, why: mostCommon(failed.map((x) => x.failed)), failing: failed.length > 0 && failed.length >= runs.length / 2, to_backlog: toBacklog };
}

function backlogOf(cars) {
  const all = cars.flatMap((c) => c.known);
  const bySeverity = all.reduce((m, k) => ({ ...m, [k.severity ?? '?']: (m[k.severity ?? '?'] ?? 0) + 1 }), {});
  return { count: all.length, by_severity: bySeverity, issues: [...new Set(all.map((k) => k.issue).filter(Boolean))] };
}

function criticalOf(t, railOf, cp) {
  const ran = cp.size ? null : ranPath(t.cars, railOf);
  if (ran) return { path: new Set(ran), kind: 'as it ran' };
  return { path: cp, kind: cp.size ? 'open' : null };
}

/** #2264: a head-only train's table says its cars were not read; every figure of them unknown, never zero. */
const unreadTable = (t, cp) => ({ n: t.train, cars: null, cars_unread: true, reviewers: [], backlog: null, columns: carColumns([]), critical: { kind: cp.size ? 'open' : null, cars: [...cp] }, totals: null, merged_price: null, findings_read: false, model: t.roles?.developers?.model ?? null, rail_read: null, board_read: false, facts_read: false });

/** Reviewer columns are named from the data, never a fixed list; a null is unknown, with the board's reason in `why`. */
export function carTable(raw, t, cp = new Set(t.critical_path ?? []), ix = null) {
  return rosterOf(t) ? rosterTable(raw, t, cp, ix) : unreadTable(t, cp);
}

function rosterTable(raw, t, cp, ix) {
  const { q, rail } = railOfTrain(raw, t);
  const idx = ix ?? indexOf(raw);
  const boardCars = new Map((idx.boardOf.get(t.train)?.cars ?? []).map((c) => [c.car, c]));
  const costOf = new Map((idx.S?.costs?.cars ?? []).filter((c) => c.train === t.train).map((c) => [c.car, c]));
  const railOf = new Map((rail?.ok ? rail.data.cars ?? [] : []).map((r) => [r.car_issue, r]));
  const critical = criticalOf(t, railOf, cp);
  const model = t.roles?.developers?.model ?? null;
  const f = factsOf(raw, t.train);
  const facts = f ? new Map(f.cars.map((x) => [x.car, x])) : null;
  const closeout = closeoutByPr(raw, t.train);
  const order = [...new Set(t.cars.flatMap((c) => (c.review?.verdicts ?? []).map((v) => agentless(v.reviewer))))];
  const real = realByCar(raw, t);
  const cars = [...t.cars].sort((a, b) => (a.place ?? 0) - (b.place ?? 0)).map((c) => carRow(c, { railOf, boardCars, costOf, cp: critical.path, model, facts, closeout, order, real }));
  const { rows: yieldRows } = trainYield(raw, t.train);
  const reviewers = order.map((who) => reviewerOf(who, cars, yieldRows));
  const columns = carColumns(reviewers).filter((col) => !col.optional || cars.some((c) => c[col.field] != null));
  const railRead = rail?.ok ? (q?.read_at ?? raw?.heavy_at ?? null) : null;
  return { n: t.train, cars, reviewers, backlog: backlogOf(cars), columns, critical: { kind: critical.kind, cars: [...critical.path] }, totals: carTotals(cars), merged_price: mergedPrice(cars), findings_read: real != null, model, rail_read: railRead, board_read: boardCars.size > 0, facts_read: !!f };
}

/** As it ran: each car's chain back through its dependency merged last; the longest from GO to merge; null under two cars. */
export function ranPath(cars, railOf) {
  const ms = (v) => {
    const x = Date.parse(v ?? '');
    return Number.isFinite(x) ? x : null;
  };
  const at = (n) => ms(railOf.get(n)?.merged_at);
  const go = (n) => ms(railOf.get(n)?.go_at) ?? at(n);
  const inTrain = new Map(cars.map((c) => [c.car, c]));
  const memo = new Map();
  const chain = (c, on = new Set()) => {
    if (memo.has(c.car)) return memo.get(c.car);
    if (on.has(c.car)) return [];
    on.add(c.car);
    const dep = (c.depends ?? []).filter((d) => inTrain.has(d) && at(d) != null).sort((a, b) => at(b) - at(a))[0];
    const out = [...(dep ? chain(inTrain.get(dep), on) : []), c.car];
    memo.set(c.car, out);
    return out;
  };
  const best = cars.filter((c) => at(c.car) != null).map((c) => chain(c)).filter((p) => p.length > 1).map((p) => ({ p, span: at(p.at(-1)) - go(p[0]) })).sort((a, b) => b.span - a.span)[0];
  return best ? best.p : null;
}

/** The train's totals: sums, the share of passed runs weighted by runs; times stay per car. */
function carTotals(cars) {
  const sum = (k) => sumKnown(cars.map((c) => c[k]));
  const pairs = cars.filter((c) => c.test_runs != null && c.passed_pct != null);
  const runs = pairs.reduce((a, c) => a + c.test_runs, 0);
  return {
    rounds: sum('rounds'), real: sum('real'), false: sum('false'), known: cars.reduce((a, c) => a + c.known.length, 0),
    test_runs: sum('test_runs'), passed_pct: runs ? Math.round(pairs.reduce((a, c) => a + c.test_runs * c.passed_pct, 0) / runs) : null, flaky: sum('flaky'),
    code_add: sum('code_add'), tests_add: sum('tests_add'), cost: sum('cost'), to_pay: sum('to_pay'), api: sum('api'), human_h: sum('human_h'),
    unique: sum('unique'), measured: sumKnown(cars.map((c) => c.measured.lines), 0),
  };
}

/** One reviewer's verdicts on one car summed over its rounds; a failed round counts nothing, the cell fails only when every round did. */
export function reviewsByReviewer(verdicts, name = (r) => r) {
  const out = {};
  for (const v of verdicts) {
    const who = name(v.reviewer);
    const a = (out[who] ??= { kept: 0, real: 0, false: 0, failed: null, gate: null, rounds: [], ok: 0 });
    a.rounds.push({ round: v.round ?? null, kept: v.kept ?? null, real: v.real ?? null, false: v.false ?? null, failed: v.failed ?? null });
    a.gate = v.gate ?? a.gate;
    if (v.failed) {
      a.why = v.failed;
      continue;
    }
    a.ok += 1;
    a.kept += v.kept ?? 0;
    a.real += v.real ?? 0;
    a.false += v.false ?? 0;
  }
  for (const a of Object.values(out)) {
    if (!a.ok) {
      a.failed = a.why ?? 'failed';
      a.kept = a.real = a.false = null;
    }
    delete a.ok;
    delete a.why;
  }
  return out;
}

export function knownOf(c) {
  return (c.events ?? []).filter((e) => e.stage === 'known_issue_filed').map((e) => {
    const d = String(e.detail ?? '');
    return { reviewer: e.reviewer ? agentless(e.reviewer) : null, finding: /·\s*([A-Z]+\d+)\s*·/.exec(d)?.[1] ?? null, severity: /\b(P\d)\b/.exec(d)?.[1] ?? null, issue: Number(/#(\d+)\s*$/.exec(d)?.[1]) || null, at: e.at ?? null };
  });
}

/** A car's Size line as the station read it; `refused` did not pass train/settings.mjs carLines, so the figure is unknown. */
export function sizeOf(said) {
  const m = /^about (\d+) code lines/.exec(said ?? '');
  if (m) return { lines: Number(m[1]), said };
  if (said === 'large') return { lines: null, large: true, said };
  if (said === 'refused') return { lines: null, refused: true, said, why: "the car's Size line did not pass the car line check (it takes `about N code lines`, a note in brackets may follow; a trailing period is refused): the figure is unknown" };
  return { lines: null, said: said ?? null };
}

const PX_PER_COL = 7.5;
const col = (key, label, min_px, extra = {}) => ({ key, label, min_px, min_cols: min_px ? Math.round(min_px / PX_PER_COL) : 0, ...extra });
const reviewerColumn = (r) => col(`rev:${r.who}`, r.who, r.failing ? 820 : 600, { kind: 'review', who: r.who, failing: r.failing, title: `${r.who}${r.model ? ` (${r.model})` : ''}\nkept / real / false: P1/P2 findings that passed the quote gate / verified real / verified false; per round on hover; ✗ failed; · not run` });

export function carColumns(reviewers) {
  return [
    col('place', '', 380, { title: "the car's place in the train" }),
    col('state', '', 0),
    col('car', 'car', 0, { grow: true, title: 'the car, its title cut to the room left; its PR and what it depends on from 820 px' }),
    ...reviewers.map(reviewerColumn),
    col('reviews', 'reviews', 0, { max_px: 600, max_cols: Math.round(600 / PX_PER_COL), kind: 'reviews', title: 'every reviewer in one cell: ✗ failed, ● a real finding, ○ none' }),
    col('rounds', 'rnd', 680, { field: 'rounds', title: 'review rounds' }),
    col('real', 'real', 1250, { kind: 'num', field: 'real', title: 'findings verified real, every reviewer and round' }),
    col('false', 'false', 1250, { kind: 'num', field: 'false', title: 'findings verified false, every reviewer and round' }),
    col('known', '→ backlog', 760, { field: 'known', title: "findings this car's reviews sent to the backlog (filed as known issues, P3 and below), with the issue they went to" }),
    col('closeout', 'close-out', 860, { kind: 'closeout', field: 'closeout', title: "the close-out's reviews of the car's PR, per reviewer: findings / verified real (the MCP's findings), as tw's close-out column; – none on this car, · findings unread" }),
    col('tests', 'tests', 380, { title: "the cloud tests' verdict" }),
    col('test_runs', 'runs', 1100, { kind: 'num', field: 'test_runs', title: 'cloud test runs' }),
    col('passed', 'pass', 1100, { kind: 'pct', field: 'passed_pct', title: 'the share of the cloud test runs that passed; the total is weighted by runs' }),
    col('flaky', 'flaky', 1200, { kind: 'num', field: 'flaky', title: 'runs that failed and passed on one commit' }),
    col('go_to_pr', 'GO→PR', 1000, { kind: 'min', field: 'go_to_pr_min', title: "minutes from the car's GO to its PR" }),
    col('go_to_ready', 'GO→ready', 900, { kind: 'min', field: 'go_to_ready_min', title: "minutes from the car's GO to Ready: the board's Dev Time" }),
    col('go_to_merged', 'GO→merged', 820, { kind: 'min', field: 'go_to_merged_min', title: "minutes from the car's GO to its merge; ready → merged is the board's Release Time" }),
    col('rg', 'RG l/h', 680, { title: "railgun: code and test lines an hour of verified work, from the car's GO" }),
    col('code_add', 'code +', 1050, { kind: 'num', field: 'code_add', title: 'code lines the car added' }),
    col('tests_add', 'tests +', 1050, { kind: 'num', field: 'tests_add', title: 'test lines the car added' }),
    col('cost', 'cost', 950, { kind: 'usd', field: 'cost', title: 'reviews and tests, at API prices; hover a cell for To Pay, the API-equivalent and the human equivalent' }),
    col('pr_to_live', 'PR→live', 1300, { kind: 'min', field: 'pr_to_live_min', optional: true, title: 'minutes from the PR to production; drawn when a car of the train went live' }),
    col('review_min', 'rev. time', 1150, { kind: 'min', field: 'review_min', title: "minutes the car's reviews ran, every reviewer and round (review_runs_facts.seconds)" }),
    col('files', 'files read', 1150, { title: "the changed files the car's reviewers opened, of those changed, every reviewer and round" }),
    col('unique', 'unique', 1250, { kind: 'num', field: 'unique', title: 'real findings no other reviewer brought on the same commit' }),
    col('effort', 'effort', 900, { title: "the car's developer effort (its thinking level) as the journal got it: its transcript's (cars_latest) or its driver's turns' (turn_usage); a faint one is only set, not observed" }),
    col('model', 'model', 1150, { title: "the car's developer model as the journal got it (cars_latest, or its driver's turns in turn_usage), else the train's: a faint name is the train's" }),
    col('size', 'est. size', 1000, { title: "the size the car's issue estimated (its Size line)" }),
    col('measured', 'measured', 1000, { title: "the code lines its merged PRs added, bare (v_pr_size, cloc-like); ≥ when a PR was measured in part" }),
  ];
}

