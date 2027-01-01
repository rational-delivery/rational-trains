CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_cars` AS
WITH ev AS (
  SELECT
    repo,
    pr,
    -- Another product's own live is marked at record time (lib/product.mjs PRODUCTION_MARK): SQL cannot read its facts.
    MIN(IF(stage = 'live' AND (detail = 'ratio-app' OR ENDS_WITH(detail, ' (production)')), ts, NULL)) AS live_app,
    MIN(IF(stage = 'live', ts, NULL)) AS live_any,
    MIN(IF(stage = 'production_verified', ts, NULL)) AS verified_at
  FROM `{{project}}.{{dataset}}.car_events_latest`
  WHERE pr IS NOT NULL
  GROUP BY repo, pr
),
-- rt_version: the one most of the ride ran on (a tie: the last); an event with no version counts for none.
ver AS (
  SELECT
    repo,
    pr,
    ARRAY_AGG(rt_version ORDER BY n DESC, last_ts DESC LIMIT 1)[OFFSET(0)] AS rt_version,
    ARRAY_AGG(rt_version ORDER BY first_ts) AS rt_versions
  FROM (
    SELECT repo, pr, rt_version, COUNT(*) AS n, MIN(ts) AS first_ts, MAX(ts) AS last_ts
    FROM `{{project}}.{{dataset}}.car_events_latest`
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
    -- Findings are the car's own rounds: a train-level review has no round and counts in the money only.
    SUM(IF(reviewer = 'sonnet' AND round IS NOT NULL, kept, 0)) AS sonnet_kept,
    SUM(IF(reviewer = 'sonnet' AND round IS NOT NULL, verified_real, 0)) AS sonnet_real,
    SUM(IF(reviewer = 'sonnet' AND round IS NOT NULL, verified_false, 0)) AS sonnet_false,
    SUM(IF(reviewer = 'gemini' AND round IS NOT NULL, kept, 0)) AS gemini_kept,
    SUM(IF(reviewer = 'gemini' AND round IS NOT NULL, verified_real, 0)) AS gemini_real,
    SUM(IF(reviewer = 'gemini' AND round IS NOT NULL, verified_false, 0)) AS gemini_false,
    SUM(IF(reviewer = 'codex' AND round IS NOT NULL, kept, 0)) AS codex_kept,
    SUM(IF(reviewer = 'codex' AND round IS NOT NULL, verified_real, 0)) AS codex_real,
    SUM(IF(reviewer = 'codex' AND round IS NOT NULL, verified_false, 0)) AS codex_false,
    SUM(IF(reviewer = 'deepseek' AND round IS NOT NULL, kept, 0)) AS deepseek_kept,
    SUM(IF(reviewer = 'deepseek' AND round IS NOT NULL, verified_real, 0)) AS deepseek_real,
    SUM(IF(reviewer = 'deepseek' AND round IS NOT NULL, verified_false, 0)) AS deepseek_false,
    SUM(IF(reviewer = 'deepseek_agentic' AND round IS NOT NULL, kept, 0)) AS deepseek_agentic_kept,
    SUM(IF(reviewer = 'deepseek_agentic' AND round IS NOT NULL, verified_real, 0)) AS deepseek_agentic_real,
    SUM(IF(reviewer = 'deepseek_agentic' AND round IS NOT NULL, verified_false, 0)) AS deepseek_agentic_false,
    SUM(IF(reviewer = 'gemini_toolless' AND round IS NOT NULL, kept, 0)) AS gemini_toolless_kept,
    SUM(IF(reviewer = 'gemini_toolless' AND round IS NOT NULL, verified_real, 0)) AS gemini_toolless_real,
    SUM(IF(reviewer = 'gemini_toolless' AND round IS NOT NULL, verified_false, 0)) AS gemini_toolless_false,
    SUM(IF(reviewer = 'kimi_agentic' AND round IS NOT NULL, kept, 0)) AS kimi_agentic_kept,
    SUM(IF(reviewer = 'kimi_agentic' AND round IS NOT NULL, verified_real, 0)) AS kimi_agentic_real,
    SUM(IF(reviewer = 'kimi_agentic' AND round IS NOT NULL, verified_false, 0)) AS kimi_agentic_false,
    SUM(IF(round IS NOT NULL, real_critical, 0)) AS real_critical,
    SUM(cost_usd) AS review_cost_usd,
    COUNTIF(cost_usd IS NULL) AS review_cost_unknown,
    IFNULL(SUM(IF(billing = 'platform key', cost_usd, 0)), 0) AS to_pay_usd,
    COUNTIF(billing = 'platform key' AND cost_usd IS NULL) AS to_pay_unknown
  FROM `{{project}}.{{dataset}}.review_runs_latest`
  GROUP BY repo, pr
),
tr AS (
  SELECT
    repo,
    car_pr AS pr,
    COUNT(*) AS test_runs,
    COUNTIF(verdict = 'PASSED') AS test_runs_passed,
    SUM(cost_usd) AS test_cost_usd,
    COUNTIF(cost_usd IS NULL) AS test_cost_unknown,
    ARRAY_AGG(STRUCT(verdict, report_url, log_url) ORDER BY started_at DESC LIMIT 1)[OFFSET(0)] AS last_run
  FROM `{{project}}.{{dataset}}.test_runs_cars`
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
  -- Each row's own host and repository write its links (quality/host-url-projections.mjs, #2924).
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
  TIMESTAMP_DIFF(c.merged_at, c.opened_at, SECOND) / 60 AS pr_to_merge_min,
  TIMESTAMP_DIFF(COALESCE(ev.live_app, ev.live_any), c.opened_at, SECOND) / 60 AS pr_to_live_min,
  rv.* EXCEPT (repo, pr),
  tr.test_runs,
  tr.test_runs_passed,
  tr.test_cost_usd,
  tr.test_cost_unknown,
  tr.last_run.verdict AS last_tests,
  tr.last_run.report_url AS last_report_url,
  tr.last_run.log_url AS last_log_url,
  -- Per PR; a car issue's figures are the sums over its PRs.
  cc.api_price_usd,
  cc.session_cost_usd,
  cc.human_hours,
  ver.rt_version,
  ver.rt_versions,
  ARRAY_LENGTH(ver.rt_versions) > 1 AS rt_version_mixed,
  c.repo
FROM `{{project}}.{{dataset}}.cars_latest` AS c
LEFT JOIN ev USING (repo, pr)
LEFT JOIN ver USING (repo, pr)
LEFT JOIN rv USING (repo, pr)
LEFT JOIN tr USING (repo, pr)
LEFT JOIN `{{project}}.{{dataset}}.car_costs_latest` AS cc USING (repo, pr)
