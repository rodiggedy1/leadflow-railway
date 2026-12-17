-- Owner-approved 2026-12-17 (Instinct Step 2: Instinct Memory): how far the background memory reader got for each
-- customer or cleaner phone (texts read up to a time; calls, notes and booking changes already read), so it can stop and
-- restart safely without reading anything twice or skipping anything. Holds no message text.
CREATE TABLE IF NOT EXISTS `instinct_memory_progress` (
  subjectKey VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  subjectKind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  textsUpToMs BIGINT UNSIGNED NOT NULL,
  seenRefs MEDIUMTEXT NULL,
  attempts INT NOT NULL,
  lastError VARCHAR(255) NULL,
  lastRunAtMs BIGINT UNSIGNED NULL,
  createdAtMs BIGINT UNSIGNED NOT NULL,
  updatedAtMs BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (subjectKey),
  KEY idx_imp_updated (updatedAtMs)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
