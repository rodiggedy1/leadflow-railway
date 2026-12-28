ALTER TABLE `conversation_sessions`
  ADD COLUMN IF NOT EXISTS `leadPhone10` varchar(30)
  GENERATED ALWAYS AS (RIGHT(REGEXP_REPLACE(`leadPhone`, '[^0-9]', ''), 10)) VIRTUAL;
