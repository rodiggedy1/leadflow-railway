#!/bin/bash
# STAGING ONLY: creates (or, with --remove, deletes) fictional "(Startup Test)" bookings and visits in leadflow_staging,
# to test the production-restart fix on staging: native next visits must survive a restart, a Launch27 customer's
# LeadFlow-made row must still be marked, and the recovery script must bring back only the safe hidden visits.
#
#   bash staging-startup-test-data.sh            create / re-create the test data
#   bash staging-startup-test-data.sh --remove   delete it again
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
COLS="scheduling_teams.name scheduling_teams.isActive scheduling_teams.isArchived bookings.publicBookingNumber bookings.idempotencyKey bookings.commandHash bookings.source bookings.status bookings.availabilityStatus bookings.assignmentStatus bookings.paymentStatus bookings.customerName bookings.customerPhone bookings.customerEmail bookings.serviceId bookings.serviceName bookings.bedrooms bookings.bathrooms bookings.homeType bookings.extras bookings.specialRequestNotes bookings.companyNotes bookings.address bookings.requestedLocalDate bookings.requestedLocalTime bookings.requestedTimeZone bookings.requestedStartAt bookings.recurrence bookings.recurringIntentStatus bookings.pricingVersion bookings.firstCleaningTotalCents bookings.futureVisitTotalCents bookings.priceSnapshot bookings.createdAt bookings.updatedAt booking_series.bookingId booking_series.status booking_series.frequency booking_series.anchorLocalDate booking_series.anchorLocalTime booking_series.timeZone booking_series.firstCleaningTotalCents booking_series.futureVisitTotalCents booking_series.createdAt booking_series.updatedAt booking_assignments.bookingId booking_assignments.teamId booking_assignments.teamName booking_assignments.status booking_assignments.assignedAt booking_assignments.createdAt booking_assignments.updatedAt leadflow_jobs.origin leadflow_jobs.launch27BookingId leadflow_jobs.bookingId leadflow_jobs.jobDate leadflow_jobs.serviceDateTime leadflow_jobs.customerName leadflow_jobs.customerPhone leadflow_jobs.customerEmail leadflow_jobs.jobAddress leadflow_jobs.serviceName leadflow_jobs.bedrooms leadflow_jobs.bathrooms leadflow_jobs.extras leadflow_jobs.frequency leadflow_jobs.bookingStatus leadflow_jobs.teamName leadflow_jobs.teamId leadflow_jobs.customerNotes leadflow_jobs.jobTotalCents leadflow_jobs.nextOccurrenceCreatedAt leadflow_jobs.missingFromLaunch27At"
LIST="$(printf "'%s'," $COLS)"; LIST="${LIST%,}"
UNION="$(printf "SELECT '%s' AS col UNION ALL " $COLS)"; UNION="${UNION% UNION ALL }"
DIAG="$(query "SELECT DATABASE(),
  IFNULL((SELECT GROUP_CONCAT(x.col) FROM ($UNION) AS x
     WHERE NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA = DATABASE() AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) = x.col)), 'NULL'),
  IFNULL((SELECT GROUP_CONCAT(CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME)) FROM information_schema.COLUMNS c
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('scheduling_teams', 'bookings', 'booking_series', 'booking_assignments', 'leadflow_jobs')
       AND c.IS_NULLABLE = 'NO' AND c.COLUMN_DEFAULT IS NULL AND c.EXTRA NOT LIKE '%auto_increment%' AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) NOT IN ($LIST)), 'NULL'),
  CONVERT_TZ('2026-12-01 10:00:00', 'America/New_York', '+00:00')" 2>/dev/null || true)"
IFS=$'\t' read -r D_DB D_MISSING D_REQUIRED D_TZ <<< "$DIAG"
[ "$D_DB" = "$DB" ] || die "Check: current database = ${D_DB:-unknown}"
[ "$D_MISSING" = "NULL" ] || die "Check: columns missing in staging = $D_MISSING (send this line to Claude)"
[ "$D_REQUIRED" = "NULL" ] || die "Check: required columns this script does not fill = $D_REQUIRED (send this line to Claude)"
[ "$D_TZ" = "2026-12-01 15:00:00" ] || die "Check: timezone_check = $D_TZ (expected 2026-12-01 15:00:00)"
ok "schema and time-zone check"

