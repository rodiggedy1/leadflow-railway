-- Owner-approved 2026-12-26 (reminder emails, "Approved"): one row per reminder email about one cleaning: kind is '3day' or
-- '1day', jobDate is the cleaning's date when the email was claimed. The unique key means the same reminder for the same
-- cleaning on the same date is claimed once, even after a restart or when two runs overlap; a cleaning moved to a new date
-- gets its own reminders for that date. status: sending -> sent / failed / skipped. A row left at 'sending' (a crash during
-- the send) is never sent again. Only server/customerReminderEmails.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `customer_reminder_emails` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  jobId INT NOT NULL,
  kind VARCHAR(8) NOT NULL,
  jobDate VARCHAR(10) NOT NULL,
  email VARCHAR(320) NOT NULL,
  status VARCHAR(16) NOT NULL,
  note VARCHAR(255) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cre_job_kind_date (jobId, kind, jobDate),
  KEY ix_cre_created (createdAtMs)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
