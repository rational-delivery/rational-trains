-- The weekly report's journal queries, by number as train-weekly-report's SKILL.md runs them; names are placeholders:
--   node rational-trains/lib/config.mjs --render rational-trains/report/queries.sql, then bq query --use_legacy_sql=false each.
-- Each reads `repo = '{{repo}}'` alone except the bill's NULL rows (1), the one subscription (10); 11 is retired (#493).
-- Since #674 that key is `{{journal_repo}}`: the install's stamp, the repository with its install id after a clean start.

-- 1. Money, by week and line. USD. NEVER sum the raw billing export: it is in PLN; v_costs converts it.
SELECT FORMAT_DATE('%G-W%V', day) wk, source, item, ROUND(SUM(cost_usd), 2) cost, ROUND(SUM(net_usd), 2) net, SUM(unknown_parts) unk
FROM `{{project}}.{{dataset}}.v_costs` WHERE repo IS NULL OR repo = '{{journal_repo}}' GROUP BY 1, 2, 3 HAVING ABS(cost) > 0.005 OR unk > 0 ORDER BY 1, 2, 4 DESC;

-- 2. Trains: cars, rounds, tests, findings, cost, list price, human hours.
SELECT train_issue, short_name, version, kind, cars, DATE(started_at, '{{time_zone}}') st,
       DATE(COALESCE(release_live_at, last_live_at), '{{time_zone}}') live, ROUND(lead_time_hours, 1) lead_h, rounds,
       test_runs, test_runs_passed, findings_real, findings_false, real_critical,
       ROUND(review_cost_usd, 2) rev, ROUND(test_cost_usd, 2) tst, ROUND(to_pay_usd, 2) pay, ROUND(api_price_usd, 2) api, api_price_unknown, ROUND(human_hours) hh
FROM `{{project}}.{{dataset}}.v_trains` WHERE repo = '{{journal_repo}}' ORDER BY started_at;

-- 3. Cars by week: PRs, rounds, list price, the driving sessions, human hours, medians.
SELECT FORMAT_DATE('%G-W%V', DATE(merged_at, '{{time_zone}}')) wk, COUNT(*) prs, COUNT(DISTINCT car_issue) cars,
       SUM(rounds) rounds, ROUND(SUM(api_price_usd), 2) api, COUNTIF(api_price_usd IS NULL) api_null,
       ROUND(SUM(session_cost_usd), 2) sessions, ROUND(SUM(human_hours), 1) hh,
       APPROX_QUANTILES(api_price_usd, 2)[OFFSET(1)] med_api, APPROX_QUANTILES(human_hours, 2)[OFFSET(1)] med_hh,
       APPROX_QUANTILES(pr_to_live_min, 4)[OFFSET(2)] med_pr_live, APPROX_QUANTILES(pr_to_live_min, 4)[OFFSET(3)] p75_pr_live
FROM `{{project}}.{{dataset}}.v_cars` WHERE merged_at IS NOT NULL AND NOT STARTS_WITH(IFNULL(branch, ''), 'train/') AND repo = '{{journal_repo}}' GROUP BY 1 ORDER BY 1;

-- 4. Reviewers by week; scope is the view's: car, close-out or planning (a grill or an ad-hoc review).
SELECT FORMAT_DATE('%G-W%V', day) wk, reviewer, scope,
       COUNT(*) runs, SUM(verified_real) real, SUM(verified_false) fals,
       ROUND(SAFE_DIVIDE(SUM(verified_real), SUM(verified_real) + SUM(verified_false)) * 100) prec,
       SUM(real_critical) crit, SUM(unique_real) uniq, SUM(unique_real_p1) u1, ROUND(SUM(seconds) / 3600, 1) hours,
       ROUND(SUM(cost_usd), 2) cost, ROUND(SUM(changed_read) / NULLIF(SUM(changed_files), 0) * 100) read_pct
FROM `{{project}}.{{dataset}}.review_runs_facts` WHERE repo = '{{journal_repo}}' GROUP BY 1, 2, 3 ORDER BY 1, 3, 2;

-- 5. The scorecard at every train. eslint_findings counts the ratchet's rules only: read it against eslint_rules_held.
--    crap_over_30 is its own coverage build's, crap_run_id (#883): never the train's run.
SELECT train_issue, release_version, DATE(released_at, '{{time_zone}}') rel, coverage_lines_pct, coverage_branches_pct,
       type_checked_pct, eslint_findings, eslint_rules_held, eslint_reported, sonarjs_findings, duplicated_lines, ROUND(duplication_pct, 2) dup_pct,
       files_over_800_lines, complexity_max, cognitive_p90, unused_exports, cycle_imports, osv_critical, osv_high, semgrep_findings,
       tsc_errors, tsc_strict_errors, crap_over_30, crap_run_id, manual_releases_after, known_issues_left, ROUND(dev_time_per_car_min, 1) dev_min, ROUND(rounds_per_car, 2) rounds_car
FROM `{{project}}.{{dataset}}.v_train_scorecard` WHERE repo = '{{journal_repo}}' ORDER BY started_at;

