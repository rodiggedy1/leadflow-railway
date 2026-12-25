-- Owner-approved 2026-12-23 ("Approve all of it": group texts run as a job, not an AI conversation): one row per group
-- text an AI teammate drafts on a board. The AI only drafts it (status draft); a person presses Send, and a job on the
-- server sends it (sending -> sent, or stopped), so the AI breaking afterwards never affects the sending.
-- heartbeatAtMs is when the sending job last moved on, so a second server (during a deploy) or the every-minute check
-- only takes over a group text whose job has stopped. Only server/groupTexts.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `group_texts` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  channel VARCHAR(64) NOT NULL,
  requestMessageId BIGINT NULL,
  cardMessageId BIGINT NULL,
  agent VARCHAR(64) NOT NULL,
  requestedBy VARCHAR(255) NULL,
  title VARCHAR(255) NOT NULL,
  textEn TEXT NOT NULL,
  textEs TEXT NULL,
  notReachable TEXT NULL,
  status VARCHAR(16) NOT NULL,
  sentBy VARCHAR(255) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  sendStartedAtMs BIGINT UNSIGNED NULL,
  heartbeatAtMs BIGINT UNSIGNED NULL,
  finishedAtMs BIGINT UNSIGNED NULL,
  summaryPostedAtMs BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY ix_gt_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
