-- AI cost by kind of work, one result (owner runs it; it only reads). Counts and labels only, no customer data.
-- Dollars use each call's own model at Anthropic's prices (checked 2026-12-31), per million tokens:
--   Sonnet 5.6: $2 new, $0.10 reused, $2.50 / $4 saved for reuse (5 minutes / 1 hour), $10 written.
--   Haiku 5.5:  $0.10 new, $0.01 reused, $0.125 / $0.20 saved, $0.50 written; a call whose prompt is over 100K tokens
--               (new + reused + saved) is $0.50, $0.05, $0.625 / $1, $2.50.
--   Opus 5.6:   $4 new, $0.20 reused, $5 / $8 saved, $20 written.
-- To compare after a release: set the start time below to the release time (milliseconds, UTC). 0 = everything recorded.
SET @since := 0;
WITH price AS (
  SELECT 'sonnet' AS m, 2 AS i, 0.1 AS r, 2.5 AS w5, 4 AS w1, 10 AS o
  UNION ALL SELECT 'haiku', 0.1, 0.01, 0.125, 0.2, 0.5
  UNION ALL SELECT 'haiku_long', 0.5, 0.05, 0.625, 1, 2.5
  UNION ALL SELECT 'opus', 4, 0.2, 5, 8, 20
),
st AS (
  SELECT s.*, u.source AS src, COALESCE(u.kind, '-') AS knd, COALESCE(u.agent, '-') AS agt, COALESCE(s.model, u.model, '-') AS mdl,
    (COALESCE(s.inputFresh, 0) * p.i + COALESCE(s.inputReused, 0) * p.r + (COALESCE(s.inputCached, 0) - COALESCE(s.inputCached1h, 0)) * p.w5
      + COALESCE(s.inputCached1h, 0) * p.w1 + COALESCE(s.outputWritten, 0) * p.o) / 1000000 AS usd
  FROM ai_usage_steps s JOIN ai_usage u ON u.id = s.usageId
  JOIN price p ON p.m = CASE
    WHEN COALESCE(s.model, u.model) LIKE 'claude-haiku%' AND COALESCE(s.inputFresh, 0) + COALESCE(s.inputReused, 0) + COALESCE(s.inputCached, 0) > 100000 THEN 'haiku_long'
    WHEN COALESCE(s.model, u.model) LIKE 'claude-haiku%' THEN 'haiku'
    WHEN COALESCE(s.model, u.model) LIKE 'claude-opus%' THEN 'opus'
    ELSE 'sonnet' END
  WHERE s.createdAtMs >= @since
),
starts AS (
  SELECT src, createdAtMs - LAG(createdAtMs) OVER (PARTITION BY src ORDER BY createdAtMs) AS gap
  FROM st WHERE rowType = 'call' AND stepIndex = 0
)
SELECT '0 window' AS part, CONCAT(FROM_UNIXTIME(FLOOR(MIN(createdAtMs) / 1000)), ' to ', FROM_UNIXTIME(FLOOR(MAX(createdAtMs) / 1000))) AS name,
  COUNT(DISTINCT usageId) AS n, SUM(rowType = 'call') AS a, SUM(rowType = 'tool') AS b, SUM(inputCached) AS c, SUM(inputReused) AS d, SUM(outputWritten) AS e, ROUND(SUM(usd), 2) AS dollars FROM st
UNION ALL
SELECT '1 kind', CONCAT(src, ' / ', knd), COUNT(DISTINCT usageId), SUM(rowType = 'call'), SUM(rowType = 'tool'), SUM(inputCached), SUM(inputReused), SUM(outputWritten), ROUND(SUM(usd), 2) FROM st GROUP BY src, knd
UNION ALL
SELECT '2 first call', CONCAT(src, ' / ', knd), COUNT(*), ROUND(AVG(systemChars)), ROUND(AVG(toolsChars)), ROUND(AVG(messagesChars)), ROUND(AVG(inputCached)), ROUND(AVG(inputReused)), ROUND(SUM(usd), 2) FROM st WHERE rowType = 'call' AND stepIndex = 0 GROUP BY src, knd
UNION ALL
SELECT '3 call number', CONCAT(src, ' #', LPAD(stepIndex, 2, '0')), COUNT(*), ROUND(AVG(messagesChars)), ROUND(AVG(inputCached)), ROUND(AVG(inputReused)), ROUND(AVG(outputWritten)), ROUND(AVG(inputFresh)), ROUND(SUM(usd), 2) FROM st WHERE rowType = 'call' GROUP BY src, stepIndex
UNION ALL
SELECT '4 tool', toolName, COUNT(*), ROUND(AVG(resultChars)), MAX(resultChars), SUM(resultChars), SUM(ok = 0), SUM(sizeLimited = 1), NULL FROM st WHERE rowType = 'tool' GROUP BY toolName
UNION ALL
SELECT '5 wait since last', src, COUNT(*), SUM(gap < 300000), SUM(gap >= 300000 AND gap < 3600000), SUM(gap >= 3600000), NULL, NULL, NULL FROM starts GROUP BY src
UNION ALL
SELECT '6 agent', CONCAT(src, ' / ', agt), COUNT(DISTINCT usageId), COUNT(DISTINCT CONCAT(systemChars, '-', toolsChars)), SUM(rowType = 'call'), SUM(inputCached), SUM(inputReused), SUM(outputWritten), ROUND(SUM(usd), 2) FROM st GROUP BY src, agt
UNION ALL
SELECT '7 hour (UTC)', DATE_FORMAT(FROM_UNIXTIME(FLOOR(createdAtMs / 1000)), '%m-%d %H'), COUNT(DISTINCT usageId), SUM(rowType = 'call'), SUM(src = 'instinct_text'), SUM(inputCached), SUM(inputReused), SUM(outputWritten), ROUND(SUM(usd), 2) FROM st GROUP BY DATE_FORMAT(FROM_UNIXTIME(FLOOR(createdAtMs / 1000)), '%m-%d %H')
UNION ALL
SELECT '8 model', CONCAT(src, ' / ', knd, ' / ', mdl), COUNT(DISTINCT usageId), SUM(rowType = 'call'), NULL, SUM(inputCached), SUM(inputReused), SUM(outputWritten), ROUND(SUM(usd), 2) FROM st GROUP BY src, knd, mdl
ORDER BY part, dollars DESC, n DESC;
