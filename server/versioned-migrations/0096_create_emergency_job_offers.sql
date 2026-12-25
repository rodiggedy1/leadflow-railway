-- Owner-approved 2026-12-25 (emergency mode, "approved"): one row per job offered to a team when another team can't make
-- it (car broke down, can't come in). wonKey is set only on the row of the team that got the job ("<case>:<job>"), and
-- its unique key means the database itself refuses a second winner for the same job, even when two teams answer in the
-- same second or after a restart. status: offered -> won / taken (another team got it) / declined / withdrawn.
-- Only server/emergencyCase.ts reads or writes this table.
CREATE TABLE IF NOT EXISTS `emergency_job_offers` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  caseId BIGINT NOT NULL,
  leadflowJobId INT NOT NULL,
  teamId INT NOT NULL,
  teamName VARCHAR(255) NOT NULL,
  teamPhone VARCHAR(20) NULL,
  status VARCHAR(16) NOT NULL,
  wonKey VARCHAR(64) NULL,
  offeredAtMs BIGINT UNSIGNED NOT NULL,
  decidedAtMs BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ejo_case_job_team (caseId, leadflowJobId, teamId),
  UNIQUE KEY uq_ejo_won (wonKey),
  KEY ix_ejo_case_status (caseId, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
