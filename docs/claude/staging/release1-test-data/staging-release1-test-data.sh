#!/bin/bash
# STAGING ONLY: creates (or, with --remove, deletes) fictional "(Release 1 Test)" bookings in leadflow_staging, to test
# Release 1 of the Launch27 migration: the 90-day recurring visits (Settings > General > Recurring visits > Run now),
# Skip this visit, a frequency change and whole-booking edits that must leave completed visits alone.
#
#   bash staging-release1-test-data.sh            create / re-create the test data
#   bash staging-release1-test-data.sh --remove   delete it again (including visits LeadFlow added to these bookings)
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
SNAP_WEEKLY='{"version":"public-book-v2","input":{"pricingMode":"home","serviceId":"standard","bedrooms":2,"bathrooms":1,"homeType":"House","condition":5,"maidCount":1,"hourCount":1,"extras":[],"recurrence":"weekly"},"serviceName":"Standard Cleaning","breakdown":{"pricingMode":"home","homeServiceBaseTotalCents":23900,"conditionMultiplier":1,"conditionAdjustmentCents":0,"hourlyServiceTotalCents":7000,"serviceSubtotalCents":23900,"extrasTotalCents":0,"firstCleaningTotalCents":23900,"futureVisitBaseTotalCents":23900,"futureVisitTotalCents":19100,"discountPercent":20,"extras":[]}}'

# Read-only: every column this script writes must exist, and every required column must be one it fills.
COLS="scheduling_teams.name scheduling_teams.isActive scheduling_teams.isArchived scheduling_teams.launch27TeamId cleaner_profiles.name cleaner_profiles.phone cleaner_profiles.language cleaner_profiles.isActive cleaner_profiles.launch27TeamId bookings.publicBookingNumber bookings.idempotencyKey bookings.commandHash bookings.source bookings.status bookings.availabilityStatus bookings.assignmentStatus bookings.paymentStatus bookings.customerName bookings.customerPhone bookings.customerEmail bookings.serviceId bookings.serviceName bookings.bedrooms bookings.bathrooms bookings.homeType bookings.extras bookings.specialRequestNotes bookings.companyNotes bookings.address bookings.requestedLocalDate bookings.requestedLocalTime bookings.requestedTimeZone bookings.requestedStartAt bookings.recurrence bookings.recurringIntentStatus bookings.pricingVersion bookings.firstCleaningTotalCents bookings.futureVisitTotalCents bookings.priceSnapshot bookings.createdAt bookings.updatedAt booking_series.bookingId booking_series.status booking_series.frequency booking_series.anchorLocalDate booking_series.anchorLocalTime booking_series.timeZone booking_series.firstCleaningTotalCents booking_series.futureVisitTotalCents booking_series.createdAt booking_series.updatedAt booking_assignments.bookingId booking_assignments.teamId booking_assignments.teamName booking_assignments.status booking_assignments.assignedAt booking_assignments.createdAt booking_assignments.updatedAt leadflow_jobs.origin leadflow_jobs.launch27BookingId leadflow_jobs.bookingId leadflow_jobs.jobDate leadflow_jobs.serviceDateTime leadflow_jobs.customerName leadflow_jobs.customerPhone leadflow_jobs.customerEmail leadflow_jobs.jobAddress leadflow_jobs.serviceName leadflow_jobs.bedrooms leadflow_jobs.bathrooms leadflow_jobs.extras leadflow_jobs.frequency leadflow_jobs.bookingStatus leadflow_jobs.teamName leadflow_jobs.teamId leadflow_jobs.customerNotes leadflow_jobs.jobTotalCents leadflow_jobs.nextOccurrenceCreatedAt"
LIST="$(printf "'%s'," $COLS)"; LIST="${LIST%,}"
UNION="$(printf "SELECT '%s' AS col UNION ALL " $COLS)"; UNION="${UNION% UNION ALL }"
DIAG="$(query "SELECT DATABASE(),
  IFNULL((SELECT GROUP_CONCAT(x.col) FROM ($UNION) AS x
     WHERE NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA = DATABASE() AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) = x.col)), 'NULL'),
  IFNULL((SELECT GROUP_CONCAT(CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME)) FROM information_schema.COLUMNS c
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('scheduling_teams', 'cleaner_profiles', 'bookings', 'booking_series', 'booking_assignments', 'leadflow_jobs')
       AND c.IS_NULLABLE = 'NO' AND c.COLUMN_DEFAULT IS NULL AND c.EXTRA NOT LIKE '%auto_increment%' AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) NOT IN ($LIST)), 'NULL'),
  CONVERT_TZ('2026-12-01 10:00:00', 'America/New_York', '+00:00')" 2>/dev/null || true)"
