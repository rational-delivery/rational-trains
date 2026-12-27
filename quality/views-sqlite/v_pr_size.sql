-- twin of quality/views/v_pr_size.sql 4f3baeacacfc
-- bool: release_pr, recorded, bare_partial, large
-- max_code_lines (#801): the row's cap, else 250 inside pr-size.mjs's legacy window, else NULL.
CREATE VIEW v_pr_size AS
WITH files AS (
  SELECT
    repo,
    pr,
    status = 'renamed' AND additions = 0 AND deletions = 0 AS pure_rename,
    additions + deletions AS changed,
    comment_additions,
    comment_additions + comment_deletions AS comments,
    blank_additions + blank_deletions AS blanks,
    type_comment_additions,
    moved_deletions,
    CASE
      WHEN regexp_contains(path, '^rational-trains/|^rational-trains\.copy$|^rational-trains\.pin$') THEN 'copy'
      WHEN regexp_contains(path, '(^|/)changelog\.d/|(^|/)({{release_files}})$') THEN 'release'
      WHEN regexp_contains(path, '(^|/)(npm-shrinkwrap\.json|bun\.lockb|[^/]*[-.]lock(\.json|\.yaml|\.yml)?)$|\.generated\.[^/]+$|(^|/)dist/') THEN 'generated'
      WHEN regexp_contains(path, '^(docs|\.github)/|\.md$') THEN 'docs'
      WHEN regexp_contains(path, '(^|/)(test|tests|__tests__)/|\.(test|spec)\.[^/]+$') THEN 'tests'
      ELSE 'code'
    END AS class
  FROM car_diffs_latest
),
diff AS (
  SELECT
    repo,
    pr,
    COUNT(*) AS files,
    countif(pure_rename) AS pure_renames,
    SUM(if(class = 'code', changed, 0)) AS code_lines,
    SUM(if(class = 'code', changed - IFNULL(comments + blanks, 0) - IFNULL(moved_deletions, 0), 0)) AS bare_code_lines,
    SUM(if(class = 'code', moved_deletions, 0)) AS moved_code_lines,
    SUM(if(class = 'code', comments, 0)) AS code_comment_lines,
    SUM(if(class = 'code', comment_additions, 0)) AS code_comment_additions,
    SUM(if(class = 'code', blanks, 0)) AS code_blank_lines,
    SUM(if(class = 'code', type_comment_additions, 0)) AS code_type_comment_lines,
    logical_or(class = 'code' AND changed > 0 AND (comments IS NULL OR moved_deletions IS NULL)) AS bare_partial,
    SUM(if(class = 'tests', changed, 0)) AS tests_lines,
    SUM(if(class = 'docs', changed, 0)) AS docs_lines,
    SUM(if(class = 'release', changed, 0)) AS release_lines,
    SUM(if(class = 'generated', changed, 0)) AS generated_lines,
    SUM(if(class = 'copy', changed, 0)) AS copy_lines,
    SUM(if(class != 'copy', changed, 0)) AS total_lines
  FROM files
  GROUP BY repo, pr
),
recorded AS (
  SELECT DISTINCT repo, pr
  FROM car_commits_latest
  WHERE path IS NULL
)
SELECT
  p.pr,
  p.repo,
  p.car_issue,
  p.train_issue,
  p.branch,
  p.opened_at,
  p.merged_at,
  starts_with(IFNULL(p.branch, ''), 'train/') AS release_pr,
  r.pr IS NOT NULL AS recorded,
  if(r.pr IS NULL, NULL, IFNULL(d.files, 0)) AS files,
  if(r.pr IS NULL, NULL, IFNULL(d.pure_renames, 0)) AS pure_renames,
  if(r.pr IS NULL, NULL, IFNULL(d.bare_code_lines, 0)) AS bare_code_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.bare_partial, FALSE)) AS bare_partial,
  if(r.pr IS NULL, NULL, IFNULL(d.moved_code_lines, 0)) AS moved_code_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.code_comment_lines, 0)) AS code_comment_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.code_comment_additions, 0)) AS code_comment_additions,
  if(r.pr IS NULL, NULL, IFNULL(d.code_type_comment_lines, 0)) AS code_type_comment_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.code_blank_lines, 0)) AS code_blank_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.code_lines, 0)) AS code_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.tests_lines, 0)) AS tests_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.docs_lines, 0)) AS docs_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.release_lines, 0)) AS release_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.generated_lines, 0)) AS generated_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.copy_lines, 0)) AS copy_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.total_lines, 0)) AS total_lines,
  p.max_code_lines,
  if(r.pr IS NULL, NULL, IFNULL(d.bare_code_lines, 0) > p.max_code_lines) AS large
FROM (
  SELECT
    *,
    COALESCE(set_max_code_lines, if(merged_at >= unixepoch('2026-10-29 00:00:00+00:00') AND merged_at < unixepoch('2026-11-10 00:00:00+00:00'), 250, NULL)) AS max_code_lines
  FROM cars_latest
) AS p
LEFT JOIN recorded AS r USING (repo, pr)
LEFT JOIN diff AS d USING (repo, pr)
WHERE p.merged_at IS NOT NULL
