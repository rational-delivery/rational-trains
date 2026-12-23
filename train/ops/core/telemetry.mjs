// The Telemetry tab's journal tools (#1268, #1269) as small views: each one's rows, or its error, and when it was read.
import { num, round, unmeasuredOf } from './base.mjs';
import { CLASS_STATE, saidOf } from '../../../lib/seams/classes.mjs';
import { profileIn, profileSaid } from '../../../lib/seams/mutation.mjs';

const TOP = 20;
const SHOWN = 10;
/** A count that was 20 or more and changed this many times either way is a new baseline: the tool's rules or reach, not the code (#1538). */
const JUMP = 3;
const SCORE_FIGURES = Object.freeze([
  ['coverage_lines_pct', 'lines covered', 'code', '%2', 'higher', "The share of the code's lines the tests run, from the coverage build."],
  ['coverage_branches_pct', 'branches covered', 'code', '%2', 'higher', "The share of the code's branches the tests take, from the coverage build."],
  ['type_checked_pct', 'type checked', 'code', '%2', 'higher', 'The share of source files the TypeScript checker reads (// @ts-check).'],
  ['tsc_errors', 'type errors', 'code', 'n', 'lower', 'Type errors the TypeScript checker finds in the repository at the release.'],
  ['eslint_findings', 'eslint', 'code', 'n', 'lower', 'eslint findings, every rule, at the release.'],
  ['sonarjs_findings', 'sonarjs', 'code', 'n', 'lower', 'SonarJS rules: likely bugs and code smells.'],
  ['semgrep_findings', 'semgrep', 'code', 'n', 'lower', 'semgrep findings: security and correctness patterns.'],
  ['duplication_pct', 'duplicated', 'code', '%2', 'lower', 'Duplicated lines, as a share of all lines.'],
  ['cognitive_max', 'max cognitive', 'code', 'n', 'lower', 'The highest cognitive complexity of a single function.'],
  ['crap_over_30', 'CRAP > 30', 'code', 'n', 'lower', 'Functions whose CRAP score is over 30: complex and little covered by tests.'],
  ['unused_exports', 'unused exports', 'code', 'n', 'lower', 'Exports that nothing imports.'],
  ['cycle_imports', 'import cycles', 'code', 'n', 'lower', 'Cycles between modules through their imports.'],
  ['files_over_800_lines', 'files > 800 lines', 'code', 'n', 'lower', 'Source files longer than 800 lines.'],
  ['osv_bad', 'vulnerable deps', 'deps', 'n', 'lower', 'Dependencies with a known vulnerability rated high or critical (OSV).'],
  ['sonnet_precision', 'Sonnet', 'reviews', 'share', 'higher', "The share of Sonnet's findings on the cars verified real."],
  ['codex_closeout_precision', 'Codex close-out', 'reviews', 'share', 'higher', "The share of the close-out Codex review's findings verified real."],
].map(([key, label, group, unit, better, help]) => Object.freeze({ key, label, group, unit, better, help })));
const COVERAGE = new Set(['coverage_lines_pct', 'coverage_branches_pct', 'type_checked_pct']);
const WORSE_NAMES = Object.freeze({
  dev_time_per_car_min: 'GO → ready per car', median_release_time_min: 'release time', rounds_per_car: 'review rounds per car', median_bare_code_lines_per_car: 'car size', large_cars_pct: 'large cars share',
  manual_releases_after: 'manual releases after', tsc_strict_errors: 'strict type errors', duplicated_lines: 'duplicated lines', complexity_max: 'max complexity', cognitive_p90: 'cognitive p90',
  osv_high: 'vulnerable deps (high)', osv_critical: 'vulnerable deps (critical)', semgrep_error: 'semgrep errors', semgrep_warning: 'semgrep warnings', semgrep_info: 'semgrep notes', static_tools_not_run: 'analysers not run',
  gemini_precision: 'Gemini precision', gemini_toolless_precision: 'Gemini (no tools) precision', codex_precision: 'Codex precision', deepseek_precision: 'DeepSeek precision', deepseek_closeout_precision: 'DeepSeek close-out precision',
  prod_exception_session_pct: 'sessions with an exception', prod_new_error_types: 'new error types',
});
/** A part of a drawn count: a new baseline of the whole is one of its parts too. */
const OF_CELL = Object.freeze({ osv_high: 'osv_bad', osv_critical: 'osv_bad', semgrep_error: 'semgrep_findings', semgrep_warning: 'semgrep_findings', semgrep_info: 'semgrep_findings' });

