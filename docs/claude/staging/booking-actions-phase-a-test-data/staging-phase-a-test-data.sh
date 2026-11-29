#!/bin/bash
# STAGING ONLY: creates (or, with --remove, deletes) the fictional Phase A booking-change test data in leadflow_staging:
# skip one recurring visit, cleaning instructions, team reassignment (plus a one-time booking and a Launch27 customer
# that must stay manual, and a one-time booking to reschedule). The two fictional teams get a fictional phone and a
# portal language (Team One: Spanish, Team Two: English) so the team text for instructions can be tried; staging's
# text simulator records it instead of sending it. Team Two uses the simulator's failure-test number (+1 202-555-0199:
# the first text after each start is refused), and Ivan's visits are Team Two's, so a failed team text can be tried.
#
#   bash staging-phase-a-test-data.sh            create / re-create the seven "(Phase A Test)" customers
#   bash staging-phase-a-test-data.sh --remove   delete them again
#
# It asks you to paste the STAGING DATABASE_URL (hidden; never shown, saved or logged) and refuses anything whose
# database is not leadflow_staging. All writes run as ONE transaction: if any step fails or changes an unexpected
# number of rows, nothing is saved. Only rows carrying the test markers are touched. Nothing is sent or charged.
# Needs the mysql client (Homebrew: mysql-client@8.4).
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

