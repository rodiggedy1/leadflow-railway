-- Owner-approved 2026-12-25 ("Approve team plan"): a customer's preferred team, per booking (the recurring schedule).
-- One row each time it is set or cleared (teamId NULL = cleared); the newest row for a booking is the current preference,
-- older rows are its history. Saving a preference never moves a visit: the assigned team is unchanged until a person or
-- an agent changes it. source: customer_text (Instinct, from the customer's text), staff, or agent (a board teammate).
-- Only server/teams/teamPreferences.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `booking_team_preferences` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  bookingId INT NOT NULL,
  teamId INT NULL,
  teamName VARCHAR(255) NULL,
  source VARCHAR(16) NOT NULL,
  setBy VARCHAR(255) NOT NULL,
  quote VARCHAR(500) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY ix_btp_booking (bookingId, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
