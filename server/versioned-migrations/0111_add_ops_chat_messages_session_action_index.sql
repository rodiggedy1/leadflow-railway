CREATE INDEX IF NOT EXISTS `ix_ocm_session_quick_action` ON `ops_chat_messages` (`sessionId`, `quickAction`);
