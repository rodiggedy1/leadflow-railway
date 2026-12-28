-- Owner-approved 2026-12-28 (AI cost recording, "Approved"): one row per AI session, with token counts and labels only.
-- No prompt, reply, customer or staff text. source = what woke the AI; kind = card kind or other detail; agent = teammate name.
-- Token counts: inputFresh (sent fresh), inputReused (read from the cache), inputCached (written to the cache),
-- outputWritten (written by the AI). Column names avoid the word "token" so the read-only lookup can read them.
-- Only server/aiUsage.ts writes this table. Removing it (if ever wanted): DROP TABLE ai_usage; (run by the owner only).
CREATE TABLE IF NOT EXISTS `ai_usage` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  source VARCHAR(32) NOT NULL,
  kind VARCHAR(64) NULL,
  agent VARCHAR(64) NULL,
  model VARCHAR(64) NOT NULL,
  ok TINYINT NOT NULL,
  aiCalls INT NOT NULL,
  inputFresh INT NOT NULL,
  inputReused INT NOT NULL,
  inputCached INT NOT NULL,
  outputWritten INT NOT NULL,
  refId BIGINT NULL,
  PRIMARY KEY (id),
  KEY ix_ai_usage_created (createdAtMs)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