-- 6. Cloud test runs by week (coverage builds and dirty runs out); tests and the medians from full runs only.
SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, COUNT(*) runs, COUNTIF(verdict = 'PASSED') passed,
       MAX(IF(IFNULL(scope, 'full') = 'full', tests_total, NULL)) tests, MAX(reviewer_lane_pass) + MAX(IFNULL(runner_lane_pass, 0)) node_tests,
       APPROX_QUANTILES(IF(IFNULL(scope, 'full') = 'full', vitest_seconds, NULL), 2)[OFFSET(1)] med_vitest,
       APPROX_QUANTILES(IF(IFNULL(scope, 'full') = 'full', wall_seconds, NULL), 2)[OFFSET(1)] med_wall, ROUND(SUM(cost_usd), 2) cost,
       COUNTIF(scope = 'affected') affected, MIN(MIN(IF(scope = 'affected', DATE(started_at, '{{time_zone}}'), NULL))) OVER () affected_since
FROM `{{project}}.{{dataset}}.test_runs_latest` WHERE NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND repo = '{{journal_repo}}' GROUP BY 1 ORDER BY 1;

-- 7. Railgun per car: medians of GO → PR, GO → ready, GO → merged. A release PR is a v_railgun row but no car.
SELECT FORMAT_DATE('%G-W%V', DATE(merged_at, '{{time_zone}}')) wk, horizon, COUNT(*) cars,
       APPROX_QUANTILES(go_to_pr_min, 2)[OFFSET(1)] go_pr, APPROX_QUANTILES(go_to_ready_min, 2)[OFFSET(1)] go_ready,
       APPROX_QUANTILES(go_to_merged_min, 2)[OFFSET(1)] go_merged, APPROX_QUANTILES(pr_to_merged_min, 2)[OFFSET(1)] pr_merged
FROM `{{project}}.{{dataset}}.v_railgun` WHERE NOT release_pr AND merged_at IS NOT NULL AND repo = '{{journal_repo}}' GROUP BY 1, 2 ORDER BY 1, 2;

-- 8. Lines on main by week and area. A NULL path is a commit total: left out, or every line counts twice.
--    The first arm must stay first: RT_REPORT_PRODUCT_FOLDERS's folders inside tools/ and ci/ are the product's.
--    A product's copy of the system (rational-trains/, rational-trains.copy, rational-trains.pin) is in no area and no total: rt#407.
SELECT FORMAT_DATE('%G-W%V', DATE(committed_at, '{{time_zone}}')) wk,
       CASE WHEN REGEXP_CONTAINS(path, r'{{product_folders}}') THEN IF(REGEXP_CONTAINS(path, r'(^|/)(test|tests|__tests__)/|\.test\.|\.spec\.'), 'product tests', 'product code')
            WHEN REGEXP_CONTAINS(path, r'^(tools|ci|\.claude)/') THEN IF(REGEXP_CONTAINS(path, r'(^|/)(test|tests|__tests__)/|\.test\.|\.spec\.'), 'system tests', 'system code')
            WHEN REGEXP_CONTAINS(path, r'^docs/|\.md$') THEN 'docs'
            WHEN REGEXP_CONTAINS(path, r'^(apps|supabase|services|packages|functions)/') THEN IF(REGEXP_CONTAINS(path, r'(^|/)(test|tests|__tests__)/|\.test\.|\.spec\.'), 'product tests', 'product code')
            ELSE 'other' END area,
       SUM(additions) added, SUM(deletions) deleted
FROM `{{project}}.{{dataset}}.main_commits_latest` WHERE path IS NOT NULL AND NOT REGEXP_CONTAINS(path, r'pnpm-lock|package-lock|\.generated\.|^rational-trains\.pin$|^rational-trains/|^rational-trains\.copy$') AND repo = '{{journal_repo}}'
GROUP BY 1, 2 ORDER BY 1, 2;

-- 9. Changed lines the reviewers read, by week. From the cars, never the diffs, so an unrecorded PR is counted:
--    a diff is recorded once it has commit rows; `prs_unrecorded` > 0 makes `changed` a floor. The copy is out, as in 8.
WITH cars AS (
  SELECT pr, merged_at FROM `{{project}}.{{dataset}}.v_cars`
  WHERE merged_at IS NOT NULL AND NOT STARTS_WITH(IFNULL(branch, ''), 'train/') AND repo = '{{journal_repo}}'
),
recorded AS (SELECT DISTINCT pr FROM `{{project}}.{{dataset}}.car_commits_latest` WHERE path IS NULL AND repo = '{{journal_repo}}'),
lines AS (
  SELECT pr, SUM(additions) + SUM(deletions) changed FROM `{{project}}.{{dataset}}.car_diffs_latest`
  WHERE NOT REGEXP_CONTAINS(path, r'pnpm-lock|package-lock|\.generated\.|(^|/)VERSION$|package\.json$|^rational-trains\.pin$|^rational-trains/|^rational-trains\.copy$') AND repo = '{{journal_repo}}' GROUP BY pr
)
SELECT FORMAT_DATE('%G-W%V', DATE(c.merged_at, '{{time_zone}}')) wk, COUNT(*) prs,
       COUNTIF(rc.pr IS NULL) prs_unrecorded, SUM(IF(rc.pr IS NULL, 0, IFNULL(l.changed, 0))) changed
FROM cars c LEFT JOIN recorded rc USING (pr) LEFT JOIN lines l USING (pr)
GROUP BY 1 ORDER BY 1;

-- 10. The subscription window's latest readings: every deployment's, one subscription.
SELECT reading_at, weekly_left_pct, five_hour_left_pct, usage_from, source FROM `{{project}}.{{dataset}}.usage_reads_latest`
WHERE weekly_left_pct IS NOT NULL ORDER BY reading_at DESC LIMIT 20;

