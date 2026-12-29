-- Owner-approved 2026-12-29 (AI cost monitoring, Step 0, "I approve A — the new ai_usage_steps table"): one row per AI call
-- and one row per tool the AI used, inside each ai_usage session, so the owner can see where each session's cost comes from.
-- Numbers and short labels only: no prompt, reply, customer or staff text, and no tool input or output.
-- usageId = the ai_usage row (session) the step belongs to. rowType = 'call' (one AI request) or 'tool' (one tool run).
-- Call rows: model, durationMs, the token counts (inputCached1h = the part of inputCached written for one hour), stopReason,
-- and the size in characters of what was sent (systemChars, toolsChars, toolCount, messagesChars; null when not measured).
-- Tool rows: toolName, durationMs, resultChars (size of the tool's answer), ok, sizeLimited (answer left out by the size limit).
-- Column names avoid the word "token" so the read-only lookup can read them.
-- Only server/aiUsage.ts writes this table. Removing it (if ever wanted): DROP TABLE ai_usage_steps; (run by the owner only).
CREATE TABLE IF NOT EXISTS `ai_usage_steps` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  usageId BIGINT NOT NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  stepIndex INT NOT NULL,
  rowType VARCHAR(8) NOT NULL,
  model VARCHAR(64) NULL,
  toolName VARCHAR(64) NULL,
  ok TINYINT NOT NULL,
  durationMs INT NOT NULL,
  inputFresh INT NOT NULL,
  inputReused INT NOT NULL,
  inputCached INT NOT NULL,
  inputCached1h INT NOT NULL,
  outputWritten INT NOT NULL,
  stopReason VARCHAR(32) NULL,
  systemChars INT NULL,
  toolsChars INT NULL,
  toolCount INT NULL,
  messagesChars INT NULL,
  resultChars INT NULL,
  sizeLimited TINYINT NOT NULL,
  PRIMARY KEY (id),
  KEY ix_ai_usage_steps_usage (usageId),
  KEY ix_ai_usage_steps_created (createdAtMs)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