IFS=$'\t' read -r D_DB D_MISSING D_REQUIRED D_TZ <<< "$DIAG"
[ "$D_DB" = "$DB" ] || die "Check: current database = ${D_DB:-unknown}"
[ "$D_MISSING" = "NULL" ] || die "Check: columns missing in staging = $D_MISSING (send this line to Claude)"
[ "$D_REQUIRED" = "NULL" ] || die "Check: required columns this script does not fill = $D_REQUIRED (send this line to Claude)"
[ "$D_TZ" = "2026-12-01 15:00:00" ] || die "Check: timezone_check = $D_TZ (expected 2026-12-01 15:00:00)"
ok "schema and time-zone check"

TEST_BOOKINGS="SELECT id FROM (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-R1-%') AS t"
OTHER_ROWS_SQL="SELECT CONCAT_WS(' / ',
  (SELECT COUNT(*) FROM scheduling_teams WHERE name <> 'Team R1 (Release 1 Test)'),
  (SELECT COUNT(*) FROM cleaner_profiles WHERE name <> 'Team R1 (Release 1 Test)'),
  (SELECT COUNT(*) FROM bookings WHERE publicBookingNumber IS NULL OR publicBookingNumber NOT LIKE 'STG-R1-%'),
  (SELECT COUNT(*) FROM booking_series WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM booking_assignments WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM leadflow_jobs WHERE bookingId IS NULL OR bookingId NOT IN ($TEST_BOOKINGS)))"
OTHER_BEFORE="$(query "$OTHER_ROWS_SQL")"

echo
if [ "$MODE" = create ]; then
  echo "Ready to create the fictional \"(Release 1 Test)\" bookings in $DB on $DB_HOST."
  echo "(Earlier Release 1 test rows, including visits LeadFlow added to them, are replaced. Nothing else is touched.)"
else
  echo "Ready to DELETE the fictional \"(Release 1 Test)\" test data from $DB on $DB_HOST (including visits LeadFlow added to them)."
fi
if [ "${ASSUME_YES:-}" != 1 ]; then printf 'Press Enter to continue, or Ctrl-C to cancel: '; read -r _; fi

check() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows (expected $2) ', JSON_UNQUOTE(CAST(IF(ROW_COUNT() = $2, '\"OK\"', 'STOP_UNEXPECTED_ROW_COUNT') AS JSON)));"; }
removed() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows removed');"; }
# Positive whole numbers only and no bracket after the INTERVAL keyword: TiDB 7.5/8.1 read a bracket there as the INTERVAL() function.
D() { if [ "$1" -lt 0 ]; then echo "DATE_FORMAT(CURDATE() - INTERVAL ${1#-} DAY, '%Y-%m-%d')"; else echo "DATE_FORMAT(CURDATE() + INTERVAL $1 DAY, '%Y-%m-%d')"; fi; }
UTC() { echo "DATE_FORMAT(CONVERT_TZ(CONCAT($(D "$1"), ' $2:00'), 'America/New_York', '+00:00'), '%Y-%m-%dT%H:%i:%s.000Z')"; }
MS() { echo "TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', CONVERT_TZ(CONCAT($(D "$1"), ' $2:00'), 'America/New_York', '+00:00')) * 1000"; }

