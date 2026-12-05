#!/bin/bash
# STAGING ONLY: creates (or, with --remove, deletes) 8 fictional "(Audit Test)" customer tasks in leadflow_staging, so the
# AI Handling Audit page (/admin/ai-handling-audit) has something to show: 1 handled by AI, 1 the AI stopped on, 2 with no
# automatic action, 1 email, 1 team change, 1 complaint (with LeadFlow's complaint label) and 1 payment request.
# They also show as task cards in Command Chat. Nothing is sent or charged, and no booking is changed.
#
#   bash staging-ai-handling-audit-test-data.sh            create / re-create the test data
#   bash staging-ai-handling-audit-test-data.sh --remove   delete it again
#
# It asks you to paste the STAGING DATABASE_URL (hidden; never shown, saved or logged) and refuses anything whose
# database is not leadflow_staging. All writes run as ONE transaction: if any step fails, nothing is saved.
# Only rows carrying the test marker are touched. Needs the mysql client (Homebrew: mysql-client@8.4).
set -euo pipefail

DB=leadflow_staging
MODE=create
case "${1:-}" in
  "") ;;
  --remove) MODE=remove ;;
  *) echo "Usage: bash $0 [--remove]"; exit 2 ;;
esac

die() { printf '\n\033[31mSTOPPED:\033[0m %s\n' "$*" >&2; exit 1; }
ok() { printf '  \033[32mPASS\033[0m %s\n' "$*"; }

MYSQL="${MYSQL_CLIENT:-}"
if [ -z "$MYSQL" ]; then
  for c in /opt/homebrew/opt/mysql-client@8.4/bin/mysql /usr/local/opt/mysql-client@8.4/bin/mysql "$(command -v mysql || true)" \
           /opt/homebrew/opt/mysql-client/bin/mysql /usr/local/opt/mysql-client/bin/mysql; do
    if [ -n "$c" ] && [ -x "$c" ]; then MYSQL="$c"; break; fi
  done
fi
[ -n "$MYSQL" ] || die "mysql client not found. Install it with:  brew install mysql-client@8.4"

echo "Paste the STAGING DATABASE_URL (Railway > staging environment > leadflow-staging > Variables > DATABASE_URL)."
printf 'It stays hidden. Then press Enter: '
read -r -s URL; echo
URL="${URL#\"}"; URL="${URL%\"}"; URL="${URL#DATABASE_URL=}"
re='^mysql://([^:/@]+):(.*)@([^@:/?]+)(:([0-9]+))?/([^?/]+)'
[[ "$URL" =~ $re ]] || die "That doesn't look like a mysql://user:password@host:port/database connection string."
urldecode() { local s="${1//\\/\\\\}"; printf '%b' "${s//%/\\x}"; }
DB_USER="$(urldecode "${BASH_REMATCH[1]}")"
DB_PASS="$(urldecode "${BASH_REMATCH[2]}")"
DB_HOST="${BASH_REMATCH[3]}"
DB_PORT="${BASH_REMATCH[5]:-4000}"
URL_DB="${BASH_REMATCH[6]}"
unset URL
[ "$URL_DB" = "$DB" ] || die "This connection string is for database \"$URL_DB\", not \"$DB\". Use the STAGING one only."

TMP="$(mktemp -d)"; chmod 700 "$TMP"; trap 'rm -rf "$TMP"' EXIT
q() { local s="${1//\\/\\\\}"; printf '"%s"' "${s//\"/\\\"}"; }
{
  echo "[client]"
  echo "host=$DB_HOST"
  echo "port=$DB_PORT"
  echo "user=$(q "$DB_USER")"
  echo "password=$(q "$DB_PASS")"
  echo "ssl-mode=${STAGING_SSL_MODE:-VERIFY_IDENTITY}"
  if [ "${STAGING_SSL_MODE:-VERIFY_IDENTITY}" != DISABLED ]; then echo "ssl-ca=${STAGING_SSL_CA:-/etc/ssl/cert.pem}"; fi
} > "$TMP/my.cnf"
chmod 600 "$TMP/my.cnf"; unset DB_PASS

