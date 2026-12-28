ALTER TABLE `booking_team_preferences`
  ADD COLUMN IF NOT EXISTS `kind` varchar(8) NOT NULL DEFAULT 'prefer';
