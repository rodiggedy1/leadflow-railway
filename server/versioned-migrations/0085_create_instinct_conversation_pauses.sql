-- Owner-approved 2026-12-02: staff take over a customer's texts. One row per customer phone (E.164).
-- While pausedUntilMs is in the future, Instinct does not answer that customer's texts. A staff text or the "Pause AI" button
-- sets it 3 hours ahead; "Turn AI back on" ends it at once (resumedAtMs/resumedByName). Holds no message content.
CREATE TABLE IF NOT EXISTS `instinct_conversation_pauses` (
  phone VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  pausedAtMs BIGINT UNSIGNED NOT NULL,
  pausedUntilMs BIGINT UNSIGNED NOT NULL,
  source VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  byName VARCHAR(255) NULL,
  byAgentId INT NULL,
  resumedAtMs BIGINT UNSIGNED NULL,
  resumedByName VARCHAR(255) NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (phone)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