remove_sql() {
  cat <<SQL
-- Step R0: Remove Field Management rows the sync made from the test visits
DELETE FROM cleaner_jobs WHERE DATABASE() = 'leadflow_staging' AND customerName LIKE '% (Release 1 Test)';
$(removed "Step R0: Field Management rows of the test visits")
-- Step R1: Remove earlier Release 1 test visits (including visits LeadFlow added to these bookings)
DELETE FROM leadflow_jobs WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R1: earlier Release 1 test visits")
-- Step R2: Remove earlier Release 1 test team assignments
DELETE FROM booking_assignments WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R2: earlier Release 1 test team assignments")
-- Step R3: Remove earlier Release 1 test series
DELETE FROM booking_series WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R3: earlier Release 1 test series")
-- Step R4: Remove earlier Release 1 test bookings
DELETE FROM bookings WHERE DATABASE() = 'leadflow_staging' AND publicBookingNumber LIKE 'STG-R1-%';
$(removed "Step R4: earlier Release 1 test bookings")
-- Step R5: Remove the earlier Release 1 test team and its team contact
DELETE FROM cleaner_profiles WHERE DATABASE() = 'leadflow_staging' AND name = 'Team R1 (Release 1 Test)';
$(removed "Step R5a: earlier Release 1 test team contact")
DELETE FROM scheduling_teams WHERE DATABASE() = 'leadflow_staging' AND name = 'Team R1 (Release 1 Test)';
$(removed "Step R5: earlier Release 1 test team")
SQL
}

