-- Each column takes its newest non-null value, so a wrapper row that knew only the exit code never blanks the build's figures.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.test_runs_latest` AS
WITH runs AS (
SELECT
  run_id,
  MAX(recorded_at) AS recorded_at,
  ARRAY_AGG(source ORDER BY recorded_at DESC LIMIT 1)[OFFSET(0)] AS source,
  ANY_VALUE(started_at) AS started_at,
  ARRAY_AGG(build_id IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS build_id,
  ARRAY_AGG(branch IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS branch,
  ARRAY_AGG(`commit` IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS `commit`,
  LOGICAL_OR(dirty) AS dirty,
  ARRAY_AGG(pr IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS pr,
  ARRAY_AGG(version IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS version,
  ARRAY_AGG(label IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS label,
  COALESCE(
    ARRAY_AGG(IF(from_summary, verdict, NULL) IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)],
    ARRAY_AGG(verdict ORDER BY recorded_at DESC LIMIT 1)[OFFSET(0)]
  ) AS verdict,
  ARRAY_AGG(exit_code IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS exit_code,
  LOGICAL_OR(from_summary) AS from_summary,
  -- A run that took coverage is a coverage build, whatever its flag says: the first ones have none.
  LOGICAL_OR(coverage_build) OR LOGICAL_OR(coverage_lines_pct IS NOT NULL) AS coverage_build,
  -- A survey's run is a coverage build too, so every pass rate already leaves it out.
  LOGICAL_OR(survey) AS survey,
  ARRAY_AGG(tests_total IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS tests_total,
  ARRAY_AGG(tests_passed IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS tests_passed,
  ARRAY_AGG(tests_failed IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS tests_failed,
  ARRAY_AGG(tests_skipped IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS tests_skipped,
  ARRAY_AGG(files_total IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS files_total,
  ARRAY_AGG(files_failed IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS files_failed,
  ARRAY_AGG(lint_errors IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS lint_errors,
  ARRAY_AGG(lint_warnings IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS lint_warnings,
  ARRAY_AGG(reviewer_lane_present IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS reviewer_lane_present,
  ARRAY_AGG(reviewer_lane_pass IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS reviewer_lane_pass,
  ARRAY_AGG(reviewer_lane_fail IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS reviewer_lane_fail,
  ARRAY_AGG(runner_lane_present IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS runner_lane_present,
  ARRAY_AGG(runner_lane_pass IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS runner_lane_pass,
  ARRAY_AGG(runner_lane_fail IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS runner_lane_fail,
  ARRAY_AGG(vitest_seconds IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS vitest_seconds,
  ARRAY_AGG(run_seconds IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS run_seconds,
  ARRAY_AGG(wall_seconds IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS wall_seconds,
  ARRAY_AGG(build_seconds IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS build_seconds,
  -- cost_usd prices build_seconds plus this; NULL on runs before 2026-10-22, whose cost is the run time alone.
  ARRAY_AGG(provision_seconds IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS provision_seconds,
  ARRAY_AGG(cost_usd IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS cost_usd,
  ARRAY_AGG(coverage_lines_pct IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage_lines_pct,
  ARRAY_AGG(coverage_statements_pct IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage_statements_pct,
  ARRAY_AGG(coverage_branches_pct IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage_branches_pct,
  ARRAY_AGG(coverage_functions_pct IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage_functions_pct,
  ARRAY_AGG(coverage_changed_lines_pct IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage_changed_lines_pct,
  ARRAY_AGG(coverage_changed_branches_pct IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage_changed_branches_pct,
  ARRAY_AGG(coverage_changed_base IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS coverage_changed_base,
  ARRAY_AGG(type_checked_pct IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS type_checked_pct,
  ARRAY_AGG(type_checked_files IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS type_checked_files,
  ARRAY_AGG(type_checked_total IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS type_checked_total,
  (ARRAY_AGG(IF(from_summary, STRUCT(failed_gates AS gates), NULL) IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)]).gates AS failed_gates,
  ARRAY_AGG(typing_failed IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS typing_failed,
  ARRAY_AGG(format_status IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS format_status,
  ARRAY_AGG(typecheck_errors IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS typecheck_errors,
  ARRAY_AGG(services_status IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS services_status,
  ARRAY_AGG(report_url IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS report_url,
  ARRAY_AGG(log_url IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS log_url,
  -- Never filtered by scope (NULL reads as full): the process views read every run through this view.
  ARRAY_AGG(scope IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS scope,
  ARRAY_AGG(files_selected IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS files_selected,
  ARRAY_AGG(tests_retried IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS tests_retried,
  ARRAY_AGG(car_issue IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS car_issue,
  -- Where the run ran (#2168): NULL for a run before the columns; a price-only row names none, so it never blanks them.
  ARRAY_AGG(runner IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS runner,
  ARRAY_AGG(runner_location IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS runner_location,
  ARRAY_AGG(fell_back_from IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS fell_back_from,
  ARRAY_AGG(fallback_reason IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1)[SAFE_OFFSET(0)] AS fallback_reason,
  COALESCE(repo, '{{repo}}') AS repo
FROM `{{project}}.{{dataset}}.test_runs`
GROUP BY COALESCE(repo, '{{repo}}'), run_id
),
-- A run before its PR existed takes its car from its branch's newest PR, as test_runs_cars its car_pr; its pr stays its own.
branches AS (
  SELECT repo, branch, ARRAY_AGG(pr ORDER BY opened_at DESC LIMIT 1)[OFFSET(0)] AS pr
  FROM `{{project}}.{{dataset}}.cars_latest`
  WHERE branch IS NOT NULL
  GROUP BY repo, branch
)
SELECT r.* REPLACE (COALESCE(r.car_issue, i.car_issue) AS car_issue), i.train_issue
FROM runs AS r
LEFT JOIN branches AS b ON r.pr IS NULL AND b.repo = r.repo AND b.branch = r.branch
LEFT JOIN `{{project}}.{{dataset}}.car_identity` AS i ON i.repo = r.repo AND i.pr = COALESCE(r.pr, b.pr)