-- 12. The nightly coverage build by week: builds, FAILED, the longest red streak (a green build ends it).
WITH nightly AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, started_at, verdict = 'FAILED' red
  FROM `{{project}}.{{dataset}}.test_runs_latest`
  WHERE coverage_build AND label = 'coverage-daily' AND verdict IN ('PASSED', 'FAILED') AND repo = '{{journal_repo}}'
),
islands AS (SELECT wk, red, COUNTIF(NOT red) OVER (ORDER BY started_at ROWS UNBOUNDED PRECEDING) island FROM nightly),
streaks AS (SELECT wk, island, COUNT(*) builds, COUNTIF(red) reds FROM islands GROUP BY 1, 2)
SELECT wk, SUM(builds) builds, SUM(reds) failed, MAX(reds) longest_red FROM streaks GROUP BY 1 ORDER BY 1;

-- 13. Car runs stopped, by week and gate: a LEFT JOIN, so a run with no gate recorded is counted, never dropped.
SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, IFNULL(gate, '(not recorded)') gate, COUNT(DISTINCT run_id) runs
FROM `{{project}}.{{dataset}}.test_runs_latest` LEFT JOIN UNNEST(failed_gates) gate
WHERE verdict = 'FAILED' AND NOT IFNULL(coverage_build, FALSE) AND REGEXP_CONTAINS(IFNULL(branch, ''), r'^[a-z]+/[0-9]+(-|$)') AND repo = '{{journal_repo}}'
GROUP BY 1, 2 ORDER BY 1, 3 DESC, 2;

-- 14. Car PR size by week: exact medians, as the scorecard's; an unrecorded or bare_partial PR is in no figure but its count.
WITH sized AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(merged_at, '{{time_zone}}')) wk, recorded, bare_partial, recorded AND NOT bare_partial counted,
         bare_code_lines, code_lines, total_lines, code_comment_lines, code_comment_additions, code_type_comment_lines
  FROM `{{project}}.{{dataset}}.v_pr_size` WHERE NOT release_pr AND repo = '{{journal_repo}}'
),
medians AS (
  SELECT *, PERCENTILE_CONT(IF(counted, bare_code_lines, NULL), 0.5) OVER w med_bare, PERCENTILE_CONT(IF(counted, code_lines, NULL), 0.5) OVER w med_code,
         PERCENTILE_CONT(IF(counted, total_lines, NULL), 0.5) OVER w med_total
  FROM sized WINDOW w AS (PARTITION BY wk)
)
SELECT wk, COUNT(*) prs, COUNTIF(NOT recorded) prs_unrecorded, COUNTIF(bare_partial) prs_partial, COUNTIF(counted) prs_counted,
       ROUND(ANY_VALUE(med_bare), 1) med_bare, ROUND(ANY_VALUE(med_code), 1) med_code, ROUND(ANY_VALUE(med_total), 1) med_total,
       ROUND(100 * SAFE_DIVIDE(SUM(IF(counted, code_comment_lines, 0)), SUM(IF(counted, code_lines, 0))), 1) comment_pct,
       ROUND(100 * SAFE_DIVIDE(SUM(IF(counted, code_type_comment_lines, 0)), SUM(IF(counted, code_comment_additions, 0))), 1) type_pct
FROM medians GROUP BY 1 ORDER BY 1;

-- 15. The Maintainability Index by week, from the newest merged-tree run that counted it; NULL is "not measured", never 0.
WITH runs AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, started_at
  FROM `{{project}}.{{dataset}}.test_runs_latest`
  WHERE NOT IFNULL(dirty, FALSE) AND (branch = 'main' OR STARTS_WITH(IFNULL(branch, ''), 'train/')) AND repo = '{{journal_repo}}'
),
metrics AS (
  SELECT r.wk, r.run_id, r.started_at, s.rule, s.value
  FROM runs r JOIN `{{project}}.{{dataset}}.static_findings_latest` s ON s.run_id = r.run_id
  WHERE s.tool = 'eslint' AND s.kind = 'metric' AND s.repo = '{{journal_repo}}'
),
newest AS (SELECT wk, ARRAY_AGG(run_id ORDER BY started_at DESC LIMIT 1)[OFFSET(0)] run_id FROM metrics WHERE rule = 'files-measured' GROUP BY wk)
SELECT w.wk, n.run_id,
       MAX(IF(m.rule = 'mi-mean', m.value, NULL)) mi_mean, MAX(IF(m.rule = 'mi-p10', m.value, NULL)) mi_p10,
       MAX(IF(m.rule = 'mi-min', m.value, NULL)) mi_min, MAX(IF(m.rule = 'files-below-20', m.value, NULL)) below_20,
       MAX(IF(m.rule = 'files-below-10', m.value, NULL)) below_10, MAX(IF(m.rule = 'halstead-volume-mean', m.value, NULL)) volume_mean,
       MAX(IF(m.rule = 'halstead-volume-max', m.value, NULL)) volume_max, MAX(IF(m.rule = 'module-complexity-mean', m.value, NULL)) cc_file_mean,
       MAX(IF(m.rule = 'code-lines-mean', m.value, NULL)) loc_mean, MAX(IF(m.rule = 'files-measured', m.value, NULL)) files_measured
