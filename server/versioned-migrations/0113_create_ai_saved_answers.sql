-- Owner-approved 2026-12-29 ("I also approve the new database table for persistent translations and schedule call summaries"):
-- finished AI answers that would otherwise be made again after every restart, so the same unchanged text is paid for once.
-- kind = text_translation, checklist_translation, job_notes_translation or schedule_call_summary.
-- questionHash = SHA-256 of exactly what the AI was given (instructions and text); the question itself is not stored.
-- answer = the AI's answer, whole. createdAtMs = when it was saved.
-- Only server/savedAiAnswers.ts uses this table. Emptying or dropping it loses nothing: answers are made again when needed.
CREATE TABLE IF NOT EXISTS `ai_saved_answers` (
  kind VARCHAR(32) NOT NULL,
  questionHash CHAR(64) NOT NULL,
  answer MEDIUMTEXT NOT NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (kind, questionHash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
