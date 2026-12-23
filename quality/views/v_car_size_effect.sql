-- REPORTS, never gates (#802): what a car's size does to reading, findings, cost, time and escapes. A car is its issue
-- (a PR with no issue its own), its merged PRs other than a release; its size the bare code lines v_pr_size counts,
-- summed, NULL until every PR's diff is recorded (bin `unknown`). One row per repository, cap in force (v_pr_size's
-- max_code_lines, the largest of the car's PRs'; NULL before any cap was recorded) and bin.
-- dev_tokens: car_costs' four session columns summed over the car's PRs; review_tokens: its own rounds' input and output
-- (a train-level review is no car's). Every figure is over the cars that have it (the cars_with_ columns count them),
-- and a per-line figure over the cars that have both parts: never a partial sum read as a whole. GO as v_railgun reads it.
-- A release reached production at its product-marked live, else its production_verified (the first product's unmarked
-- app live is not read here: its verification stands in, minutes later), else its publication on the public source (#2607),
-- which a `: no production` release may have. by_publication: its followers count only once published at or after it, by
-- their own moment, and any of them closes its window; every other release's follow it by their merge, as before.
-- Escapes: car_reverts, the car's own PR reverted on main at or after its release reached production. A release reverted
-- whole, or followed by a remediation hotfix before the next vehicle (v_dora_change_failure's rule), is its release's:
-- release_reverted_cars and release_hotfix_cars count the cars it carried, never a defect of each. Of in_production,
-- settled is a closed window (a later vehicle released, or a failure); open_windows is the rest, a verdict still to come.
-- A follower that changes nothing of the product remedies nothing: v_dora_change_failure's non_product (#873).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_car_size_effect` AS
WITH prs AS (
  SELECT c.repo, c.pr, IFNULL(c.car_issue, -c.pr) AS car_key, c.car_issue, c.train_issue, c.version, c.opened_at, c.merged_at, s.bare_code_lines, s.max_code_lines
  FROM `{{project}}.{{dataset}}.cars_latest` AS c
  LEFT JOIN `{{project}}.{{dataset}}.v_pr_size` AS s USING (repo, pr)
  WHERE c.merged_at IS NOT NULL AND NOT STARTS_WITH(IFNULL(c.branch, ''), 'train/')
),
rv AS (
  SELECT
    repo,
    pr,
    COUNT(*) AS reviews,
    MAX(round) AS rounds,
    SUM(verified_real) AS real_findings,
    SUM(IF(changed_read IS NULL OR changed_files IS NULL, NULL, changed_read)) AS changed_read,
    SUM(IF(changed_read IS NULL OR changed_files IS NULL, NULL, changed_files)) AS changed_files,
    IF(COUNTIF(tokens_input IS NULL OR tokens_output IS NULL) = 0, SUM(tokens_input + tokens_output), NULL) AS review_tokens
  FROM `{{project}}.{{dataset}}.review_runs_latest`
  WHERE round IS NOT NULL AND pr IS NOT NULL
  GROUP BY repo, pr
),
live AS (
  SELECT
    repo,
    pr,
    MIN(IF(stage = 'live' AND ENDS_WITH(detail, ' (production)'), ts, NULL)) AS live_app,
    MIN(IF(stage = 'production_verified' AND NOT ENDS_WITH(IFNULL(detail, ''), ': no production'), ts, NULL)) AS verified_at,
    MIN(IF(stage = 'published', ts, NULL)) AS published_at,
    LOGICAL_OR(stage = 'production_verified' AND ENDS_WITH(IFNULL(detail, ''), ': no production')) AS no_production
  FROM `{{project}}.{{dataset}}.car_events_latest`
  WHERE pr IS NOT NULL AND stage IN ('live', 'production_verified', 'published')
  GROUP BY repo, pr
),
non_product AS (
  SELECT d.repo, d.pr
  FROM `{{project}}.{{dataset}}.railgun_lines` AS d
  JOIN (SELECT DISTINCT repo, pr, head FROM `{{project}}.{{dataset}}.car_commits_latest` WHERE path IS NULL) AS c
    ON c.repo = d.repo AND c.pr = d.pr AND c.head = d.head
  WHERE d.kind = 'diff'
  GROUP BY d.repo, d.pr
  HAVING LOGICAL_AND(
    d.class = 'copy'
    OR (d.class = 'release' AND NOT REGEXP_CONTAINS(d.path, r'(npm-shrinkwrap\.json|bun\.lockb|[-.]lock(\.json|\.yaml|\.yml)?)$'))
    OR REGEXP_CONTAINS(d.path, r'^rational-trains\.product\.conf$|^\.github/ISSUE_TEMPLATE/(autopilot-train|ambulance-train|train-close-out)\.md$|^docs/|^scripts/primary-busy\.sh$')
  )
),
releases AS (
  SELECT
    c.repo,
    c.pr,
    c.car_issue,
    c.branch,
    c.merged_at,
    t.kind AS train_kind,
    STARTS_WITH(IFNULL(c.branch, ''), 'train/') AS train_branch,
    l.published_at IS NOT NULL AND COALESCE(l.live_app, l.verified_at) IS NULL AS by_publication,
    IF(IFNULL(l.no_production, FALSE) AND l.published_at IS NULL, NULL, COALESCE(l.live_app, l.verified_at, l.published_at)) AS production_at
  FROM `{{project}}.{{dataset}}.cars_latest` AS c
  LEFT JOIN live AS l USING (repo, pr)
  LEFT JOIN `{{project}}.{{dataset}}.trains_latest` AS t ON t.repo = c.repo AND t.train_issue = c.car_issue
  WHERE c.version IS NOT NULL AND c.merged_at IS NOT NULL
),
kinds AS (
  SELECT
    r.repo,
    r.pr,
    r.car_issue,
    r.branch,
    r.merged_at,
    r.train_branch,
    r.production_at,
    r.by_publication,
    IFNULL(r.merged_at >= e.era_at, FALSE) AS train_era,
    COALESCE(r.train_kind, IF(r.train_branch, 'train', NULL), IF(IFNULL(r.merged_at >= e.era_at, FALSE), 'hotfix', 'car')) AS kind,
    np.pr IS NOT NULL AS non_product
  FROM releases AS r
  LEFT JOIN (SELECT repo, MIN(merged_at) AS era_at FROM releases WHERE train_branch GROUP BY repo) AS e ON e.repo = r.repo
  LEFT JOIN non_product AS np ON np.repo = r.repo AND np.pr = r.pr
),
windows AS (
  SELECT
    k.repo,
    k.pr,
    ANY_VALUE(k.production_at) AS production_at,
    ANY_VALUE(k.train_era) AS train_era,
    LOGICAL_OR(n.pr IS NOT NULL AND (k.by_publication OR n.kind != 'hotfix')) AS closed,
    MIN(IF(n.kind != 'hotfix', IF(k.by_publication, n.production_at, n.merged_at), NULL)) AS next_vehicle_at,
    MIN(IF(n.kind = 'hotfix' AND IFNULL(REGEXP_CONTAINS(n.branch, r'^(fix|hotfix)/'), TRUE) AND NOT n.non_product, IF(k.by_publication, n.production_at, n.merged_at), NULL)) AS hotfix_at
  FROM kinds AS k
  LEFT JOIN kinds AS n ON n.repo = k.repo AND n.merged_at > k.merged_at AND (NOT k.by_publication OR n.production_at >= k.production_at)
  GROUP BY k.repo, k.pr
),
matched AS (
  SELECT p.repo, p.pr, r.pr AS release_pr, ROW_NUMBER() OVER (PARTITION BY p.repo, p.pr ORDER BY r.merged_at) AS rn
  FROM prs AS p
  JOIN kinds AS r
    ON r.repo = p.repo
    AND (r.pr = p.pr OR (p.version IS NULL AND r.car_issue = p.train_issue AND r.train_branch AND r.merged_at >= p.merged_at))
),
reverted AS (
  SELECT repo, pr, MIN(committed_at) AS reverted_at
  FROM (
    SELECT repo, committed_at, CAST(COALESCE(REGEXP_EXTRACT(subject, r'^Revert "Merge pull request #(\d+) '), REGEXP_EXTRACT(subject, r'^Merge pull request #\d+ from [^/ ]+/revert-(\d+)-')) AS INT64) AS pr
    FROM `{{project}}.{{dataset}}.main_commits_latest`
    WHERE path IS NULL
  )
  WHERE pr IS NOT NULL
  GROUP BY repo, pr
),
escapes AS (
  SELECT
    m.repo,
    m.pr,
    w.production_at,
    IFNULL(v.reverted_at >= w.production_at, FALSE) AS car_reverted,
    IFNULL(rr.reverted_at >= w.production_at, FALSE) AS release_reverted,
    IFNULL(w.production_at IS NOT NULL AND w.train_era AND (w.hotfix_at < w.next_vehicle_at OR (w.hotfix_at IS NOT NULL AND w.next_vehicle_at IS NULL)), FALSE) AS release_hotfix,
    w.closed AS window_closed
  FROM matched AS m
  JOIN windows AS w ON w.repo = m.repo AND w.pr = m.release_pr
  LEFT JOIN reverted AS v ON v.repo = m.repo AND v.pr = m.pr
  LEFT JOIN reverted AS rr ON rr.repo = m.repo AND rr.pr = m.release_pr AND m.release_pr != m.pr
  WHERE m.rn = 1
),
car AS (
  SELECT
    p.repo,
    p.car_key,
    ANY_VALUE(p.car_issue) AS car_issue,
    MIN(p.opened_at) AS opened_at,
    MAX(p.merged_at) AS merged_at,
    MAX(p.max_code_lines) AS max_code_lines,
    IF(COUNTIF(p.bare_code_lines IS NULL) = 0, SUM(p.bare_code_lines), NULL) AS code_lines,
    IF(
      COUNTIF(cc.recorded_at IS NULL OR cc.session_input_tokens IS NULL OR cc.session_cache_write_tokens IS NULL OR cc.session_cache_read_tokens IS NULL OR cc.session_output_tokens IS NULL) = 0,
      SUM(cc.session_input_tokens + cc.session_cache_write_tokens + cc.session_cache_read_tokens + cc.session_output_tokens),
      NULL
    ) AS dev_tokens,
    IF(COUNTIF(cc.api_price_usd IS NULL) = 0, SUM(cc.api_price_usd), NULL) AS api_price_usd,
    IF(COUNTIF(rv.reviews IS NOT NULL) = 0, NULL, SUM(IFNULL(rv.rounds, 0))) AS rounds,
    IF(COUNTIF(rv.reviews IS NOT NULL) = 0, NULL, SUM(IFNULL(rv.real_findings, 0))) AS real_findings,
    IF(COUNTIF(rv.reviews IS NOT NULL) = 0 OR COUNTIF(rv.reviews IS NOT NULL AND rv.review_tokens IS NULL) > 0, NULL, SUM(IFNULL(rv.review_tokens, 0))) AS review_tokens,
    SUM(rv.changed_read) AS changed_read,
    SUM(rv.changed_files) AS changed_files,
    IF(COUNTIF(x.production_at IS NULL) = 0, MAX(x.production_at), NULL) AS production_at,
    IFNULL(LOGICAL_OR(x.car_reverted), FALSE) AS car_reverted,
    IFNULL(LOGICAL_OR(x.release_reverted), FALSE) AS release_reverted,
    IFNULL(LOGICAL_OR(x.release_hotfix), FALSE) AS release_hotfix,
    IFNULL(LOGICAL_AND(x.window_closed), FALSE) AS window_closed
  FROM prs AS p
  LEFT JOIN `{{project}}.{{dataset}}.car_costs_latest` AS cc ON cc.repo = p.repo AND cc.pr = p.pr
  LEFT JOIN rv ON rv.repo = p.repo AND rv.pr = p.pr
  LEFT JOIN escapes AS x ON x.repo = p.repo AND x.pr = p.pr
  GROUP BY p.repo, p.car_key
),
go AS (
  SELECT c.repo, c.car_key, MAX(e.ts) AS go_at
  FROM car AS c
  JOIN `{{project}}.{{dataset}}.car_events_latest` AS e
    ON e.repo = c.repo AND e.stage = 'status_in_progress' AND e.detail = CONCAT('#', CAST(c.car_issue AS STRING)) AND e.ts <= c.opened_at
  GROUP BY c.repo, c.car_key
),
binned AS (
  SELECT
    c.*,
    c.production_at IS NOT NULL AND (c.car_reverted OR c.release_reverted OR c.release_hotfix OR c.window_closed) AS settled,
    TIMESTAMP_DIFF(c.merged_at, g.go_at, SECOND) / 60 AS go_to_merge_min,
    CASE WHEN c.code_lines IS NULL THEN 'unknown' WHEN c.code_lines <= 100 THEN '0-100' WHEN c.code_lines <= 200 THEN '101-200' WHEN c.code_lines <= 300 THEN '201-300' WHEN c.code_lines <= 400 THEN '301-400' ELSE '401+' END AS size_bin,
    CASE WHEN c.code_lines IS NULL THEN 6 WHEN c.code_lines <= 100 THEN 1 WHEN c.code_lines <= 200 THEN 2 WHEN c.code_lines <= 300 THEN 3 WHEN c.code_lines <= 400 THEN 4 ELSE 5 END AS bin_order
  FROM car AS c
  LEFT JOIN go AS g ON g.repo = c.repo AND g.car_key = c.car_key
)
SELECT
  max_code_lines,
  size_bin,
  bin_order,
  COUNT(*) AS cars,
  MIN(merged_at) AS first_merged_at,
  MAX(merged_at) AS last_merged_at,
  SUM(code_lines) AS code_lines,
  COUNT(dev_tokens) AS cars_with_dev_tokens,
  AVG(dev_tokens) AS dev_tokens_per_car,
  SAFE_DIVIDE(SUM(IF(code_lines IS NULL, NULL, dev_tokens)), SUM(IF(dev_tokens IS NULL, NULL, code_lines))) AS dev_tokens_per_line,
  COUNT(review_tokens) AS cars_with_review_tokens,
  AVG(review_tokens) AS review_tokens_per_car,
  SAFE_DIVIDE(SUM(IF(code_lines IS NULL, NULL, review_tokens)), SUM(IF(review_tokens IS NULL, NULL, code_lines))) AS review_tokens_per_line,
  COUNT(api_price_usd) AS cars_priced,
  SAFE_DIVIDE(SUM(IF(code_lines IS NULL, NULL, api_price_usd)), SUM(IF(api_price_usd IS NULL, NULL, code_lines))) AS usd_per_line,
  SAFE_DIVIDE(SUM(changed_read), SUM(changed_files)) AS read_share,
  100 * SAFE_DIVIDE(SUM(IF(code_lines IS NULL, NULL, real_findings)), SUM(IF(real_findings IS NULL, NULL, code_lines))) AS real_per_100_lines,
  AVG(rounds) AS rounds_per_car,
  COUNT(go_to_merge_min) AS cars_with_go,
  AVG(go_to_merge_min) AS go_to_merge_min,
  COUNTIF(production_at IS NOT NULL) AS in_production,
  COUNTIF(settled) AS settled,
  COUNTIF(production_at IS NOT NULL AND NOT settled) AS open_windows,
  COUNTIF(car_reverted) AS car_reverts,
  COUNTIF(release_reverted) AS release_reverted_cars,
  COUNTIF(release_hotfix) AS release_hotfix_cars,
  repo
FROM binned
GROUP BY repo, max_code_lines, size_bin, bin_order