FROM (SELECT DISTINCT wk FROM runs) w LEFT JOIN newest n USING (wk) LEFT JOIN metrics m ON m.run_id = n.run_id
GROUP BY 1, 2 ORDER BY 1;

-- 16. Coupling: the week's 10 tightest pairs; then, over every car, the totals and the Ambulance's pairs; then the totals by week
--     of the pairs whose newest co-change merged in it (a pair changed again moves to its newest week).
WITH weekly AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(last_merged_at, '{{time_zone}}')) wk, file_a, file_b, domain_a, domain_b, cross_domain, cochanges, jaccard
  FROM `{{project}}.{{dataset}}.v_cochange` WHERE repo = '{{journal_repo}}'
)
SELECT * FROM weekly WHERE TRUE
QUALIFY ROW_NUMBER() OVER (PARTITION BY wk ORDER BY jaccard DESC, cochanges DESC, file_a, file_b) <= 10
ORDER BY wk, jaccard DESC, cochanges DESC, file_a, file_b;
SELECT COUNT(*) pairs, COUNTIF(jaccard >= 0.8) tight, COUNTIF(cross_domain) cross_domain,
       ROUND(100 * SAFE_DIVIDE(COUNTIF(cross_domain), COUNT(*)), 1) cross_pct,
       COUNTIF(cross_domain AND jaccard >= 0.5 AND cochanges >= 4) ambulance
FROM `{{project}}.{{dataset}}.v_cochange` WHERE repo = '{{journal_repo}}';
SELECT wk, COUNT(*) pairs, COUNTIF(jaccard >= 0.8) tight, COUNTIF(cross_domain) cross_domain, ROUND(100 * SAFE_DIVIDE(COUNTIF(cross_domain), COUNT(*)), 1) cross_pct
FROM (SELECT FORMAT_DATE('%G-W%V', DATE(last_merged_at, '{{time_zone}}')) wk, jaccard, cross_domain FROM `{{project}}.{{dataset}}.v_cochange` WHERE repo = '{{journal_repo}}')
GROUP BY 1 ORDER BY 1;

-- 17. ESLint's telemetry by week, the first and the last merged-tree run of each: the comment share and the
--     complexity distribution. NULL is "not measured", never 0; a week with no row had no merged-tree run.
WITH runs AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, started_at
  FROM `{{project}}.{{dataset}}.test_runs_latest`
  WHERE NOT IFNULL(dirty, FALSE) AND (branch = 'main' OR STARTS_WITH(IFNULL(branch, ''), 'train/')) AND repo = '{{journal_repo}}'
),
metrics AS (
  SELECT r.wk, r.run_id, r.started_at, s.rule, s.value
  FROM runs r JOIN `{{project}}.{{dataset}}.static_findings_latest` s ON s.run_id = r.run_id
  WHERE s.tool = 'eslint' AND s.kind = 'metric' AND s.repo = '{{journal_repo}}'
),
ends AS (
  SELECT wk, ARRAY_AGG(run_id ORDER BY started_at LIMIT 1)[OFFSET(0)] first_run, ARRAY_AGG(run_id ORDER BY started_at DESC LIMIT 1)[OFFSET(0)] last_run
  FROM metrics WHERE rule = 'files' GROUP BY wk
),
readings AS (SELECT wk, x.reading, x.run_id FROM ends, UNNEST([STRUCT('first' AS reading, first_run AS run_id), STRUCT('last' AS reading, last_run AS run_id)]) x)
SELECT w.wk, e.reading, e.run_id,
       MAX(IF(m.rule = 'comment_share_pct', m.value, NULL)) comment_share_pct, MAX(IF(m.rule = 'comment_share_p90_file', m.value, NULL)) comment_share_p90_file,
       MAX(IF(m.rule = 'files_over_40pct_comments', m.value, NULL)) files_over_40pct_comments, MAX(IF(m.rule = 'type_comment_share_pct', m.value, NULL)) type_comment_share_pct,
       MAX(IF(m.rule = 'complexity-mean', m.value, NULL)) cc_mean, MAX(IF(m.rule = 'complexity-p90', m.value, NULL)) cc_p90, MAX(IF(m.rule = 'complexity-max', m.value, NULL)) cc_max,
       MAX(IF(m.rule = 'cognitive-mean', m.value, NULL)) cog_mean, MAX(IF(m.rule = 'cognitive-p90', m.value, NULL)) cog_p90, MAX(IF(m.rule = 'cognitive-max', m.value, NULL)) cog_max,
       MAX(IF(m.rule = 'functions-measured', m.value, NULL)) functions_measured
FROM (SELECT DISTINCT wk FROM runs) w LEFT JOIN readings e USING (wk) LEFT JOIN metrics m ON m.run_id = e.run_id
GROUP BY 1, 2, 3 ORDER BY 1, 2;

