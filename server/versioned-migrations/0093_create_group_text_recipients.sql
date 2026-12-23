-- Owner-approved 2026-12-23 (group texts, with 0092): one row per person a group text goes to, with that person's own
-- status (waiting -> sending -> sent, or failed / unsure / skipped) and their one reminder. The unique key on
-- (groupTextId, phone) means the database itself refuses a second copy of the same group text to the same phone.
-- A row is claimed (waiting -> sending) before its text goes out, so a double click, a retry or a restart never sends
-- it twice; a row left "sending" by a restart becomes "unsure" and is never sent again on its own.
-- Only server/groupTexts.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `group_text_recipients` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  groupTextId BIGINT NOT NULL,
  phone VARCHAR(20) NOT NULL,
  name VARCHAR(255) NOT NULL,
  language VARCHAR(8) NOT NULL,
  included TINYINT NOT NULL DEFAULT 1,
  note VARCHAR(255) NULL,
  status VARCHAR(16) NOT NULL,
  body TEXT NULL,
  claimedAtMs BIGINT UNSIGNED NULL,
  sentAtMs BIGINT UNSIGNED NULL,
  quoMessageId VARCHAR(64) NULL,
  error VARCHAR(500) NULL,
  reminderStatus VARCHAR(16) NULL,
  reminderClaimedAtMs BIGINT UNSIGNED NULL,
  reminderSentAtMs BIGINT UNSIGNED NULL,
  reminderError VARCHAR(500) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_gtr_group_phone (groupTextId, phone),
  KEY ix_gtr_group_status (groupTextId, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
