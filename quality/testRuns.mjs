// Pure. docs/designs/quality-metrics.md has every column's meaning.

import path from 'node:path';

import { coverageByDir, METRICS } from '../ci/coverage.mjs';
import { laneCount } from '../ci/run-scope.mjs';
import { failsRun } from '../ci/static/excess.mjs';
import { NOT_MEASURED, oneLine } from '../ci/static/ratchet.mjs';
import { carColumn } from '../lib/car-issue.mjs';
import { config } from '../lib/config.mjs';
import { appRelative } from '../lib/product.mjs';
import { metricRows } from '../lib/seams/mutation.mjs';
import { NOT_RUN } from '../lib/test-executor/port.mjs';

export function startedAt(runId) {
  const m = String(runId ?? '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?Z/);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}${m[5] ? `.${m[5]}` : ''}Z` : null;
}

/** #2221: a report folder the run's step names (REPORTS_BUCKET=folder:<dir>) wins over the journal's place. @param {string} runId @param {string} name @param {string} [at] */
export const runFileUrl = (runId, name, at = process.env.REPORTS_BUCKET) => {
  if (at?.startsWith('folder:')) return `file://${path.join(at.slice('folder:'.length), runId, name)}`;
  const cfg = config();
  return cfg.cloud ? `https://storage.cloud.google.com/${cfg.reportsBucket}/${runId}/${name}` : `file://${path.join(cfg.reportsDir, runId, name)}`;
};
const reportUrl = (runId) => runFileUrl(runId, 'report.html');
/** A summary written before #69 names no region: the setting's is taken. @param {string | null} buildId @param {string | null} [region] */
export const logUrl = (buildId, region) => (buildId ? `https://console.cloud.google.com/cloud-build/builds;region=${region || config().region}/${buildId}?project=${config().project}` : null);

const int = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.round(Number(value)) : null);
const bool = (value) => (value === true || value === false ? value : null);

// All three null unless a count was taken: never a 0 in place of no figure.
export function typeCheckedColumns(share) {
  const none = { type_checked_pct: null, type_checked_files: null, type_checked_total: null };
  if (!share || typeof share !== 'object') return none;
  const [checked, total, pct] = [share.checked, share.total, share.pct];
  const count = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  if (!count(checked) || !count(total) || total === 0 || checked > total || typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) return none;
  return { type_checked_pct: pct, type_checked_files: checked, type_checked_total: total };
}

/** All five null from a summary that names no gates; never [] or 0 in place of null. @param {Record<string, any> | null} s */
function gateColumns(s) {
  const typecheck = s?.typecheck;
  if (!Array.isArray(s?.failedGates)) return { failed_gates: null, typing_failed: null, format_status: null, typecheck_errors: null, services_status: null };
  return {
    failed_gates: s.failedGates.filter((g) => typeof g === 'string' && g !== ''),
    typing_failed: bool(s?.typing?.failed),
    format_status: int(s?.format?.status),
    typecheck_errors: !typecheck || typecheck.present === false || typecheck.status == null ? null : int(typecheck.errors),
    services_status: int(s?.services?.status),
  };
}

export const GATE_COLUMNS = Object.freeze(Object.keys(gateColumns(null)));

/** @param {Record<string, any> | null | undefined} c */
export function changedColumns(c) {
  const share = (f) => (Number.isFinite(f?.pct) ? f.pct : null);
  return { coverage_changed_lines_pct: share(c?.lines), coverage_changed_branches_pct: share(c?.branches), coverage_changed_base: typeof c?.base?.commit === 'string' && c.base.commit ? c.base.commit : null };
}

export const CHANGED_COVERAGE_COLUMNS = Object.freeze(Object.keys(changedColumns(null)));

export const SURVEY_COLUMNS = Object.freeze(['survey']);

/**
 * NULL reads as full: a run with no selection, or a scope that is neither word, ran the whole suite. A run whose system lanes
 * ran affected is affected (#1229), its files the lanes' beside the suite's (none where no suite ran); a count unknown is null.
 * @param {Record<string, any> | null | undefined} selection @param {number | null} filesRun @param {Record<string, any> | null} [summary] its `suite.ran`
 */
export function scopeColumns(selection, filesRun, summary = null) {
  const scope = ['affected', 'full'].includes(selection?.scope) ? selection.scope : null;
  const lanes = selection?.lanes?.scope === 'affected' ? selection.lanes : null;
  if (!lanes) return { scope, files_selected: scope === 'affected' ? filesRun : null };
  const counts = [laneCount(lanes.reviewer), laneCount(lanes.ci), summary?.suite?.ran === false ? 0 : filesRun];
  return { scope: 'affected', files_selected: counts.every((n) => n != null) ? counts.reduce((a, b) => a + b, 0) : null };
}

