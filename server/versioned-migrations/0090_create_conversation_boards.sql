-- Owner-approved 2026-12-18 (board routing): one row per conversation (one phone number or one email address) saying
-- which departmental board it is on now. Escalation fields surface it in Command Chat for a while without losing that
-- board; resolving sends it back. Only the Baseboard board routing reads or writes this table; messages are untouched.
CREATE TABLE IF NOT EXISTS `conversation_boards` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  conversationKey VARCHAR(191) NOT NULL,
  board VARCHAR(32) NOT NULL,
  decidedBy VARCHAR(16) NOT NULL,
  reason VARCHAR(255) NULL,
  lastItemAtMs BIGINT UNSIGNED NOT NULL,
  escalatedAtMs BIGINT UNSIGNED NULL,
  escalatedBy VARCHAR(64) NULL,
  escalationReason VARCHAR(255) NULL,
  resolvedAtMs BIGINT UNSIGNED NULL,
  resolvedBy VARCHAR(64) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cb_conversation (conversationKey),
  KEY idx_cb_board (board, updatedAtMs),
  KEY idx_cb_escalated (escalatedAtMs)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
