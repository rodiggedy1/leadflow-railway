-- Optional database rollback for migration 0113 (saved AI answers). Run by the owner only, and only AFTER the code is rolled back.
-- Not needed for the code rollback: without the code, nothing reads or writes this table.
-- What is lost: saved translations and call summaries. They are made again when needed.
DROP TABLE IF EXISTS `ai_saved_answers`;
