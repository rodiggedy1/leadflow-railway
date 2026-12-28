CREATE INDEX IF NOT EXISTS `ix_conversation_sessions_created_source` ON `conversation_sessions` (`createdAt`, `leadSource`, `utmSource`, `gclid`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ix_conversation_sessions_source_resolved` ON `conversation_sessions` (`leadSource`, `csResolvedAt`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ix_conversation_sessions_role_resolved_ts` ON `conversation_sessions` (`lastMessageRole`, `csResolvedAt`, `lastCustomerMessageTs`);
