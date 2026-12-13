-- Owner-approved 2026-12-13 (Leads Phase B1): one row per automatic follow-up text step for a lead (sent, previewed,
-- held for a non-test number, failed or skipped with the reason), so each step goes out at most once and the office can
-- see what was sent. The unique key is the claim that stops two servers or two runs from sending the same text twice.
CREATE TABLE IF NOT EXISTS `lead_followup_texts` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  leadPhone VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sessionId INT NULL,
  planStartMs BIGINT UNSIGNED NOT NULL,
  step VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  variant VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NULL,
  status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reason VARCHAR(64) NULL,
  body VARCHAR(640) NULL,
  dueAtMs BIGINT UNSIGNED NULL,
  sentAtMs BIGINT UNSIGNED NULL,
  quoMessageId VARCHAR(64) NULL,
  error VARCHAR(255) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lft_phone_plan_step (leadPhone, planStartMs, step),
  KEY idx_lft_created (createdAtMs)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
