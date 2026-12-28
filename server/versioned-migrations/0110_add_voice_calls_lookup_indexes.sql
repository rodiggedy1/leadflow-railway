CREATE INDEX IF NOT EXISTS `ix_voice_calls_session_created` ON `voice_calls` (`sessionId`, `createdAt`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ix_voice_calls_created` ON `voice_calls` (`createdAt`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ix_voice_calls_caller_phone` ON `voice_calls` (`callerPhone`);
