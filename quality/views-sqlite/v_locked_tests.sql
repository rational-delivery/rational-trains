-- twin of quality/views/v_locked_tests.sql 010c29b90037
-- bool: blocked, author_none, arm_off, in_production, settled, escaped
CREATE VIEW v_locked_tests AS
WITH prs AS (
  SELECT repo, pr, car_issue, train_issue, version, opened_at, merged_at, set_bug_fix, set_locked_test
  FROM cars_latest
  WHERE car_issue IS NOT NULL AND NOT starts_with(IFNULL(branch, ''), 'train/')
),
fix AS (
  SELECT repo, car_issue
  FROM prs
  GROUP BY repo, car_issue
  HAVING logical_or(IFNULL(set_bug_fix, FALSE))
),
authored AS (
  SELECT DISTINCT repo, car_issue, "commit"
  FROM locked_tests_latest
  WHERE "commit" IS NOT NULL AND state = 'locked' AND IFNULL(harness, '') != 'owner'
),
answers AS (
  SELECT
    repo,
    car_issue,
    COUNT(DISTINCT if(state = 'locked' AND revision > 1, revision, NULL)) AS revisions,
    COUNT(DISTINCT if(state = 'kept', revision, NULL)) AS keeps,
    MAX(if(revision = 1 AND state = 'locked', recorded_at, NULL)) AS locked_at
  FROM locked_tests_latest
  GROUP BY repo, car_issue
),
nones AS (
  SELECT
    n.repo,
    n.car_issue,
    n.none_cause,
    n.reason,
    IFNULL(n.none_cause IN ('unset', 'disabled'), starts_with(IFNULL(n.reason, ''), 'RT_TEST_ONE is unset') OR starts_with(IFNULL(n.reason, ''), 'RT_TEST_ONE=none')) AS arm_off
  FROM locked_tests_latest AS n
  JOIN answers AS a ON a.repo = n.repo AND a.car_issue = n.car_issue
  WHERE n.revision = 1 AND n.state = 'none' AND (a.locked_at IS NULL OR n.recorded_at > a.locked_at)
),
flags AS (
  SELECT
    f.repo,
    f.car_issue,
    COUNT(DISTINCT e.event_id) AS flags,
    logical_or(starts_with(IFNULL(e.detail, ''), 'locked test contested three times')) AS contested
  FROM fix AS f
  JOIN car_events_latest AS e
    ON e.repo = f.repo AND e.stage = 'test_flagged' AND starts_with(e.event_id, CONCAT(CAST(f.car_issue AS TEXT), ':test_flagged:'))
  GROUP BY f.repo, f.car_issue
),
handed AS (
  SELECT repo, pr, logical_or(starts_with(IFNULL(detail, ''), 'blocked')) AS blocked
  FROM car_events_latest
  WHERE stage = 'handed_back' AND pr IS NOT NULL
  GROUP BY repo, pr
),
edits AS (
  SELECT
    p.repo,
    p.pr,
    SUM(if(l.class = 'tests' AND IFNULL(l.parents, 1) <= 1 AND a."commit" IS NULL, l.additions, 0)) AS added,
    SUM(if(l.class = 'tests' AND IFNULL(l.parents, 1) <= 1 AND a."commit" IS NULL, l.deletions, 0)) AS deleted
  FROM prs AS p
  LEFT JOIN railgun_lines AS l ON l.repo = p.repo AND l.pr = p.pr AND l.kind = 'commit'
  LEFT JOIN authored AS a ON a.repo = p.repo AND a.car_issue = p.car_issue AND a."commit" = l.sha
  GROUP BY p.repo, p.pr
),
rv AS (
  SELECT repo, pr, MAX(round) AS rounds
  FROM review_runs_latest
  WHERE round IS NOT NULL AND pr IS NOT NULL
  GROUP BY repo, pr
),
found AS (
  SELECT p.repo, p.car_issue, COUNT(DISTINCT IFNULL(f.finding_key, CONCAT(CAST(f.pr AS TEXT), ':', f.head, ':', f.finding_id))) AS real_findings
  FROM prs AS p
  JOIN findings_latest AS f ON f.repo = p.repo AND f.pr = p.pr
  WHERE f.verdict = 'real' AND f.kind = 'kept' AND f.round IS NOT NULL
  GROUP BY p.repo, p.car_issue
),
non_product AS (
  SELECT d.repo, d.pr
  FROM railgun_lines AS d
  JOIN (SELECT DISTINCT repo, pr, head FROM car_commits_latest WHERE path IS NULL) AS c
    ON c.repo = d.repo AND c.pr = d.pr AND c.head = d.head
  WHERE d.kind = 'diff'
  GROUP BY d.repo, d.pr
  HAVING logical_and(
    d.class = 'copy'
    OR (d.class = 'release' AND NOT regexp_contains(d.path, '(npm-shrinkwrap\.json|bun\.lockb|[-.]lock(\.json|\.yaml|\.yml)?)$'))
    OR regexp_contains(d.path, '^rational-trains\.product\.conf$|^\.github/ISSUE_TEMPLATE/(autopilot-train|ambulance-train|train-close-out)\.md$|^docs/|^scripts/primary-busy\.sh$')
  )
),
live AS (
  SELECT
    c.repo,
    c.pr,
    c.car_issue,
    c.branch,
    starts_with(IFNULL(c.branch, ''), 'train/') AS train_branch,
    c.merged_at,
    MIN(if(e.stage = 'live' AND ends_with(e.detail, '{{production_mark}}'), e.ts, NULL)) AS live_app,
    MIN(if(e.stage = 'production_verified' AND NOT ends_with(IFNULL(e.detail, ''), ': no production'), e.ts, NULL)) AS verified_at,
    MIN(if(e.stage = 'published', e.ts, NULL)) AS published_at,
    IFNULL(logical_or(e.stage = 'production_verified' AND ends_with(IFNULL(e.detail, ''), ': no production')), FALSE) AS no_production
  FROM cars_latest AS c
  LEFT JOIN car_events_latest AS e ON e.repo = c.repo AND e.pr = c.pr AND e.stage IN ('live', 'production_verified', 'published')
  WHERE c.version IS NOT NULL AND c.merged_at IS NOT NULL
  GROUP BY c.repo, c.pr, c.car_issue, c.branch, c.merged_at
),
releases AS (
  SELECT
    l.*,
    if(l.no_production AND l.published_at IS NULL, NULL, COALESCE(l.live_app, l.verified_at, l.published_at)) AS production_at,
    l.published_at IS NOT NULL AND COALESCE(l.live_app, l.verified_at) IS NULL AS by_publication,
    NOT l.train_branch AND t.kind IS NULL AS hotfix
  FROM live AS l
  LEFT JOIN trains_latest AS t ON t.repo = l.repo AND t.train_issue = l.car_issue
),
followed AS (
  SELECT
    k.repo,
    k.pr,
    MIN(if(n.hotfix, NULL, n.production_at)) AS next_vehicle_at,
    MIN(if(n.hotfix AND IFNULL(regexp_contains(n.branch, '^(fix|hotfix)/'), TRUE) AND np.pr IS NULL, n.production_at, NULL)) AS hotfix_at
  FROM releases AS k
  JOIN releases AS n ON n.repo = k.repo AND n.merged_at > k.merged_at AND n.production_at >= k.production_at
  LEFT JOIN non_product AS np ON np.repo = n.repo AND np.pr = n.pr
  WHERE k.by_publication
  GROUP BY k.repo, k.pr
),
last_train AS (
  SELECT repo, MAX(merged_at) AS merged_at
  FROM releases
  WHERE train_branch
  GROUP BY repo
),
shipped AS (
  SELECT p.repo, p.pr, r.pr AS release_pr, r.merged_at AS released_at, r.production_at, r.by_publication, ROW_NUMBER() OVER (PARTITION BY p.repo, p.pr ORDER BY r.merged_at) AS rn
  FROM prs AS p
  JOIN releases AS r
    ON r.repo = p.repo
    AND (r.pr = p.pr OR (p.version IS NULL AND r.car_issue = p.train_issue AND r.train_branch AND r.merged_at >= p.merged_at))
  WHERE p.merged_at IS NOT NULL
),
reverted AS (
  SELECT repo, pr, MIN(committed_at) AS reverted_at
  FROM (
    SELECT repo, committed_at, CAST(COALESCE(regexp_extract(subject, '^Revert "Merge pull request #(\d+) '), regexp_extract(subject, '^Merge pull request #\d+ from [^/ ]+/revert-(\d+)-')) AS INTEGER) AS pr
    FROM main_commits_latest
    WHERE path IS NULL
  )
  WHERE pr IS NOT NULL
  GROUP BY repo, pr
),
outcome AS (
  SELECT
    s.repo,
    s.pr,
    s.production_at,
    IFNULL(v.reverted_at >= s.production_at, FALSE) OR IFNULL(rr.reverted_at >= s.production_at, FALSE) OR IFNULL(f.hotfix_at < f.next_vehicle_at, f.hotfix_at IS NOT NULL) AS escaped,
    if(s.by_publication, f.pr IS NOT NULL, IFNULL(t.merged_at > s.released_at, FALSE)) AS closed
  FROM shipped AS s
  LEFT JOIN reverted AS v ON v.repo = s.repo AND v.pr = s.pr
  LEFT JOIN reverted AS rr ON s.by_publication AND rr.repo = s.repo AND rr.pr = s.release_pr
  LEFT JOIN followed AS f ON f.repo = s.repo AND f.pr = s.release_pr
  LEFT JOIN last_train AS t ON t.repo = s.repo
  WHERE s.rn = 1
),
car AS (
  SELECT
    p.repo,
    p.car_issue,
    MAX(p.train_issue) AS train_issue,
    MAX(p.set_locked_test) AS arm,
    COUNT(*) AS prs,
    MIN(p.opened_at) AS opened_at,
    MAX(p.merged_at) AS merged_at,
    countif(p.merged_at IS NOT NULL) AS merged_prs,
    countif(p.merged_at IS NOT NULL AND NOT IFNULL(s.recorded, FALSE)) AS unread_prs,
    SUM(if(p.merged_at IS NULL, 0, d.added)) AS test_lines_added,
    SUM(if(p.merged_at IS NULL, 0, d.deleted)) AS test_lines_deleted,
    logical_or(IFNULL(h.blocked, FALSE)) AS handed_blocked,
    if(countif(rv.rounds IS NOT NULL) = 0, NULL, MAX(rv.rounds)) AS rounds,
    if(countif(p.merged_at IS NOT NULL AND s.code_lines IS NULL) = 0, SUM(if(p.merged_at IS NULL, 0, s.code_lines)), NULL) AS code_lines,
    if(countif(p.merged_at IS NOT NULL AND o.production_at IS NULL) = 0, MAX(o.production_at), NULL) AS production_at,
    IFNULL(logical_or(o.escaped), FALSE) AS escaped,
    IFNULL(logical_and(o.closed), FALSE) AS closed,
    if(countif(cc.api_price_usd IS NULL) = 0, SUM(cc.api_price_usd), NULL) AS api_price_usd,
    if(countif(cc.recorded_at IS NULL OR cc.test_author_cost_usd IS NULL) = 0, SUM(cc.test_author_cost_usd), NULL) AS test_author_cost_usd
  FROM prs AS p
  JOIN fix AS f ON f.repo = p.repo AND f.car_issue = p.car_issue
  LEFT JOIN edits AS d ON d.repo = p.repo AND d.pr = p.pr
  LEFT JOIN handed AS h ON h.repo = p.repo AND h.pr = p.pr
  LEFT JOIN rv ON rv.repo = p.repo AND rv.pr = p.pr
  LEFT JOIN v_pr_size AS s ON s.repo = p.repo AND s.pr = p.pr
  LEFT JOIN outcome AS o ON o.repo = p.repo AND o.pr = p.pr
  LEFT JOIN car_costs_latest AS cc ON cc.repo = p.repo AND cc.pr = p.pr
  GROUP BY p.repo, p.car_issue
)
SELECT
  c.car_issue,
  c.train_issue,
  c.arm,
  c.prs,
  c.opened_at,
  c.merged_at,
  c.merged_at IS NULL AND (IFNULL(fl.contested, FALSE) OR c.handed_blocked) AS blocked,
  if(c.merged_prs > 0 AND c.unread_prs = 0, c.test_lines_added, NULL) AS test_lines_added,
  if(c.merged_prs > 0 AND c.unread_prs = 0, c.test_lines_deleted, NULL) AS test_lines_deleted,
  IFNULL(fl.flags, 0) AS flags,
  IFNULL(an.revisions, 0) AS revisions,
  IFNULL(an.keeps, 0) AS keeps,
  IFNULL(NOT nn.arm_off, FALSE) AS author_none,
  IFNULL(nn.arm_off, FALSE) AS arm_off,
  nn.none_cause,
  nn.reason AS none_reason,
  c.rounds,
  if(c.merged_prs > 0, IFNULL(fd.real_findings, 0), NULL) AS real_findings,
  if(c.merged_prs > 0, c.code_lines, NULL) AS code_lines,
  if(c.merged_prs > 0 AND c.code_lines > 0, 100.0 * IFNULL(fd.real_findings, 0) / c.code_lines, NULL) AS real_per_100_lines,
  c.merged_prs > 0 AND c.production_at IS NOT NULL AS in_production,
  c.merged_prs > 0 AND c.production_at IS NOT NULL AND (c.escaped OR c.closed) AS settled,
  c.merged_prs > 0 AND c.production_at IS NOT NULL AND c.escaped AS escaped,
  c.api_price_usd,
  c.test_author_cost_usd,
  r.go_to_ready_min,
  c.repo
FROM car AS c
LEFT JOIN flags AS fl ON fl.repo = c.repo AND fl.car_issue = c.car_issue
LEFT JOIN answers AS an ON an.repo = c.repo AND an.car_issue = c.car_issue
LEFT JOIN nones AS nn ON nn.repo = c.repo AND nn.car_issue = c.car_issue
LEFT JOIN found AS fd ON fd.repo = c.repo AND fd.car_issue = c.car_issue
LEFT JOIN v_railgun AS r ON r.repo = c.repo AND r.car_issue = c.car_issue AND NOT r.release_pr