# Read-only: every column this script writes must exist, and every required column must be one it fills.
COLS="conversation_sessions.leadPhone conversation_sessions.leadName conversation_sessions.messageHistory scheduling_teams.name scheduling_teams.isActive scheduling_teams.isArchived bookings.publicBookingNumber bookings.idempotencyKey bookings.commandHash bookings.source bookings.status bookings.availabilityStatus bookings.assignmentStatus bookings.paymentStatus bookings.customerName bookings.customerPhone bookings.customerEmail bookings.serviceId bookings.serviceName bookings.bedrooms bookings.bathrooms bookings.homeType bookings.extras bookings.specialRequestNotes bookings.companyNotes bookings.address bookings.requestedLocalDate bookings.requestedLocalTime bookings.requestedTimeZone bookings.requestedStartAt bookings.recurrence bookings.recurringIntentStatus bookings.pricingVersion bookings.firstCleaningTotalCents bookings.futureVisitTotalCents bookings.priceSnapshot bookings.createdAt bookings.updatedAt booking_series.bookingId booking_series.status booking_series.frequency booking_series.anchorLocalDate booking_series.anchorLocalTime booking_series.timeZone booking_series.firstCleaningTotalCents booking_series.futureVisitTotalCents booking_series.createdAt booking_series.updatedAt booking_assignments.bookingId booking_assignments.teamId booking_assignments.teamName booking_assignments.status booking_assignments.assignedAt booking_assignments.createdAt booking_assignments.updatedAt leadflow_jobs.origin leadflow_jobs.launch27BookingId leadflow_jobs.bookingId leadflow_jobs.jobDate leadflow_jobs.serviceDateTime leadflow_jobs.customerName leadflow_jobs.customerPhone leadflow_jobs.customerEmail leadflow_jobs.jobAddress leadflow_jobs.serviceName leadflow_jobs.bedrooms leadflow_jobs.bathrooms leadflow_jobs.extras leadflow_jobs.frequency leadflow_jobs.bookingStatus leadflow_jobs.teamName leadflow_jobs.teamId leadflow_jobs.customerNotes leadflow_jobs.jobTotalCents leadflow_jobs.nextOccurrenceCreatedAt ops_chat_messages.channel ops_chat_messages.authorName ops_chat_messages.authorRole ops_chat_messages.body ops_chat_messages.quickAction ops_chat_messages.sessionId ops_chat_messages.cardStatus ops_chat_messages.activeDedupKey ops_chat_messages.lastActivityAt ops_chat_messages.metadata cleaner_profiles.name cleaner_profiles.phone cleaner_profiles.language cleaner_profiles.isActive cleaner_profiles.launch27TeamId"
# Every column the app reads from these tables (from the code's table definitions): a missing one would break the pages.
APP_COLS="bookings.id bookings.publicBookingNumber bookings.idempotencyKey bookings.commandHash bookings.source bookings.status bookings.availabilityStatus bookings.assignmentStatus bookings.paymentStatus bookings.paymentMethod bookings.bookedByAgentId bookings.bookedByAgentName bookings.customerName bookings.customerPhone bookings.customerEmail bookings.serviceId bookings.serviceName bookings.bedrooms bookings.bathrooms bookings.homeType bookings.extras bookings.specialRequestNotes bookings.address bookings.requestedLocalDate bookings.requestedLocalTime bookings.requestedTimeZone bookings.requestedStartAt bookings.recurrence bookings.recurringIntentStatus bookings.pricingVersion bookings.firstCleaningTotalCents bookings.futureVisitTotalCents bookings.manualAmountOverrides bookings.priceSnapshot bookings.companyNotes bookings.expiresAt bookings.createdAt bookings.updatedAt booking_series.id booking_series.bookingId booking_series.status booking_series.frequency booking_series.anchorLocalDate booking_series.anchorLocalTime booking_series.timeZone booking_series.firstCleaningTotalCents booking_series.futureVisitTotalCents booking_series.createdAt booking_series.updatedAt booking_assignments.id booking_assignments.bookingId booking_assignments.teamId booking_assignments.teamName booking_assignments.status booking_assignments.assignedByAgentId booking_assignments.assignedAt booking_assignments.unassignedAt booking_assignments.createdAt booking_assignments.updatedAt scheduling_teams.id scheduling_teams.name scheduling_teams.launch27TeamId scheduling_teams.homeAddress scheduling_teams.homeLat scheduling_teams.homeLng scheduling_teams.maxHoursPerDay scheduling_teams.skills scheduling_teams.isActive scheduling_teams.color scheduling_teams.minJobs scheduling_teams.maxJobs scheduling_teams.earliestStartTime scheduling_teams.tag scheduling_teams.regionTags scheduling_teams.isArchived scheduling_teams.createdAt scheduling_teams.updatedAt leadflow_jobs.id leadflow_jobs.origin leadflow_jobs.launch27BookingId leadflow_jobs.bookingSeriesId leadflow_jobs.bookingId leadflow_jobs.jobDate leadflow_jobs.serviceDateTime leadflow_jobs.customerName leadflow_jobs.customerPhone leadflow_jobs.customerEmail leadflow_jobs.jobAddress leadflow_jobs.serviceName leadflow_jobs.bedrooms leadflow_jobs.bathrooms leadflow_jobs.extras leadflow_jobs.frequency leadflow_jobs.bookingStatus leadflow_jobs.teamName leadflow_jobs.teamId leadflow_jobs.customerNotes leadflow_jobs.jobTotalCents leadflow_jobs.hasStripeCard leadflow_jobs.paymentBrand leadflow_jobs.paymentLast4 leadflow_jobs.customerRating leadflow_jobs.reviewChipsSelected leadflow_jobs.reviewFreeText leadflow_jobs.reviewDrafts leadflow_jobs.reviewDraftPicked leadflow_jobs.reviewDraftText leadflow_jobs.reviewCopied leadflow_jobs.reviewThumbtackOpenedAt leadflow_jobs.reviewCompletionSmsClaimedAt leadflow_jobs.reviewCompletionSmsSentAt leadflow_jobs.missingFromLaunch27At leadflow_jobs.nextOccurrenceCreatedAt leadflow_jobs.createdAt leadflow_jobs.updatedAt ops_chat_messages.id ops_chat_messages.cleanerJobId ops_chat_messages.channel ops_chat_messages.authorName ops_chat_messages.authorRole ops_chat_messages.body ops_chat_messages.mediaUrl ops_chat_messages.quickAction ops_chat_messages.metadata ops_chat_messages.replyToId ops_chat_messages.replyToBody ops_chat_messages.replyToAuthor ops_chat_messages.dmThread ops_chat_messages.threadParentId ops_chat_messages.createdAt ops_chat_messages.sessionId ops_chat_messages.lastActivityAt ops_chat_messages.cardStatus ops_chat_messages.activeDedupKey conversation_sessions.id conversation_sessions.leadPhone conversation_sessions.leadName conversation_sessions.stage conversation_sessions.quotedPrice conversation_sessions.serviceType conversation_sessions.bedrooms conversation_sessions.bathrooms conversation_sessions.extras conversation_sessions.selectedSlot conversation_sessions.address conversation_sessions.callPreference conversation_sessions.messageHistory conversation_sessions.quoteLeadId conversation_sessions.quoteSlug conversation_sessions.assignedAgentId conversation_sessions.assignedAgentName conversation_sessions.lastCalledAt conversation_sessions.lastCalledByAgentId conversation_sessions.lastCalledByAgentName conversation_sessions.isBooked conversation_sessions.bookedAt conversation_sessions.bookedByAgentId conversation_sessions.bookedByAgentName conversation_sessions.internalNotes conversation_sessions.aiMode conversation_sessions.bookedAmount conversation_sessions.utmSource conversation_sessions.utmMedium conversation_sessions.utmCampaign conversation_sessions.utmContent conversation_sessions.gclid conversation_sessions.leadSource conversation_sessions.reactivationLastPrice conversation_sessions.reactivationDiscountPct conversation_sessions.barkQA conversation_sessions.lastAiMessageAt conversation_sessions.autoFollowUpSent conversation_sessions.followUpDate conversation_sessions.followUpMessage conversation_sessions.followUpSent conversation_sessions.nudgeCount conversation_sessions.lostReason conversation_sessions.language conversation_sessions.preLangStage conversation_sessions.smsOptOut conversation_sessions.smsFlow conversation_sessions.lastProcessedMessageId conversation_sessions.lastInboundPhoneNumberId conversation_sessions.madisonDeferredUntil conversation_sessions.csResolvedAt conversation_sessions.csResolvedBy conversation_sessions.csResolvedByName conversation_sessions.csQueue conversation_sessions.aiClosingRecCache conversation_sessions.aiClosingRecCachedAt conversation_sessions.aiClosingRecMsgLen conversation_sessions.csPriorityTag conversation_sessions.csPriorityReason conversation_sessions.csPriorityTaggedAt conversation_sessions.csPriorityDismissedAt conversation_sessions.csMemoryCache conversation_sessions.csMemoryCachedMsgLen conversation_sessions.csStatusTier conversation_sessions.csStatusTieredAt conversation_sessions.csStatusMsgLen conversation_sessions.aiSummary conversation_sessions.aiSummaryHash conversation_sessions.preferredDates conversation_sessions.specialNotes conversation_sessions.respondedAt conversation_sessions.lastReadAt conversation_sessions.lastCustomerReplyAt conversation_sessions.lastMessageText conversation_sessions.lastMessageTs conversation_sessions.lastCustomerMessageTs conversation_sessions.lastMessageRole conversation_sessions.messageCount conversation_sessions.createdAt conversation_sessions.updatedAt booking_payment_profiles.id booking_payment_profiles.bookingId booking_payment_profiles.funnelRecordId booking_payment_profiles.paymentStatus booking_payment_profiles.version booking_payment_profiles.stripeCustomerId booking_payment_profiles.stripePaymentMethodId booking_payment_profiles.stripeSetupIntentId booking_payment_profiles.stripePaymentIntentId booking_payment_profiles.cardBrand booking_payment_profiles.cardLast4 booking_payment_profiles.cardExpMonth booking_payment_profiles.cardExpYear booking_payment_profiles.consentVersion booking_payment_profiles.consentText booking_payment_profiles.consentAcceptedAt booking_payment_profiles.authorizationExpiresAt booking_payment_profiles.authorizedAt booking_payment_profiles.capturedAt booking_payment_profiles.failureCode booking_payment_profiles.failureMessage booking_payment_profiles.createdAt booking_payment_profiles.updatedAt payment_authorizations.id payment_authorizations.cleanerJobId payment_authorizations.bookingPaymentProfileId payment_authorizations.customerPortalServiceRequestId payment_authorizations.jobLabel payment_authorizations.customerPhone payment_authorizations.customerName payment_authorizations.stripeCustomerId payment_authorizations.stripePaymentMethodId payment_authorizations.stripePaymentIntentId payment_authorizations.amountCents payment_authorizations.currency payment_authorizations.operation payment_authorizations.status payment_authorizations.errorMessage payment_authorizations.createdBy payment_authorizations.actionBy payment_authorizations.notes payment_authorizations.authorizedAt payment_authorizations.captureBefore payment_authorizations.capturedAt payment_authorizations.cancelledAt payment_authorizations.createdAt booking_cash_app_payments.id booking_cash_app_payments.bookingId booking_cash_app_payments.bookingPaymentProfileId booking_cash_app_payments.attempt booking_cash_app_payments.stripePaymentIntentId booking_cash_app_payments.idempotencyKey booking_cash_app_payments.returnToken booking_cash_app_payments.amountCents booking_cash_app_payments.currency booking_cash_app_payments.status booking_cash_app_payments.cardBrand booking_cash_app_payments.cardLast4 booking_cash_app_payments.paidAt booking_cash_app_payments.failureCode booking_cash_app_payments.failureMessage booking_cash_app_payments.createdAt booking_cash_app_payments.updatedAt cleaner_portal_job_progress.id cleaner_portal_job_progress.leadflowJobId cleaner_portal_job_progress.cleanerProfileId cleaner_portal_job_progress.teamId cleaner_portal_job_progress.jobStatus cleaner_portal_job_progress.etaTimestamp cleaner_portal_job_progress.etaTimeStr cleaner_portal_job_progress.arrivedAt cleaner_portal_job_progress.startedAt cleaner_portal_job_progress.arrivalSmsClaimedAt cleaner_portal_job_progress.arrivalSmsSentAt cleaner_portal_job_progress.arrivalSmsMessageId cleaner_portal_job_progress.arrivalSmsError cleaner_portal_job_progress.etaSmsClaimedMinutes cleaner_portal_job_progress.etaSmsSentMinutes cleaner_portal_job_progress.etaSmsMessageId cleaner_portal_job_progress.etaSmsError cleaner_portal_job_progress.createdAt cleaner_portal_job_progress.updatedAt cleaner_profiles.id cleaner_profiles.phone cleaner_profiles.language cleaner_profiles.isActive cleaner_profiles.launch27TeamId"
LIST="$(printf "'%s'," $COLS)"; LIST="${LIST%,}"
UNION="$(printf "SELECT '%s' AS col UNION ALL " $COLS $APP_COLS)"; UNION="${UNION% UNION ALL }"
DIAG="$(query "SELECT DATABASE(),
  (SELECT COUNT(*) FROM bookings),
  IFNULL((SELECT GROUP_CONCAT(x.col) FROM ($UNION) AS x
     WHERE NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA = DATABASE() AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) = x.col)), 'NULL'),
  IFNULL((SELECT GROUP_CONCAT(CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME)) FROM information_schema.COLUMNS c
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('conversation_sessions', 'scheduling_teams', 'bookings', 'booking_series', 'booking_assignments', 'leadflow_jobs', 'ops_chat_messages', 'cleaner_profiles')
       AND c.IS_NULLABLE = 'NO' AND c.COLUMN_DEFAULT IS NULL AND c.EXTRA NOT LIKE '%auto_increment%' AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) NOT IN ($LIST)), 'NULL'),
  CONVERT_TZ('2026-12-01 10:00:00', 'America/New_York', '+00:00')" 2>/dev/null || true)"
