-- AI cost monitoring (Step 0, owner-approved 2026-12-29): read-only questions for the TiDB console.
-- Each query reads only ai_usage and ai_usage_steps, numbers and labels only. Paste one query at a time.
-- Times: the last 24 hours unless a query says otherwise. Prices: Sonnet 5.6 per 1M tokens ($2 fresh input,
-- $0.10 cache read, $2.50 five-minute cache write, $4 one-hour cache write, $10 output).
-- Columns: inputFresh = fresh input, inputReused = cache read, inputCached = cache write (inputCached1h = its 1-hour part).

-- Q1. Cost per kind of work: sessions, AI calls and tool runs per session, and dollars.
SELECT u.source, u.kind,
  COUNT(DISTINCT u.id) AS sessions,
  ROUND(SUM(s.rowType = 'call') / COUNT(DISTINCT u.id), 1) AS calls_per_session,
  ROUND(SUM(s.rowType = 'tool') / COUNT(DISTINCT u.id), 1) AS tools_per_session,
  ROUND(SUM(s.inputCached) / COUNT(DISTINCT u.id)) AS cache_write_per_session,
  ROUND(SUM(s.inputReused) / COUNT(DISTINCT u.id)) AS cache_read_per_session,
  ROUND(SUM(s.inputFresh * 2 + s.inputReused * 0.1 + (s.inputCached - s.inputCached1h) * 2.5 + s.inputCached1h * 4
    + s.outputWritten * 10) / 1000000, 2) AS dollars
FROM ai_usage u JOIN ai_usage_steps s ON s.usageId = u.id
WHERE u.createdAtMs >= UNIX_TIMESTAMP() * 1000 - 86400000
GROUP BY u.source, u.kind
ORDER BY dollars DESC;

-- Q2. What the FIRST AI call of a session carries (characters; about 3.6 characters per token).
SELECT u.source, u.kind, COUNT(*) AS sessions,
  ROUND(AVG(s.systemChars)) AS instructions_chars,
  ROUND(AVG(s.toolsChars)) AS tool_list_chars,
  ROUND(AVG(s.toolCount)) AS tools_offered,
  ROUND(AVG(s.messagesChars)) AS card_and_history_chars,
  ROUND(AVG(s.inputCached)) AS cache_write_tokens
FROM ai_usage u JOIN ai_usage_steps s ON s.usageId = u.id
WHERE s.rowType = 'call' AND s.stepIndex = 0 AND u.createdAtMs >= UNIX_TIMESTAMP() * 1000 - 86400000
GROUP BY u.source, u.kind
ORDER BY sessions DESC;

-- Q3. How the cost builds up call by call (does a big tool answer cause the cache writes on the next call?).
SELECT s.stepIndex AS call_number, COUNT(*) AS calls,
  ROUND(AVG(s.messagesChars)) AS conversation_chars,
  ROUND(AVG(s.inputCached)) AS cache_write_tokens,
  ROUND(AVG(s.inputReused)) AS cache_read_tokens,
  ROUND(AVG(s.outputWritten)) AS output_tokens
FROM ai_usage_steps s
WHERE s.rowType = 'call' AND s.createdAtMs >= UNIX_TIMESTAMP() * 1000 - 86400000
GROUP BY s.stepIndex
ORDER BY s.stepIndex;

-- Q4. Tools: how often each runs, how big its answer is, how long it takes, how often it fails or is cut for size.
SELECT s.toolName, COUNT(*) AS runs,
  ROUND(AVG(s.resultChars)) AS avg_answer_chars,
  MAX(s.resultChars) AS biggest_answer_chars,
  ROUND(AVG(s.durationMs)) AS avg_ms,
  SUM(s.ok = 0) AS failed,
  SUM(s.sizeLimited = 1) AS cut_for_size
FROM ai_usage_steps s
WHERE s.rowType = 'tool' AND s.createdAtMs >= UNIX_TIMESTAMP() * 1000 - 86400000
GROUP BY s.toolName
ORDER BY SUM(s.resultChars) DESC;

-- Q5. Cache writes: one-hour versus five-minute, and why calls stopped.
SELECT s.model, s.stopReason, COUNT(*) AS calls,
  SUM(s.inputCached - s.inputCached1h) AS five_minute_write_tokens,
  SUM(s.inputCached1h) AS one_hour_write_tokens,
  ROUND(AVG(s.durationMs)) AS avg_ms
FROM ai_usage_steps s
WHERE s.rowType = 'call' AND s.createdAtMs >= UNIX_TIMESTAMP() * 1000 - 86400000
GROUP BY s.model, s.stopReason
ORDER BY calls DESC;

-- Q6. Savings tracker: dollars per day (New York days) for the last 14 days, per source. Run before and after each release.
SELECT DATE(CONVERT_TZ(FROM_UNIXTIME(FLOOR(s.createdAtMs / 1000)), @@session.time_zone, 'America/New_York')) AS day_ny,
  u.source,
  COUNT(DISTINCT u.id) AS sessions,
  SUM(s.rowType = 'call') AS ai_calls,
  ROUND(SUM(s.inputFresh * 2 + s.inputReused * 0.1 + (s.inputCached - s.inputCached1h) * 2.5 + s.inputCached1h * 4
    + s.outputWritten * 10) / 1000000, 2) AS dollars
FROM ai_usage u JOIN ai_usage_steps s ON s.usageId = u.id
WHERE s.createdAtMs >= UNIX_TIMESTAMP() * 1000 - 14 * 86400000
GROUP BY day_ny, u.source
ORDER BY day_ny DESC, dollars DESC;

-- Q7. Check: every session since release has its steps (sessions with none point at a logging problem, not an AI problem).
SELECT u.source, COUNT(*) AS sessions, SUM(NOT EXISTS (SELECT 1 FROM ai_usage_steps s WHERE s.usageId = u.id)) AS without_steps
FROM ai_usage u
WHERE u.createdAtMs >= UNIX_TIMESTAMP() * 1000 - 86400000
GROUP BY u.source;
