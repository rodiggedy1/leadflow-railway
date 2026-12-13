-- Owner-approved 2026-12-13 (Leads Phase A): one row per phone call with a lead, so the lead list can show how many times
-- each lead was called, the result, and when the next call is due. Quo app calls are recorded from the call webhooks;
-- office-bridge calls stay in twilio_lead_bridges and only get a row here when staff save a result for them.
-- Holds no call recording or transcript.
CREATE TABLE IF NOT EXISTS `lead_call_attempts` (
  id BIGINT NOT NULL AUTO_INCREMENT,
  callKey VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sessionId INT NULL,
  leadPhone VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  direction VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  agentId INT NULL,
  agentName VARCHAR(255) NULL,
  startedAtMs BIGINT UNSIGNED NOT NULL,
  answeredAtMs BIGINT UNSIGNED NULL,
  endedAtMs BIGINT UNSIGNED NULL,
  durationSec INT NULL,
  outcome VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  result VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
  resultNote VARCHAR(500) NULL,
  callbackAtMs BIGINT UNSIGNED NULL,
  resultByName VARCHAR(255) NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lca_call_key (callKey),
  KEY idx_lca_session (sessionId),
  KEY idx_lca_phone_started (leadPhone, startedAtMs)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