export const SCOPE_COLUMNS = Object.freeze(Object.keys(scopeColumns(null, null)));

/** Null with no sample, 0 for a machine sampled idle (#1666). @param {Record<string, any> | null | undefined} s a summary */
function cpuColumns(s) {
  const figure = (/** @type {unknown} */ n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null);
  const cores = figure(s?.cpu?.cores);
  return { cpu_cores: cores === null ? null : Math.round(cores), cpu_busy_avg: figure(s?.cpu?.busyAvg) };
}

export const CPU_COLUMNS = Object.freeze(Object.keys(cpuColumns(null)));

/** Null where no report measured reruns (#1840): a Vitest suite, jest-junit, a row before the column. @param {Record<string, any> | null | undefined} s */
const retriedColumns = (s) => ({ tests_retried: typeof s?.retried === 'number' ? int(s.retried) : null });

export const RETRIED_COLUMNS = Object.freeze(Object.keys(retriedColumns(null)));

/** The test executor's names (#2221), `ci` a forge's check: never host. */
const RUNNERS = Object.freeze(['cloud-build', 'local', 'image', 'kubernetes', 'ci']);
export const RUNNER_COLUMNS = Object.freeze(['runner', 'runner_location', 'fell_back_from', 'fallback_reason']);

/**
 * #2168: where the run ran, its fallback and the reason, as the wrapper's cache (`given`) or else its summary names them; none
 * (NULL) for a run that names no runner, as carColumn's (#2000), never a guess.
 * @param {Record<string, any> | null | undefined} given @param {Record<string, any> | null} summary
 */
function runnerColumns(given, summary) {
  const s = given ?? summary;
  if (!RUNNERS.includes(s?.runner)) return {};
  const text = (/** @type {unknown} */ v) => (typeof v === 'string' && v.trim() ? v.slice(0, 200) : null);
  return { runner: s?.runner, runner_location: text(s?.runnerLocation), fell_back_from: text(s?.fellBackFrom), fallback_reason: text(s?.fallbackReason) };
}

const FROM_SUMMARIES = new Set(['lanes', 'suite']);

/**
 * #2230: a run whose wait for room expired never ran, by its summary or else its launcher's word: no count, no pass, never
 * FAILED; any other with no summary has its exit code for its verdict, and with neither, FAILED.
 * @param {Record<string, any> | null} s @param {Record<string, any>} extra @param {number | null} exitCode
 */
function verdictOf(s, extra, exitCode) {
  const notRun = s ? s.verdict === NOT_RUN.verdict : Boolean(extra.notRun);
  return { notRun, verdict: s?.verdict ?? (notRun ? NOT_RUN.verdict : exitCode === 0 ? 'PASSED' : 'FAILED') };
}

/** False when Vitest crashed before its report, or nobody counted the tests: their figures are null, never an empty suite's 0s. */
const wasCounted = (vitest, tests) => vitest?.wroteReport !== false && tests?.counted !== false;

