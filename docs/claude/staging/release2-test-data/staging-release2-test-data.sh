#!/bin/bash
# STAGING ONLY: creates (or, with --remove, deletes) fictional "(Release 2 Test)" data in leadflow_staging, to test
# Release 2, the Launch27 booking migration (Settings > Launch27 migration). Staging has no Launch27 connection, so this
# saves SIMULATED Launch27 bookings (8 fictional customers, every frequency) in the setting the migration tool reads only
# when Launch27 is not connected. It also creates 2 fictional teams, 2 Day Board visits already "imported" from the
# simulated Launch27 (to test conversion in place), and 1 existing LeadFlow booking (to test the duplicate check).
#
#   bash staging-release2-test-data.sh            create / re-create the test data
#   bash staging-release2-test-data.sh --remove   delete it again, including everything the migration created for it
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
COLS="scheduling_teams.name scheduling_teams.isActive scheduling_teams.isArchived scheduling_teams.launch27TeamId cleaner_profiles.name cleaner_profiles.phone cleaner_profiles.language cleaner_profiles.isActive cleaner_profiles.launch27TeamId bookings.publicBookingNumber bookings.idempotencyKey bookings.commandHash bookings.source bookings.status bookings.availabilityStatus bookings.assignmentStatus bookings.paymentStatus bookings.customerName bookings.customerPhone bookings.customerEmail bookings.serviceId bookings.serviceName bookings.bedrooms bookings.bathrooms bookings.extras bookings.specialRequestNotes bookings.address bookings.requestedLocalDate bookings.requestedLocalTime bookings.requestedTimeZone bookings.requestedStartAt bookings.recurrence bookings.pricingVersion bookings.firstCleaningTotalCents bookings.futureVisitTotalCents bookings.priceSnapshot bookings.createdAt bookings.updatedAt leadflow_jobs.origin leadflow_jobs.launch27BookingId leadflow_jobs.jobDate leadflow_jobs.serviceDateTime leadflow_jobs.customerName leadflow_jobs.customerPhone leadflow_jobs.customerEmail leadflow_jobs.jobAddress leadflow_jobs.serviceName leadflow_jobs.bedrooms leadflow_jobs.bathrooms leadflow_jobs.extras leadflow_jobs.frequency leadflow_jobs.bookingStatus leadflow_jobs.teamName leadflow_jobs.teamId leadflow_jobs.customerNotes leadflow_jobs.jobTotalCents leadflow_jobs.hasStripeCard leadflow_jobs.paymentBrand leadflow_jobs.paymentLast4 app_settings.key app_settings.value app_settings.label app_settings.description app_settings.fieldType leadflow_launch27_visit_notes.launch27BookingId leadflow_launch27_visit_notes.staffNotes"
LIST="$(printf "'%s'," $COLS)"; LIST="${LIST%,}"
UNION="$(printf "SELECT '%s' AS col UNION ALL " $COLS)"; UNION="${UNION% UNION ALL }"
DIAG="$(query "SELECT DATABASE(),
  IFNULL((SELECT GROUP_CONCAT(x.col) FROM ($UNION) AS x
     WHERE NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA = DATABASE() AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) = x.col)), 'NULL'),
  IFNULL((SELECT GROUP_CONCAT(CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME)) FROM information_schema.COLUMNS c
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('scheduling_teams', 'cleaner_profiles', 'bookings', 'leadflow_jobs', 'app_settings')
       AND c.IS_NULLABLE = 'NO' AND c.COLUMN_DEFAULT IS NULL AND c.EXTRA NOT LIKE '%auto_increment%' AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) NOT IN ($LIST)), 'NULL'),
  CONVERT_TZ('2026-12-01 10:00:00', 'America/New_York', '+00:00')" 2>/dev/null || true)"
IFS=$'\t' read -r D_DB D_MISSING D_REQUIRED D_TZ <<< "$DIAG"
[ "$D_DB" = "$DB" ] || die "Check: current database = ${D_DB:-unknown}"
[ "$D_MISSING" = "NULL" ] || die "Check: columns missing in staging = $D_MISSING (send this line to Claude)"
[ "$D_REQUIRED" = "NULL" ] || die "Check: required columns this script does not fill = $D_REQUIRED (send this line to Claude)"
[ "$D_TZ" = "2026-12-01 15:00:00" ] || die "Check: timezone_check = $D_TZ (expected 2026-12-01 15:00:00)"
ok "schema and time-zone check"

