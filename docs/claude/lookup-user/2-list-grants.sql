-- Step 2. Run this with the LeadFlow database selected. It changes nothing: it lists one GRANT SELECT line per table the
-- lookup may read. Tables whose names or columns hold passwords, tokens, keys or other secrets are left out entirely
-- (this database can't hide single columns, so those tables can't be read at all). Replace <PREFIX> as in step 1.
SELECT CONCAT('GRANT SELECT ON `', t.TABLE_SCHEMA, '`.`', t.TABLE_NAME, '` TO ''<PREFIX>.leadflow_lookup''@''%'';') AS grant_statement
FROM information_schema.TABLES t
WHERE t.TABLE_SCHEMA = DATABASE()
  AND t.TABLE_TYPE = 'BASE TABLE'
  AND LOWER(t.TABLE_NAME) NOT LIKE '%token%'
  AND LOWER(t.TABLE_NAME) NOT IN ('customer_portal_login_codes', 'customer_portal_login_rate_limits', 'gmail_state', 'gbp_state', 'push_subscriptions')
  AND NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS c
    WHERE c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
      AND LOWER(c.COLUMN_NAME) REGEXP 'password|token|secret|refresh|api_?key|codehash|keyhash|p256dh|credential')
ORDER BY t.TABLE_NAME;
