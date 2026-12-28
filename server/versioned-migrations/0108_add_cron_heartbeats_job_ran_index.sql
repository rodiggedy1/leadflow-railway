CREATE INDEX IF NOT EXISTS `ix_cron_heartbeats_job_ran` ON `cron_heartbeats` (`jobName`, `ranAt`);