# Dates are counted from TODAY IN NEW YORK (the staging database clock runs on UTC, which can already be tomorrow).
ET="DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/New_York'))"
DAY() { if [ "${2:-0}" = 1 ]; then echo "($ET + INTERVAL $1 DAY + INTERVAL 1 MONTH)"; else echo "($ET + INTERVAL $1 DAY)"; fi; }
ROW() { local d; d="$(DAY "$2" "${4:-0}")"
  echo "SELECT '$1' AS k, DATE_FORMAT($d, '%Y-%m-%d') AS d, DATE_FORMAT(CONVERT_TZ(CONCAT(DATE_FORMAT($d, '%Y-%m-%d'), ' $3:00'), 'America/New_York', '+00:00'), '%Y-%m-%dT%H:%i:%s.000Z') AS u"; }
# key  offset  local time  (+1 month)
SPEC="a1 2 09:00|a2 9 09:00|a3 16 09:00|a4 23 09:00|a5 30 09:00|a6 37 09:00|b1 3 10:00|b2 17 10:00|b3 31 10:00|c1 4 13:30|c2 25 13:30|d1 5 11:00|d2 5 11:00 1|e1 6 12:00|f1 3 14:00|f2 31 14:00|g1 2 15:00|g2 9 15:00|g3 16 15:00|h1 4 16:00|h2 18 16:00|h3 32 16:00|n1 10 10:00"
DQ=""; IFS='|'; for s in $SPEC; do IFS=' ' read -r k o t m <<< "$s"; DQ="$DQ$(ROW "$k" "$o" "$t" "${m:-0}") UNION ALL "; done; unset IFS
DATES="$(query "${DQ% UNION ALL }")"
get() { printf '%s\n' "$DATES" | awk -F'\t' -v k="$1" -v f="$2" '$1 == k { print $f }'; }
[ "$(printf '%s\n' "$DATES" | wc -l | tr -d ' ')" = 23 ] || die "Could not compute the test dates."
TODAY_ET="$(query "SELECT DATE_FORMAT($ET, '%Y-%m-%d')")"
ok "test dates counted from $TODAY_ET (New York)"

# One simulated Launch27 booking (the fields LeadFlow's Launch27 reader returns), as JSON.
L27() { # id key name phone4 email address frequency total teamId teamTitle bedrooms extras notes staff stripe
  local team='[]'; [ "$9" != 0 ] && team="[{\"id\":$9,\"title\":\"${10}\",\"share\":50,\"bgColor\":\"#888888\"}]"
  printf '{"id":%s,"phone":"+1 202 555 %s","firstName":"%s","lastName":"Test","fullName":"%s","email":"%s","serviceDate":"%s","frequency":"%s","address":"%s","city":"Wilmington","state":"DE","zip":"19801","totalRevenue":%s,"baseRevenue":%s,"bookingStatus":"assigned","completed":false,"teams":%s,"serviceNames":["2 bedrooms"],"bedrooms":%s,"bathrooms":1,"extras":%s,"customerNotes":"%s","staffNotes":"%s","requestedTeam":null,"hasStripeCard":true,"stripeCustomerId":"%s","paymentBrand":"visa","paymentLast4":"4242","chargesOnHoldCents":0,"chargesOutstandingCents":0}' \
    "$1" "$4" "${3%% *}" "$3" "$5" "$(get "$2" 3)" "$7" "$6" "$8" "$8" "$team" "${11}" "${12}" "${13}" "${14}" "${15}"
}
ANN="Ann (Release 2 Test)"; ANN_A="161 Test Street, Wilmington, DE 19801"; ANN_N="Use the side door (test)"; ANN_S="Alarm code 1234 (test)"
J=""
add() { J="$J${J:+,}$(L27 "$@")"; }
add 99025001 a1 "$ANN" 0161 r2-ann@example.com "$ANN_A" "Weekly (20%OFF)" 160 990251 "Team M1 (Release 2 Test)" 2 '["clean_inside_oven"]' "$ANN_N" "$ANN_S" cus_TEST_R2_ANN
for i in 2 3 4 5 6; do add "9902500$i" "a$i" "$ANN" 0161 r2-ann@example.com "$ANN_A" "Weekly (20%OFF)" 150 990251 "Team M1 (Release 2 Test)" 2 '["clean_inside_oven"]' "$ANN_N" "$ANN_S" cus_TEST_R2_ANN; done
for i in 1 2 3; do add "$(printf '990250%02d' $((6 + i)))" "b$i" "Bo (Release 2 Test)" 0162 r2-bo@example.com "162 Test Street, Wilmington, DE 19801" "Every 2 Weeks (15%OFF)" 170 990252 "Team M2 (Release 2 Test)" 2 '[]' "" "" cus_TEST_R2_BO; done
for i in 1 2; do add "$(printf '990250%02d' $((9 + i)))" "c$i" "Cy (Release 2 Test)" 0163 r2-cy@example.com "163 Test Street, Wilmington, DE 19801" "Every 3 Weeks" 190 0 "" 2 '["green_cleaning"]' "Two cats (test)" "" cus_TEST_R2_CY; done
for i in 1 2; do add "$(printf '990250%02d' $((11 + i)))" "d$i" "Di (Release 2 Test)" 0164 r2-di@example.com "164 Test Street, Wilmington, DE 19801" "Monthly (10%OFF)" 200 990251 "Team M1 (Release 2 Test)" 3 '[]' "" "" cus_TEST_R2_DI; done
add 99025014 e1 "Eve (Release 2 Test)" 0165 r2-eve@example.com "165 Test Street, Wilmington, DE 19801" "One Time" 240 990252 "Team M2 (Release 2 Test)" 2 '["clean_inside_fridge"]' "" "" cus_TEST_R2_EVE
for i in 1 2; do add "$(printf '990250%02d' $((14 + i)))" "f$i" "Fay (Release 2 Test)" 0166 r2-fay@example.com "166 Test Street, Wilmington, DE 19801" "Every 4 Weeks" 150 990251 "Team M1 (Release 2 Test)" 2 '[]' "" "" cus_TEST_R2_FAY; done
for i in 1 2 3; do add "$(printf '990250%02d' $((16 + i)))" "g$i" "Gus (Release 2 Test)" 0167 r2-gus@example.com "167 Test Street, Wilmington, DE 19801" "Weekly" 150 990259 "Team Unlinked (Release 2 Test)" 2 '[]' "" "" cus_TEST_R2_GUS; done
for i in 1 2 3; do add "$(printf '990250%02d' $((19 + i)))" "h$i" "Hal (Release 2 Test)" 0168 r2-hal@example.com "168 Test Street, Wilmington, DE 19801" "Bi-Weekly" 150 990252 "Team M2 (Release 2 Test)" 2 '[]' "" "" cus_TEST_R2_HAL; done
SIMULATED="[$J]"
case "$SIMULATED" in *"'"*) die "internal: a quote in the simulated records";; esac

