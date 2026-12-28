-- Step 1. Creates the read-only lookup user. Replace <PREFIX> with the part of your current TiDB Cloud user name
-- before ".root" (leave out "<PREFIX>." if your user name has no dot), and <NEW_PASSWORD> with a new password of
-- 32 letters and digits only. It starts with no permissions at all.
CREATE USER '<PREFIX>.leadflow_lookup'@'%' IDENTIFIED BY '<NEW_PASSWORD>';
