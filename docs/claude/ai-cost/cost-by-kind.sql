-- AI cost by kind of work, one result (owner runs it; it only reads). Counts and labels only, no customer data.
-- Dollars use the Claude prices of 2026-12-29: Sonnet 5.6 per million $2 new, $0.10 reused, $2.50 or $4 saved for reuse, $10
-- written; Haiku 5.5 (confirmation replies, board sorting) is one twentieth of that ($0.10 new, $0.50 written).
-- To compare after a release: set the start time below to the release time (milliseconds, UTC). 0 = everything recorded.
SET @since := 0;
WITH st AS (
  SELECT s.*, u.source AS src, COALESCE(u.kind, '-') AS knd, COALESCE(u.agent, '-') AS agt,
    (s.inputFresh * 2 + s.inputReused * 0.1 + (s.inputCached - s.inputCached1h) * 2.5 + s.inputCached1h * 4 + s.outputWritten * 10) / 1000000
      * IF(s.model LIKE 'claude-haiku%', 0.05, 1) AS usd
  FROM ai_usage_steps s JOIN ai_usage u ON u.id = s.usageId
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
ORDER BY part, dollars DESC, n DESC;
