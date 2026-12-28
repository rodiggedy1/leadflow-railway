-- Owner-approved 2026-12-25 (invoices): one row per invoice set-up and billed period. Its unique key means the same week is
-- never invoiced twice, even after a restart or when two servers run the morning job. state: working -> sent /
-- no_cleanings (nothing to bill that week) / failed (not created; note says why) / send_unsure (created, email not confirmed).
-- Only server/invoiceSchedules.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `invoice_schedule_runs` (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  scheduleId INT UNSIGNED NOT NULL,
  periodFrom VARCHAR(10) NOT NULL,
  periodTo VARCHAR(10) NOT NULL,
  state VARCHAR(16) NOT NULL,
  invoiceId INT UNSIGNED NULL,
  note VARCHAR(500) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_invoice_run_period (scheduleId, periodFrom),
  KEY ix_invoice_run_invoice (invoiceId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