TEST_BOOKINGS="SELECT id FROM (SELECT id FROM bookings WHERE customerName LIKE '% (Release 2 Test)') AS t"
OTHER_ROWS_SQL="SELECT CONCAT_WS(' / ',
  (SELECT COUNT(*) FROM scheduling_teams WHERE name NOT LIKE 'Team M_ (Release 2 Test)'),
  (SELECT COUNT(*) FROM cleaner_profiles WHERE name NOT LIKE 'Team M_ (Release 2 Test)'),
  (SELECT COUNT(*) FROM bookings WHERE customerName NOT LIKE '% (Release 2 Test)'),
  (SELECT COUNT(*) FROM booking_series WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM booking_assignments WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM leadflow_jobs WHERE customerName NOT LIKE '% (Release 2 Test)' AND (bookingId IS NULL OR bookingId NOT IN ($TEST_BOOKINGS)) AND (launch27BookingId IS NULL OR launch27BookingId NOT BETWEEN 99025001 AND 99025099)),
  (SELECT COUNT(*) FROM app_settings WHERE \`key\` <> 'launch27MigrationSimulatedSource'))"
OTHER_BEFORE="$(query "$OTHER_ROWS_SQL")"

echo
if [ "$MODE" = create ]; then
  echo "Ready to create the fictional \"(Release 2 Test)\" data in $DB on $DB_HOST."
  echo "(Earlier Release 2 test rows, including bookings the migration created for them, are replaced. Nothing else is touched.)"
else
  echo "Ready to DELETE the fictional \"(Release 2 Test)\" data from $DB on $DB_HOST (including bookings the migration created for it)."
fi
if [ "${ASSUME_YES:-}" != 1 ]; then printf 'Press Enter to continue, or Ctrl-C to cancel: '; read -r _; fi

check() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows (expected $2) ', JSON_UNQUOTE(CAST(IF(ROW_COUNT() = $2, '\"OK\"', 'STOP_UNEXPECTED_ROW_COUNT') AS JSON)));"; }
removed() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows removed');"; }

remove_sql() {
  cat <<SQL
-- Step R0: Field Management rows the sync made from the test visits
DELETE FROM cleaner_jobs WHERE DATABASE() = 'leadflow_staging' AND customerName LIKE '% (Release 2 Test)';
$(removed "Step R0: Field Management rows of the test visits")
-- Step R1: test visits (simulated imports and everything the migration or recurring visits created for them)
DELETE FROM leadflow_jobs WHERE DATABASE() = 'leadflow_staging' AND (customerName LIKE '% (Release 2 Test)' OR bookingId IN ($TEST_BOOKINGS) OR launch27BookingId BETWEEN 99025001 AND 99025099);
$(removed "Step R1: test visits")
DELETE FROM leadflow_launch27_visit_notes WHERE DATABASE() = 'leadflow_staging' AND launch27BookingId BETWEEN 99025001 AND 99025099;
$(removed "Step R1b: staff notes of the simulated Launch27 visits")
-- Step R2-R3: team assignments, schedules, payment profiles (all empty) and booking records of the test bookings
DELETE FROM booking_assignments WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R2: team assignments of test bookings")
DELETE FROM booking_series WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R3: schedules of test bookings")
DELETE FROM booking_payment_profiles WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R3b: empty payment profiles of test bookings")
DELETE FROM booking_funnel_records WHERE DATABASE() = 'leadflow_staging' AND bookingId IN ($TEST_BOOKINGS);
$(removed "Step R3c: internal booking records of test bookings")
-- Step R4: the test bookings (the existing one and the migrated ones)
DELETE FROM bookings WHERE DATABASE() = 'leadflow_staging' AND customerName LIKE '% (Release 2 Test)';
$(removed "Step R4: test bookings")
-- Step R5: migration records of the test customers
DELETE FROM ops_chat_messages WHERE DATABASE() = 'leadflow_staging' AND channel = 'launch27_migration' AND body LIKE '%(Release 2 Test)%';
$(removed "Step R5: migration records of the test customers")
-- Step R6: the simulated Launch27 records
DELETE FROM app_settings WHERE DATABASE() = 'leadflow_staging' AND \`key\` = 'launch27MigrationSimulatedSource';
$(removed "Step R6: simulated Launch27 records")
-- Step R7: the test teams and their team contacts
DELETE FROM cleaner_profiles WHERE DATABASE() = 'leadflow_staging' AND name LIKE 'Team M_ (Release 2 Test)';
$(removed "Step R7a: test team contacts")
DELETE FROM scheduling_teams WHERE DATABASE() = 'leadflow_staging' AND name LIKE 'Team M_ (Release 2 Test)';
$(removed "Step R7: test teams")
SQL
}

create_sql() {
  cat <<SQL
-- Step 1: 2 fictional teams linked to fictional Launch27 team IDs, with fictional team contacts (a third Launch27 team, 990259, is deliberately NOT linked)
INSERT INTO scheduling_teams (name, isActive, isArchived, launch27TeamId) SELECT x.n, 1, 0, x.l FROM (SELECT 'Team M1 (Release 2 Test)' AS n, 990251 AS l UNION ALL SELECT 'Team M2 (Release 2 Test)', 990252) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1: 2 fictional teams" 2)
INSERT INTO cleaner_profiles (name, phone, language, isActive, launch27TeamId) SELECT x.n, x.p, 'en', 1, x.l FROM (SELECT 'Team M1 (Release 2 Test)' AS n, '+12025550171' AS p, 990251 AS l UNION ALL SELECT 'Team M2 (Release 2 Test)', '+12025550172', 990252) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1b: their fictional team contacts (staging text simulator only)" 2)
-- Step 2: 22 simulated Launch27 bookings of 8 fictional customers (read only by the migration tool, only while Launch27 is not connected)
INSERT INTO app_settings (\`key\`, value, label, description, fieldType) SELECT 'launch27MigrationSimulatedSource', '$SIMULATED', 'Simulated Launch27 bookings (staging test)', 'Staging only: read by the Launch27 migration tool when Launch27 is not connected.', 'textarea' FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 2: simulated Launch27 bookings" 1)
-- Step 3: Ann's first 2 Launch27 visits are already on the Day Board, exactly as the Launch27 import makes them
INSERT INTO leadflow_jobs (origin, launch27BookingId, jobDate, serviceDateTime, customerName, customerPhone, customerEmail, jobAddress, serviceName, bedrooms, bathrooms, extras, frequency, bookingStatus, teamName, teamId, customerNotes, jobTotalCents, hasStripeCard, paymentBrand, paymentLast4)
SELECT 'launch27_import', x.id, x.d, x.u, '$ANN', '+1 202 555 0161', 'r2-ann@example.com', '$ANN_A', '2 bedrooms', 2, 1, '["clean_inside_oven"]', 'Weekly (20%OFF)', 'assigned', 'Team M1 (Release 2 Test)', 990251, '$ANN_N', x.c, 1, 'visa', '4242'
FROM (SELECT 99025001 AS id, '$(get a1 2)' AS d, '$(get a1 3)' AS u, 16000 AS c UNION ALL SELECT 99025002, '$(get a2 2)', '$(get a2 3)', 15000) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 3: 2 Day Board visits of Ann (imported)" 2)
INSERT INTO leadflow_launch27_visit_notes (launch27BookingId, staffNotes) SELECT x.id, '$ANN_S' FROM (SELECT 99025001 AS id UNION ALL SELECT 99025002) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 3b: their Launch27 staff notes" 2)
-- Step 4: Hal already has a LeadFlow booking (a one-time deep clean, no team, no payment): the migration must ask to confirm
INSERT INTO bookings (publicBookingNumber, idempotencyKey, commandHash, source, status, availabilityStatus, assignmentStatus, paymentStatus, customerName, customerPhone, customerEmail, serviceId, serviceName, bedrooms, bathrooms, extras, specialRequestNotes, address, requestedLocalDate, requestedLocalTime, requestedTimeZone, requestedStartAt, recurrence, pricingVersion, firstCleaningTotalCents, futureVisitTotalCents, priceSnapshot, createdAt, updatedAt)
SELECT 'STG-R2-H', UUID(), SHA2(UUID(), 256), 'popup', 'needs_attention', 'requested', 'unassigned', 'not_started', 'Hal (Release 2 Test)', '+12025550168', 'r2-hal@example.com', 'deep', 'Deep Cleaning', 2, 1, JSON_ARRAY(), JSON_ARRAY(), '168 Test Street, Wilmington, DE 19801',
  '$(get n1 2)', '10:00', 'America/New_York', TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', STR_TO_DATE('$(get n1 3)', '%Y-%m-%dT%H:%i:%s.000Z')) * 1000, 'one-time', 'booking-widget-v1', 30000, NULL, JSON_OBJECT(), NOW(3), NOW(3)
FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 4: an existing LeadFlow booking of Hal" 1)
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
ok "existing (non-test) records unchanged: teams / team contacts / bookings / series / assignments / visits / settings = $OTHER_AFTER"
LEFT="$(query "SELECT CONCAT_WS(' ', (SELECT COUNT(*) FROM bookings WHERE customerName LIKE '% (Release 2 Test)'), (SELECT COUNT(*) FROM leadflow_jobs WHERE customerName LIKE '% (Release 2 Test)' OR launch27BookingId BETWEEN 99025001 AND 99025099),
  (SELECT COUNT(*) FROM scheduling_teams WHERE name LIKE 'Team M_ (Release 2 Test)'), (SELECT COUNT(*) FROM app_settings WHERE \`key\` = 'launch27MigrationSimulatedSource'),
  (SELECT IFNULL(MAX(JSON_LENGTH(value)), 0) FROM app_settings WHERE \`key\` = 'launch27MigrationSimulatedSource'))")"
if [ "$MODE" = remove ]; then
  [ "$LEFT" = "0 0 0 0 0" ] || die "Test rows still present (bookings, visits, teams, simulated source, records): $LEFT"
  ok "no Release 2 test data remains"
  printf '\n\033[32mDONE: Release 2 test data removed.\033[0m\n'
  exit 0
fi
[ "$LEFT" = "1 2 2 1 22" ] || die "The test data is not as expected: bookings / visits / teams / simulated source / simulated bookings = $LEFT (expected 1 2 2 1 22). It was saved; run with --remove to delete it. Send this output to Claude."
ok "1 existing booking (Hal), 2 Day Board visits (Ann), 2 teams, 22 simulated Launch27 bookings of 8 customers"
printf '  First visits: Ann %s, Bo %s, Cy %s, Di %s, Eve %s, Fay %s, Gus %s, Hal %s\n' "$(get a1 2)" "$(get b1 2)" "$(get c1 2)" "$(get d1 2)" "$(get e1 2)" "$(get f1 2)" "$(get g1 2)" "$(get h1 2)"
printf '\n\033[32mDONE: Release 2 test data created and verified.\033[0m Next: Settings > Launch27 migration (see README).\n'
printf 'To delete it later:  bash %s --remove\n' "$0"