export function runRow(summary, extra = {}) {
  const s = summary && typeof summary === 'object' && Object.keys(summary).length ? summary : null;
  const runId = extra.runId ?? s?.run;
  if (!runId) throw new Error('a run row needs the run id');
  const commit = s?.commit ?? extra.commit ?? null;
  const buildId = s?.buildId ?? extra.buildId ?? null;
  const exitCode = int(extra.exitCode);
  const { notRun, verdict } = verdictOf(s, extra, exitCode);
  const counted = wasCounted(s?.vitest, s?.tests) && !notRun;
  const count = (value) => (counted ? int(value) : null);
  // A test whose report names no file (#459) leaves the file counts short: no figure, never a partial one.
  const fileCount = (value) => (s?.files?.unsupported ? null : count(value));
  // Counted from node --test summaries (report.mjs): the lanes where there is no main suite, the suite's own output (#1635).
  const testCount = (value) => (counted || (!notRun && FROM_SUMMARIES.has(s?.tests?.from)) ? int(value) : null);
  // Likewise a lint or node lane that crashed (non-zero status, nothing counted) has no counts.
  const crashed = (part, a, b) => Number(part?.status) !== 0 && part?.status !== 'absent' && !Number(part?.[a]) && !Number(part?.[b]);
  // An app with no lint script (`present: false`) or a lint with no status was never counted: null, not report.mjs's 0s.
  const lintUncounted = s?.lint?.present === false || s?.lint?.status === null || s?.lint?.status === 'absent' || crashed(s?.lint, 'errors', 'warnings');
  const lintCount = (value) => (lintUncounted ? null : int(value));
  const laneCount = (lane, value) => (notRun || crashed(lane, 'pass', 'fail') ? null : int(value));
  return {
    run_id: runId,
    recorded_at: extra.recordedAt ?? new Date().toISOString(),
    source: extra.source ?? 'build',
    started_at: startedAt(runId),
    build_id: buildId,
    branch: s?.branch ?? extra.branch ?? null,
    commit,
    // From the commit when it is known: a branch named "…-dirty" is not.
    dirty: commit ? /-dirty$/.test(commit) : /-dirty(_|$)/.test(runId),
    pr: int(extra.pr),
    version: s?.version ?? null,
    label: s?.label ?? null,
    verdict,
    exit_code: exitCode,
    from_summary: Boolean(s),
    tests_total: testCount(s?.tests?.total),
    tests_passed: testCount(s?.tests?.passed),
    tests_failed: testCount(s?.tests?.failed),
    tests_skipped: testCount(s?.tests?.skipped),
    files_total: fileCount(s?.files?.total),
    files_failed: fileCount(s?.files?.failed),
    lint_errors: lintCount(s?.lint?.errors),
    lint_warnings: lintCount(s?.lint?.warnings),
    reviewer_lane_present: bool(s?.reviewer?.present),
    reviewer_lane_pass: laneCount(s?.reviewer, s?.reviewer?.pass),
    reviewer_lane_fail: laneCount(s?.reviewer, s?.reviewer?.fail),
    runner_lane_present: bool(s?.ci?.present),
    runner_lane_pass: laneCount(s?.ci, s?.ci?.pass),
    runner_lane_fail: laneCount(s?.ci, s?.ci?.fail),
    vitest_seconds: int(s?.vitest?.seconds),
    run_seconds: int(s?.seconds),
    wall_seconds: int(extra.wallSeconds),
    build_seconds: int(extra.buildSeconds),
    // cost_usd prices build_seconds + provision_seconds (the billed wait for a machine).
    provision_seconds: int(extra.provisionSeconds),
    // NUMERIC goes as a string, so no float creeps in.
    cost_usd: Number.isFinite(Number(extra.costUsd)) && extra.costUsd !== null ? Number(extra.costUsd).toFixed(3) : null,
    // A coverage build is instrumented, about twice as slow: its verdict and durations are not a test result.
    coverage_build: bool(s?.coverageBuild ?? extra.coverageBuild),
    survey: s?.survey === true ? true : null,
    ...scopeColumns(extra.selection ?? s?.selection, fileCount(s?.files?.total), s),
    ...Object.fromEntries(METRICS.map((m) => [`coverage_${m}_pct`, Number.isFinite(s?.coverage?.[m]?.pct) ? s.coverage[m].pct : null])),
    ...changedColumns(s?.changedCoverage),
    // Never 0 for uncounted: it would make every later run look like an improvement.
    ...typeCheckedColumns(s?.typeChecked),
    ...gateColumns(s),
    ...cpuColumns(s),
    ...retriedColumns(s),
    ...runnerColumns(extra.execution, s),
    // A report the build could not upload is no link: a dead one would outlive the wrapper's null
    // in test_runs_latest, which keeps the newest value that is not null.
    report_url: s && extra.reportUploaded !== false ? reportUrl(runId) : null,
    log_url: logUrl(buildId, s?.region),
    ...carColumn(extra.car),
  };
}

// A summary in the wrapper's cache means the report is in the bucket: upload-report.mjs writes it last.
export function wrapperRow(cache, extra = {}) {
  const { run, exit, wallSeconds, buildSeconds, provisionSeconds, costUsd, report, commit, branch, coverageBuild, ...rest } = cache ?? {};
  const summary = rest.verdict ? { ...rest, run, commit, branch, coverageBuild } : null;
  const ci = rest.source === 'ci';
  const row = runRow(summary, { ...extra, runId: run, exitCode: exit, wallSeconds, buildSeconds, provisionSeconds, costUsd, commit, branch, coverageBuild, selection: rest.selection, execution: rest, notRun: rest.notRun, source: extra.source ?? (ci ? 'ci' : 'wrapper') });
  // A CI reading uploaded no report of ours: its link is the check's own page (#1198); a run's is where its executor put it (#2221).
  return { ...row, report_url: report ?? (ci ? null : row.report_url) };
}

