-- Owner-approved 2026-12-25 (invoices): one row per invoice that gets reminder emails until it is paid. A reminder goes out
-- once the invoice is past due, then every everyDays days; active turns 0 when it is paid or voided (stoppedReason says
-- why) or when someone stops the reminders. Each email also goes through the existing payable_invoice_deliveries record,
-- so the same reminder is never sent twice. Only server/invoiceSchedules.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `invoice_reminders` (
  invoiceId INT UNSIGNED NOT NULL,
  scheduleId INT UNSIGNED NULL,
  everyDays SMALLINT UNSIGNED NOT NULL DEFAULT 3,
  active TINYINT(1) NOT NULL DEFAULT 1,
  sentCount INT UNSIGNED NOT NULL DEFAULT 0,
  lastSentAtMs BIGINT UNSIGNED NULL,
  stoppedReason VARCHAR(32) NULL,
  createdBy VARCHAR(255) NULL,
  channel VARCHAR(64) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (invoiceId),
  KEY ix_invoice_reminder_active (active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