sql() { "$MYSQL" --defaults-extra-file="$TMP/my.cnf" -D "$DB" "$@"; }
query() {
  local out
  if ! out="$(sql -N -B -e "$1" 2>"$TMP/err")"; then
    grep -q 2059 "$TMP/err" && die "Your mysql client can't use TiDB's login method. Run:  brew install mysql-client@8.4   then run this again."
    die "$(grep -v 'Using a password' "$TMP/err")"
  fi
  printf '%s' "$out"
}

echo; echo "Connecting to $DB_HOST as $DB_USER ..."
GOT_DB="$(query "SELECT DATABASE()")"
[ "$GOT_DB" = "$DB" ] || die "Connected database is \"$GOT_DB\", not \"$DB\"."
ok "connected; current database is $GOT_DB"

OTHER_ROWS_SQL="SELECT CONCAT_WS(' ', (SELECT COUNT(*) FROM ops_chat_messages WHERE body <> 'AI Handling Audit test (fictional)'), (SELECT COUNT(*) FROM team_quality_incidents WHERE sourceKey NOT LIKE 'sms:audit-test-%'))"
OTHER_BEFORE="$(query "$OTHER_ROWS_SQL")"

{
  echo "START TRANSACTION;"
  cat <<'SQL'
DELETE FROM ops_chat_messages WHERE body = 'AI Handling Audit test (fictional)';
DELETE FROM team_quality_incidents WHERE sourceKey LIKE 'sms:audit-test-%';
SQL
  if [ "$MODE" = create ]; then cat <<'SQL'
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": 990001, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": "+12025550144", "sourceMessageId": "audit-test-1", "sourceText": "Hi it''s Dana. Gate code is 4471, please park in the driveway.", "receivedAt": 0, "receivingPhoneNumberId": "PNsim0000001", "receivingPhoneNumber": "+19992000001", "title": "Add access notes", "items": [{"id": "i0", "title": "Add gate code", "evidenceQuote": "Hi it''s Dana. Gate code is 4471, please park in the driveway", "completedBy": null, "completedAt": null}, {"id": "i1", "title": "Parking note", "evidenceQuote": "Hi it''s Dana. Gate code is 4471, please park in the driveway", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "Thanks Dana! I''ve added that for your cleaning.", "status": "sent", "providerMessageId": null}, "activity": []}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 60000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, activeDedupKey, createdAt) SELECT 'instinct_booking_action', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_booking_action', JSON_SET('{"version": 1, "taskId": 0, "source": "claude", "itemId": null, "request": {"type": "update_instructions", "visitDate": "2026-12-10", "jobId": null, "newDate": null, "newTime": null, "evidenceQuote": null}, "revision": 1, "status": "verified", "execution": null, "verification": null, "confirmation": null, "autopilot": {"outcome": "resolved", "at": 0, "done": [], "remaining": [], "completedAt": null}, "history": []}', '$.taskId', @t, '$.autopilot.at', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED)), CONCAT('claude-booking-action:v1:', @t), NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": 990002, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": "+12025550144", "sourceMessageId": "audit-test-2", "sourceText": "Can we move Thursday to Friday at 10am?", "receivedAt": 0, "receivingPhoneNumberId": "PNsim0000001", "receivingPhoneNumber": "+19992000001", "title": "Reschedule cleaning", "items": [{"id": "i0", "title": "Move Thursday to Friday 10am", "evidenceQuote": "Can we move Thursday to Friday at 10am?", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "Let me check Friday for you.", "status": "sent", "providerMessageId": null}, "activity": []}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 120000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, activeDedupKey, createdAt) SELECT 'instinct_booking_action', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_booking_action', JSON_SET('{"version": 1, "taskId": 0, "source": "claude", "itemId": null, "request": {"type": "reschedule_visit", "visitDate": "2026-12-10", "jobId": null, "newDate": null, "newTime": null, "evidenceQuote": null}, "revision": 1, "status": "proposed", "execution": null, "verification": null, "confirmation": null, "autopilot": {"outcome": "not_run", "at": 0, "done": [], "remaining": ["LeadFlow couldn''t match exactly one appointment."], "completedAt": null}, "history": []}', '$.taskId', @t, '$.autopilot.at', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED)), CONCAT('claude-booking-action:v1:', @t), NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": 990003, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": "+12025550144", "sourceMessageId": "audit-test-3", "sourceText": "Can you bring a ladder for the ceiling fans? Call me at 202-555-0144", "receivedAt": 0, "receivingPhoneNumberId": "PNsim0000001", "receivingPhoneNumber": "+19992000001", "title": "Ladder request", "items": [{"id": "i0", "title": "Bring a ladder", "evidenceQuote": "Can you bring a ladder for the ceiling fans? Call me at 202-", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "I''ll let the team know.", "status": "sent", "providerMessageId": null}, "activity": []}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 180000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": 990004, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": "+12025550144", "sourceMessageId": "audit-test-4", "sourceText": "Do you clean inside the oven? I''m at 12 Audit Way, Apt 4", "receivedAt": 0, "receivingPhoneNumberId": "PNsim0000001", "receivingPhoneNumber": "+19992000001", "title": "Oven question", "items": [{"id": "i0", "title": "Answer oven cleaning question", "evidenceQuote": "Do you clean inside the oven? I''m at 12 Audit Way, Apt 4", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "Our team will confirm.", "status": "sent", "providerMessageId": null}, "activity": []}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 240000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": 990005, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": "+12025550144", "sourceMessageId": "audit-test-5", "sourceText": "The bathroom wasn''t cleaned properly last time", "receivedAt": 0, "receivingPhoneNumberId": "PNsim0000001", "receivingPhoneNumber": "+19992000001", "title": "Bathroom issue", "items": [{"id": "i0", "title": "Follow up on bathroom", "evidenceQuote": "The bathroom wasn''t cleaned properly last time", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "I''m sorry to hear that.", "status": "sent", "providerMessageId": null}, "activity": []}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 300000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": 990006, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": "+12025550144", "sourceMessageId": "audit-test-6", "sourceText": "Please charge my other card this time", "receivedAt": 0, "receivingPhoneNumberId": "PNsim0000001", "receivingPhoneNumber": "+19992000001", "title": "Change card", "items": [{"id": "i0", "title": "Update card", "evidenceQuote": "Please charge my other card this time", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "We''ll take care of it.", "status": "sent", "providerMessageId": null}, "activity": []}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 360000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": null, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": null, "sourceMessageId": "audit-test-7", "sourceText": "Please cancel next week", "receivedAt": 0, "receivingPhoneNumberId": null, "receivingPhoneNumber": null, "title": "Cancel next week", "items": [{"id": "i0", "title": "Cancel next week", "evidenceQuote": "Please cancel next week", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "Got it.", "status": "sent", "providerMessageId": null}, "activity": [], "email": {"mailboxEmail": "office@example.com", "threadId": "audit-test-thread-7", "fromEmail": "dana@example.com", "replyToEmail": null, "recipientEmail": "office@example.com", "subject": "Next week", "rfcMessageId": "<audit-test-7@example.com>"}}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 420000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, activeDedupKey, createdAt) SELECT 'instinct_booking_action', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_booking_action', JSON_SET('{"version": 1, "taskId": 0, "source": "claude", "itemId": null, "request": {"type": "cancel_visit", "visitDate": "2026-12-10", "jobId": null, "newDate": null, "newTime": null, "evidenceQuote": null}, "revision": 1, "status": "proposed", "execution": null, "verification": null, "confirmation": null, "autopilot": null, "history": []}', '$.taskId', @t, '$.autopilot.at', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED)), CONCAT('claude-booking-action:v1:', @t), NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, createdAt) SELECT 'command', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_customer_task', '{"taskId": 0, "task": {"id": 0, "version": 1, "kind": "claude_customer_task", "sessionId": 990008, "customerName": "Dana Whitfield (Audit Test)", "customerPhone": "+12025550144", "sourceMessageId": "audit-test-8", "sourceText": "Can we have Maria''s team instead?", "receivedAt": 0, "receivingPhoneNumberId": "PNsim0000001", "receivingPhoneNumber": "+19992000001", "title": "Team change", "items": [{"id": "i0", "title": "Change team", "evidenceQuote": "Can we have Maria''s team instead?", "completedBy": null, "completedAt": null}], "status": "unclaimed", "owner": null, "claimedAt": null, "completedAt": null, "completedBy": null, "completionNote": null, "reply": {"text": "I''ll ask the office.", "status": "sent", "providerMessageId": null}, "activity": []}}', NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SET @t = LAST_INSERT_ID();
UPDATE ops_chat_messages SET metadata = JSON_SET(metadata, '$.taskId', @t, '$.task.id', @t, '$.task.receivedAt', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) - 480000) WHERE id = @t AND body = 'AI Handling Audit test (fictional)';
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, metadata, activeDedupKey, createdAt) SELECT 'instinct_booking_action', 'Instinct', 'system', 'AI Handling Audit test (fictional)', 'claude_booking_action', JSON_SET('{"version": 1, "taskId": 0, "source": "claude", "itemId": null, "request": {"type": "reassign_team", "visitDate": "2026-12-10", "jobId": null, "newDate": null, "newTime": null, "evidenceQuote": null}, "revision": 1, "status": "proposed", "execution": null, "verification": null, "confirmation": null, "autopilot": null, "history": []}', '$.taskId', @t, '$.autopilot.at', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED)), CONCAT('claude-booking-action:v1:', @t), NOW() FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
INSERT INTO team_quality_incidents (sourceKey, channel, detector, reportedAtMs, weekStart, customerName, category, severity, attribution, status, recleanStatus, refundStatus, processingStatus, processingAttempts, createdAtMs, updatedAtMs) SELECT 'sms:audit-test-5', 'sms', 'claude_sms', CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED), '2026-11-30', 'Dana Whitfield (Audit Test)', 'cleaning_quality', 'low', 'unattributed', 'dismissed', 'none', 'none', 'ok', 0, CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED), CAST(UNIX_TIMESTAMP(NOW(3)) * 1000 AS UNSIGNED) FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
SQL
  fi
  echo "COMMIT;"
} > "$TMP/run.sql"