/**
 * #1328: no wall_seconds, so a wrapper's measurement stays.
 * @param {{ run_id: string, build_id: string, verdict: string }} run @param {{ buildSeconds: number | null, provisionSeconds: number | null, costUsd: number }} cost
 */
export function priceRow(run, cost, { recordedAt = new Date().toISOString() } = {}) {
  return {
    run_id: run.run_id,
    recorded_at: recordedAt,
    source: 'backfill',
    started_at: startedAt(run.run_id),
    build_id: run.build_id,
    verdict: run.verdict,
    from_summary: false,
    build_seconds: int(cost.buildSeconds),
    provision_seconds: int(cost.provisionSeconds),
    cost_usd: Number(cost.costUsd).toFixed(3),
  };
}

/** @template {Record<string, any>} T @param {T[]} tests @param {Map<string, string>} priced run_id → cost_usd @returns {T[]} */
export const withPrices = (tests, priced) => (tests ?? []).map((t) => (priced.has(t.run_id) ? { ...t, cost_usd: priced.get(t.run_id) } : t));

const appPath = (name) => appRelative(String(name ?? ''));

const runColumns = (run, extra) => ({ run_id: run.runId, recorded_at: extra.recordedAt ?? new Date().toISOString(), source: extra.source ?? 'build', started_at: startedAt(run.runId), commit: run.commit ?? null });

/** junit.mjs's files, each with the identity its report gave it; an empty part is left out, as a Vitest row's (#1197). */
export function junitRows(files, run, extra = {}) {
  const recordedAt = extra.recordedAt ?? new Date().toISOString();
  return (Array.isArray(files) ? files : []).map(({ suite, component, target, ...file }) => ({
    ...runColumns(run, { ...extra, recordedAt }),
    ...Object.fromEntries(Object.entries({ suite, component, target }).filter(([, v]) => v)),
    ...file,
  }));
}

export function fileRows(vitest, run, extra = {}) {
  const results = Array.isArray(vitest?.testResults) ? vitest.testResults : [];
  const recordedAt = extra.recordedAt ?? new Date().toISOString();
  return results.map((file) => {
    const tests = Array.isArray(file.assertionResults) ? file.assertionResults : [];
    const seconds = Number(file.endTime) - Number(file.startTime);
    return {
      ...runColumns(run, { ...extra, recordedAt }),
      path: appPath(file.name),
      // Vitest says "failed" for a file that did not run too; one all skipped is "skipped", never a failure.
      status: file.status === 'passed' ? 'passed' : ['skipped', 'pending', 'todo'].includes(file.status) ? 'skipped' : 'failed',
      seconds: Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds / 100) / 10 : null,
      tests: tests.length,
      tests_failed: tests.filter((t) => t.status === 'failed').length,
      tests_skipped: tests.filter((t) => ['skipped', 'pending', 'todo'].includes(t.status)).length,
    };
  });
}

/**
 * #2223: a node --test lane's files as ci/lane-files.mjs wrote them, in a Vitest file row's shape, the lane its suite; counts the
 * reporter did not get are null, never 0. A `started` or `ended` line (#2810) is no file's result.
 * @param {string | null | undefined} text @param {string} lane @param {{ runId: string, commit?: string | null }} run @param {{ recordedAt?: string, source?: string }} [extra]
 */
export function laneFileRows(text, lane, run, extra = {}) {
  const recordedAt = extra.recordedAt ?? new Date().toISOString();
  const parsed = String(text ?? '').split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  return parsed.filter((f) => typeof f?.path === 'string' && f.path && !f.started && !f.ended).map(({ path: file, passed, ms, counts }) => {
    const n = (/** @type {string} */ key) => (Number.isInteger(counts?.[key]) && counts[key] >= 0 ? counts[key] : 0);
    const tests = Number.isInteger(counts?.tests) && counts.tests >= 0 ? counts.tests : null;
    const skipped = n('skipped') + n('todo');
    return {
      ...runColumns(run, { ...extra, recordedAt }),
      path: file,
      suite: lane,
      status: passed !== true ? 'failed' : tests && skipped === tests ? 'skipped' : 'passed',
      seconds: typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 100) / 10 : null,
      tests,
      tests_failed: tests === null ? null : n('failed') + n('cancelled'),
      tests_skipped: tests === null ? null : skipped,
    };
  });
}

