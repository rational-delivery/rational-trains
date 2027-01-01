-- twin of quality/views/v_cars.sql 19388eeb6221
-- bool: rt_version_mixed
-- array: rt_versions
CREATE VIEW v_cars AS
WITH ev AS (
  SELECT
    repo,
    pr,
    MIN(if(stage = 'live' AND (detail = '{{old_live_project}}' OR ends_with(detail, '{{production_mark}}')), ts, NULL)) AS live_app,
    MIN(if(stage = 'live', ts, NULL)) AS live_any,
    MIN(if(stage = 'production_verified', ts, NULL)) AS verified_at
  FROM car_events_latest
  WHERE pr IS NOT NULL
  GROUP BY repo, pr
),
ver AS (
  SELECT
    repo,
    pr,
    newest(rt_version, n, last_ts) AS rt_version,
    json_group_array(rt_version ORDER BY first_ts) AS rt_versions
  FROM (
    SELECT repo, pr, rt_version, COUNT(*) AS n, MIN(ts) AS first_ts, MAX(ts) AS last_ts
    FROM car_events_latest
    WHERE pr IS NOT NULL AND rt_version IS NOT NULL
    GROUP BY repo, pr, rt_version
  )
  GROUP BY repo, pr
),
rv AS (
  SELECT
    repo,
    pr,
    MAX(round) AS rounds,
    SUM(if(reviewer = 'sonnet' AND round IS NOT NULL, kept, 0)) AS sonnet_kept,
    SUM(if(reviewer = 'sonnet' AND round IS NOT NULL, verified_real, 0)) AS sonnet_real,
    SUM(if(reviewer = 'sonnet' AND round IS NOT NULL, verified_false, 0)) AS sonnet_false,
    SUM(if(reviewer = 'gemini' AND round IS NOT NULL, kept, 0)) AS gemini_kept,
    SUM(if(reviewer = 'gemini' AND round IS NOT NULL, verified_real, 0)) AS gemini_real,
    SUM(if(reviewer = 'gemini' AND round IS NOT NULL, verified_false, 0)) AS gemini_false,
    SUM(if(reviewer = 'codex' AND round IS NOT NULL, kept, 0)) AS codex_kept,
    SUM(if(reviewer = 'codex' AND round IS NOT NULL, verified_real, 0)) AS codex_real,
    SUM(if(reviewer = 'codex' AND round IS NOT NULL, verified_false, 0)) AS codex_false,
    SUM(if(reviewer = 'deepseek' AND round IS NOT NULL, kept, 0)) AS deepseek_kept,
    SUM(if(reviewer = 'deepseek' AND round IS NOT NULL, verified_real, 0)) AS deepseek_real,
    SUM(if(reviewer = 'deepseek' AND round IS NOT NULL, verified_false, 0)) AS deepseek_false,
    SUM(if(reviewer = 'deepseek_agentic' AND round IS NOT NULL, kept, 0)) AS deepseek_agentic_kept,
    SUM(if(reviewer = 'deepseek_agentic' AND round IS NOT NULL, verified_real, 0)) AS deepseek_agentic_real,
    SUM(if(reviewer = 'deepseek_agentic' AND round IS NOT NULL, verified_false, 0)) AS deepseek_agentic_false,
    SUM(if(reviewer = 'gemini_toolless' AND round IS NOT NULL, kept, 0)) AS gemini_toolless_kept,
    SUM(if(reviewer = 'gemini_toolless' AND round IS NOT NULL, verified_real, 0)) AS gemini_toolless_real,
    SUM(if(reviewer = 'gemini_toolless' AND round IS NOT NULL, verified_false, 0)) AS gemini_toolless_false,
    SUM(if(reviewer = 'kimi_agentic' AND round IS NOT NULL, kept, 0)) AS kimi_agentic_kept,
    SUM(if(reviewer = 'kimi_agentic' AND round IS NOT NULL, verified_real, 0)) AS kimi_agentic_real,
    SUM(if(reviewer = 'kimi_agentic' AND round IS NOT NULL, verified_false, 0)) AS kimi_agentic_false,
    SUM(if(round IS NOT NULL, real_critical, 0)) AS real_critical,
    SUM(cost_usd) AS review_cost_usd,
    countif(cost_usd IS NULL) AS review_cost_unknown,
    IFNULL(SUM(if(billing = 'platform key', cost_usd, 0)), 0) AS to_pay_usd,
    countif(billing = 'platform key' AND cost_usd IS NULL) AS to_pay_unknown
  FROM review_runs_latest
  GROUP BY repo, pr
),
tr AS (
  SELECT
    repo,
    car_pr AS pr,
    COUNT(*) AS test_runs,
    countif(verdict = 'PASSED') AS test_runs_passed,
    SUM(cost_usd) AS test_cost_usd,
    countif(cost_usd IS NULL) AS test_cost_unknown,
    newest(verdict, started_at) AS last_tests,
    newest(report_url, started_at) AS last_report_url,
    newest(log_url, started_at) AS last_log_url
  FROM test_runs_cars
  WHERE car_pr IS NOT NULL AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE)
  GROUP BY repo, car_pr
)
SELECT
  c.pr,
  c.car_issue,
  c.train_issue,
  c.version,
  c.title,
  c.state,
  c.branch,
  c.merge_commit,
  c.url AS pr_url,
  {{host_url:issue c.car_issue}} AS issue_url,
  {{host_url:issue c.train_issue}} AS train_url,
  {{host_url:commit c.merge_commit}} AS merge_url,
  c.opened_at,
  c.merged_at,
  c.developer_effort,
  c.developer_model,
  c.developer_effort_turns,
  c.set_developer_effort,
  c.set_review_effort,
  c.set_reviewers,
  c.set_runs_alone,
  c.set_developer_model,
  c.set_conductor_model,
  c.set_feature_flag,
  -- #1737: before the column every developer ran on Claude Code, the one executor there was.
  IFNULL(c.set_developer_executor, 'claude') AS set_developer_executor,
  c.set_by_issue,
  COALESCE(ev.live_app, ev.live_any) AS live_at,
  ev.verified_at,
  CAST(c.merged_at - c.opened_at AS INTEGER) / 60.0 AS pr_to_merge_min,
  CAST(COALESCE(ev.live_app, ev.live_any) - c.opened_at AS INTEGER) / 60.0 AS pr_to_live_min,
  rv.rounds,
  rv.sonnet_kept,
  rv.sonnet_real,
  rv.sonnet_false,
  rv.gemini_kept,
  rv.gemini_real,
  rv.gemini_false,
  rv.codex_kept,
  rv.codex_real,
  rv.codex_false,
  rv.deepseek_kept,
  rv.deepseek_real,
  rv.deepseek_false,
  rv.deepseek_agentic_kept,
  rv.deepseek_agentic_real,
  rv.deepseek_agentic_false,
  rv.gemini_toolless_kept,
  rv.gemini_toolless_real,
  rv.gemini_toolless_false,
  rv.kimi_agentic_kept,
  rv.kimi_agentic_real,
  rv.kimi_agentic_false,
  rv.real_critical,
  rv.review_cost_usd,
  rv.review_cost_unknown,
  rv.to_pay_usd,
  rv.to_pay_unknown,
  tr.test_runs,
  tr.test_runs_passed,
  tr.test_cost_usd,
  tr.test_cost_unknown,
  tr.last_tests,
  tr.last_report_url,
  tr.last_log_url,
  cc.api_price_usd,
  cc.session_cost_usd,
  cc.human_hours,
  ver.rt_version,
  ver.rt_versions,
  json_array_length(ver.rt_versions) > 1 AS rt_version_mixed,
  c.repo
FROM cars_latest AS c
LEFT JOIN ev USING (repo, pr)
LEFT JOIN ver USING (repo, pr)
LEFT JOIN rv USING (repo, pr)
LEFT JOIN tr USING (repo, pr)
LEFT JOIN car_costs_latest AS cc USING (repo, pr)
