-- Owner-approved 2026-12-26 (reminder emails, "Approved"): the email addresses (lowercase) that chose "Stop email reminders".
-- No reminder email goes to an address listed here. Texts are not affected. source says where it was chosen (my_home).
-- Only server/customerReminderEmails.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `customer_email_reminder_optouts` (
  email VARCHAR(320) NOT NULL,
  source VARCHAR(32) NOT NULL,
  accountId INT NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