TEST_BOOKINGS="SELECT id FROM (SELECT id FROM bookings WHERE publicBookingNumber LIKE 'STG-ST-%') AS t"
OTHER_ROWS_SQL="SELECT CONCAT_WS(' / ',
  (SELECT COUNT(*) FROM scheduling_teams WHERE name <> 'Startup Team (Startup Test)'),
  (SELECT COUNT(*) FROM bookings WHERE publicBookingNumber IS NULL OR publicBookingNumber NOT LIKE 'STG-ST-%'),
  (SELECT COUNT(*) FROM booking_series WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM booking_assignments WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM leadflow_jobs WHERE (bookingId IS NULL OR bookingId NOT IN ($TEST_BOOKINGS)) AND customerName NOT LIKE '% (Startup Test)'))"
OTHER_BEFORE="$(query "$OTHER_ROWS_SQL")"

echo
if [ "$MODE" = create ]; then
  echo "Ready to create the fictional \"(Startup Test)\" bookings and visits in $DB on $DB_HOST."
  echo "(Earlier Startup Test rows are replaced. Nothing else is touched.)"
else
  echo "Ready to DELETE the fictional \"(Startup Test)\" test data from $DB on $DB_HOST."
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
-- Step R1: Remove earlier Startup Test visits (including any next visits LeadFlow created for them)
DELETE FROM leadflow_jobs WHERE DATABASE() = 'leadflow_staging' AND (bookingId IN ($TEST_BOOKINGS) OR (bookingId IS NULL AND customerName LIKE '% (Startup Test)'));
$(removed "Step R1: earlier Startup Test visits")
-- Step R2: Remove earlier Startup Test team assignments
DELETE FROM booking_assignments WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R2: earlier Startup Test team assignments")
-- Step R3: Remove earlier Startup Test series
DELETE FROM booking_series WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R3: earlier Startup Test series")
-- Step R4: Remove earlier Startup Test bookings
DELETE FROM bookings WHERE DATABASE() = 'leadflow_staging' AND publicBookingNumber LIKE 'STG-ST-%';
$(removed "Step R4: earlier Startup Test bookings")
-- Step R5: Remove the earlier Startup Test team
DELETE FROM scheduling_teams WHERE DATABASE() = 'leadflow_staging' AND name = 'Startup Team (Startup Test)';
$(removed "Step R5: earlier Startup Test team")
SQL
}

