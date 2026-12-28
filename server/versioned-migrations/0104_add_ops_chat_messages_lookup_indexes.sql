CREATE INDEX IF NOT EXISTS `ix_ocm_card_status` ON `ops_chat_messages` (`quickAction`, `cardStatus`, `channel`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ix_ocm_channel_quick_action` ON `ops_chat_messages` (`channel`, `quickAction`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ix_ocm_author_role_created` ON `ops_chat_messages` (`authorRole`, `createdAt`);
