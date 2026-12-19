-- Owner-approved 2026-12-19 (agent lines are written once): one row per board card holding the line its AI agent posted
-- above it, which agent wrote it and when the card was posted. A line is saved once and never rewritten; the card itself
-- shows what changes later (claims, done, status). Only server/boardAgentLines.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `board_agent_lines` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  cardKey VARCHAR(255) NOT NULL,
  cardKind VARCHAR(16) NOT NULL,
  agent VARCHAR(64) NOT NULL,
  line TEXT NOT NULL,
  cardPostedAtMs BIGINT UNSIGNED NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bal_card (cardKey)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