-- 18. Dependency telemetry by week, the first and the last merged-tree run whose deps tool ran: outdated packages
--     by lag, Dependabot's open alerts by severity. A half that was not counted writes no row: NULL, "not measured".
WITH runs AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, started_at
  FROM `{{project}}.{{dataset}}.test_runs_latest`
  WHERE NOT IFNULL(dirty, FALSE) AND (branch = 'main' OR STARTS_WITH(IFNULL(branch, ''), 'train/')) AND repo = '{{journal_repo}}'
),
deps AS (
  SELECT r.wk, r.run_id, r.started_at, s.kind, s.status, s.rule, s.count
  FROM runs r JOIN `{{project}}.{{dataset}}.static_findings_latest` s ON s.run_id = r.run_id
  WHERE s.tool = 'deps' AND s.repo = '{{journal_repo}}'
),
ends AS (
  SELECT wk, ARRAY_AGG(run_id ORDER BY started_at LIMIT 1)[OFFSET(0)] first_run, ARRAY_AGG(run_id ORDER BY started_at DESC LIMIT 1)[OFFSET(0)] last_run
  FROM deps WHERE kind = 'tool' AND status = 'ok' GROUP BY wk
),
readings AS (SELECT wk, x.reading, x.run_id FROM ends, UNNEST([STRUCT('first' AS reading, first_run AS run_id), STRUCT('last' AS reading, last_run AS run_id)]) x)
SELECT w.wk, e.reading, e.run_id,
       SUM(IF(d.rule = 'outdated-major', d.count, NULL)) outdated_major, SUM(IF(d.rule = 'outdated-minor', d.count, NULL)) outdated_minor,
       SUM(IF(d.rule = 'outdated-patch', d.count, NULL)) outdated_patch, SUM(IF(d.rule = 'dependabot-critical', d.count, NULL)) dependabot_critical,
       SUM(IF(d.rule = 'dependabot-high', d.count, NULL)) dependabot_high, SUM(IF(d.rule = 'dependabot-medium', d.count, NULL)) dependabot_medium,
       SUM(IF(d.rule = 'dependabot-low', d.count, NULL)) dependabot_low, SUM(IF(d.rule = 'dependabot-unrated', d.count, NULL)) dependabot_unrated
FROM (SELECT DISTINCT wk FROM runs) w LEFT JOIN readings e USING (wk) LEFT JOIN deps d ON d.run_id = e.run_id AND d.kind = 'rule'
GROUP BY 1, 2, 3 ORDER BY 1, 2;

-- 19. OSV by week, the first and the last merged-tree run whose OSV-Scanner ran: critical and high, those in the
--     lockfile and in the imports, and the drift (found outside what the branch changed).
WITH runs AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, started_at
  FROM `{{project}}.{{dataset}}.test_runs_latest`
  WHERE NOT IFNULL(dirty, FALSE) AND (branch = 'main' OR STARTS_WITH(IFNULL(branch, ''), 'train/')) AND repo = '{{journal_repo}}'
),
osv AS (
  SELECT r.wk, r.run_id, r.started_at, s.kind, s.status, s.rule, s.count, s.value
  FROM runs r JOIN `{{project}}.{{dataset}}.static_findings_latest` s ON s.run_id = r.run_id
  WHERE s.tool = 'osv' AND s.repo = '{{journal_repo}}'
),
ends AS (
  SELECT wk, ARRAY_AGG(run_id ORDER BY started_at LIMIT 1)[OFFSET(0)] first_run, ARRAY_AGG(run_id ORDER BY started_at DESC LIMIT 1)[OFFSET(0)] last_run
  FROM osv WHERE kind = 'tool' AND status = 'ok' GROUP BY wk
),
readings AS (SELECT wk, x.reading, x.run_id FROM ends, UNNEST([STRUCT('first' AS reading, first_run AS run_id), STRUCT('last' AS reading, last_run AS run_id)]) x)
SELECT w.wk, e.reading, e.run_id,
       IF(e.run_id IS NULL, NULL, IFNULL(SUM(IF(o.kind = 'rule' AND o.rule = 'critical', o.count, NULL)), 0)) osv_critical,
       IF(e.run_id IS NULL, NULL, IFNULL(SUM(IF(o.kind = 'rule' AND o.rule = 'high', o.count, NULL)), 0)) osv_high,
       MAX(IF(o.kind = 'metric' AND o.rule = 'vulnerabilities-in-lockfile', o.value, NULL)) in_lockfile,
       MAX(IF(o.kind = 'metric' AND o.rule = 'vulnerabilities-in-imports', o.value, NULL)) in_imports,
       MAX(IF(o.kind = 'metric' AND o.rule = 'vulnerabilities-drift', o.value, NULL)) drift
FROM (SELECT DISTINCT wk FROM runs) w LEFT JOIN readings e USING (wk) LEFT JOIN osv o ON o.run_id = e.run_id
GROUP BY 1, 2, 3 ORDER BY 1, 2;

-- 20. Coverage of changed lines by week: the merged-tree coverage builds, how many measured it, and the first and
--     the last that did. A build with no changed line measured is NULL, never 0 or 100.
WITH builds AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, started_at, coverage_changed_lines_pct, coverage_changed_branches_pct
  FROM `{{project}}.{{dataset}}.test_runs_latest`
  WHERE coverage_build AND NOT IFNULL(dirty, FALSE) AND (branch = 'main' OR STARTS_WITH(IFNULL(branch, ''), 'train/')) AND repo = '{{journal_repo}}'
)
SELECT wk, COUNT(*) builds, COUNT(coverage_changed_lines_pct) measured,
       ARRAY_AGG(IF(coverage_changed_lines_pct IS NULL, NULL, STRUCT(run_id, coverage_changed_lines_pct, coverage_changed_branches_pct)) IGNORE NULLS ORDER BY started_at LIMIT 1)[SAFE_OFFSET(0)] first_reading,
       ARRAY_AGG(IF(coverage_changed_lines_pct IS NULL, NULL, STRUCT(run_id, coverage_changed_lines_pct, coverage_changed_branches_pct)) IGNORE NULLS ORDER BY started_at DESC LIMIT 1)[SAFE_OFFSET(0)] last_reading
