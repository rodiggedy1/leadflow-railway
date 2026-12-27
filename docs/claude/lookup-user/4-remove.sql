-- Removing it (rollback). The app itself never uses this user, so this affects only the lookup tool.
DROP USER '<PREFIX>.leadflow_lookup'@'%';
