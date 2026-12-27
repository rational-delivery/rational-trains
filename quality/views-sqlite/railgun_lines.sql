-- twin of quality/views/railgun_lines.sql b2bde235c70e
-- bool: format_commit
CREATE VIEW railgun_lines AS
SELECT
  *,
  CASE
    WHEN regexp_contains(path, '^rational-trains/|^rational-trains\.copy$|^rational-trains\.pin$') THEN 'copy'
    WHEN regexp_contains(path, '(^|/)changelog\.d/|(^|/)({{release_files}}|npm-shrinkwrap\.json|bun\.lockb|[^/]*[-.]lock(\.json|\.yaml|\.yml)?)$') THEN 'release'
    WHEN regexp_contains(path, '^(docs|\.github)/|\.md$') THEN 'docs'
    WHEN regexp_contains(path, '(^|/)(test|tests|__tests__)/|\.(test|spec)\.[^/]+$') THEN 'tests'
    ELSE 'code'
  END AS class,
  IFNULL(sha IN ('f78851cdab00a8289206030564e3d1c08a5b8197'), FALSE) AS format_commit
FROM (
  SELECT 'diff' AS kind, pr, head, NULL AS sha, NULL AS committed_at, NULL AS parents, path, status, additions, deletions, repo
  FROM car_diffs_latest
  UNION ALL
  SELECT 'commit' AS kind, pr, head, sha, committed_at, parents, path, status, additions, deletions, repo
  FROM car_commits_latest
  WHERE path IS NOT NULL
  UNION ALL
  SELECT 'main' AS kind, NULL AS pr, NULL AS head, sha, committed_at, parents, path, if(previous_path IS NULL, NULL, 'renamed') AS status, additions, deletions, repo
  FROM main_commits_latest
  WHERE path IS NOT NULL
)
