#!/bin/bash
# STAGING ONLY: creates (or, with --remove, deletes) fictional "(Blockers Test)" data in leadflow_staging, to test the
# migration-blockers fix (Launch27 customers who moved single visits). Staging has no Launch27 connection, so this saves
# SIMULATED Launch27 bookings (7 fictional customers: moved visits and hourly services) in the setting the migration tool reads only when Launch27 is not
# connected, plus 1 fictional team linked to a fictional Launch27 team.
#
#   bash staging-blockers-test-data.sh            create / re-create the test data
#   bash staging-blockers-test-data.sh --remove   delete it again, including everything the migration created for it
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
COLS="scheduling_teams.name scheduling_teams.isActive scheduling_teams.isArchived scheduling_teams.launch27TeamId app_settings.key app_settings.value app_settings.label app_settings.description app_settings.fieldType"
LIST="$(printf "'%s'," $COLS)"; LIST="${LIST%,}"
UNION="$(printf "SELECT '%s' AS col UNION ALL " $COLS)"; UNION="${UNION% UNION ALL }"
DIAG="$(query "SELECT DATABASE(),
  IFNULL((SELECT GROUP_CONCAT(x.col) FROM ($UNION) AS x
     WHERE NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA = DATABASE() AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) = x.col)), 'NULL'),
  IFNULL((SELECT GROUP_CONCAT(CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME)) FROM information_schema.COLUMNS c
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('scheduling_teams', 'app_settings')
       AND c.IS_NULLABLE = 'NO' AND c.COLUMN_DEFAULT IS NULL AND c.EXTRA NOT LIKE '%auto_increment%' AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) NOT IN ($LIST)), 'NULL'),
  CONVERT_TZ('2026-12-01 10:00:00', 'America/New_York', '+00:00'),
  (SELECT COUNT(*) FROM bookings WHERE customerName LIKE '% (Release 2 Test)')" 2>/dev/null || true)"
