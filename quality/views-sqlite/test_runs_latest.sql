-- twin of quality/views/test_runs_latest.sql ab699fb4c604
-- bool: dirty, from_summary, coverage_build, survey, reviewer_lane_present, runner_lane_present, typing_failed
-- array: failed_gates
CREATE VIEW test_runs_latest AS
WITH runs AS (
SELECT
  run_id,
  MAX(recorded_at) AS recorded_at,
  newest(source, recorded_at) AS source,
  any_value(started_at) AS started_at,
  newest_nonnull(build_id, recorded_at) AS build_id,
  newest_nonnull(branch, recorded_at) AS branch,
  newest_nonnull("commit", recorded_at) AS "commit",
  logical_or(dirty) AS dirty,
  newest_nonnull(pr, recorded_at) AS pr,
  newest_nonnull(version, recorded_at) AS version,
  newest_nonnull(label, recorded_at) AS label,
  COALESCE(newest_nonnull(verdict, recorded_at) FILTER (WHERE from_summary), newest(verdict, recorded_at)) AS verdict,
  newest_nonnull(exit_code, recorded_at) AS exit_code,
  logical_or(from_summary) AS from_summary,
  logical_or(coverage_build) OR logical_or(coverage_lines_pct IS NOT NULL) AS coverage_build,
  logical_or(survey) AS survey,
  newest_nonnull(tests_total, recorded_at) AS tests_total,
  newest_nonnull(tests_passed, recorded_at) AS tests_passed,
  newest_nonnull(tests_failed, recorded_at) AS tests_failed,
  newest_nonnull(tests_skipped, recorded_at) AS tests_skipped,
  newest_nonnull(files_total, recorded_at) AS files_total,
  newest_nonnull(files_failed, recorded_at) AS files_failed,
  newest_nonnull(lint_errors, recorded_at) AS lint_errors,
  newest_nonnull(lint_warnings, recorded_at) AS lint_warnings,
  newest_nonnull(reviewer_lane_present, recorded_at) AS reviewer_lane_present,
  newest_nonnull(reviewer_lane_pass, recorded_at) AS reviewer_lane_pass,
  newest_nonnull(reviewer_lane_fail, recorded_at) AS reviewer_lane_fail,
  newest_nonnull(runner_lane_present, recorded_at) AS runner_lane_present,
  newest_nonnull(runner_lane_pass, recorded_at) AS runner_lane_pass,
  newest_nonnull(runner_lane_fail, recorded_at) AS runner_lane_fail,
  newest_nonnull(vitest_seconds, recorded_at) AS vitest_seconds,
  newest_nonnull(run_seconds, recorded_at) AS run_seconds,
  newest_nonnull(wall_seconds, recorded_at) AS wall_seconds,
  newest_nonnull(build_seconds, recorded_at) AS build_seconds,
  newest_nonnull(provision_seconds, recorded_at) AS provision_seconds,
  newest_nonnull(cost_usd, recorded_at) AS cost_usd,
  newest_nonnull(coverage_lines_pct, recorded_at) AS coverage_lines_pct,
  newest_nonnull(coverage_statements_pct, recorded_at) AS coverage_statements_pct,
  newest_nonnull(coverage_branches_pct, recorded_at) AS coverage_branches_pct,
  newest_nonnull(coverage_functions_pct, recorded_at) AS coverage_functions_pct,
  newest_nonnull(coverage_changed_lines_pct, recorded_at) AS coverage_changed_lines_pct,
  newest_nonnull(coverage_changed_branches_pct, recorded_at) AS coverage_changed_branches_pct,
  newest_nonnull(coverage_changed_base, recorded_at) AS coverage_changed_base,
  newest_nonnull(type_checked_pct, recorded_at) AS type_checked_pct,
  newest_nonnull(type_checked_files, recorded_at) AS type_checked_files,
  newest_nonnull(type_checked_total, recorded_at) AS type_checked_total,
  -- The newest summary row's list, [] included, as BigQuery's STRUCT keeps it.
  newest(failed_gates, recorded_at) FILTER (WHERE from_summary) AS failed_gates,
  newest_nonnull(typing_failed, recorded_at) AS typing_failed,
  newest_nonnull(format_status, recorded_at) AS format_status,
  newest_nonnull(typecheck_errors, recorded_at) AS typecheck_errors,
  newest_nonnull(services_status, recorded_at) AS services_status,
  newest_nonnull(report_url, recorded_at) AS report_url,
  newest_nonnull(log_url, recorded_at) AS log_url,
  newest_nonnull(scope, recorded_at) AS scope,
  newest_nonnull(files_selected, recorded_at) AS files_selected,
  newest_nonnull(tests_retried, recorded_at) AS tests_retried,
  newest_nonnull(car_issue, recorded_at) AS car_issue,
  newest_nonnull(runner, recorded_at) AS runner,
  newest_nonnull(runner_location, recorded_at) AS runner_location,
  newest_nonnull(fell_back_from, recorded_at) AS fell_back_from,
  newest_nonnull(fallback_reason, recorded_at) AS fallback_reason,
  COALESCE(repo, '{{repo}}') AS repo
FROM test_runs
GROUP BY COALESCE(repo, '{{repo}}'), run_id
),
branches AS (
  SELECT repo, branch, newest(pr, opened_at) AS pr
  FROM cars_latest
  WHERE branch IS NOT NULL
  GROUP BY repo, branch
)
SELECT {{columns:test_runs -rt_version -cpu_cores -cpu_busy_avg -plugin_version -node_version -settings_digest -car_issue @r}},
  COALESCE(r.car_issue, i.car_issue) AS car_issue, i.train_issue
FROM runs AS r
LEFT JOIN branches AS b ON r.pr IS NULL AND b.repo = r.repo AND b.branch = r.branch
LEFT JOIN car_identity AS i ON i.repo = r.repo AND i.pr = COALESCE(r.pr, b.pr)
