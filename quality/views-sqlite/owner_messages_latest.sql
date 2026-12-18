-- twin of quality/views/owner_messages_latest.sql f3939ae4d4d7
CREATE VIEW owner_messages_latest AS
WITH ranked AS (
  SELECT
    {{columns:owner_messages -repo}}, COALESCE(repo, '{{repo}}') AS repo,
    ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), message_id ORDER BY reply_text IS NOT NULL, read_at IS NULL, recorded_at DESC) AS rn,
    ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), message_id ORDER BY reply_text IS NULL, replied_at DESC, recorded_at DESC) AS reply_rn
  FROM owner_messages
)
SELECT {{columns:owner_messages -repo -reply_text -replied_at -reply_url @m}}, m.repo, r.reply_text, r.replied_at, r.reply_url
FROM ranked AS m
LEFT JOIN ranked AS r ON r.repo = m.repo AND r.message_id = m.message_id AND r.reply_rn = 1 AND r.reply_text IS NOT NULL
WHERE m.rn = 1