IFS=$'\t' read -r D_DB D_MISSING D_REQUIRED D_TZ D_R2 <<< "$DIAG"
[ "$D_DB" = "$DB" ] || die "Check: current database = ${D_DB:-unknown}"
[ "$D_MISSING" = "NULL" ] || die "Check: columns missing in staging = $D_MISSING (send this line to Claude)"
[ "$D_REQUIRED" = "NULL" ] || die "Check: required columns this script does not fill = $D_REQUIRED (send this line to Claude)"
[ "$D_TZ" = "2026-12-01 15:00:00" ] || die "Check: timezone_check = $D_TZ (expected 2026-12-01 15:00:00)"
if [ "$MODE" = create ]; then
  [ "${D_R2:-0}" = 0 ] || die "Release 2 test data is still on staging. Remove it first:  bash docs/claude/staging/release2-test-data/staging-release2-test-data.sh --remove"
  [ "$(query "SELECT COUNT(*) FROM app_settings WHERE \`key\` = 'launch27MigrationSimulatedSource' AND value NOT LIKE '%(Blockers Test)%'")" = 0 ] \
    || die "Other simulated Launch27 records are saved on staging. Remove them with their own script first."
fi
ok "schema and time-zone check"

# Dates are counted from TODAY IN NEW YORK (the staging database clock runs on UTC, which can already be tomorrow).
ET="DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/New_York'))"
# Mo's regular day of the month is at most the 25th (a moved monthly visit after the 28th stays for review by design).
MO_BASE="($ET + INTERVAL IF(DAY($ET + INTERVAL 5 DAY) > 25, 12, 5) DAY)"
ROW() { # key, SQL date, local time
  echo "SELECT '$1' AS k, DATE_FORMAT($2, '%Y-%m-%d') AS d, DATE_FORMAT(CONVERT_TZ(CONCAT(DATE_FORMAT($2, '%Y-%m-%d'), ' $3:00'), 'America/New_York', '+00:00'), '%Y-%m-%dT%H:%i:%s.000Z') AS u"; }
D() { echo "($ET + INTERVAL $1 DAY)"; }
DQ=""
# Rae, weekly: regular days 3, 10, 17, 24, 31 from today; the 3rd visit moved one day later, the last two days later (and to 2 PM).
for s in "r1 3 09:00" "r2 10 09:00" "r3 18 09:00" "r4 24 09:00" "r5 33 14:00" "rc 38 09:00"; do read -r k o t <<< "$s"; DQ="$DQ$(ROW "$k" "$(D "$o")" "$t") UNION ALL "; done
# Mo, monthly: the regular day, next month, and the month after that moved 2 days earlier. "mc" = where LeadFlow continues.
DQ="$DQ$(ROW m1 "$MO_BASE" 11:00) UNION ALL $(ROW m2 "($MO_BASE + INTERVAL 1 MONTH)" 11:00) UNION ALL "
DQ="$DQ$(ROW m3 "($MO_BASE + INTERVAL 2 MONTH - INTERVAL 2 DAY)" 11:00) UNION ALL $(ROW mc "($MO_BASE + INTERVAL 3 MONTH)" 11:00) UNION ALL "
# Tess, weekly, two visits in one week (stays for review). Ivy, weekly, no bedroom count (stays for review). Nate, weekly, regular.
for s in "t1 4 10:00" "t2 6 10:00" "t3 11 10:00" "i1 2 12:00" "i2 9 12:00" "i3 16 12:00" "n1 2 15:00" "n2 9 15:00" "n3 16 15:00"; do
  read -r k o t <<< "$s"; DQ="$DQ$(ROW "$k" "$(D "$o")" "$t") UNION ALL "; done
# Hana, hourly every 2 weeks (Launch27 lists 3 hours and 2 maids). Hugo, hourly weekly (Launch27 lists no hours or cleaners).
for s in "h1 2 10:00" "h2 16 10:00" "h3 30 10:00" "u1 3 13:00" "u2 10 13:00" "u3 17 13:00"; do
  read -r k o t <<< "$s"; DQ="$DQ$(ROW "$k" "$(D "$o")" "$t") UNION ALL "; done
# Jan: two independent weekly bookings at one address. The office clean (1 PM, $180) exists in Launch27; the residence clean
# (8:30 AM, $230) is NEW: only its first visit exists, the next four are Launch27 forecasts without a booking ID.
for s in "ja1 4 13:00" "ja2 11 13:00" "ja3 18 13:00" "ja4 25 13:00" "jb1 6 08:30" "jf1 13 08:30" "jf2 20 08:30" "jf3 27 08:30" "jf4 34 08:30"; do
  read -r k o t <<< "$s"; DQ="$DQ$(ROW "$k" "$(D "$o")" "$t") UNION ALL "; done
DATES="$(query "${DQ% UNION ALL }")"
get() { printf '%s\n' "$DATES" | awk -F'\t' -v k="$1" -v f="$2" '$1 == k { print $f }'; }
[ "$(printf '%s\n' "$DATES" | wc -l | tr -d ' ')" = 34 ] || die "Could not compute the test dates."
TODAY_ET="$(query "SELECT DATE_FORMAT($ET, '%Y-%m-%d')")"
ok "test dates counted from $TODAY_ET (New York)"

# One simulated Launch27 booking (the fields LeadFlow's Launch27 reader returns), as JSON.
L27() { # id key name phone4 email address frequency total bedrooms notes [service bathrooms pricingParameters]
  printf '{"id":%s,"phone":"+1 202 555 %s","firstName":"%s","lastName":"Test","fullName":"%s","email":"%s","serviceDate":"%s","frequency":"%s","address":"%s","city":"Wilmington","state":"DE","zip":"19801","totalRevenue":%s,"baseRevenue":%s,"bookingStatus":"assigned","completed":false,"teams":[{"id":990261,"title":"Team B1 (Blockers Test)","share":50,"bgColor":"#888888"}],"serviceNames":["%s"],"bedrooms":%s,"bathrooms":%s,"extras":[],"customerNotes":"%s","staffNotes":"Gate code 0000 (test)","requestedTeam":null,"hasStripeCard":false,"stripeCustomerId":null,"paymentBrand":null,"paymentLast4":null,"chargesOnHoldCents":0,"chargesOutstandingCents":0,"pricingParameters":%s}' \
    "$1" "$4" "${3%% *}" "$3" "$5" "$(get "$2" 3)" "$7" "$6" "$8" "$8" "${11:-2 bedrooms}" "$9" "${12:-1}" "${10}" "${13:-[]}"
}
J=""
N=0
add() { N=$((N + 1)); J="$J${J:+,}$(L27 "$(printf '990260%02d' $N)" "$@")"; }   # Launch27 IDs 99026001, 99026002, ...
for k in r1 r2 r3 r4 r5; do add $k "Rae (Blockers Test)" 0181 blk-rae@example.com "181 Test Street, Wilmington, DE 19801" "Weekly (20%OFF)" 150 2 "Moved visits (test)"; done
for k in m1 m2 m3; do add $k "Mo (Blockers Test)" 0182 blk-mo@example.com "182 Test Street, Wilmington, DE 19801" "Monthly (10%OFF)" 180 3 "Moved monthly visit (test)"; done
for k in t1 t2 t3; do add $k "Tess (Blockers Test)" 0183 blk-tess@example.com "183 Test Street, Wilmington, DE 19801" "Weekly" 150 2 ""; done
for k in i1 i2 i3; do add $k "Ivy (Blockers Test)" 0184 blk-ivy@example.com "184 Test Street, Wilmington, DE 19801" "Weekly" 150 null ""; done
for k in n1 n2 n3; do add $k "Nate (Blockers Test)" 0185 blk-nate@example.com "185 Test Street, Wilmington, DE 19801" "Weekly" 150 2 ""; done
HOURLY_SERVICE='Hourly Service - $35 per hour per maid'
HANA_PARAMS='[{"name":"Hours","quantity":3},{"name":"Maids","quantity":2}]'
add h1 "Hana (Blockers Test)" 0186 blk-hana@example.com "186 Test Street, Wilmington, DE 19801" "Every 2 Weeks (15%OFF)" 230 null "Focus on the kitchen (test)" "$HOURLY_SERVICE" null "$HANA_PARAMS"
for k in h2 h3; do add $k "Hana (Blockers Test)" 0186 blk-hana@example.com "186 Test Street, Wilmington, DE 19801" "Every 2 Weeks (15%OFF)" 210 null "Focus on the kitchen (test)" "$HOURLY_SERVICE" null "$HANA_PARAMS"; done
for k in u1 u2 u3; do add $k "Hugo (Blockers Test)" 0187 blk-hugo@example.com "187 Test Street, Wilmington, DE 19801" "Weekly" 140 null "Laundry and dishes (test)" "$HOURLY_SERVICE" null; done
JAN_ADDR="188 Test Street, Wilmington, DE 19801"
for k in ja1 ja2 ja3 ja4; do add $k "Jan (Blockers Test)" 0188 blk-jan@example.com "$JAN_ADDR" "Weekly" 180 2 "Office: keys at the front desk (test)" "Office cleaning"; done
add jb1 "Jan (Blockers Test)" 0188 blk-jan@example.com "$JAN_ADDR" "Weekly" 230 3 "Residence: ring at the side gate (test)" "3 bedrooms" 2
for k in jf1 jf2 jf3 jf4; do   # Launch27 forecasts: no booking ID yet
  J="$J,$(L27 null $k "Jan (Blockers Test)" 0188 blk-jan@example.com "$JAN_ADDR" "Weekly" 230 3 "Residence: ring at the side gate (test)" "3 bedrooms" 2)"; done
SIMULATED="[$J]"
[ "$(printf '%s' "$SIMULATED" | grep -o '"id":990260[0-9][0-9],' | sort -u | wc -l | tr -d ' ')" = 28 ] || die "internal: the simulated Launch27 IDs are not unique"
[ "$(printf '%s' "$SIMULATED" | grep -o '"id":null,' | wc -l | tr -d ' ')" = 4 ] || die "internal: expected 4 forecast visits"
case "$SIMULATED" in *"'"*) die "internal: a quote in the simulated records";; esac

TEST_BOOKINGS="SELECT id FROM (SELECT id FROM bookings WHERE customerName LIKE '% (Blockers Test)') AS t"
OTHER_ROWS_SQL="SELECT CONCAT_WS(' / ',
  (SELECT COUNT(*) FROM scheduling_teams WHERE name <> 'Team B1 (Blockers Test)'),
  (SELECT COUNT(*) FROM bookings WHERE customerName NOT LIKE '% (Blockers Test)'),
  (SELECT COUNT(*) FROM booking_series WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM booking_assignments WHERE bookingId NOT IN ($TEST_BOOKINGS)),
  (SELECT COUNT(*) FROM leadflow_jobs WHERE customerName NOT LIKE '% (Blockers Test)' AND (bookingId IS NULL OR bookingId NOT IN ($TEST_BOOKINGS)) AND (launch27BookingId IS NULL OR launch27BookingId NOT BETWEEN 99026001 AND 99026099)),
  (SELECT COUNT(*) FROM app_settings WHERE \`key\` <> 'launch27MigrationSimulatedSource'))"
OTHER_BEFORE="$(query "$OTHER_ROWS_SQL")"

echo
if [ "$MODE" = create ]; then
  echo "Ready to create the fictional \"(Blockers Test)\" data in $DB on $DB_HOST."
  echo "(Earlier Blockers test rows, including bookings the migration created for them, are replaced. Nothing else is touched.)"
else
  echo "Ready to DELETE the fictional \"(Blockers Test)\" data from $DB on $DB_HOST (including bookings the migration created for it)."
fi
if [ "${ASSUME_YES:-}" != 1 ]; then printf 'Press Enter to continue, or Ctrl-C to cancel: '; read -r _; fi

check() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows (expected $2) ', JSON_UNQUOTE(CAST(IF(ROW_COUNT() = $2, '\"OK\"', 'STOP_UNEXPECTED_ROW_COUNT') AS JSON)));"; }
removed() { echo "SELECT CONCAT(RPAD('$1', 64, '.'), ' ', ROW_COUNT(), ' rows removed');"; }

remove_sql() {
  cat <<SQL
-- Step R0: Field Management rows the sync made from the test visits
DELETE FROM cleaner_jobs WHERE DATABASE() = 'leadflow_staging' AND customerName LIKE '% (Blockers Test)';
$(removed "Step R0: Field Management rows of the test visits")
-- Step R1: test visits (everything the migration or recurring visits created for them)
DELETE FROM leadflow_jobs WHERE DATABASE() = 'leadflow_staging' AND (customerName LIKE '% (Blockers Test)' OR bookingId IN ($TEST_BOOKINGS) OR launch27BookingId BETWEEN 99026001 AND 99026099);
$(removed "Step R1: test visits")
DELETE FROM leadflow_launch27_visit_notes WHERE DATABASE() = 'leadflow_staging' AND launch27BookingId BETWEEN 99026001 AND 99026099;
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
-- Step R4: the migrated test bookings
DELETE FROM bookings WHERE DATABASE() = 'leadflow_staging' AND customerName LIKE '% (Blockers Test)';
$(removed "Step R4: test bookings")
-- Step R5: migration records of the test customers
DELETE FROM ops_chat_messages WHERE DATABASE() = 'leadflow_staging' AND channel = 'launch27_migration' AND body LIKE '%(Blockers Test)%';
$(removed "Step R5: migration records of the test customers")
-- Step R6: the simulated Launch27 records (only this test's)
DELETE FROM app_settings WHERE DATABASE() = 'leadflow_staging' AND \`key\` = 'launch27MigrationSimulatedSource' AND value LIKE '%(Blockers Test)%';
$(removed "Step R6: simulated Launch27 records")
-- Step R7: the test team
DELETE FROM scheduling_teams WHERE DATABASE() = 'leadflow_staging' AND name = 'Team B1 (Blockers Test)';
$(removed "Step R7: test team")
SQL
}

create_sql() {
  cat <<SQL
-- Step 1: 1 fictional team linked to the fictional Launch27 team 990261
INSERT INTO scheduling_teams (name, isActive, isArchived, launch27TeamId) SELECT 'Team B1 (Blockers Test)', 1, 0, 990261 FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1: 1 fictional team" 1)
-- Step 2: 32 simulated Launch27 bookings (4 of them forecasts without an ID) of 8 fictional customers (read only by the migration tool, only while Launch27 is not connected)
INSERT INTO app_settings (\`key\`, value, label, description, fieldType) SELECT 'launch27MigrationSimulatedSource', '$SIMULATED', 'Simulated Launch27 bookings (staging test)', 'Staging only: read by the Launch27 migration tool when Launch27 is not connected.', 'textarea' FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 2: simulated Launch27 bookings" 1)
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
ok "existing (non-test) records unchanged: teams / bookings / series / assignments / visits / settings = $OTHER_AFTER"
LEFT="$(query "SELECT CONCAT_WS(' ', (SELECT COUNT(*) FROM bookings WHERE customerName LIKE '% (Blockers Test)'), (SELECT COUNT(*) FROM leadflow_jobs WHERE customerName LIKE '% (Blockers Test)' OR launch27BookingId BETWEEN 99026001 AND 99026099),
  (SELECT COUNT(*) FROM scheduling_teams WHERE name = 'Team B1 (Blockers Test)'), (SELECT COUNT(*) FROM app_settings WHERE \`key\` = 'launch27MigrationSimulatedSource' AND value LIKE '%(Blockers Test)%'),
  (SELECT IFNULL(MAX(JSON_LENGTH(value)), 0) FROM app_settings WHERE \`key\` = 'launch27MigrationSimulatedSource' AND value LIKE '%(Blockers Test)%'))")"
if [ "$MODE" = remove ]; then
  [ "$LEFT" = "0 0 0 0 0" ] || die "Test rows still present (bookings, visits, team, simulated source, records): $LEFT"
  ok "no Blockers test data remains"
  printf '\n\033[32mDONE: Blockers test data removed.\033[0m\n'
  exit 0
fi
[ "$LEFT" = "0 0 1 1 32" ] || die "The test data is not as expected: bookings / visits / team / simulated source / simulated bookings = $LEFT (expected 0 0 1 1 32). It was saved; run with --remove to delete it. Send this output to Claude."
ok "1 team, 32 simulated Launch27 bookings of 8 customers (4 forecasts without an ID)"
printf '  Rae (weekly):  Launch27 visits %s, %s, %s (moved), %s, %s (moved, 2 PM). LeadFlow continues on %s, then weekly.\n' "$(get r1 2)" "$(get r2 2)" "$(get r3 2)" "$(get r4 2)" "$(get r5 2)" "$(get rc 2)"
printf '  Mo (monthly):  Launch27 visits %s, %s, %s (moved). LeadFlow continues on %s.\n' "$(get m1 2)" "$(get m2 2)" "$(get m3 2)" "$(get mc 2)"
printf '  Tess: two visits in one week (%s and %s). Ivy: no bedroom count. Nate: regular weekly, from %s.\n' "$(get t1 2)" "$(get t2 2)" "$(get n1 2)"
printf '  Hana (hourly, every 2 weeks, 2 maids x 3 hours in Launch27): %s at $230, then %s and %s at $210.\n' "$(get h1 2)" "$(get h2 2)" "$(get h3 2)"
printf '  Hugo (hourly, weekly, no hours or cleaners in Launch27): %s, %s, %s at $140.\n' "$(get u1 2)" "$(get u2 2)" "$(get u3 2)"
printf '  Jan, booking 1 (Office cleaning, weekly 1 PM, $180): %s, %s, %s, %s.\n' "$(get ja1 2)" "$(get ja2 2)" "$(get ja3 2)" "$(get ja4 2)"
printf '  Jan, booking 2 (3 bedrooms, weekly 8:30 AM, $230, NEW): first visit %s; Launch27 forecasts %s, %s, %s, %s (no ID).\n' "$(get jb1 2)" "$(get jf1 2)" "$(get jf2 2)" "$(get jf3 2)" "$(get jf4 2)"
printf '\n\033[32mDONE: Blockers test data created and verified.\033[0m Next: Settings > Launch27 migration, Preview window 90 days (see README).\n'
printf 'To delete it later:  bash %s --remove\n' "$0"
