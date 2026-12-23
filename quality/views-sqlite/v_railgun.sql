-- twin of quality/views/v_railgun.sql 683372c89f25
-- bool: release_pr, refactor_heavy, format_only
-- array: prs
CREATE VIEW v_railgun AS
WITH prs AS (
  SELECT repo, pr, car_issue, train_issue, branch, opened_at, merged_at, developer_model, developer_effort, IFNULL(car_issue, -pr) AS car_key
  FROM cars_latest
),
diff AS (
  SELECT
    repo,
    pr,
    SUM(if(class = 'code', additions, 0)) AS code_add,
    SUM(if(class = 'code', deletions, 0)) AS code_del,
    SUM(if(class = 'tests', additions, 0)) AS tests_add,
    SUM(if(class = 'tests', deletions, 0)) AS tests_del,
    SUM(if(class = 'docs', additions, 0)) AS docs_add,
    SUM(if(class = 'docs', deletions, 0)) AS docs_del
  FROM railgun_lines
  WHERE kind = 'diff'
  GROUP BY repo, pr
),
fmt AS (
  SELECT
    repo,
    pr,
    SUM(if(class = 'code', additions, 0)) AS code_add,
    SUM(if(class = 'code', deletions, 0)) AS code_del,
    SUM(if(class = 'tests', additions, 0)) AS tests_add,
    SUM(if(class = 'tests', deletions, 0)) AS tests_del,
    SUM(if(class = 'docs', additions, 0)) AS docs_add,
    SUM(if(class = 'docs', deletions, 0)) AS docs_del
  FROM railgun_lines
  WHERE kind = 'commit' AND format_commit AND IFNULL(parents, 1) <= 1
  GROUP BY repo, pr
),
fmt_path AS (
  SELECT repo, pr, path, SUM(additions) AS fa, SUM(deletions) AS fd
  FROM railgun_lines
  WHERE kind = 'commit' AND format_commit AND IFNULL(parents, 1) <= 1
  GROUP BY repo, pr, path
),
fmt_out AS (
  SELECT
    repo,
    pr,
    SUM(if(class = 'code', out_add, 0)) AS code_add,
    SUM(if(class = 'code', out_del, 0)) AS code_del,
    SUM(if(class = 'tests', out_add, 0)) AS tests_add,
    SUM(if(class = 'tests', out_del, 0)) AS tests_del,
    SUM(if(class = 'docs', out_add, 0)) AS docs_add,
    SUM(if(class = 'docs', out_del, 0)) AS docs_del
  FROM (
    SELECT
      d.repo,
      d.pr,
      d.class,
      if(f.fd = 0, min(f.fa, d.additions), min(d.additions, CAST(round(f.fa * min(f.fd, d.deletions) / CAST(f.fd AS REAL)) AS INTEGER))) AS out_add,
      min(f.fd, d.deletions) AS out_del
    FROM railgun_lines AS d
    JOIN fmt_path AS f ON f.repo = d.repo AND f.pr = d.pr AND f.path = d.path
    WHERE d.kind = 'diff'
  )
  GROUP BY repo, pr
),
commit_count AS (
  SELECT
    c.repo,
    c.pr,
    countif(c.path IS NULL) AS commits,
    countif(c.path IS NULL AND IFNULL(c.parents, 1) <= 1 AND c.committed_at > p.opened_at) AS commits_after_open
  FROM car_commits_latest AS c
  JOIN prs AS p ON p.repo = c.repo AND p.pr = c.pr
  GROUP BY c.repo, c.pr
),
commit_lines AS (
  SELECT
    l.repo,
    l.pr,
    SUM(if(l.class NOT IN ('release', 'copy') AND NOT l.format_commit, l.additions + l.deletions, 0)) AS commit_lines,
    SUM(if(l.class NOT IN ('release', 'copy') AND NOT l.format_commit AND l.committed_at > p.opened_at, l.additions + l.deletions, 0)) AS rework_lines
  FROM railgun_lines AS l
  JOIN prs AS p ON p.repo = l.repo AND p.pr = l.pr
  WHERE l.kind = 'commit' AND IFNULL(l.parents, 1) <= 1
  GROUP BY l.repo, l.pr
),
cars AS (
  SELECT
    p.repo,
    p.car_key,
    MAX(p.car_issue) AS car_issue,
    MAX(p.train_issue) AS train_issue,
    json_group_array(p.pr ORDER BY p.opened_at, p.pr) AS prs,
    logical_or(starts_with(IFNULL(p.branch, ''), 'train/')) AS release_pr,
    MIN(p.opened_at) AS pr_opened_at,
    MAX(p.merged_at) AS merged_at,
    countif(p.merged_at IS NOT NULL) AS prs_merged,
    countif(p.merged_at IS NOT NULL AND IFNULL(cc.commits, 0) > 0) AS prs_with_lines,
    countif(p.merged_at IS NOT NULL AND IFNULL(cc.commits, 0) > 0) AS prs_with_commits,
    SUM(if(p.merged_at IS NULL, 0, max(IFNULL(d.code_add, 0) - IFNULL(s.code_add, 0), 0))) AS code_add,
    SUM(if(p.merged_at IS NULL, 0, max(IFNULL(d.code_del, 0) - IFNULL(s.code_del, 0), 0))) AS code_del,
    SUM(if(p.merged_at IS NULL, 0, max(IFNULL(d.tests_add, 0) - IFNULL(s.tests_add, 0), 0))) AS tests_add,
    SUM(if(p.merged_at IS NULL, 0, max(IFNULL(d.tests_del, 0) - IFNULL(s.tests_del, 0), 0))) AS tests_del,
    SUM(if(p.merged_at IS NULL, 0, max(IFNULL(d.docs_add, 0) - IFNULL(s.docs_add, 0), 0))) AS docs_add,
    SUM(if(p.merged_at IS NULL, 0, max(IFNULL(d.docs_del, 0) - IFNULL(s.docs_del, 0), 0))) AS docs_del,
    SUM(if(p.merged_at IS NULL, 0, IFNULL(f.code_add, 0) + IFNULL(f.tests_add, 0) + IFNULL(f.docs_add, 0))) AS format_add,
    SUM(if(p.merged_at IS NULL, 0, IFNULL(f.code_del, 0) + IFNULL(f.tests_del, 0) + IFNULL(f.docs_del, 0))) AS format_del,
    SUM(if(p.merged_at IS NULL, 0, cc.commits)) AS commits,
    SUM(if(p.merged_at IS NULL, 0, cc.commits_after_open)) AS commits_after_open,
    SUM(if(p.merged_at IS NULL, 0, IFNULL(cl.commit_lines, 0))) AS commit_lines,
    SUM(if(p.merged_at IS NULL, 0, IFNULL(cl.rework_lines, 0))) AS rework_lines,
    if(COUNT(DISTINCT p.developer_model) = 1, MAX(p.developer_model), NULL) AS developer_model,
    if(COUNT(DISTINCT p.developer_effort) = 1, MAX(p.developer_effort), NULL) AS developer_effort
  FROM prs AS p
  LEFT JOIN diff AS d ON d.repo = p.repo AND d.pr = p.pr
  LEFT JOIN fmt AS f ON f.repo = p.repo AND f.pr = p.pr
  LEFT JOIN fmt_out AS s ON s.repo = p.repo AND s.pr = p.pr
  LEFT JOIN commit_count AS cc ON cc.repo = p.repo AND cc.pr = p.pr
  LEFT JOIN commit_lines AS cl ON cl.repo = p.repo AND cl.pr = p.pr
  GROUP BY p.repo, p.car_key
),
go AS (
  SELECT c.repo, c.car_key, MAX(e.ts) AS go_at
  FROM cars AS c
  JOIN car_events_latest AS e
    ON e.repo = c.repo AND e.stage = 'status_in_progress' AND e.detail = '#' || c.car_issue AND e.ts <= c.pr_opened_at
  GROUP BY c.repo, c.car_key
),
ready AS (
  SELECT g.repo, g.car_key, MIN(e.ts) AS ready_at
  FROM go AS g
  JOIN cars AS c ON c.repo = g.repo AND c.car_key = g.car_key
  JOIN car_events_latest AS e
    ON e.repo = c.repo AND e.stage = 'status_ready' AND e.detail = '#' || c.car_issue AND e.ts > g.go_at
  GROUP BY g.repo, g.car_key
),
turns AS (
  SELECT
    repo,
    train_issue,
    car_issue,
    if(COUNT(DISTINCT model) = 1, MAX(model), NULL) AS turn_model,
    if(COUNT(DISTINCT effort) = 1, MAX(effort), NULL) AS turn_effort
  FROM turn_usage_latest
  WHERE executor <> 'command'
  GROUP BY repo, train_issue, car_issue
),
car AS (
  SELECT
    c.repo,
    c.car_key,
    c.car_issue,
    c.train_issue,
    c.prs,
    c.release_pr,
    c.pr_opened_at,
    c.merged_at,
    c.prs_merged,
    c.prs_with_lines,
    c.prs_with_commits,
    c.commits,
    c.commits_after_open,
    c.commit_lines,
    c.rework_lines,
    COALESCE(c.developer_model, t.turn_model) AS developer_model,
    COALESCE(c.developer_effort, t.turn_effort) AS developer_effort,
    CASE WHEN c.developer_effort IS NOT NULL THEN 'transcript' WHEN t.turn_effort IS NOT NULL THEN 'driver' END AS effort_from,
    g.go_at,
    r.ready_at,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.code_add, NULL) AS code_add,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.code_del, NULL) AS code_del,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.tests_add, NULL) AS tests_add,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.tests_del, NULL) AS tests_del,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.docs_add, NULL) AS docs_add,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.docs_del, NULL) AS docs_del,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.format_add, NULL) AS format_add,
    if(c.prs_merged > 0 AND c.prs_with_lines = c.prs_merged, c.format_del, NULL) AS format_del,
    c.prs_merged > 0 AND c.prs_with_commits = c.prs_merged AS commits_recorded,
    CAST(c.pr_opened_at - g.go_at AS INTEGER) AS s_pure,
    CAST(r.ready_at - g.go_at AS INTEGER) AS s_net,
    CAST(c.merged_at - g.go_at AS INTEGER) AS s_gross,
    CAST(c.merged_at - c.pr_opened_at AS INTEGER) AS s_window
  FROM cars AS c
  LEFT JOIN go AS g ON g.repo = c.repo AND g.car_key = c.car_key
  LEFT JOIN ready AS r ON r.repo = c.repo AND r.car_key = c.car_key
  LEFT JOIN turns AS t ON t.repo = c.repo AND IFNULL(t.train_issue, 0) = IFNULL(c.train_issue, 0) AND t.car_issue = c.car_issue
)
SELECT
  car_issue,
  json_extract(prs, '$[0]') AS first_pr,
  prs,
  train_issue,
  release_pr,
  developer_model,
  developer_effort,
  effort_from,
  if(go_at IS NOT NULL, 'H1', 'H2') AS horizon,
  IFNULL(developer_effort, 'no effort data') AS effort,
  if(developer_effort IS NULL, IFNULL(developer_model, 'no model data'), IFNULL(developer_model, 'no model data') || ' · ' || developer_effort) AS slice,
  go_at,
  pr_opened_at,
  ready_at,
  merged_at,
  s_pure / 60.0 AS go_to_pr_min,
  s_net / 60.0 AS go_to_ready_min,
  s_gross / 60.0 AS go_to_merged_min,
  s_window / 60.0 AS pr_to_merged_min,
  prs_merged,
  prs_with_lines,
  code_add,
  code_del,
  tests_add,
  tests_del,
  docs_add,
  docs_del,
  if(s_pure >= 300, code_add / (s_pure / 3600.0), NULL) AS rg_pure,
  if(s_net >= 300, code_add / (s_net / 3600.0), NULL) AS rg_net,
  if(s_gross >= 300, (code_add + tests_add) / (s_gross / 3600.0), NULL) AS rg_gross,
  if(s_gross >= 300, (code_add + code_del + tests_add + tests_del + docs_add + docs_del) / (s_gross / 3600.0), NULL) AS churn,
  if(s_window >= 300, (code_add + tests_add) / (s_window / 3600.0), NULL) AS rg_pr_window,
  if(commits_recorded, commits, NULL) AS commits,
  if(commits_recorded, commits_after_open, NULL) AS commits_after_open,
  if(commits_recorded, rework_lines, NULL) AS rework_lines,
  if(commits_recorded, commit_lines, NULL) AS commit_lines,
  if(commits_recorded AND commit_lines > 0, rework_lines / CAST(commit_lines AS REAL), NULL) AS rework,
  code_del > code_add / 2.0 AS refactor_heavy,
  format_add,
  format_del,
  format_add + format_del > code_add + code_del + tests_add + tests_del + docs_add + docs_del AS format_only,
  repo
FROM car