const valueOf = (r, k) => (k === 'osv_bad' ? (num(r.osv_high) == null && num(r.osv_critical) == null ? null : (num(r.osv_high) ?? 0) + (num(r.osv_critical) ?? 0)) : num(r[k]));
/** A figure as it is drawn: a share and a %2 at whole hundredths of their unit, a count as it is. */
const asShown = (v, unit) => (unit === 'n' ? v : Math.round(v * 100));

/** better, worse, jump or null (the same as shown) against the newest older train that has the figure. */
function stateOf(f, v, prev) {
  if (v == null || prev == null || asShown(v, f.unit) === asShown(prev, f.unit)) return null;
  if (f.unit === 'n' && prev >= 20 && (v >= JUMP * prev || v * JUMP <= prev)) return 'jump';
  return (v < prev) === (f.better === 'lower') ? 'better' : 'worse';
}

function scoreRow(src, r, i) {
  const cells = Object.fromEntries(SCORE_FIGURES.map((f) => {
    const v = valueOf(r, f.key), before = src.slice(i + 1).find((x) => valueOf(x, f.key) != null);
    const prev = before ? valueOf(before, f.key) : null;
    return [f.key, { v, prev, prev_version: before?.release_version ?? null, prev_n: before?.train_issue ?? null, state: stateOf(f, v, prev) }];
  }));
  const label = (k) => SCORE_FIGURES.find((f) => f.key === k)?.label ?? WORSE_NAMES[k] ?? k.replace(/_/g, ' ');
  const counted = (k) => cells[OF_CELL[k] ?? k]?.state !== 'jump' && !(cells[k]?.state === null && cells[k].v != null && cells[k].prev != null);
  const worse = Object.keys(r).filter((k) => k.endsWith('_worse') && r[k] === true).map((k) => k.slice(0, -'_worse'.length)).filter(counted);
  return {
    n: r.train_issue, version: r.release_version ?? null, running: r.release_version == null && r.released !== true, cars: num(r.cars), merged: num(r.merged), cells,
    worse: [...new Set(worse.map(label))], better: SCORE_FIGURES.filter((f) => cells[f.key].state === 'better').map((f) => f.label),
  };
}

/** The Scorecard v2 (#1538): every train the tool returned, the columns any of the newest ten has, each with its line. */
function scorecardView(raw) {
  const s = section(raw, 'scorecard', (d) => d.trains ?? []);
  const src = s.rows;
  const rows = src.map((r, i) => scoreRow(src, r, i));
  const recent = rows.slice(0, SHOWN);
  const figures = SCORE_FIGURES.filter((f) => recent.some((r) => r.cells[f.key].v != null)).map((f) => {
    const spark = [...recent].reverse().map((r) => ({ n: r.n, version: r.version, v: r.cells[f.key].v }));
    return { ...f, spark, dot: recent.find((r) => r.cells[f.key].v != null).cells[f.key].state };
  });
  const empty = SCORE_FIGURES.filter((f) => COVERAGE.has(f.key) && src.every((r) => num(r[f.key]) == null)).map((f) => f.label);
  const coverage_states = [...new Set(src.map((r) => r.coverage_state).filter(Boolean))];
  return { ...s, v2: true, rows, shown: SHOWN, figures, empty: s.ok ? empty : [], coverage_states, trains: src.length };
}

/** Where a journal tool's answer came from, for its tooltip (#1599); null when it was not read. */
export function sourceOf(c) {
  const j = c?.ok ? c.data?.journal : null;
  if (!j?.store) return null;
  if (j.measured === false) return `not measured: ${j.why}`;
  const where = j.store === 'bigquery' ? 'read from BigQuery' : j.synced_at ? 'read from the local SQLite copy' : 'read from the SQLite journal';
  const why = String(j.why ?? '').replace(/: read from BigQuery$/, '');
  return why ? `${where}: ${why}` : where;
}
export { unmeasuredOf };

/** A tool's answer as a section: `rows` from its data, or its error; when it was read, and from where. */
function section(raw, name, rowsOf) {
  const c = raw?.calls?.[name];
  const read = c?.kept_from ?? raw?.heavy_at ?? null;
  if (c?.pending) return { ok: false, pending: true, error: null, read: null, rows: [] };
  if (!c?.ok) return { ok: false, error: c?.error ?? 'not fetched (press Full)', read, rows: [] };
  return { ok: true, error: null, read, rows: rowsOf(c.data), source: sourceOf(c), unmeasured: unmeasuredOf(c) };
}