export function coverageRows(summary, run, extra = {}) {
  if (!summary?.total) return [];
  const recordedAt = extra.recordedAt ?? new Date().toISOString();
  return coverageByDir(summary).map((d) => ({
    run_id: run.runId,
    dir: d.dir,
    recorded_at: recordedAt,
    source: extra.source ?? 'build',
    started_at: startedAt(run.runId),
    commit: run.commit ?? null,
    files: d.files,
    ...Object.fromEntries(METRICS.flatMap((m) => [[`${m}_pct`, d[m].pct], [`${m}_covered`, d[m].covered], [`${m}_total`, d[m].total]])),
  }));
}

const NO_FIGURES = Object.freeze({ severity: null, count: null, baseline: null, held: null, change: null, failed: null, value: null });
/** The stage's own row, for a run that measured nothing and has no tool to write: a row, never an absence. */
const stageRow = (verdict, rows, rowOf) => (rows.length || verdict?.verdict !== NOT_MEASURED ? [] : [{ ...rowOf({ tool: '(stage)', state: 'not measured', reason: oneLine(verdict) }), kind: 'stage', rule: '(stage)', ...NO_FIGURES }]);

/** One row per analysis class (#2589): its state, its tools' words, and `required` for the mode the record gives it. */
const classRows = (verdict, rowOf) => (verdict?.classes ?? []).map((c) => ({ ...rowOf({ tool: c.class, mode: c.required ? 'required' : null, state: c.state, reason: c.reason }), kind: 'class', rule: '(class)', ...NO_FIGURES, failed: c.failed === true }));

/** #2658: a rule's count, null for a gated one the run did not give, whose 0 is the ratchet's. */
const countTaken = (tool, r) => ((tool.unheld ?? []).some((u) => u.missed?.includes(r.rule)) ? null : int(r.count));

// A tool row whatever its status (one that is off is a row too), one per rule, one per non-count metric, one per class (#2589).
// Counts only: no place and no path goes into the store.
export function staticRows(verdict, run, extra = {}) {
  const tools = Array.isArray(verdict?.tools) ? verdict.tools : [];
  const recordedAt = extra.recordedAt ?? new Date().toISOString();
  const text = (value, max = 300) => (typeof value === 'string' && value !== '' ? value.slice(0, max) : null);
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const rows = [];
  const rowOf = (t) => ({
    run_id: run.runId,
    tool: t.tool,
    recorded_at: recordedAt,
    source: extra.source ?? 'build',
    started_at: startedAt(run.runId),
    commit: run.commit ?? null,
    branch: run.branch ?? null,
    mode: text(t.mode),
    status: text(t.state) ?? 'unknown',
    reason: text(t.reason, 1000),
    version: text(t.version),
    seconds: number(t.seconds),
  });
  for (const t of tools) {
    if (!text(t?.tool)) continue;
    const tool = rowOf(t);
    rows.push({ ...tool, kind: 'tool', rule: '(tool)', ...NO_FIGURES, count: int(t.total), baseline: int(t.held?.baseline), failed: t.failed === true });
    for (const r of Array.isArray(t.rules) ? t.rules : []) {
      if (!text(r?.rule)) continue;
      rows.push({ ...tool, kind: 'rule', rule: r.rule, ...NO_FIGURES, severity: text(r.severity), count: countTaken(t, r), baseline: int(r.baseline), held: bool(r.held), change: text(r.change), failed: failsRun(r) });
    }
    for (const [name, value] of metricRows(t.metrics ?? {})) {
      if (number(value) !== null) rows.push({ ...tool, kind: 'metric', rule: name, ...NO_FIGURES, value });
    }
  }
  return [...rows, ...stageRow(verdict, rows, rowOf), ...classRows(verdict, rowOf)];
}

// Checked per table: a run whose run row landed but whose file rows did not still gets its files. A part's folder
// (<run>-part-<i>, #2236) is never a run: its merge is recorded under the run's own name.
export function planBackfill(folders, loadedRuns, loadedFiles = loadedRuns) {
  const runs = new Set(loadedRuns);
  const files = new Set(loadedFiles);
  return folders
    .filter((folder) => folder.hasSummary && !/-part-\d+$/.test(folder.runId) && (!runs.has(folder.runId) || !files.has(folder.runId)))
    .map((folder) => ({ runId: folder.runId, run: !runs.has(folder.runId), files: !files.has(folder.runId) }));
}
