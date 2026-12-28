-- Owner-approved 2026-12-25 (invoices, "Approve with defaults"): one row per invoice set-up made from a board, e.g. "create
-- an invoice every week for <customer>, email it to her and remind her until it's paid". kind: weekly (every week on
-- weekday, 1 = Monday, for the 7 days before) or once (one invoice for periodFrom..periodTo). status: draft (the card waits
-- for Confirm; nothing is sent) -> active -> paused / stopped; done (a once invoice went out); cancelled (never confirmed).
-- Only server/invoiceSchedules.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `invoice_schedules` (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  kind VARCHAR(16) NOT NULL,
  status VARCHAR(16) NOT NULL,
  clientName VARCHAR(255) NOT NULL,
  clientPhone VARCHAR(20) NOT NULL,
  clientEmail VARCHAR(320) NOT NULL,
  weekday TINYINT UNSIGNED NOT NULL DEFAULT 1,
  dueDays SMALLINT UNSIGNED NOT NULL DEFAULT 7,
  remind TINYINT(1) NOT NULL DEFAULT 1,
  remindEveryDays SMALLINT UNSIGNED NOT NULL DEFAULT 3,
  periodFrom VARCHAR(10) NULL,
  periodTo VARCHAR(10) NULL,
  firstRunDate VARCHAR(10) NULL,
  channel VARCHAR(64) NOT NULL,
  threadParentId INT NULL,
  teammate VARCHAR(64) NOT NULL,
  requestedBy VARCHAR(255) NULL,
  confirmedBy VARCHAR(255) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  confirmedAtMs BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY ix_invoice_schedule_status (status),
  KEY ix_invoice_schedule_email (clientEmail)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