FROM builds GROUP BY 1 ORDER BY 1;

-- 21. Availability by week and probe target, then the outages. A week with no run: NULL, never 100%.
SELECT FORMAT_DATE('%G-W%V', period) wk, target, runs, ok_runs, ROUND(availability_pct, 3) availability_pct,
       ROUND(p50_latency_ms) p50_ms, ROUND(p95_latency_ms) p95_ms, outages_restored, ROUND(mttr_min, 1) mttr_min
FROM `{{project}}.{{dataset}}.v_availability` WHERE grain = 'week' AND repo = '{{journal_repo}}' ORDER BY 1, 2;
SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, target, started_at, restored_at, ROUND(duration_min, 1) duration_min, failed_runs, reason
FROM `{{project}}.{{dataset}}.v_incidents` WHERE repo = '{{journal_repo}}' ORDER BY started_at;

-- 22. DORA by week: production deploys, lead time (the week's medians) and the change-failure rate over the
--     train era's releases, with the failed versions and the verdicts still open (`unsettled`).
WITH deploys AS (
  SELECT week, COUNT(*) deploys FROM `{{project}}.{{dataset}}.v_dora_deploys` WHERE week IS NOT NULL AND repo = '{{journal_repo}}' GROUP BY 1
),
lead AS (
  SELECT week, COUNT(DISTINCT IFNULL(FORMAT('i%d', car_issue), FORMAT('p%d', prs[SAFE_OFFSET(0)]))) cars, ANY_VALUE(week_median_commit_h) med_commit_h, ANY_VALUE(week_median_issue_h) med_issue_h
  FROM `{{project}}.{{dataset}}.v_dora_lead_time` WHERE week IS NOT NULL AND repo = '{{journal_repo}}' GROUP BY 1
),
cfr AS (
  SELECT week, ANY_VALUE(releases_week) judged, ANY_VALUE(failed_week) failed, ANY_VALUE(rate_week) rate,
         STRING_AGG(IF(failed, version, NULL), ', ' ORDER BY merged_at) failed_versions, COUNTIF(NOT settled) unsettled
  FROM `{{project}}.{{dataset}}.v_dora_change_failure` WHERE train_era AND week IS NOT NULL AND repo = '{{journal_repo}}' GROUP BY 1
)
SELECT FORMAT_DATE('%G-W%V', d.week) wk, d.deploys, l.cars, ROUND(l.med_commit_h, 1) med_commit_h, ROUND(l.med_issue_h, 1) med_issue_h,
       c.judged, c.failed, ROUND(100 * c.rate, 1) cfr_pct, c.failed_versions, c.unsettled
FROM deploys d LEFT JOIN lead l USING (week) LEFT JOIN cfr c USING (week) ORDER BY 1;

-- 23. Review latency by week and reviewer: reviews started, landed, and the week's median wait and run.
SELECT FORMAT_DATE('%G-W%V', week) wk, reviewer, COUNT(*) reviews, COUNT(run_min) landed,
       ROUND(ANY_VALUE(week_median_wait_min), 1) med_wait_min, ROUND(ANY_VALUE(week_median_run_min), 1) med_run_min
FROM `{{project}}.{{dataset}}.v_review_latency` WHERE repo = '{{journal_repo}}' GROUP BY 1, 2 ORDER BY 1, 2;

-- 24. Cost per car by the week its last PR merged: cars, the priced ones, the total and the median;
--     `unknown_parts` above 0 makes the total a floor.
WITH merged AS (SELECT pr, merged_at FROM `{{project}}.{{dataset}}.cars_latest` WHERE merged_at IS NOT NULL AND repo = '{{journal_repo}}'),
cars AS (
  SELECT TO_JSON_STRING(c.prs) car, ANY_VALUE(c.total_usd) total_usd, ANY_VALUE(c.unknown_parts) unknown_parts, MAX(m.merged_at) merged_at
  FROM `{{project}}.{{dataset}}.v_cost_per_car` c CROSS JOIN UNNEST(c.prs) p JOIN merged m ON m.pr = p
  WHERE c.repo = '{{journal_repo}}' GROUP BY 1
)
SELECT FORMAT_DATE('%G-W%V', DATE(merged_at, '{{time_zone}}')) wk, COUNT(*) cars, COUNT(total_usd) priced, ROUND(SUM(total_usd), 2) total,
       ROUND(APPROX_QUANTILES(total_usd, 2)[OFFSET(1)], 2) med, SUM(unknown_parts) unknown_parts
FROM cars GROUP BY 1 ORDER BY 1;

-- 25. The system's versions: each Rational Trains version's trains, cars and figures, oldest first.
SELECT * EXCEPT (repo) FROM `{{project}}.{{dataset}}.v_rt_versions` WHERE repo = '{{journal_repo}}' ORDER BY first_row_at;

-- 26. Codex by week and series (per car, close-out, grill, ad-hoc), rt#292: runs and cost by billing, the fallbacks, the plan's
--     limits, and the API-equivalent dollars, a fallback's plan attempt added; one with no price for it is `api_unknown`.
--     Cash is every key_usd plus quality/plan-share.mjs's weekly share of the plan.
SELECT FORMAT_DATE('%G-W%V', day) wk, reviewer, scope, COUNT(*) runs,
       COUNTIF(billing = 'subscription') plan_runs, ROUND(SUM(IF(billing = 'subscription', cost_usd, 0)), 2) plan_api_usd,
       COUNTIF(billing = 'platform key') key_runs, ROUND(SUM(IF(billing = 'platform key', cost_usd, 0)), 2) key_usd,
       COUNTIF(billing = 'platform key' AND cost_usd IS NULL) key_unknown, COUNTIF(fallback) fallbacks, COUNTIF(plan_limit_hit) limit_hits,
       ROUND(SUM(IFNULL(cost_usd, 0) + IFNULL(plan_cost_usd, 0)), 2) api_usd,
       COUNTIF(cost_usd IS NULL) + COUNTIF(fallback AND plan_cost_usd IS NULL) api_unknown
FROM `{{project}}.{{dataset}}.review_runs_facts` WHERE reviewer_key = 'codex' AND repo = '{{journal_repo}}' GROUP BY 1, 2, 3 ORDER BY 1, 3, 2;

-- 27. What a car's size does (rt#802): per cap in force and size bin, the tokens, cost, reading, findings, rounds, GO → merged
--     and escapes; car_reverts over settled, the release's hotfixes and reverts apart, open_windows still to come.
SELECT * EXCEPT (repo) FROM `{{project}}.{{dataset}}.v_car_size_effect` WHERE repo = '{{journal_repo}}' ORDER BY max_code_lines, bin_order;

-- 28. Manual steps per release, by kind (rt#959): each train's steps by kind, newest row per step; the target is 0 steps
--     where `allowed` is FALSE, and `unknown` (allowed NULL) is a step written before the kind column.
SELECT * EXCEPT (repo) FROM `{{project}}.{{dataset}}.v_manual_steps_by_kind` WHERE repo = '{{journal_repo}}' ORDER BY train_issue, allowed, kind;

-- 29. Analysis by class (#2589) by week: main's newest run that recorded its classes, a survey left out. `applicable`
--     leaves out the inapplicable alone, and `unmapped` names the classes no tool serves. A week with no such run reads
--     "not measured", its share NULL, never 0.
WITH runs AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, started_at, branch, survey
  FROM `{{project}}.{{dataset}}.test_runs_latest` WHERE NOT IFNULL(dirty, FALSE) AND repo = '{{journal_repo}}'
),
classes AS (
  SELECT r.wk, r.run_id, r.started_at, s.tool class, s.status, RANK() OVER (PARTITION BY r.wk ORDER BY r.started_at DESC, r.run_id DESC) newest
  FROM runs r JOIN `{{project}}.{{dataset}}.static_findings_latest` s ON s.run_id = r.run_id
  WHERE r.branch = 'main' AND NOT IFNULL(r.survey, FALSE) AND s.kind = 'class' AND s.repo = '{{journal_repo}}'
)
SELECT w.wk, MAX(c.run_id) run_id, IF(COUNT(c.class) = 0, 'not measured', 'measured') reading,
       IF(COUNT(c.class) = 0, NULL, COUNTIF(c.status = 'measured')) measured, IF(COUNT(c.class) = 0, NULL, COUNTIF(c.status != 'inapplicable')) applicable,
       ROUND(100 * SAFE_DIVIDE(COUNTIF(c.status = 'measured'), COUNTIF(c.status != 'inapplicable')), 1) measured_pct,
       STRING_AGG(IF(c.status = 'unmapped', c.class, NULL), ', ' ORDER BY c.class) unmapped,
       STRING_AGG(IF(c.status IN ('failed to run', 'out of budget', 'awaiting first reading', 'mapped'), CONCAT(c.class, ' (', c.status, ')'), NULL), ', ' ORDER BY c.class) not_read
FROM (SELECT DISTINCT wk FROM runs) w LEFT JOIN classes c ON c.wk = w.wk AND c.newest = 1
GROUP BY 1 ORDER BY 1;

-- 30. The locked arm (#2598) by the week a car's first PR opened: its bug-fix cars by outcome. `off` is RT_TEST_ONE unset or
--     none; `unknown` has no answer on record, or a none from before its cause was kept. A week with no such car reads
--     "not measured", its counts NULL, never 0.
WITH weeks AS (
  SELECT DISTINCT FORMAT_DATE('%G-W%V', DATE(opened_at, '{{time_zone}}')) wk
  FROM `{{project}}.{{dataset}}.cars_latest` WHERE opened_at IS NOT NULL AND repo = '{{journal_repo}}'
),
locks AS (SELECT DISTINCT car_issue FROM `{{project}}.{{dataset}}.locked_tests_latest` WHERE state = 'locked' AND repo = '{{journal_repo}}'),
arm AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(l.opened_at, '{{time_zone}}')) wk,
         CASE WHEN l.arm_off THEN 'off' WHEN l.author_none THEN IFNULL(l.none_cause, 'unknown') WHEN k.car_issue IS NULL THEN 'unknown' ELSE 'locked' END outcome
  FROM `{{project}}.{{dataset}}.v_locked_tests` l LEFT JOIN locks k ON k.car_issue = l.car_issue
  WHERE l.arm = 'locked' AND l.repo = '{{journal_repo}}'
)
SELECT w.wk, IF(COUNT(a.outcome) = 0, 'not measured', 'measured') reading, NULLIF(COUNT(a.outcome), 0) cars,
       IF(COUNT(a.outcome) = 0, NULL, COUNTIF(a.outcome = 'locked')) locked, IF(COUNT(a.outcome) = 0, NULL, COUNTIF(a.outcome = 'not_reproduced')) not_reproduced,
       IF(COUNT(a.outcome) = 0, NULL, COUNTIF(a.outcome = 'author_none')) answered_none, IF(COUNT(a.outcome) = 0, NULL, COUNTIF(a.outcome = 'off')) off,
       IF(COUNT(a.outcome) = 0, NULL, COUNTIF(a.outcome = 'unknown')) unknown
FROM weeks w LEFT JOIN arm a ON a.wk = w.wk
GROUP BY 1 ORDER BY 1;

-- 31. Mutation testing by week (#2604): the mutants the week's car runs caught and survived, each car branch's newest result per
--     tool, over its changed files alone; the score is the complete samples' together. A week with none reads "not measured", its
--     figures NULL, never 0, and so does the score of a week with no complete sample.
WITH runs AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, started_at, branch
  FROM `{{project}}.{{dataset}}.test_runs_latest` WHERE NOT IFNULL(dirty, FALSE) AND repo = '{{journal_repo}}'
),
results AS (
  SELECT r.wk, r.branch, r.started_at, r.run_id, s.tool,
         MAX(IF(s.rule = 'caught', s.value, NULL)) caught, MAX(IF(s.rule = 'survived', s.value, NULL)) survived, MAX(IF(s.rule = 'complete', s.value, 0)) whole
  FROM runs r JOIN `{{project}}.{{dataset}}.static_findings_latest` s ON s.run_id = r.run_id
  WHERE REGEXP_CONTAINS(IFNULL(r.branch, ''), r'^[a-z]+/[0-9]+(-|$)') AND s.kind = 'metric' AND s.repo = '{{journal_repo}}'
  GROUP BY 1, 2, 3, 4, 5
  HAVING COUNTIF(s.rule IN ('sample:changed', 'baseline:passed')) = 2
),
newest AS (SELECT *, RANK() OVER (PARTITION BY wk, branch, tool ORDER BY started_at DESC, run_id DESC) place FROM results)
SELECT w.wk, IF(COUNT(n.tool) = 0, 'not measured', 'measured') reading, NULLIF(COUNT(DISTINCT n.branch), 0) cars, SUM(n.caught) caught, SUM(n.survived) survived,
       IF(COUNT(n.tool) = 0, NULL, COUNTIF(n.whole = 1)) complete_samples, IF(COUNT(n.tool) = 0, NULL, COUNTIF(n.whole = 0)) incomplete_samples,
       ROUND(100 * SAFE_DIVIDE(SUM(IF(n.whole = 1, n.caught, 0)), SUM(IF(n.whole = 1, n.caught + n.survived, 0))), 1) score_pct
FROM (SELECT DISTINCT wk FROM runs) w LEFT JOIN newest n ON n.wk = w.wk AND n.place = 1
GROUP BY 1 ORDER BY 1;

-- 32. The test time by week (#2855), against RT_TEST_SECONDS_BUDGET: the median, over the week's full, clean runs that passed
--     without coverage, of the summed seconds and the cases of the deployment's own test files. A run counts only with every
--     file's time known: a JUnit row written before 0.8.14 may hold an unknown time as 0 (quality/suite-time.mjs, TIMED_RELEASE).
--     A week with none reads "not measured", its figures NULL, never 0.
WITH runs AS (
  SELECT FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}')) wk, run_id, vitest_seconds,
         verdict = 'PASSED' AND IFNULL(scope, 'full') = 'full' AND NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(survey, FALSE) whole
  FROM `{{project}}.{{dataset}}.test_runs_latest` WHERE NOT IFNULL(dirty, FALSE) AND repo = '{{journal_repo}}'
),
timed AS (
  SELECT r.wk, r.run_id, SUM(f.seconds) seconds, IF(COUNTIF(f.tests IS NULL) = 0, SUM(f.tests), NULL) cases
  FROM runs r JOIN `{{project}}.{{dataset}}.test_files_latest` f ON f.run_id = r.run_id
  WHERE r.whole AND NOT STARTS_WITH(f.path, 'rational-trains/') AND f.repo = '{{journal_repo}}'
  GROUP BY 1, 2
  HAVING COUNTIF(f.seconds IS NULL OR NOT (f.suite IN ('reviewer', 'ci') OR (f.suite = '' AND r.vitest_seconds IS NOT NULL)
    OR REGEXP_CONTAINS(IFNULL(f.rt_version, ''), r'^(0[.]8[.](1[4-9]|[2-9][0-9]|[1-9][0-9][0-9]+)|0[.](9|[1-9][0-9]+)[.][0-9]+|[1-9][0-9]*[.][0-9]+[.][0-9]+)([.]|$)'))) = 0
)
SELECT w.wk, IF(COUNT(t.run_id) = 0, 'not measured', 'measured') reading, NULLIF(COUNT(t.run_id), 0) runs,
       ROUND(APPROX_QUANTILES(t.seconds, 2)[OFFSET(1)]) test_seconds, APPROX_QUANTILES(t.cases, 2)[OFFSET(1)] test_cases
FROM (SELECT DISTINCT wk FROM runs) w LEFT JOIN timed t ON t.wk = w.wk
GROUP BY 1 ORDER BY 1;
