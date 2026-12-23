-- REPORTS, never gates: nothing reads it to decide anything. A car is its issue (a PR with no issue its own); a car of
-- several PRs is one row, its lines summed over its merged PRs. GO: the car's last `status_in_progress` at or before
-- its first PR opened. A figure of one horizon is never averaged with another's; under 5 minutes, no figure.
-- Lines NULL, never 0, until every merged PR has its diff recorded (its commit rows). A car with no recorded effort
-- reads `no effort data`: never folded into a level's bucket.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_railgun` AS
WITH prs AS (
  SELECT repo, pr, car_issue, train_issue, branch, opened_at, merged_at, developer_model, developer_effort, IFNULL(car_issue, -pr) AS car_key
  FROM `{{project}}.{{dataset}}.cars_latest`
),
diff AS (
  SELECT
    repo,
    pr,
    SUM(IF(class = 'code', additions, 0)) AS code_add,
    SUM(IF(class = 'code', deletions, 0)) AS code_del,
    SUM(IF(class = 'tests', additions, 0)) AS tests_add,
    SUM(IF(class = 'tests', deletions, 0)) AS tests_del,
    SUM(IF(class = 'docs', additions, 0)) AS docs_add,
    SUM(IF(class = 'docs', deletions, 0)) AS docs_del
  FROM `{{project}}.{{dataset}}.railgun_lines`
  WHERE kind = 'diff'
  GROUP BY repo, pr
),
fmt AS (
  SELECT
    repo,
    pr,
    SUM(IF(class = 'code', additions, 0)) AS code_add,
    SUM(IF(class = 'code', deletions, 0)) AS code_del,
    SUM(IF(class = 'tests', additions, 0)) AS tests_add,
    SUM(IF(class = 'tests', deletions, 0)) AS tests_del,
    SUM(IF(class = 'docs', additions, 0)) AS docs_add,
    SUM(IF(class = 'docs', deletions, 0)) AS docs_del
  FROM `{{project}}.{{dataset}}.railgun_lines`
  WHERE kind = 'commit' AND format_commit AND IFNULL(parents, 1) <= 1
  GROUP BY repo, pr
),
-- A reformat's deletions in the diff are bounded by the diff's deletions of that file, its additions taken out in the
-- same proportion: a file the car wrote and the reformat then touched keeps its lines. Not in the diff: nothing out.
fmt_path AS (
  SELECT repo, pr, path, SUM(additions) AS fa, SUM(deletions) AS fd
  FROM `{{project}}.{{dataset}}.railgun_lines`
  WHERE kind = 'commit' AND format_commit AND IFNULL(parents, 1) <= 1
  GROUP BY repo, pr, path
),
fmt_out AS (
  SELECT
    repo,
    pr,
    SUM(IF(class = 'code', out_add, 0)) AS code_add,
    SUM(IF(class = 'code', out_del, 0)) AS code_del,
    SUM(IF(class = 'tests', out_add, 0)) AS tests_add,
    SUM(IF(class = 'tests', out_del, 0)) AS tests_del,
    SUM(IF(class = 'docs', out_add, 0)) AS docs_add,
    SUM(IF(class = 'docs', out_del, 0)) AS docs_del
  FROM (
    SELECT
      d.repo,
      d.pr,
      d.class,
      IF(f.fd = 0, LEAST(f.fa, d.additions), LEAST(d.additions, CAST(ROUND(f.fa * LEAST(f.fd, d.deletions) / f.fd) AS INT64))) AS out_add,
      LEAST(f.fd, d.deletions) AS out_del
    FROM `{{project}}.{{dataset}}.railgun_lines` AS d
    JOIN fmt_path AS f ON f.repo = d.repo AND f.pr = d.pr AND f.path = d.path
    WHERE d.kind = 'diff'
  )
  GROUP BY repo, pr
),
commit_count AS (
  SELECT
    c.repo,
    c.pr,
    COUNTIF(c.path IS NULL) AS commits,
    COUNTIF(c.path IS NULL AND IFNULL(c.parents, 1) <= 1 AND c.committed_at > p.opened_at) AS commits_after_open
  FROM `{{project}}.{{dataset}}.car_commits_latest` AS c
  JOIN prs AS p USING (repo, pr)
  GROUP BY c.repo, c.pr
),
-- A reformat after the PR opened is no rework.
commit_lines AS (
  SELECT
    l.repo,
    l.pr,
    SUM(IF(l.class NOT IN ('release', 'copy') AND NOT l.format_commit, l.additions + l.deletions, 0)) AS commit_lines,
    SUM(IF(l.class NOT IN ('release', 'copy') AND NOT l.format_commit AND l.committed_at > p.opened_at, l.additions + l.deletions, 0)) AS rework_lines
  FROM `{{project}}.{{dataset}}.railgun_lines` AS l
  JOIN prs AS p USING (repo, pr)
  WHERE l.kind = 'commit' AND IFNULL(l.parents, 1) <= 1
  GROUP BY l.repo, l.pr
),
cars AS (
  SELECT
    p.repo,
    p.car_key,
    MAX(p.car_issue) AS car_issue,
    MAX(p.train_issue) AS train_issue,
    ARRAY_AGG(p.pr ORDER BY p.opened_at, p.pr) AS prs,
    LOGICAL_OR(STARTS_WITH(IFNULL(p.branch, ''), 'train/')) AS release_pr,
    MIN(p.opened_at) AS pr_opened_at,
    MAX(p.merged_at) AS merged_at,
    COUNTIF(p.merged_at IS NOT NULL) AS prs_merged,
    -- Recorded only with commit rows: the writer sends them after the diff went in whole; diff rows alone may be a cut write.
    COUNTIF(p.merged_at IS NOT NULL AND IFNULL(cc.commits, 0) > 0) AS prs_with_lines,
    COUNTIF(p.merged_at IS NOT NULL AND IFNULL(cc.commits, 0) > 0) AS prs_with_commits,
    SUM(IF(p.merged_at IS NULL, 0, GREATEST(IFNULL(d.code_add, 0) - IFNULL(s.code_add, 0), 0))) AS code_add,
    SUM(IF(p.merged_at IS NULL, 0, GREATEST(IFNULL(d.code_del, 0) - IFNULL(s.code_del, 0), 0))) AS code_del,
    SUM(IF(p.merged_at IS NULL, 0, GREATEST(IFNULL(d.tests_add, 0) - IFNULL(s.tests_add, 0), 0))) AS tests_add,
    SUM(IF(p.merged_at IS NULL, 0, GREATEST(IFNULL(d.tests_del, 0) - IFNULL(s.tests_del, 0), 0))) AS tests_del,
    SUM(IF(p.merged_at IS NULL, 0, GREATEST(IFNULL(d.docs_add, 0) - IFNULL(s.docs_add, 0), 0))) AS docs_add,
    SUM(IF(p.merged_at IS NULL, 0, GREATEST(IFNULL(d.docs_del, 0) - IFNULL(s.docs_del, 0), 0))) AS docs_del,
    SUM(IF(p.merged_at IS NULL, 0, IFNULL(f.code_add, 0) + IFNULL(f.tests_add, 0) + IFNULL(f.docs_add, 0))) AS format_add,
    SUM(IF(p.merged_at IS NULL, 0, IFNULL(f.code_del, 0) + IFNULL(f.tests_del, 0) + IFNULL(f.docs_del, 0))) AS format_del,
    SUM(IF(p.merged_at IS NULL, 0, cc.commits)) AS commits,
    SUM(IF(p.merged_at IS NULL, 0, cc.commits_after_open)) AS commits_after_open,
    SUM(IF(p.merged_at IS NULL, 0, IFNULL(cl.commit_lines, 0))) AS commit_lines,
    SUM(IF(p.merged_at IS NULL, 0, IFNULL(cl.rework_lines, 0))) AS rework_lines,
    -- One model and one level across the car's PRs, or none: a wrong value is worse than a missing one.
    IF(COUNT(DISTINCT p.developer_model) = 1, MAX(p.developer_model), NULL) AS developer_model,
    IF(COUNT(DISTINCT p.developer_effort) = 1, MAX(p.developer_effort), NULL) AS developer_effort
  FROM prs AS p
  LEFT JOIN diff AS d USING (repo, pr)
  LEFT JOIN fmt AS f USING (repo, pr)
  LEFT JOIN fmt_out AS s USING (repo, pr)
  LEFT JOIN commit_count AS cc USING (repo, pr)
  LEFT JOIN commit_lines AS cl USING (repo, pr)
  GROUP BY p.repo, p.car_key
),
go AS (
  SELECT c.repo, c.car_key, MAX(e.ts) AS go_at
  FROM cars AS c
  JOIN `{{project}}.{{dataset}}.car_events_latest` AS e
    ON e.repo = c.repo AND e.stage = 'status_in_progress' AND e.detail = CONCAT('#', CAST(c.car_issue AS STRING)) AND e.ts <= c.pr_opened_at
  GROUP BY c.repo, c.car_key
),
ready AS (
  SELECT g.repo, g.car_key, MIN(e.ts) AS ready_at
  FROM go AS g
  JOIN cars AS c USING (repo, car_key)
  JOIN `{{project}}.{{dataset}}.car_events_latest` AS e
    ON e.repo = c.repo AND e.stage = 'status_ready' AND e.detail = CONCAT('#', CAST(c.car_issue AS STRING)) AND e.ts > g.go_at
  GROUP BY g.repo, g.car_key
),
-- By car and train (none, for a car outside one), never by PR: a car's first turn runs before it has one (#2600). One value across them, or none, as its PRs'.
turns AS (
  SELECT
    repo,
    train_issue,
    car_issue,
    IF(COUNT(DISTINCT model) = 1, MAX(model), NULL) AS turn_model,
    IF(COUNT(DISTINCT effort) = 1, MAX(effort), NULL) AS turn_effort
  FROM `{{project}}.{{dataset}}.turn_usage_latest`
  WHERE executor <> 'command'
  GROUP BY repo, train_issue, car_issue
),
car AS (
  SELECT
    c.* EXCEPT (code_add, code_del, tests_add, tests_del, docs_add, docs_del, format_add, format_del, developer_model, developer_effort),
    COALESCE(c.developer_model, t.turn_model) AS developer_model,
    COALESCE(c.developer_effort, t.turn_effort) AS developer_effort,
    CASE WHEN c.developer_effort IS NOT NULL THEN 'transcript' WHEN t.turn_effort IS NOT NULL THEN 'driver' END AS effort_from,
    g.go_at,
    r.ready_at,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.code_add, NULL) AS code_add,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.code_del, NULL) AS code_del,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.tests_add, NULL) AS tests_add,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.tests_del, NULL) AS tests_del,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.docs_add, NULL) AS docs_add,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.docs_del, NULL) AS docs_del,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.format_add, NULL) AS format_add,
    IF(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.format_del, NULL) AS format_del,
    c.prs_merged > 0 AND c.prs_with_commits = c.prs_merged AS commits_recorded,
    TIMESTAMP_DIFF(c.pr_opened_at, g.go_at, SECOND) AS s_pure,
    TIMESTAMP_DIFF(r.ready_at, g.go_at, SECOND) AS s_net,
    TIMESTAMP_DIFF(c.merged_at, g.go_at, SECOND) AS s_gross,
    TIMESTAMP_DIFF(c.merged_at, c.pr_opened_at, SECOND) AS s_window
  FROM cars AS c
  LEFT JOIN go AS g USING (repo, car_key)
  LEFT JOIN ready AS r USING (repo, car_key)
  LEFT JOIN turns AS t ON t.repo = c.repo AND IFNULL(t.train_issue, 0) = IFNULL(c.train_issue, 0) AND t.car_issue = c.car_issue
)
SELECT
  car_issue,
  prs[OFFSET(0)] AS first_pr,
  prs,
  train_issue,
  release_pr,
  developer_model,
  developer_effort,
  effort_from,
  -- H1 has a GO; H2 only PR timestamps, so its one figure is rg_pr_window. H3 is v_railgun_weeks.
  IF(go_at IS NOT NULL, 'H1', 'H2') AS horizon,
  IFNULL(developer_effort, 'no effort data') AS effort,
  IF(developer_effort IS NULL, IFNULL(developer_model, 'no model data'), CONCAT(IFNULL(developer_model, 'no model data'), ' · ', developer_effort)) AS slice,
  go_at,
  pr_opened_at,
  ready_at,
  merged_at,
  s_pure / 60 AS go_to_pr_min,
  s_net / 60 AS go_to_ready_min,
  s_gross / 60 AS go_to_merged_min,
  s_window / 60 AS pr_to_merged_min,
  prs_merged,
  prs_with_lines,
  code_add,
  code_del,
  tests_add,
  tests_del,
  docs_add,
  docs_del,
  IF(s_pure >= 300, code_add / (s_pure / 3600), NULL) AS rg_pure,
  IF(s_net >= 300, code_add / (s_net / 3600), NULL) AS rg_net,
  IF(s_gross >= 300, (code_add + tests_add) / (s_gross / 3600), NULL) AS rg_gross,
  IF(s_gross >= 300, (code_add + code_del + tests_add + tests_del + docs_add + docs_del) / (s_gross / 3600), NULL) AS churn,
  -- NOT development time (a PR opens after the work is done): comparable only with itself.
  IF(s_window >= 300, (code_add + tests_add) / (s_window / 3600), NULL) AS rg_pr_window,
  IF(commits_recorded, commits, NULL) AS commits,
  IF(commits_recorded, commits_after_open, NULL) AS commits_after_open,
  IF(commits_recorded, rework_lines, NULL) AS rework_lines,
  IF(commits_recorded, commit_lines, NULL) AS commit_lines,
  IF(commits_recorded AND commit_lines > 0, rework_lines / commit_lines, NULL) AS rework,
  code_del > code_add / 2 AS refactor_heavy,
  format_add,
  format_del,
  format_add + format_del > code_add + code_del + tests_add + tests_del + docs_add + docs_del AS format_only,
  repo
FROM car