IFS=$'\t' read -r D_DB D_BOOKINGS D_MISSING D_REQUIRED D_TZ <<< "$DIAG"
[ "$D_DB" = "$DB" ] || die "Check: current database = ${D_DB:-unknown}"
[ "$D_MISSING" = "NULL" ] || die "Check: columns missing in staging = $D_MISSING (send this line to Claude)"
[ "$D_REQUIRED" = "NULL" ] || die "Check: required columns this script does not fill = $D_REQUIRED (send this line to Claude)"
[ "$D_TZ" = "2026-12-01 15:00:00" ] || die "Check: timezone_check = $D_TZ (expected 2026-12-01 15:00:00)"
ok "schema and time-zone check ($D_BOOKINGS bookings already in staging)"

PHONES="'+12025550111', '+12025550112', '+12025550113', '+12025550114', '+12025550115', '+12025550116', '+12025550117'"
OTHER_ROWS_SQL="SELECT CONCAT_WS(' / ',
  (SELECT COUNT(*) FROM conversation_sessions WHERE NOT (leadName LIKE '% (Phase A Test)' AND leadPhone IN ($PHONES))),
  (SELECT COUNT(*) FROM scheduling_teams WHERE name NOT LIKE '% (Phase A Test)'),
  (SELECT COUNT(*) FROM cleaner_profiles WHERE name NOT LIKE '% (Phase A Test)'),
  (SELECT COUNT(*) FROM bookings WHERE publicBookingNumber IS NULL OR publicBookingNumber NOT LIKE 'STG-PA-%'),
  (SELECT COUNT(*) FROM booking_series WHERE bookingId NOT IN (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%')),
  (SELECT COUNT(*) FROM booking_assignments WHERE bookingId NOT IN (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%')),
  (SELECT COUNT(*) FROM leadflow_jobs WHERE (bookingId IS NULL OR bookingId NOT IN (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%'))
     AND NOT (launch27BookingId = 990116 AND customerPhone = '+12025550116')),
  (SELECT COUNT(*) FROM ops_chat_messages WHERE activeDedupKey IS NULL OR (activeDedupKey NOT LIKE 'staging-pa-task:%'
     AND SUBSTRING_INDEX(activeDedupKey, ':dismissed:', 1) NOT IN (SELECT k FROM (SELECT CONCAT('claude-booking-action:v1:', id) AS k FROM ops_chat_messages WHERE activeDedupKey LIKE 'staging-pa-task:%') AS t))))"
OTHER_BEFORE="$(query "$OTHER_ROWS_SQL")"

echo
if [ "$MODE" = create ]; then
  echo "Ready to create the 7 fictional \"(Phase A Test)\" customers in $DB on $DB_HOST."
  echo "(Any earlier Phase A test rows are replaced. Real records and the earlier \"(Staging Test)\" data are not touched.)"
else
  echo "Ready to DELETE the fictional \"(Phase A Test)\" test data from $DB on $DB_HOST."
fi
if [ "${ASSUME_YES:-}" != 1 ]; then printf 'Press Enter to continue, or Ctrl-C to cancel: '; read -r _; fi

check() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows (expected $2) ', JSON_UNQUOTE(CAST(IF(ROW_COUNT() = $2, '\"OK\"', 'STOP_UNEXPECTED_ROW_COUNT') AS JSON)));"; }
removed() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows removed');"; }
# Positive whole numbers only and no bracket after the INTERVAL keyword: TiDB 7.5/8.1 read a bracket there as the INTERVAL() function (ERROR 1064).
D() { if [ "$1" -lt 0 ]; then echo "DATE_FORMAT(CURDATE() - INTERVAL ${1#-} DAY, '%Y-%m-%d')"; else echo "DATE_FORMAT(CURDATE() + INTERVAL $1 DAY, '%Y-%m-%d')"; fi; }
UTC() { echo "DATE_FORMAT(CONVERT_TZ(CONCAT($(D "$1"), ' $2:00'), 'America/New_York', '+00:00'), '%Y-%m-%dT%H:%i:%s.000Z')"; }
MS() { echo "TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', CONVERT_TZ(CONCAT($(D "$1"), ' $2:00'), 'America/New_York', '+00:00')) * 1000"; }
SNAP_WEEKLY='{"version":"public-book-v2","input":{"pricingMode":"home","serviceId":"standard","bedrooms":2,"bathrooms":1,"homeType":"House","condition":5,"maidCount":1,"hourCount":1,"extras":[],"recurrence":"weekly"},"serviceName":"Standard Cleaning","breakdown":{"pricingMode":"home","homeServiceBaseTotalCents":23900,"conditionMultiplier":1,"conditionAdjustmentCents":0,"hourlyServiceTotalCents":7000,"serviceSubtotalCents":23900,"extrasTotalCents":0,"firstCleaningTotalCents":23900,"futureVisitBaseTotalCents":23900,"futureVisitTotalCents":19100,"discountPercent":20,"extras":[]}}'
SNAP_ONCE='{"version":"public-book-v2","input":{"pricingMode":"home","serviceId":"standard","bedrooms":2,"bathrooms":1,"homeType":"House","condition":5,"maidCount":1,"hourCount":1,"extras":[],"recurrence":"one-time"},"serviceName":"Standard Cleaning","breakdown":{"pricingMode":"home","homeServiceBaseTotalCents":23900,"conditionMultiplier":1,"conditionAdjustmentCents":0,"hourlyServiceTotalCents":7000,"serviceSubtotalCents":23900,"extrasTotalCents":0,"firstCleaningTotalCents":23900,"futureVisitBaseTotalCents":23900,"futureVisitTotalCents":null,"discountPercent":0,"extras":[]}}'

remove_sql() {
  cat <<SQL
-- Step R1: Remove earlier Phase A test proposals (active and dismissed)
DELETE FROM ops_chat_messages WHERE DATABASE() = 'leadflow_staging' AND activeDedupKey LIKE 'claude-booking-action:v1:%'
  AND SUBSTRING_INDEX(activeDedupKey, ':dismissed:', 1) IN (SELECT k FROM (SELECT CONCAT('claude-booking-action:v1:', id) AS k FROM ops_chat_messages WHERE activeDedupKey LIKE 'staging-pa-task:%') AS t);
$(removed "Step R1: earlier Phase A test proposals")
-- Step R2: Remove earlier Phase A test tasks
DELETE FROM ops_chat_messages WHERE DATABASE() = 'leadflow_staging' AND activeDedupKey LIKE 'staging-pa-task:%';
$(removed "Step R2: earlier Phase A test tasks")
-- Step R3: Remove earlier Phase A test visits (including next visits LeadFlow created, and the Launch27 test visit)
DELETE FROM leadflow_jobs WHERE DATABASE() = 'leadflow_staging' AND (bookingId IN (SELECT id FROM (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%') AS t)
  OR (launch27BookingId = 990116 AND customerPhone = '+12025550116'));
$(removed "Step R3: earlier Phase A test visits")
-- Step R4: Remove earlier Phase A test team assignments
DELETE FROM booking_assignments WHERE DATABASE() = 'leadflow_staging' AND bookingId IN (SELECT id FROM (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%') AS t);
$(removed "Step R4: earlier Phase A test team assignments")
-- Step R5: Remove earlier Phase A test series
DELETE FROM booking_series WHERE DATABASE() = 'leadflow_staging' AND bookingId IN (SELECT id FROM (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%') AS t);
$(removed "Step R5: earlier Phase A test series")
-- Step R6: Remove earlier Phase A test bookings
DELETE FROM bookings WHERE DATABASE() = 'leadflow_staging' AND publicBookingNumber LIKE 'STG-PA-%';
$(removed "Step R6: earlier Phase A test bookings")
-- Step R7a: Remove earlier Phase A test team contacts (fictional phones)
DELETE FROM cleaner_profiles WHERE DATABASE() = 'leadflow_staging' AND name IN ('Team One (Phase A Test)', 'Team Two (Phase A Test)');
$(removed "Step R7a: earlier Phase A test team contacts")
-- Step R7: Remove earlier Phase A test teams
DELETE FROM scheduling_teams WHERE DATABASE() = 'leadflow_staging' AND name IN ('Team One (Phase A Test)', 'Team Two (Phase A Test)');
$(removed "Step R7: earlier Phase A test teams")
-- Step R8: Remove earlier Phase A test conversations
DELETE FROM conversation_sessions WHERE DATABASE() = 'leadflow_staging' AND leadName LIKE '% (Phase A Test)' AND leadPhone IN ($PHONES);
$(removed "Step R8: earlier Phase A test conversations")
SQL
}

# Customer messages, already written as SQL text (an apostrophe is doubled: '').
MSG_F="Hi! Can we skip this week''s cleaning? We''ll be away. See you the week after!"
MSG_G="From now on please use the side door, the front lock is broken. Thanks!"
MSG_H="Could Team Two do this week''s cleaning instead? Just this once."
MSG_I="Our new puppy will be home, please keep the back door closed during the cleaning."
MSG_J="Can we skip that cleaning? Thank you"
MSG_K="Can we skip next week''s cleaning please?"
MSG_L="Something came up. Could we move my cleaning three days later, at 2pm?"
# CASE on the task key, one value per customer F G H I J K L (the form the Phase 1 script ran on staging).
pick() { echo "CASE activeDedupKey WHEN 'staging-pa-task:F' THEN '$1' WHEN 'staging-pa-task:G' THEN '$2' WHEN 'staging-pa-task:H' THEN '$3' WHEN 'staging-pa-task:I' THEN '$4' WHEN 'staging-pa-task:J' THEN '$5' WHEN 'staging-pa-task:K' THEN '$6' WHEN 'staging-pa-task:L' THEN '$7' END"; }

create_sql() {
  cat <<SQL
-- Step 1: Create 7 fictional conversations
INSERT INTO conversation_sessions (leadPhone, leadName, messageHistory)
SELECT p, n, JSON_ARRAY(JSON_OBJECT('role', 'user', 'content', m, 'ts', UNIX_TIMESTAMP() * 1000, 'opMsgId', CONCAT('staging-pa-message-', l))) FROM (
  SELECT '+12025550111' AS p, 'Fiona (Phase A Test)' AS n, '$MSG_F' AS m, 'F' AS l UNION ALL
  SELECT '+12025550112', 'Gabe (Phase A Test)', '$MSG_G', 'G' UNION ALL
  SELECT '+12025550113', 'Hana (Phase A Test)', '$MSG_H', 'H' UNION ALL
  SELECT '+12025550114', 'Ivan (Phase A Test)', '$MSG_I', 'I' UNION ALL
  SELECT '+12025550115', 'Jade (Phase A Test)', '$MSG_J', 'J' UNION ALL
  SELECT '+12025550116', 'Kim (Phase A Test)', '$MSG_K', 'K' UNION ALL
  SELECT '+12025550117', 'Lena (Phase A Test)', '$MSG_L', 'L'
) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1: 7 fictional conversations" 7)
-- Step 2: Create 2 fictional teams
INSERT INTO scheduling_teams (name, isActive, isArchived)
SELECT n, 1, 0 FROM (SELECT 'Team One (Phase A Test)' AS n UNION ALL SELECT 'Team Two (Phase A Test)') AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 2: 2 fictional teams" 2)
-- Step 2b: Give the 2 fictional teams a fictional phone and a portal language (no portal password: no portal sign-in)
INSERT INTO cleaner_profiles (name, phone, language, isActive, launch27TeamId)
SELECT t.name, IF(t.name = 'Team One (Phase A Test)', '+12025550190', '+12025550199'), IF(t.name = 'Team One (Phase A Test)', 'es', 'en'), 1, t.id
FROM scheduling_teams t WHERE DATABASE() = 'leadflow_staging' AND t.name IN ('Team One (Phase A Test)', 'Team Two (Phase A Test)');
$(check "Step 2b: 2 fictional team contacts" 2)
-- Step 3: Create 6 fictional native bookings (no payment)
INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, status, availabilityStatus, assignmentStatus, paymentStatus, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, homeType, extras, specialRequestNotes, companyNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, recurrence, recurringIntentStatus, pricingVersion, firstCleaningTotalCents, futureVisitTotalCents, priceSnapshot, createdAt, updatedAt)
SELECT b, UUID(), SHA2(UUID(), 256), 'public', 'needs_attention', 'requested', 'assigned', 'not_started', n, p, e, 'standard', 'Standard Cleaning', 2, 1, 'House', JSON_ARRAY(), JSON_ARRAY(), 'Gate code 1234 (test)', a, d, tm, 'America/New_York', ms, r, IF(r = 'one-time', NULL, 'intent_pending'), 'public-book-v2', 23900, IF(r = 'one-time', NULL, 19100), IF(r = 'one-time', '$SNAP_ONCE', '$SNAP_WEEKLY'), NOW(3), NOW(3) FROM (
  SELECT 'STG-PA-F' AS b, 'Fiona (Phase A Test)' AS n, '+12025550111' AS p, 'phase-a-fiona@example.com' AS e, '171 Test Street, Wilmington, DE' AS a, $(D -11) AS d, '09:00' AS tm, $(MS -11 09:00) AS ms, 'weekly' AS r UNION ALL
  SELECT 'STG-PA-G', 'Gabe (Phase A Test)', '+12025550112', 'phase-a-gabe@example.com', '172 Test Street, Wilmington, DE', $(D -10), '10:00', $(MS -10 10:00), 'weekly' UNION ALL
  SELECT 'STG-PA-H', 'Hana (Phase A Test)', '+12025550113', 'phase-a-hana@example.com', '173 Test Street, Wilmington, DE', $(D -9), '11:00', $(MS -9 11:00), 'weekly' UNION ALL
  SELECT 'STG-PA-I', 'Ivan (Phase A Test)', '+12025550114', 'phase-a-ivan@example.com', '174 Test Street, Wilmington, DE', $(D -8), '09:00', $(MS -8 09:00), 'weekly' UNION ALL
  SELECT 'STG-PA-J', 'Jade (Phase A Test)', '+12025550115', 'phase-a-jade@example.com', '175 Test Street, Wilmington, DE', $(D 5), '10:00', $(MS 5 10:00), 'one-time' UNION ALL
  SELECT 'STG-PA-L', 'Lena (Phase A Test)', '+12025550117', 'phase-a-lena@example.com', '177 Test Street, Wilmington, DE', $(D 6), '10:00', $(MS 6 10:00), 'one-time'
) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 3: 6 fictional native bookings (no payment)" 6)
-- Step 4: Create the 4 weekly series
INSERT INTO booking_series (bookingId, status, frequency, anchorLocalDate, anchorLocalTime, timeZone, firstCleaningTotalCents, futureVisitTotalCents, createdAt, updatedAt)
SELECT id, 'intent_pending', 'weekly', requestedLocalDate, requestedLocalTime, 'America/New_York', firstCleaningTotalCents, futureVisitTotalCents, NOW(3), NOW(3)
FROM bookings WHERE DATABASE() = 'leadflow_staging' AND publicBookingNumber IN ('STG-PA-F', 'STG-PA-G', 'STG-PA-H', 'STG-PA-I');
$(check "Step 4: 4 weekly series" 4)
-- Step 5: Assign the teams to the 6 bookings (Ivan: Team Two; everyone else: Team One)
INSERT INTO booking_assignments (bookingId, teamId, teamName, status, assignedAt, createdAt, updatedAt)
SELECT bk.id, t.id, t.name, 'assigned', NOW(3), NOW(3), NOW(3) FROM bookings bk
JOIN scheduling_teams t ON CAST(t.name AS BINARY) = CAST(IF(bk.publicBookingNumber = 'STG-PA-I', 'Team Two (Phase A Test)', 'Team One (Phase A Test)') AS BINARY)
WHERE DATABASE() = 'leadflow_staging' AND bk.publicBookingNumber LIKE 'STG-PA-%';
$(check "Step 5: teams assigned to the 6 bookings" 6)
-- Step 6: Create 15 visits: 2 completed + upcoming for each weekly customer, Jade's and Lena's one-time visits, Kim's Launch27 visit
INSERT INTO leadflow_jobs (origin, launch27BookingId, bookingId, jobDate, serviceDateTime, customerName, customerPhone, customerEmail, jobAddress, serviceName, bedrooms, bathrooms, extras, frequency, bookingStatus, teamName, teamId, customerNotes, jobTotalCents, nextOccurrenceCreatedAt)
SELECT x.o, NULL, bk.id, x.d, x.dt, bk.customerName, bk.customerPhone, bk.customerEmail, bk.address, bk.serviceName, bk.bedrooms, bk.bathrooms, '[]', IF(bk.recurrence = 'one-time', 'One time', 'Weekly'), x.s,
  t.name, t.id, 'Gate code 1234 (test)', IF(x.o = 'native_booking', bk.firstCleaningTotalCents, bk.futureVisitTotalCents), IF(x.claimed = 1, NOW(3), NULL)
FROM (
  SELECT 'STG-PA-F' AS b, 'native_booking' AS o, $(D -11) AS d, $(UTC -11 09:00) AS dt, 'completed' AS s, 1 AS claimed UNION ALL
  SELECT 'STG-PA-F', 'leadflow_recurrence', $(D -4), $(UTC -4 09:00), 'completed', 1 UNION ALL
  SELECT 'STG-PA-F', 'leadflow_recurrence', $(D 3), $(UTC 3 09:00), 'assigned', 0 UNION ALL
  SELECT 'STG-PA-G', 'native_booking', $(D -10), $(UTC -10 10:00), 'completed', 1 UNION ALL
  SELECT 'STG-PA-G', 'leadflow_recurrence', $(D -3), $(UTC -3 10:00), 'completed', 1 UNION ALL
  SELECT 'STG-PA-G', 'leadflow_recurrence', $(D 4), $(UTC 4 10:00), 'assigned', 1 UNION ALL
  SELECT 'STG-PA-G', 'leadflow_recurrence', $(D 11), $(UTC 11 10:00), 'assigned', 0 UNION ALL
  SELECT 'STG-PA-H', 'native_booking', $(D -9), $(UTC -9 11:00), 'completed', 1 UNION ALL
  SELECT 'STG-PA-H', 'leadflow_recurrence', $(D -2), $(UTC -2 11:00), 'completed', 1 UNION ALL
  SELECT 'STG-PA-H', 'leadflow_recurrence', $(D 5), $(UTC 5 11:00), 'assigned', 0 UNION ALL
  SELECT 'STG-PA-I', 'native_booking', $(D -8), $(UTC -8 09:00), 'completed', 1 UNION ALL
  SELECT 'STG-PA-I', 'leadflow_recurrence', $(D -1), $(UTC -1 09:00), 'completed', 1 UNION ALL
  SELECT 'STG-PA-I', 'leadflow_recurrence', $(D 6), $(UTC 6 09:00), 'assigned', 0 UNION ALL
  SELECT 'STG-PA-J', 'native_booking', $(D 5), $(UTC 5 10:00), 'assigned', 0 UNION ALL
  SELECT 'STG-PA-L', 'native_booking', $(D 6), $(UTC 6 10:00), 'assigned', 0
) AS x JOIN bookings bk ON CAST(bk.publicBookingNumber AS BINARY) = CAST(x.b AS BINARY)
JOIN scheduling_teams t ON CAST(t.name AS BINARY) = CAST(IF(x.b = 'STG-PA-I', 'Team Two (Phase A Test)', 'Team One (Phase A Test)') AS BINARY) WHERE DATABASE() = 'leadflow_staging';
$(check "Step 6a: 15 native visits (8 completed, 7 upcoming)" 15)
INSERT INTO leadflow_jobs (origin, launch27BookingId, bookingId, jobDate, serviceDateTime, customerName, customerPhone, jobAddress, serviceName, frequency, bookingStatus, teamName, customerNotes)
SELECT 'launch27_import', 990116, NULL, $(D 4), $(UTC 4 10:00), 'Kim (Phase A Test)', '+12025550116', '176 Test Street, Wilmington, DE', 'Standard Cleaning', 'Weekly', 'assigned', 'Launch27 Test Team', 'imported (test)'
FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 6b: 1 Launch27 test visit for Kim" 1)
-- Step 7: Create 7 task rows (hidden until the next step)
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, sessionId, cardStatus, activeDedupKey, lastActivityAt)
SELECT NULL, 'Instinct', 'system', x.ti, NULL, cs.id, 'active', x.dk, UNIX_TIMESTAMP() * 1000 FROM (
  SELECT '+12025550111' AS p, 'Fiona (Phase A Test)' AS n, 'Skip this week''s cleaning' AS ti, 'staging-pa-task:F' AS dk UNION ALL
  SELECT '+12025550112', 'Gabe (Phase A Test)', 'Use the side door from now on', 'staging-pa-task:G' UNION ALL
  SELECT '+12025550113', 'Hana (Phase A Test)', 'Team Two for this week''s cleaning', 'staging-pa-task:H' UNION ALL
  SELECT '+12025550114', 'Ivan (Phase A Test)', 'Keep the back door closed (puppy)', 'staging-pa-task:I' UNION ALL
  SELECT '+12025550115', 'Jade (Phase A Test)', 'Skip the cleaning', 'staging-pa-task:J' UNION ALL
  SELECT '+12025550116', 'Kim (Phase A Test)', 'Skip next week''s cleaning', 'staging-pa-task:K' UNION ALL
  SELECT '+12025550117', 'Lena (Phase A Test)', 'Move the cleaning three days later at 2pm', 'staging-pa-task:L'
) AS x JOIN conversation_sessions cs ON CAST(cs.leadPhone AS BINARY) = CAST(x.p AS BINARY) AND CAST(cs.leadName AS BINARY) = CAST(x.n AS BINARY) WHERE DATABASE() = 'leadflow_staging';
$(check "Step 7: 7 task rows" 7)
-- Step 8: Complete the 7 tasks and show them in Command Chat
UPDATE ops_chat_messages SET channel = 'command', quickAction = 'claude_customer_task', metadata = JSON_OBJECT('taskId', id, 'task', JSON_OBJECT(
  'id', id, 'version', 1, 'kind', 'claude_customer_task', 'sessionId', sessionId,
  'customerName', $(pick 'Fiona (Phase A Test)' 'Gabe (Phase A Test)' 'Hana (Phase A Test)' 'Ivan (Phase A Test)' 'Jade (Phase A Test)' 'Kim (Phase A Test)' 'Lena (Phase A Test)'),
  'customerPhone', $(pick '+12025550111' '+12025550112' '+12025550113' '+12025550114' '+12025550115' '+12025550116' '+12025550117'),
  'sourceMessageId', CONCAT('staging-pa-message-', RIGHT(activeDedupKey, 1)),
  'sourceText', $(pick "$MSG_F" "$MSG_G" "$MSG_H" "$MSG_I" "$MSG_J" "$MSG_K" "$MSG_L"), 'receivedAt', UNIX_TIMESTAMP() * 1000,
  'receivingPhoneNumberId', 'PN-staging-test', 'receivingPhoneNumber', '+12025550100', 'title', body,
  'items', JSON_ARRAY(JSON_OBJECT('id', 'item-1',
    'title', $(pick "Skip this week''s cleaning" 'Use the side door from now on' "Team Two for this week''s cleaning" 'Tell the cleaners to keep the back door closed' 'Skip the cleaning' "Skip next week''s cleaning" 'Move the cleaning three days later at 2pm'),
    'evidenceQuote', $(pick "skip this week''s cleaning" 'From now on please use the side door' "Could Team Two do this week''s cleaning instead?" 'please keep the back door closed during the cleaning' 'Can we skip that cleaning?' "skip next week''s cleaning" 'move my cleaning three days later, at 2pm'),
    'completedBy', NULL, 'completedAt', NULL)),
  'status', 'unclaimed', 'owner', NULL, 'claimedAt', NULL, 'completedAt', NULL, 'completedBy', NULL, 'completionNote', NULL,
  'reply', JSON_OBJECT('text', 'Thanks! We''ll take care of it and confirm once it''s done.', 'status', 'sent', 'providerMessageId', CONCAT('staging-pa-reply-', RIGHT(activeDedupKey, 1))),
  'activity', JSON_ARRAY(JSON_OBJECT('action', 'created', 'actor', NULL, 'at', UNIX_TIMESTAMP() * 1000, 'note', NULL))))
WHERE DATABASE() = 'leadflow_staging' AND activeDedupKey IN ('staging-pa-task:F', 'staging-pa-task:G', 'staging-pa-task:H', 'staging-pa-task:I', 'staging-pa-task:J', 'staging-pa-task:K', 'staging-pa-task:L') AND sessionId IS NOT NULL;
$(check "Step 8: 7 tasks shown in Command Chat" 7)
-- Step 9: Add Claude-style proposals for Fiona, Gabe, Hana, Jade, Kim and Lena (Ivan has none: staff set it up)
INSERT INTO ops_chat_messages (channel, authorName, authorRole, body, quickAction, cardStatus, activeDedupKey, lastActivityAt, metadata)
SELECT 'instinct_booking_action', 'Instinct', 'system', 'Booking change proposal', 'claude_booking_action', 'active', CONCAT('claude-booking-action:v1:', m.id), UNIX_TIMESTAMP() * 1000,
  JSON_OBJECT('version', 1, 'taskId', m.id, 'source', 'claude', 'itemId', 'item-1',
    'request', JSON_OBJECT('type', x.ty, 'visitDate', x.vd, 'jobId', NULL, 'newDate', x.nd, 'newTime', x.nt, 'evidenceQuote', x.q, 'scope', x.sc, 'instructions', x.ins, 'teamId', NULL, 'teamName', x.tn,
      'teamTranslations', IF(x.ty = 'update_instructions', JSON_OBJECT('source', x.ins, 'es', 'Por favor usen la puerta lateral; la cerradura de la puerta principal está rota.',
        'pt', 'Por favor usem a porta lateral; a fechadura da frente está quebrada.'), NULL)),
    'revision', 1, 'status', 'proposed', 'execution', NULL, 'verification', NULL, 'confirmation', NULL,
    'history', JSON_ARRAY(JSON_OBJECT('action', 'proposed', 'actor', NULL, 'at', UNIX_TIMESTAMP() * 1000, 'note', 'Proposed by Claude (staging test data)')))
FROM (
  SELECT 'staging-pa-task:F' AS dk, 'skip_visit' AS ty, $(D 3) AS vd, 'skip this week''s cleaning' AS q, 'visit' AS sc, NULL AS ins, NULL AS tn, NULL AS nd, NULL AS nt UNION ALL
  SELECT 'staging-pa-task:G', 'update_instructions', $(D 4), 'From now on please use the side door', 'future', 'Please use the side door; the front lock is broken.', NULL, NULL, NULL UNION ALL
  SELECT 'staging-pa-task:H', 'reassign_team', $(D 5), 'Could Team Two do this week''s cleaning instead?', 'visit', NULL, 'Team Two', NULL, NULL UNION ALL
  SELECT 'staging-pa-task:J', 'skip_visit', $(D 5), 'Can we skip that cleaning?', 'visit', NULL, NULL, NULL, NULL UNION ALL
  SELECT 'staging-pa-task:K', 'skip_visit', $(D 4), 'skip next week''s cleaning', 'visit', NULL, NULL, NULL, NULL UNION ALL
  SELECT 'staging-pa-task:L', 'reschedule_visit', $(D 6), 'move my cleaning three days later, at 2pm', 'visit', NULL, NULL, $(D 9), '14:00'
) AS x JOIN ops_chat_messages m ON CAST(m.activeDedupKey AS BINARY) = CAST(x.dk AS BINARY) AND m.quickAction = 'claude_customer_task' WHERE DATABASE() = 'leadflow_staging';
$(check "Step 9: 6 Claude-style proposals" 6)
SQL
}

{
  echo "START TRANSACTION;"
  echo "SELECT CONCAT(RPAD('Database check: ', 64, '.'), ' ', DATABASE(), ' ', JSON_UNQUOTE(CAST(IF(DATABASE() = 'leadflow_staging', '\"OK\"', 'STOP_WRONG_DATABASE') AS JSON)));"
  remove_sql
  [ "$MODE" = create ] && create_sql
  echo "COMMIT;"
} > "$TMP/run.sql"

echo; echo "Running (one transaction; any error undoes everything):"
if ! sql -N -B < "$TMP/run.sql" 2>"$TMP/err"; then
  LINE="$(grep -oE 'at line [0-9]+' "$TMP/err" | grep -oE '[0-9]+' | head -1 || true)"
  STEP=""; [ -n "$LINE" ] && STEP="$(awk -v n="$LINE" 'NR <= n && /^-- Step /{s = substr($0, 4)} END{print s}' "$TMP/run.sql")"
  if grep -q -E '3140|Invalid JSON' "$TMP/err"; then MSG="the row count was not what was expected"; else MSG="$(grep -v 'Using a password' "$TMP/err")"; fi
  die "${STEP:-a step} failed: $MSG
Nothing was saved: the whole run was undone. Send this message to Claude."
fi

echo; echo "Verification:"
OTHER_AFTER="$(query "$OTHER_ROWS_SQL")"
[ "$OTHER_AFTER" = "$OTHER_BEFORE" ] || die "Non-test row counts changed: before $OTHER_BEFORE, after $OTHER_AFTER"
ok "existing (non-test) records unchanged: conversations / teams / bookings / series / assignments / visits / messages = $OTHER_AFTER"

if [ "$MODE" = remove ]; then
  LEFT="$(query "SELECT CONCAT((SELECT COUNT(*) FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%'), ' ', (SELECT COUNT(*) FROM ops_chat_messages WHERE activeDedupKey LIKE 'staging-pa-task:%'), ' ', (SELECT COUNT(*) FROM scheduling_teams WHERE name LIKE '% (Phase A Test)'), ' ', (SELECT COUNT(*) FROM cleaner_profiles WHERE name LIKE '% (Phase A Test)'))")"
  [ "$LEFT" = "0 0 0 0" ] || die "Test rows still present (bookings, tasks, teams, team contacts): $LEFT"
  ok "no Phase A test bookings, tasks, teams or team contacts remain"
  printf '\n\033[32mDONE: Phase A staging test data removed.\033[0m\n'
  exit 0
fi

CHECK="$(query "SELECT CONCAT_WS('|', cs.leadName, IFNULL(bk.publicBookingNumber, 'Launch27 only'), IFNULL(bk.recurrence, '-'),
  (SELECT COUNT(*) FROM leadflow_jobs j WHERE (j.bookingId = bk.id) OR (bk.id IS NULL AND j.launch27BookingId = 990116 AND j.customerPhone = cs.leadPhone)),
  (SELECT COUNT(*) FROM leadflow_jobs j WHERE j.bookingId = bk.id AND j.bookingStatus = 'completed'),
  (SELECT COUNT(*) FROM ops_chat_messages m WHERE m.sessionId = cs.id AND m.quickAction = 'claude_customer_task' AND m.channel = 'command'),
  IFNULL((SELECT JSON_UNQUOTE(JSON_EXTRACT(p.metadata, '\$.request.type')) FROM ops_chat_messages p WHERE CAST(p.activeDedupKey AS BINARY) IN (SELECT CAST(CONCAT('claude-booking-action:v1:', m.id) AS BINARY) FROM ops_chat_messages m WHERE m.sessionId = cs.id AND m.quickAction = 'claude_customer_task')), 'none'))
FROM conversation_sessions cs LEFT JOIN bookings bk ON CAST(bk.customerPhone AS BINARY) = CAST(cs.leadPhone AS BINARY) AND bk.publicBookingNumber LIKE 'STG-PA-%'
WHERE cs.leadName LIKE '% (Phase A Test)' AND cs.leadPhone IN ($PHONES) ORDER BY cs.leadName;
SELECT CONCAT('test bookings with any payment|', COUNT(*)) FROM bookings WHERE publicBookingNumber LIKE 'STG-PA-%' AND paymentStatus <> 'not_started';
SELECT CONCAT('test teams|', COUNT(*)) FROM scheduling_teams WHERE name LIKE '% (Phase A Test)' AND isActive = 1 AND isArchived = 0;
SELECT CONCAT('test team contacts|', GROUP_CONCAT(CONCAT(name, ' ', language) ORDER BY name SEPARATOR ', ')) FROM cleaner_profiles WHERE name LIKE '% (Phase A Test)';")"
EXPECTED="Fiona (Phase A Test)|STG-PA-F|weekly|3|2|1|skip_visit
Gabe (Phase A Test)|STG-PA-G|weekly|4|2|1|update_instructions
Hana (Phase A Test)|STG-PA-H|weekly|3|2|1|reassign_team
Ivan (Phase A Test)|STG-PA-I|weekly|3|2|1|none
Jade (Phase A Test)|STG-PA-J|one-time|1|0|1|skip_visit
Kim (Phase A Test)|Launch27 only|-|1|0|1|skip_visit
Lena (Phase A Test)|STG-PA-L|one-time|1|0|1|reschedule_visit
test bookings with any payment|0
test teams|2
test team contacts|Team One (Phase A Test) es, Team Two (Phase A Test) en"
if [ "$CHECK" != "$EXPECTED" ]; then
  printf 'Expected:\n%s\n\nFound:\n%s\n' "$EXPECTED" "$CHECK"
  die "The test data is not as expected (it was saved; run with --remove to delete it). Send this output to Claude."
fi
ok "7 test customers (customer|booking|type|visits|completed|task|proposal):"
printf '%s\n' "$CHECK" | sed -n 1,7p | sed 's/^/         /'
ok "2 test teams (Team One: Spanish, Team Two: English, fictional phones); no payment on any test booking"
printf '\n\033[32mDONE: Phase A staging test data created and verified.\033[0m Open Command Chat > Tasks on the staging site.\n'
printf 'To delete it later:  bash %s --remove\n' "$0"