echo; echo "Running (one transaction; any error undoes everything):"
if ! sql -N -B < "$TMP/run.sql" 2>"$TMP/err"; then
  die "A step failed: $(grep -v 'Using a password' "$TMP/err")
Nothing was saved: the whole run was undone. Send this message to Claude."
fi

echo; echo "Verification:"
OTHER_AFTER="$(query "$OTHER_ROWS_SQL")"
[ "$OTHER_AFTER" = "$OTHER_BEFORE" ] || die "Non-test row counts changed: before $OTHER_BEFORE, after $OTHER_AFTER"
ok "existing (non-test) records unchanged"
LEFT="$(query "SELECT CONCAT_WS(' ', (SELECT COUNT(*) FROM ops_chat_messages WHERE body = 'AI Handling Audit test (fictional)' AND quickAction = 'claude_customer_task'), (SELECT COUNT(*) FROM ops_chat_messages WHERE body = 'AI Handling Audit test (fictional)' AND quickAction = 'claude_booking_action'), (SELECT COUNT(*) FROM team_quality_incidents WHERE sourceKey LIKE 'sms:audit-test-%'))")"
if [ "$MODE" = remove ]; then
  [ "$LEFT" = "0 0 0" ] || die "Test rows still present (tasks, changes, complaint labels): $LEFT"
  ok "no AI Handling Audit test data remains"
  printf '\n\033[32mDONE: AI Handling Audit test data removed.\033[0m\n'
  exit 0
fi
[ "$LEFT" = "8 4 1" ] || die "The test data is not as expected: tasks / changes / complaint labels = $LEFT (expected 8 4 1). Run with --remove, then send this output to Claude."
ok "8 fictional tasks, 4 AI booking changes, 1 complaint label"
printf '\n\033[32mDONE: AI Handling Audit test data created.\033[0m Next: open /admin/ai-handling-audit on staging (see README).\n'
printf 'To delete it later:  bash %s --remove\n' "$0"
