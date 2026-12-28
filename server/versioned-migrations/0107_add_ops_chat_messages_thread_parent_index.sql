CREATE INDEX IF NOT EXISTS `ix_ocm_thread_parent_created` ON `ops_chat_messages` (`threadParentId`, `createdAt`);
