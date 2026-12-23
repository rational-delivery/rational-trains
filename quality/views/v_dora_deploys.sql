-- One row per merged PR whose title carries a version. production_at: the product's own live, else production_verified,
-- else its publication on the public source (#2607), which a `: no production` release may have (no_production stays TRUE);
-- none of them: every date NULL, never 0. kind: its train's, `train`, `car` before the first train
-- branch, else `hotfix` (a train's hotfix's issue is one of its cars, so train_issue cannot tell one).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_dora_deploys` AS
WITH ev AS (
  SELECT
    repo, pr,
    MIN(IF(stage = 'live' AND (detail = 'ratio-app' OR ENDS_WITH(detail, ' (production)')), ts, NULL)) AS live_app,
    MIN(IF(stage = 'production_verified' AND NOT ENDS_WITH(IFNULL(detail, ''), ': no production'), ts, NULL)) AS verified_at,
    MIN(IF(stage = 'published', ts, NULL)) AS published_at,
    LOGICAL_OR(stage = 'production_verified' AND ENDS_WITH(IFNULL(detail, ''), ': no production')) AS no_production
  FROM `{{project}}.{{dataset}}.car_events_latest`
  WHERE pr IS NOT NULL AND stage IN ('live', 'production_verified', 'published')
  GROUP BY repo, pr
),
merges AS (
  SELECT
    c.repo, c.pr, c.version, c.car_issue, c.train_issue, c.branch, c.merged_at, t.kind AS train_kind,
    STARTS_WITH(IFNULL(c.branch, ''), 'train/') AS train_branch,
    IFNULL(ev.no_production, FALSE) AS no_production,
    IF(IFNULL(ev.no_production, FALSE) AND ev.published_at IS NULL, NULL, COALESCE(ev.live_app, ev.verified_at, ev.published_at)) AS production_at
  FROM `{{project}}.{{dataset}}.cars_latest` AS c
  LEFT JOIN ev USING (repo, pr)
  LEFT JOIN `{{project}}.{{dataset}}.trains_latest` AS t ON t.repo = c.repo AND t.train_issue = c.car_issue
  WHERE c.version IS NOT NULL AND c.merged_at IS NOT NULL
),
dated AS (
  SELECT
    * EXCEPT (train_kind, train_branch, train_issue),
    COALESCE(train_kind, IF(train_branch, 'train', NULL), IF(train_era, 'hotfix', 'car')) AS kind,
    DATE(production_at, '{{time_zone}}') AS day,
    DATE_TRUNC(DATE(production_at, '{{time_zone}}'), ISOWEEK) AS week
  FROM (SELECT *, IFNULL(merged_at >= MIN(IF(train_branch, merged_at, NULL)) OVER (PARTITION BY repo), FALSE) AS train_era FROM merges)
)
SELECT
  *,
  IF(day IS NULL, NULL, COUNT(*) OVER (PARTITION BY repo, day)) AS deploys_day,
  IF(week IS NULL, NULL, COUNT(*) OVER (PARTITION BY repo, week)) AS deploys_week
FROM dated
