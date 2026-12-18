-- One row per owner's message (#1939): the owner's words and receipts from its read row where the station has it, whatever
-- the two hosts' clocks say, else the message; the conductor's reply (#2271) from its newest reply row, however the rows arrive.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.owner_messages_latest` AS
WITH ranked AS (
  SELECT
    * REPLACE (COALESCE(repo, '{{repo}}') AS repo),
    ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), message_id ORDER BY reply_text IS NOT NULL, read_at IS NULL, recorded_at DESC) AS rn,
    ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), message_id ORDER BY reply_text IS NULL, replied_at DESC, recorded_at DESC) AS reply_rn
  FROM `{{project}}.{{dataset}}.owner_messages`
)
SELECT m.* EXCEPT (rn, reply_rn, reply_text, replied_at, reply_url), r.reply_text, r.replied_at, r.reply_url
FROM ranked AS m
LEFT JOIN ranked AS r ON r.repo = m.repo AND r.message_id = m.message_id AND r.reply_rn = 1 AND r.reply_text IS NOT NULL
WHERE m.rn = 1