create_sql() {
  cat <<SQL
-- Step 1: Create 1 fictional team, linked like real teams (a fictional Launch27 team ID) with a fictional team contact
INSERT INTO scheduling_teams (name, isActive, isArchived, launch27TeamId) SELECT 'Team R1 (Release 1 Test)', 1, 0, 990141 FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1: 1 fictional team" 1)
INSERT INTO cleaner_profiles (name, phone, language, isActive, launch27TeamId) SELECT 'Team R1 (Release 1 Test)', '+12025550145', 'en', 1, 990141 FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1b: its fictional team contact (staging text simulator only)" 1)
-- Step 2: Create 4 fictional native bookings: Ada weekly (signed off), Bea tri-weekly (no team), Cal weekly (one visit skipped), Dot cancelled
INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, status, availabilityStatus, assignmentStatus, paymentStatus, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, homeType, extras, specialRequestNotes, companyNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, recurrence, recurringIntentStatus, pricingVersion, firstCleaningTotalCents, futureVisitTotalCents, priceSnapshot, createdAt, updatedAt)
SELECT b, UUID(), SHA2(UUID(), 256), 'public', s, 'requested', IF(b = 'STG-R1-B', 'unassigned', 'assigned'), 'not_started', n, p, e, 'standard', 'Standard Cleaning', 2, 1, 'House', JSON_ARRAY(), JSON_ARRAY(), 'Gate code 1234 (test)', a, d, tm, 'America/New_York', ms, r, 'intent_pending', 'public-book-v2', 23900, 19100, '$SNAP_WEEKLY', NOW(3), NOW(3) FROM (
  SELECT 'STG-R1-A' AS b, 'completed' AS s, 'Ada (Release 1 Test)' AS n, '+12025550141' AS p, 'r1-ada@example.com' AS e, '141 Test Street, Wilmington, DE' AS a, $(D -7) AS d, '09:00' AS tm, $(MS -7 09:00) AS ms, 'weekly' AS r UNION ALL
  SELECT 'STG-R1-B', 'needs_attention', 'Bea (Release 1 Test)', '+12025550142', 'r1-bea@example.com', '142 Test Street, Wilmington, DE', $(D -3), '10:00', $(MS -3 10:00), 'triweekly' UNION ALL
  SELECT 'STG-R1-C', 'needs_attention', 'Cal (Release 1 Test)', '+12025550143', 'r1-cal@example.com', '143 Test Street, Wilmington, DE', $(D -7), '11:00', $(MS -7 11:00), 'weekly' UNION ALL
  SELECT 'STG-R1-D', 'cancelled', 'Dot (Release 1 Test)', '+12025550144', 'r1-dot@example.com', '144 Test Street, Wilmington, DE', $(D 3), '12:00', $(MS 3 12:00), 'weekly'
) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 2: 4 fictional native bookings (no payment)" 4)
-- Step 3: Create their 4 recurring schedules (Dot's ended)
INSERT INTO booking_series (bookingId, status, frequency, anchorLocalDate, anchorLocalTime, timeZone, firstCleaningTotalCents, futureVisitTotalCents, createdAt, updatedAt)
SELECT id, IF(publicBookingNumber = 'STG-R1-D', 'cancelled', 'intent_pending'), recurrence, requestedLocalDate, requestedLocalTime, 'America/New_York', firstCleaningTotalCents, futureVisitTotalCents, NOW(3), NOW(3)
FROM bookings WHERE DATABASE() = 'leadflow_staging' AND publicBookingNumber LIKE 'STG-R1-%';
$(check "Step 3: 4 recurring schedules" 4)
-- Step 4: Assign the team to 3 bookings (Bea has no team)
INSERT INTO booking_assignments (bookingId, teamId, teamName, status, assignedAt, createdAt, updatedAt)
SELECT bk.id, t.id, t.name, 'assigned', NOW(3), NOW(3), NOW(3) FROM bookings bk JOIN scheduling_teams t ON CAST(t.name AS BINARY) = CAST('Team R1 (Release 1 Test)' AS BINARY)
WHERE DATABASE() = 'leadflow_staging' AND bk.publicBookingNumber IN ('STG-R1-A', 'STG-R1-C', 'STG-R1-D');
$(check "Step 4: team assigned to 3 bookings" 3)
-- Step 5: Create 7 visits. Ada: 1 signed-off visit. Bea: 1 visit, no team. Cal: 4 visits, the one in 7 days skipped. Dot: 1 cancelled visit.
INSERT INTO leadflow_jobs (origin, launch27BookingId, bookingId, jobDate, serviceDateTime, customerName, customerPhone, customerEmail, jobAddress, serviceName, bedrooms, bathrooms, extras, frequency, bookingStatus, teamName, teamId, customerNotes, jobTotalCents, nextOccurrenceCreatedAt)
SELECT x.o, NULL, bk.id, x.d, x.dt, bk.customerName, bk.customerPhone, bk.customerEmail, bk.address, bk.serviceName, bk.bedrooms, bk.bathrooms, '[]', x.f, x.s,
  IF(bk.publicBookingNumber = 'STG-R1-B', NULL, t.name), IF(bk.publicBookingNumber = 'STG-R1-B', NULL, t.id), 'Gate code 1234 (test)', IF(x.o = 'native_booking', bk.firstCleaningTotalCents, bk.futureVisitTotalCents),
  IF(x.claimed = 1, NOW(3), NULL)
FROM (
  SELECT 'STG-R1-A' AS b, 'native_booking' AS o, $(D -7) AS d, $(UTC -7 09:00) AS dt, 'completed' AS s, 'Weekly' AS f, 0 AS claimed UNION ALL
  SELECT 'STG-R1-B', 'native_booking', $(D -3), $(UTC -3 10:00), 'unassigned', 'Tri-weekly', 0 UNION ALL
  SELECT 'STG-R1-C', 'native_booking', $(D -7), $(UTC -7 11:00), 'completed', 'Weekly', 1 UNION ALL
  SELECT 'STG-R1-C', 'leadflow_recurrence', $(D 0), $(UTC 0 11:00), 'assigned', 'Weekly', 1 UNION ALL
  SELECT 'STG-R1-C', 'leadflow_recurrence', $(D 7), $(UTC 7 11:00), 'cancelled', 'Weekly', 1 UNION ALL
  SELECT 'STG-R1-C', 'leadflow_recurrence', $(D 14), $(UTC 14 11:00), 'assigned', 'Weekly', 0 UNION ALL
  SELECT 'STG-R1-D', 'native_booking', $(D 3), $(UTC 3 12:00), 'cancelled', 'Weekly', 1
) AS x JOIN bookings bk ON CAST(bk.publicBookingNumber AS BINARY) = CAST(x.b AS BINARY) JOIN scheduling_teams t ON CAST(t.name AS BINARY) = CAST('Team R1 (Release 1 Test)' AS BINARY)
WHERE DATABASE() = 'leadflow_staging';
$(check "Step 5: 7 visits of the 4 bookings" 7)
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
  if grep -q -E '3140|Invalid JSON' "$TMP/err"; then MSG="the row count was not what was expected"; else MSG="$(grep -v 'Using a password' "$TMP/err")"; fi
  die "A step failed: $MSG
Nothing was saved: the whole run was undone. Send this message to Claude."
fi

echo; echo "Verification:"
OTHER_AFTER="$(query "$OTHER_ROWS_SQL")"
[ "$OTHER_AFTER" = "$OTHER_BEFORE" ] || die "Non-test row counts changed: before $OTHER_BEFORE, after $OTHER_AFTER"
ok "existing (non-test) records unchanged: teams / team contacts / bookings / series / assignments / visits = $OTHER_AFTER"
if [ "$MODE" = remove ]; then
  LEFT="$(query "SELECT CONCAT((SELECT COUNT(*) FROM bookings WHERE publicBookingNumber LIKE 'STG-R1-%'), ' ', (SELECT COUNT(*) FROM leadflow_jobs WHERE customerName LIKE '% (Release 1 Test)'), ' ', (SELECT COUNT(*) FROM scheduling_teams WHERE name = 'Team R1 (Release 1 Test)'), ' ', (SELECT COUNT(*) FROM cleaner_profiles WHERE name = 'Team R1 (Release 1 Test)'), ' ', (SELECT COUNT(*) FROM cleaner_jobs WHERE customerName LIKE '% (Release 1 Test)'))")"
  [ "$LEFT" = "0 0 0 0 0" ] || die "Test rows still present (bookings, visits, team, team contact, Field Management rows): $LEFT"
  ok "no Release 1 test bookings, visits or team remain"
  printf '\n\033[32mDONE: Release 1 test data removed.\033[0m\n'
  exit 0
fi
CHECK="$(query "SELECT CONCAT_WS('|', bk.customerName, bk.publicBookingNumber, bk.recurrence, COUNT(j.id), SUM(j.bookingStatus = 'cancelled'))
FROM bookings bk JOIN leadflow_jobs j ON j.bookingId = bk.id WHERE bk.publicBookingNumber LIKE 'STG-R1-%' GROUP BY bk.customerName, bk.publicBookingNumber, bk.recurrence ORDER BY bk.publicBookingNumber")"
EXPECTED="Ada (Release 1 Test)|STG-R1-A|weekly|1|0
Bea (Release 1 Test)|STG-R1-B|triweekly|1|0
Cal (Release 1 Test)|STG-R1-C|weekly|4|1
Dot (Release 1 Test)|STG-R1-D|weekly|1|1"
if [ "$CHECK" != "$EXPECTED" ]; then
  printf 'Expected:\n%s\n\nFound:\n%s\n' "$EXPECTED" "$CHECK"
  die "The test data is not as expected (it was saved; run with --remove to delete it). Send this output to Claude."
fi
ok "4 test customers (customer|booking|frequency|visits|cancelled):"
printf '%s\n' "$CHECK" | sed 's/^/         /'
printf '\n\033[32mDONE: Release 1 test data created and verified.\033[0m Next: Settings > General > Recurring visits (see README).\n'
printf 'To delete it later:  bash %s --remove\n' "$0"