create_sql() {
  cat <<SQL
-- Step 1: Create 1 fictional team
INSERT INTO scheduling_teams (name, isActive, isArchived) SELECT 'Startup Team (Startup Test)', 1, 0 FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1: 1 fictional team" 1)
-- Step 2: Create 5 fictional weekly native bookings (Cara's is cancelled)
INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, status, availabilityStatus, assignmentStatus, paymentStatus, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, homeType, extras, specialRequestNotes, companyNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, recurrence, recurringIntentStatus, pricingVersion, firstCleaningTotalCents, futureVisitTotalCents, priceSnapshot, createdAt, updatedAt)
SELECT b, UUID(), SHA2(UUID(), 256), 'public', s, 'requested', IF(b = 'STG-ST-B', 'unassigned', 'assigned'), 'not_started', n, p, e, 'standard', 'Standard Cleaning', 2, 1, 'House', JSON_ARRAY(), JSON_ARRAY(), 'Gate code 1234 (test)', a, d, tm, 'America/New_York', ms, 'weekly', 'intent_pending', 'public-book-v2', 23900, 19100, '$SNAP_WEEKLY', NOW(3), NOW(3) FROM (
  SELECT 'STG-ST-A' AS b, 'needs_attention' AS s, 'Ada (Startup Test)' AS n, '+12025550131' AS p, 'startup-ada@example.com' AS e, '131 Test Street, Wilmington, DE' AS a, $(D -7) AS d, '09:00' AS tm, $(MS -7 09:00) AS ms UNION ALL
  SELECT 'STG-ST-B', 'needs_attention', 'Ben (Startup Test)', '+12025550132', 'startup-ben@example.com', '132 Test Street, Wilmington, DE', $(D -7), '10:00', $(MS -7 10:00) UNION ALL
  SELECT 'STG-ST-C', 'cancelled', 'Cara (Startup Test)', '+12025550133', 'startup-cara@example.com', '133 Test Street, Wilmington, DE', $(D -7), '11:00', $(MS -7 11:00) UNION ALL
  SELECT 'STG-ST-D', 'needs_attention', 'Dev (Startup Test)', '+12025550134', 'startup-dev@example.com', '134 Test Street, Wilmington, DE', $(D -7), '12:00', $(MS -7 12:00) UNION ALL
  SELECT 'STG-ST-E', 'needs_attention', 'Eli (Startup Test)', '+12025550135', 'startup-eli@example.com', '135 Test Street, Wilmington, DE', $(D -14), '13:00', $(MS -14 13:00)
) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 2: 5 fictional native bookings (no payment)" 5)
-- Step 3: Create their 5 weekly series (Cara's ended)
INSERT INTO booking_series (bookingId, status, frequency, anchorLocalDate, anchorLocalTime, timeZone, firstCleaningTotalCents, futureVisitTotalCents, createdAt, updatedAt)
SELECT id, IF(publicBookingNumber = 'STG-ST-C', 'cancelled', 'intent_pending'), 'weekly', requestedLocalDate, requestedLocalTime, 'America/New_York', firstCleaningTotalCents, futureVisitTotalCents, NOW(3), NOW(3)
FROM bookings WHERE DATABASE() = 'leadflow_staging' AND publicBookingNumber LIKE 'STG-ST-%';
$(check "Step 3: 5 weekly series" 5)
-- Step 4: Assign the team to 4 bookings (Ben has no team)
INSERT INTO booking_assignments (bookingId, teamId, teamName, status, assignedAt, createdAt, updatedAt)
SELECT bk.id, t.id, t.name, 'assigned', NOW(3), NOW(3), NOW(3) FROM bookings bk JOIN scheduling_teams t ON t.name = 'Startup Team (Startup Test)'
WHERE DATABASE() = 'leadflow_staging' AND bk.publicBookingNumber IN ('STG-ST-A', 'STG-ST-C', 'STG-ST-D', 'STG-ST-E');
$(check "Step 4: team assigned to 4 bookings" 4)
-- Step 5: Create 12 visits; "hidden" ones look exactly as an earlier production restart left them
INSERT INTO leadflow_jobs (origin, launch27BookingId, bookingId, jobDate, serviceDateTime, customerName, customerPhone, customerEmail, jobAddress, serviceName, bedrooms, bathrooms, extras, frequency, bookingStatus, teamName, teamId, customerNotes, jobTotalCents, nextOccurrenceCreatedAt, missingFromLaunch27At)
SELECT x.o, NULL, bk.id, x.d, x.dt, bk.customerName, bk.customerPhone, bk.customerEmail, bk.address, bk.serviceName, bk.bedrooms, bk.bathrooms, '[]', 'Weekly', x.s,
  IF(bk.publicBookingNumber = 'STG-ST-B', NULL, t.name), IF(bk.publicBookingNumber = 'STG-ST-B', NULL, t.id), 'Gate code 1234 (test)', IF(x.o = 'native_booking', bk.firstCleaningTotalCents, bk.futureVisitTotalCents),
  IF(x.claimed = 1, NOW(3), NULL), IF(x.s = 'missing_from_launch27', NOW(3), NULL)
FROM (
  SELECT 'STG-ST-A' AS b, 'native_booking' AS o, $(D -7) AS d, $(UTC -7 09:00) AS dt, 'completed' AS s, 1 AS claimed UNION ALL
  SELECT 'STG-ST-A', 'leadflow_recurrence', $(D 7), $(UTC 7 09:00), 'assigned', 0 UNION ALL
  SELECT 'STG-ST-A', 'leadflow_recurrence', $(D 14), $(UTC 14 09:00), 'missing_from_launch27', 0 UNION ALL
  SELECT 'STG-ST-B', 'native_booking', $(D -7), $(UTC -7 10:00), 'unassigned', 1 UNION ALL
  SELECT 'STG-ST-B', 'leadflow_recurrence', $(D 7), $(UTC 7 10:00), 'missing_from_launch27', 0 UNION ALL
  SELECT 'STG-ST-C', 'native_booking', $(D -7), $(UTC -7 11:00), 'cancelled', 1 UNION ALL
  SELECT 'STG-ST-C', 'leadflow_recurrence', $(D 7), $(UTC 7 11:00), 'missing_from_launch27', 0 UNION ALL
  SELECT 'STG-ST-D', 'native_booking', $(D -7), $(UTC -7 12:00), 'completed', 1 UNION ALL
  SELECT 'STG-ST-D', 'leadflow_recurrence', $(D 7), $(UTC 7 12:00), 'cancelled', 1 UNION ALL
  SELECT 'STG-ST-D', 'leadflow_recurrence', $(D 14), $(UTC 14 12:00), 'assigned', 0 UNION ALL
  SELECT 'STG-ST-E', 'native_booking', $(D -14), $(UTC -14 13:00), 'completed', 1 UNION ALL
  SELECT 'STG-ST-E', 'leadflow_recurrence', $(D -7), $(UTC -7 13:00), 'missing_from_launch27', 1
) AS x JOIN bookings bk ON CAST(bk.publicBookingNumber AS BINARY) = CAST(x.b AS BINARY) JOIN scheduling_teams t ON t.name = 'Startup Team (Startup Test)' WHERE DATABASE() = 'leadflow_staging';
$(check "Step 5: 12 visits of the 5 native bookings" 12)
-- Step 6: 1 LeadFlow-made recurring row of a Launch27 customer (no native booking): the restart must still mark it
INSERT INTO leadflow_jobs (origin, launch27BookingId, bookingId, jobDate, serviceDateTime, customerName, customerPhone, jobAddress, serviceName, frequency, bookingStatus, teamName, customerNotes, jobTotalCents)
SELECT 'leadflow_recurrence', NULL, NULL, $(D 5), $(UTC 5 14:00), 'Lars (Startup Test)', '+12025550136', '136 Test Street, Wilmington, DE', 'Standard Cleaning', 'Weekly', 'assigned', 'Launch27 Test Team', 'Launch27 customer (test)', 19100
FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 6: 1 Launch27 customer row made by LeadFlow" 1)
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
ok "existing (non-test) records unchanged: teams / bookings / series / assignments / visits = $OTHER_AFTER"
if [ "$MODE" = remove ]; then
  LEFT="$(query "SELECT CONCAT((SELECT COUNT(*) FROM bookings WHERE publicBookingNumber LIKE 'STG-ST-%'), ' ', (SELECT COUNT(*) FROM leadflow_jobs WHERE customerName LIKE '% (Startup Test)'), ' ', (SELECT COUNT(*) FROM scheduling_teams WHERE name = 'Startup Team (Startup Test)'))")"
  [ "$LEFT" = "0 0 0" ] || die "Test rows still present (bookings, visits, team): $LEFT"
  ok "no Startup Test bookings, visits or team remain"
  printf '\n\033[32mDONE: Startup Test data removed.\033[0m\n'
  exit 0
fi
CHECK="$(query "SELECT CONCAT_WS('|', j.customerName, IFNULL(bk.publicBookingNumber, 'Launch27 customer'), COUNT(*), SUM(j.bookingStatus = 'missing_from_launch27'))
FROM leadflow_jobs j LEFT JOIN bookings bk ON bk.id = j.bookingId WHERE j.customerName LIKE '% (Startup Test)' GROUP BY j.customerName, bk.publicBookingNumber ORDER BY j.customerName")"
EXPECTED="Ada (Startup Test)|STG-ST-A|3|1
Ben (Startup Test)|STG-ST-B|2|1
Cara (Startup Test)|STG-ST-C|2|1
Dev (Startup Test)|STG-ST-D|3|0
Eli (Startup Test)|STG-ST-E|2|1
Lars (Startup Test)|Launch27 customer|1|0"
if [ "$CHECK" != "$EXPECTED" ]; then
  printf 'Expected:\n%s\n\nFound:\n%s\n' "$EXPECTED" "$CHECK"
  die "The test data is not as expected (it was saved; run with --remove to delete it). Send this output to Claude."
fi
ok "6 test customers (customer|booking|visits|hidden now):"
printf '%s\n' "$CHECK" | sed 's/^/         /'
printf '\n\033[32mDONE: Startup Test data created and verified.\033[0m Next: restart staging (see README).\n'
printf 'To delete it later:  bash %s --remove\n' "$0"