/** Per static analyser its own row and its rules' counts, a run's stage row first: over the baseline is a count above it. */
function analysers(data) {
  const rows = data.findings ?? [];
  const row = (t, rules, over) => ({ tool: t.tool, status: t.status ?? null, mode: t.mode ?? null, reason: t.reason ?? null, version: t.version ?? null, seconds: num(t.seconds), count: num(t.count), rules, over });
  const tools = rows.filter((r) => r.kind === 'tool').map((t) => {
    const rules = rows.filter((r) => r.tool === t.tool && r.kind === 'rule');
    return row(t, rules.length, rules.filter((r) => r.failed === true).length);
  });
  return [...stageRows(rows).map((t) => row(t, null, null)), ...tools];
}

/** The row of a run whose static stage measured nothing and had no tool to write. */
const stageRows = (rows) => rows.filter((r) => r.kind === 'stage');

/** The states a class row may read, the most to do first (#2589); one this release does not know comes before them all. */
const CLASS_ORDER = Object.values(CLASS_STATE);
const QUIET = Object.freeze([CLASS_STATE.mapped, CLASS_STATE.measured, CLASS_STATE.inapplicable]);

/** The run's class rows (#2589), each with its tools' words, every figure with its unit, and what it measures as `catalogue` says; none for a run from before them. */
function classesOf(rows, catalogue) {
  const classes = rows.filter((r) => r.kind === 'class').map((r) => {
    const tools = r.status === CLASS_STATE.inapplicable ? [] : saidOf(r.reason);
    return { id: r.tool, measures: catalogue.find((c) => c.id === r.tool)?.measures ?? '', state: r.status ?? null, required: r.mode === 'required', failed: r.failed === true, amber: !QUIET.includes(r.status), tools, reason: tools.length ? null : (r.reason ?? null) };
  });
  return classes.sort((a, b) => CLASS_ORDER.indexOf(a.state) - CLASS_ORDER.indexOf(b.state));
}

/** What a tool looks for: the words of the classes it serves, '' where the run's rows name none. */
const saysOf = (tool, classes) => classes.filter((c) => c.tools.some((t) => t.tool === tool)).map((c) => c.measures || c.id).join('; ');

/** A run that did not measure (did not run, invalid, not applicable…) comes first, never drawn as clean (the grill of 2026-11-24). */
const ACT_ORDER = Object.freeze({ unmeasured: 0, over: 1, below: 2, held: 3, report: 4, clean: 5 });
const SHOWN_RULES = 3;

function ruleOf(r) {
  const count = num(r.count), baseline = num(r.baseline);
  const holds = (r.held ?? r.mode === 'enforce') === true && baseline != null;
  const state = !holds ? 'report' : count == null ? 'unmeasured' : count > baseline ? 'over' : count < baseline ? 'below' : 'held';
  return { rule: r.rule, count, baseline: state === 'report' ? null : baseline, state };
}

/** Why an `ok` run measured nothing it holds: an enforced rule left uncounted, or no file read (a metric `files` of 0). */
function unmeasuredWhy(t, rows, all) {
  const lost = all.filter((r) => r.state === 'unmeasured').map((r) => r.rule);
  if (lost.length) return `not measured: ${lost.join(', ')}`;
  const files = rows.find((r) => r.kind === 'metric' && r.tool === t.tool && r.rule === 'files');
  return files && num(files.value) === 0 ? `measured no file${t.reason ? `: ${t.reason}` : ''}` : null;
}

function actTool(t, rows, says) {
  const all = rows.filter((r) => r.kind === 'rule' && r.tool === t.tool).map(ruleOf);
  const rules = all.filter((r) => r.count || r.baseline || r.state === 'unmeasured').sort((a, b) => ACT_ORDER[a.state] - ACT_ORDER[b.state] || (b.count ?? 0) - (a.count ?? 0));
  const by = (s) => rules.filter((r) => r.state === s).length;
  const total = all.some((r) => r.count != null) ? all.reduce((n, r) => n + (r.count ?? 0), 0) : num(t.count);
  const why = t.status === 'ok' ? unmeasuredWhy(t, rows, all) : t.reason;
  const counted = by('over') ? 'over' : by('below') ? 'below' : all.some((r) => r.state === 'held') ? 'held' : 'report';
  const state = t.status !== 'ok' || why ? 'unmeasured' : total === 0 && !by('below') ? 'clean' : counted;
  const mutation = profileIn(rows.filter((r) => r.kind === 'metric' && r.tool === t.tool));
  return { tool: t.tool, says, status: t.status ?? null, ...(mutation ? { mutation: profileSaid(mutation) } : {}), reason: why ?? null, mode: t.mode ?? null, total, state, over: by('over'), below: by('below'), rules: rules.slice(0, SHOWN_RULES), more: Math.max(0, rules.length - SHOWN_RULES) };
}

