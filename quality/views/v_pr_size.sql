-- bare_code_lines: code lines (added + deleted) less comment, blank and moved-deleted lines (a move counts once).
-- bare_partial: a code file with changed lines has no counts (no patch), so bare_code_lines counts it whole.
-- The classes, first match wins; pr-size.mjs sizeClassesOf mirrors them in the same order (pr-size-1254.test.mjs).
-- The release names are the product's release files by their last part (release-files.mjs), as the twin's (#1973).
-- Unlike railgun_lines, generated files are apart from code and release: a size is what a developer wrote.
-- copy: a product's copy of the system, its record and its pin, in no count and not in total_lines: rt#407.
-- Lines are NULL, never 0, until the PR's diff is recorded (its commit rows). large: over max_code_lines bare code
-- lines; nothing blocks on it. max_code_lines (#801): the cap the car report applied, its row's set_max_code_lines,
-- else 250 for a car merged while 250 was the only cap (pr-size.mjs LEGACY_CAP_FROM, LEGACY_CAP_UNTIL), else NULL,
-- and so is large: never today's setting.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_pr_size` AS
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
      WHEN REGEXP_CONTAINS(path, r'^rational-trains/|^rational-trains\.copy$|^rational-trains\.pin$') THEN 'copy'
      WHEN REGEXP_CONTAINS(path, r'(^|/)changelog\.d/|(^|/)({{release_files}})$') THEN 'release'
      WHEN REGEXP_CONTAINS(path, r'(^|/)(npm-shrinkwrap\.json|bun\.lockb|[^/]*[-.]lock(\.json|\.yaml|\.yml)?)$|\.generated\.[^/]+$|(^|/)dist/') THEN 'generated'
      WHEN REGEXP_CONTAINS(path, r'^(docs|\.github)/|\.md$') THEN 'docs'
      WHEN REGEXP_CONTAINS(path, r'(^|/)(test|tests|__tests__)/|\.(test|spec)\.[^/]+$') THEN 'tests'
      ELSE 'code'
    END AS class
  FROM `{{project}}.{{dataset}}.car_diffs_latest`
),
diff AS (
  SELECT
    repo,
    pr,
    COUNT(*) AS files,
    COUNTIF(pure_rename) AS pure_renames,
    SUM(IF(class = 'code', changed, 0)) AS code_lines,
    SUM(IF(class = 'code', changed - IFNULL(comments + blanks, 0) - IFNULL(moved_deletions, 0), 0)) AS bare_code_lines,
    SUM(IF(class = 'code', moved_deletions, 0)) AS moved_code_lines,
    SUM(IF(class = 'code', comments, 0)) AS code_comment_lines,
    SUM(IF(class = 'code', comment_additions, 0)) AS code_comment_additions,
    SUM(IF(class = 'code', blanks, 0)) AS code_blank_lines,
    SUM(IF(class = 'code', type_comment_additions, 0)) AS code_type_comment_lines,
    LOGICAL_OR(class = 'code' AND changed > 0 AND (comments IS NULL OR moved_deletions IS NULL)) AS bare_partial,
    SUM(IF(class = 'tests', changed, 0)) AS tests_lines,
    SUM(IF(class = 'docs', changed, 0)) AS docs_lines,
    SUM(IF(class = 'release', changed, 0)) AS release_lines,
    SUM(IF(class = 'generated', changed, 0)) AS generated_lines,
    SUM(IF(class = 'copy', changed, 0)) AS copy_lines,
    SUM(IF(class != 'copy', changed, 0)) AS total_lines
  FROM files
  GROUP BY repo, pr
),
recorded AS (
  SELECT DISTINCT repo, pr
  FROM `{{project}}.{{dataset}}.car_commits_latest`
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
  STARTS_WITH(IFNULL(p.branch, ''), 'train/') AS release_pr,
  r.pr IS NOT NULL AS recorded,
  IF(r.pr IS NULL, NULL, IFNULL(d.files, 0)) AS files,
  IF(r.pr IS NULL, NULL, IFNULL(d.pure_renames, 0)) AS pure_renames,
  IF(r.pr IS NULL, NULL, IFNULL(d.bare_code_lines, 0)) AS bare_code_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.bare_partial, FALSE)) AS bare_partial,
  IF(r.pr IS NULL, NULL, IFNULL(d.moved_code_lines, 0)) AS moved_code_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.code_comment_lines, 0)) AS code_comment_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.code_comment_additions, 0)) AS code_comment_additions,
  IF(r.pr IS NULL, NULL, IFNULL(d.code_type_comment_lines, 0)) AS code_type_comment_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.code_blank_lines, 0)) AS code_blank_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.code_lines, 0)) AS code_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.tests_lines, 0)) AS tests_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.docs_lines, 0)) AS docs_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.release_lines, 0)) AS release_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.generated_lines, 0)) AS generated_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.copy_lines, 0)) AS copy_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.total_lines, 0)) AS total_lines,
  p.max_code_lines,
  IF(r.pr IS NULL, NULL, IFNULL(d.bare_code_lines, 0) > p.max_code_lines) AS large
FROM (
  SELECT
    *,
    COALESCE(set_max_code_lines, IF(merged_at >= TIMESTAMP '2026-10-29 00:00:00+00' AND merged_at < TIMESTAMP '2026-11-10 00:00:00+00', 250, NULL)) AS max_code_lines
  FROM `{{project}}.{{dataset}}.cars_latest`
) AS p
LEFT JOIN recorded AS r USING (repo, pr)
LEFT JOIN diff AS d USING (repo, pr)
WHERE p.merged_at IS NOT NULL
