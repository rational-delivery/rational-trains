-- THE path classifier, first match wins; railgun.mjs pathClassesOf mirrors it in the same order (railgun-1084.test.mjs).
-- The release names are the product's release files by their last part (release-files.mjs), as the twin's (#1973).
-- format_commit: the shas of .git-blame-ignore-revs in its order (railgun.mjs formatCommits; the same test holds them).
-- A change here changes every figure back to the first row: the rows are raw, nothing is backfilled.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.railgun_lines` AS
SELECT
  *,
  CASE
    WHEN REGEXP_CONTAINS(path, r'^rational-trains/|^rational-trains\.copy$|^rational-trains\.pin$') THEN 'copy'
    WHEN REGEXP_CONTAINS(path, r'(^|/)changelog\.d/|(^|/)({{release_files}}|npm-shrinkwrap\.json|bun\.lockb|[^/]*[-.]lock(\.json|\.yaml|\.yml)?)$') THEN 'release'
    WHEN REGEXP_CONTAINS(path, r'^(docs|\.github)/|\.md$') THEN 'docs'
    WHEN REGEXP_CONTAINS(path, r'(^|/)(test|tests|__tests__)/|\.(test|spec)\.[^/]+$') THEN 'tests'
    ELSE 'code'
  END AS class,
  IFNULL(sha IN UNNEST(ARRAY<STRING>['f78851cdab00a8289206030564e3d1c08a5b8197']), FALSE) AS format_commit
FROM (
  SELECT 'diff' AS kind, pr, head, CAST(NULL AS STRING) AS sha, CAST(NULL AS TIMESTAMP) AS committed_at, CAST(NULL AS INT64) AS parents, path, status, additions, deletions, repo
  FROM `{{project}}.{{dataset}}.car_diffs_latest`
  UNION ALL
  SELECT 'commit' AS kind, pr, head, sha, committed_at, parents, path, status, additions, deletions, repo
  FROM `{{project}}.{{dataset}}.car_commits_latest`
  WHERE path IS NOT NULL
  UNION ALL
  SELECT 'main' AS kind, CAST(NULL AS INT64) AS pr, CAST(NULL AS STRING) AS head, sha, committed_at, parents, path, IF(previous_path IS NULL, CAST(NULL AS STRING), 'renamed') AS status, additions, deletions, repo
  FROM `{{project}}.{{dataset}}.main_commits_latest`
  WHERE path IS NOT NULL
)