/** Where to act (#1542): the classes first (#2589), then each analyser of the newest run against its ratchet, the most to do first; null when the run was not read. */
function actOf(raw) {
  const c = raw?.calls?.static_analysers;
  if (!c?.ok) return null;
  const rows = c.data?.findings ?? [];
  const classes = classesOf(rows, raw.classes ?? []);
  const tools = rows.filter((r) => r.kind === 'tool' && r.status !== 'off').map((t) => actTool(t, rows, saysOf(t.tool, classes)));
  tools.sort((a, b) => ACT_ORDER[a.state] - ACT_ORDER[b.state] || (b.total ?? 0) - (a.total ?? 0));
  return { run: c.data?.run_id ?? null, branch: c.data?.branch ?? null, classes, tools: [...stageRows(rows).map((t) => actTool(t, rows, 'static analysis')), ...tools] };
}

const computeRow = (r) => ({ n: r.train_issue, version: r.train_version ?? null, runs: num(r.runs), failed: num(r.failed_runs), unpriced: num(r.unpriced_runs), minutes: r.build_seconds == null ? null : Math.round(r.build_seconds / 60), usd: num(r.cost_usd), test_usd: num(r.test_cost_usd), coverage_usd: num(r.coverage_cost_usd), queue_usd: num(r.queue_cost_usd) });

/** The coverage charts' rows, and `empty`, what they say when no build has a figure: only from a read that answered (#1539). */
function coverageSection(raw) {
  const s = section(raw, 'coverage', (d) => [...(d.builds ?? [])].reverse().map((x) => ({ day: x.day ?? x.started_at, branch: x.branch ?? null, lines: num(x.lines_pct), branches: num(x.branches_pct) })));
  const h = s.ok && !s.unmeasured ? raw.calls.coverage.data?.history : null;
  if (!h || s.rows.some((r) => r.lines != null || r.branches != null)) return { ...s, empty: null };
  if (!h.builds) return { ...s, empty: 'No coverage build is recorded.' };
  return { ...s, empty: h.measured ? null : `${h.builds} coverage build${h.builds === 1 ? '' : 's'} since ${String(h.since ?? '').slice(0, 10)}, none recorded a figure.` };
}

/** Charts' rows oldest first, tables' newest first, at most 20. */
export function telemetryView(raw) {
  return {
    act: actOf(raw),
    scorecard: scorecardView(raw),
    tests: section(raw, 'tests_trend', (d) => [...(d.days ?? [])].reverse().map((x) => ({ day: x.day, runs: num(x.runs), passed: num(x.passed), pass_pct: x.pass_rate == null ? null : round(100 * x.pass_rate, 1), wall_s: num(x.median_wall_seconds), usd: num(x.cost_usd) }))),
    coverage: coverageSection(raw),
    flaky: section(raw, 'flaky_files', (d) => (d.files ?? []).slice(0, TOP).map((x) => ({ path: x.path, suite: x.suite ?? null, commits: num(x.flaky_commits), failed: num(x.failed_runs), passed: num(x.passed_runs), last: x.last_seen ?? null }))),
    slowest: section(raw, 'slowest_files', (d) => (d.files ?? []).slice(0, TOP).map((x) => ({ path: x.path, runs: num(x.runs), median_s: num(x.median_seconds), p90_s: num(x.p90_seconds), max_s: num(x.max_seconds) }))),
    compute: section(raw, 'compute_costs', (d) => (d.rows ?? []).filter((r) => r.grain === 'train').slice(0, TOP).map(computeRow)),
    analysers: { ...section(raw, 'static_analysers', analysers), branch: raw?.calls?.static_analysers?.data?.branch ?? null, run: raw?.calls?.static_analysers?.data?.run_id ?? null },
  };
}
