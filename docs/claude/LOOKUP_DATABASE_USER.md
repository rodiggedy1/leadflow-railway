# look_up_data: the read-only database user

Owner-approved 2026-12-27. The AI teammates' `look_up_data` tool reads LeadFlow's database with its **own** database
user, which the database only allows to `SELECT`. The app's own connection (`DATABASE_URL`), its user and its pool are
not changed or used by the tool.

## How it is protected

1. **Database permissions (the guarantee):** the user has `SELECT` on the app's tables and nothing else. Tested on a
   local TiDB: every write, table change (CREATE/DROP/ALTER/TRUNCATE) and admin command (CREATE USER, GRANT, SET GLOBAL,
   system tables) is refused by the database itself (`server/maya/dataLookup.localdb.test.ts`).
2. **Secrets:** tables whose name or columns hold passwords, tokens, keys or other secrets get **no** grant, so they can't
   be read at all (TiDB can't hide single columns). Today: staff and cleaner logins (`agents`, `cleaner_profiles`),
   `cleaner_jobs`, `candidates`, `payable_invoices`, the two notification-delivery tables, Cash App payments, and every
   token, login-code, Gmail, Google Business and push-subscription table. The output filter still hides secret-looking
   values elsewhere.
3. **The tool refuses to run** if `LOOKUP_DATABASE_URL` is missing, names a root user, is the app's own login, or its user
   can do anything but `SELECT` (checked with `SHOW GRANTS` before the first lookup and every 10 minutes). There is no
   fallback to the app's connection. With the setting missing, the agents don't even see the tool.
4. **Limits:** its own pool of at most 3 connections; each lookup has a 20-second database time limit; one answer holds
   up to about 150,000 characters; every lookup runs in a read-only snapshot that is rolled back. The SQL check stays
   as an extra layer.

## Setting it up (owner)

The commands are in `docs/claude/lookup-user/`. Run them in the TiDB Cloud console's SQL editor, with the LeadFlow
database selected, as the database's admin user.

1. `1-create-user.sql`: create the user (fill in `<PREFIX>` and a new 32-character password of letters and digits).
2. `2-list-grants.sql`: lists one `GRANT SELECT` line per allowed table. It changes nothing.
3. Copy every line from the result into the editor and run them.
4. `3-check.sql`: every line must start with `GRANT USAGE ON *.*` or `GRANT SELECT ON`.

Then in Railway, add one variable to the production LeadFlow service: `LOOKUP_DATABASE_URL` = the existing
`DATABASE_URL` value with only the user name and password changed to the new user's. Don't change `DATABASE_URL`, and
don't add the variable to Preview.

New tables added later are not readable by the lookup until step 2 and 3 are run again.

## Rollback

- Turn the tool off at once: delete `LOOKUP_DATABASE_URL` in Railway (the tool disappears on the next deploy).
- Code: release the previous main again.
- Database: `4-remove.sql` (drops the lookup user). Nothing else in the database was changed.
