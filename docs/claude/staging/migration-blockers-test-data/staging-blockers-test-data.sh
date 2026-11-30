#!/bin/bash
# STAGING ONLY: creates (or, with --remove, deletes) fictional "(Blockers Test)" data in leadflow_staging, to test the
# migration-blockers fix (Launch27 customers who moved single visits). Staging has no Launch27 connection, so this saves
# SIMULATED Launch27 bookings (14 fictional customers: moved and extra visits, hourly and flat-rate services, teams, every 4 weeks) in the setting the migration tool reads only when Launch27 is not
# connected, plus 2 fictional teams linked to fictional Launch27 teams, and a team portal test login for each of them
# (fictional cleaners; a new random password each run, printed once at the end).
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
COLS="scheduling_teams.name scheduling_teams.isActive scheduling_teams.isArchived scheduling_teams.launch27TeamId app_settings.key app_settings.value app_settings.label app_settings.description app_settings.fieldType cleaner_profiles.name cleaner_profiles.email cleaner_profiles.isActive cleaner_profiles.payPercent cleaner_profiles.launch27TeamId cleaner_profiles.passwordHash"
LIST="$(printf "'%s'," $COLS)"; LIST="${LIST%,}"
UNION="$(printf "SELECT '%s' AS col UNION ALL " $COLS)"; UNION="${UNION% UNION ALL }"
DIAG="$(query "SELECT DATABASE(),
  IFNULL((SELECT GROUP_CONCAT(x.col) FROM ($UNION) AS x
     WHERE NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA = DATABASE() AND CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME) = x.col)), 'NULL'),
  IFNULL((SELECT GROUP_CONCAT(CONCAT(c.TABLE_NAME, '.', c.COLUMN_NAME)) FROM information_schema.COLUMNS c
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('scheduling_teams', 'app_settings', 'cleaner_profiles')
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
# Legacy formats. Mia: "2 Maids for 1 Hour - (Minimum Call out)", weekly. Flo: "Four Bedroom Home: $189 Flat rate", every 2
# weeks, Launch27 never asked for bathrooms. Ned: the same flat-rate service, but with a bathroom field and no count (review).
for s in "y1 2 09:00" "y2 9 09:00" "y3 16 09:00" "f1 3 11:00" "f2 17 11:00" "f3 31 11:00" "e1 4 15:00" "e2 11 15:00"; do
  read -r k o t <<< "$s"; DQ="$DQ$(ROW "$k" "$(D "$o")" "$t") UNION ALL "; done
# Final blockers. Kim: weekly; an extra visit 2 days after the first (2 PM, $90); Team B1 then Team B2; a forecast without an ID.
# Dee: two visits at the same date and time (a duplicate). Fran: every 4 weeks, $180. Uma: her Launch27 team has no LeadFlow team.
for s in "k1 1 09:00" "k2 3 14:00" "k3 8 09:00" "k4 15 09:00" "kf 22 09:00" "d1 2 10:00" "d2 9 10:00" "w1 2 11:00" "w2 30 11:00" "w3 58 11:00" "a1 4 13:00" "a2 18 13:00" "a3 32 13:00"; do
  read -r k o t <<< "$s"; DQ="$DQ$(ROW "$k" "$(D "$o")" "$t") UNION ALL "; done
DATES="$(query "${DQ% UNION ALL }")"
get() { printf '%s\n' "$DATES" | awk -F'\t' -v k="$1" -v f="$2" '$1 == k { print $f }'; }
[ "$(printf '%s\n' "$DATES" | wc -l | tr -d ' ')" = 46 ] || die "Could not compute the test dates."
TODAY_ET="$(query "SELECT DATE_FORMAT($ET, '%Y-%m-%d')")"
ok "test dates counted from $TODAY_ET (New York)"

# One simulated Launch27 booking (the fields LeadFlow's Launch27 reader returns), as JSON.
L27() { # id key name phone4 email address frequency total bedrooms notes [service bathrooms pricingParameters]
  printf '{"id":%s,"phone":"+1 202 555 %s","firstName":"%s","lastName":"Test","fullName":"%s","email":"%s","serviceDate":"%s","frequency":"%s","address":"%s","city":"Wilmington","state":"DE","zip":"19801","totalRevenue":%s,"baseRevenue":%s,"bookingStatus":"assigned","completed":false,"teams":[{"id":%s,"title":"%s","share":50,"bgColor":"#888888"}],"serviceNames":["%s"],"bedrooms":%s,"bathrooms":%s,"extras":[],"customerNotes":"%s","staffNotes":"Gate code 0000 (test)","requestedTeam":null,"hasStripeCard":false,"stripeCustomerId":null,"paymentBrand":null,"paymentLast4":null,"chargesOnHoldCents":0,"chargesOutstandingCents":0,"pricingParameters":%s}' \
    "$1" "$4" "${3%% *}" "$3" "$5" "$(get "$2" 3)" "$7" "$6" "$8" "$8" "${14:-990261}" "${15:-Team B1 (Blockers Test)}" "${11:-2 bedrooms}" "$9" "${12:-1}" "${10}" "${13:-[]}"
}
J=""
N=0
add() { N=$((N + 1)); J="$J${J:+,}$(L27 "$(printf '990260%02d' $N)" "$@")"; }   # Launch27 IDs 99026001, 99026002, ...
for k in r1 r2 r3 r4 r5; do add $k "Rae (Blockers Test)" 0181 blk-rae@example.com "181 Test Street, Wilmington, DE 19801" "Weekly (20%OFF)" 150 2 "Moved visits (test)"; done
for k in m1 m2 m3; do add $k "Mo (Blockers Test)" 0182 blk-mo@example.com "182 Test Street, Wilmington, DE 19801" "Monthly (10%OFF)" 180 3 "Moved monthly visit (test)"; done
for k in t1 t2 t3; do add $k "Tess (Blockers Test)" 0183 blk-tess@example.com "183 Test Street, Wilmington, DE 19801" "Weekly" 150 2 ""; done
for k in i1 i2 i3; do add $k "Ivy (Blockers Test)" 0184 blk-ivy@example.com "184 Test Street, Wilmington, DE 19801" "Weekly" 150 null "" "Standard cleaning"; done
for k in n1 n2 n3; do add $k "Nate (Blockers Test)" 0185 blk-nate@example.com "185 Test Street, Wilmington, DE 19801" "Weekly" 150 2 ""; done
HOURLY_SERVICE='Hourly Service - $35 per hour per maid'
HANA_PARAMS='[{"name":"Hours","quantity":3},{"name":"Maids","quantity":2}]'
add h1 "Hana (Blockers Test)" 0186 blk-hana@example.com "186 Test Street, Wilmington, DE 19801" "Every 2 Weeks (15%OFF)" 230 null "Focus on the kitchen (test)" "$HOURLY_SERVICE" null "$HANA_PARAMS"
for k in h2 h3; do add $k "Hana (Blockers Test)" 0186 blk-hana@example.com "186 Test Street, Wilmington, DE 19801" "Every 2 Weeks (15%OFF)" 210 null "Focus on the kitchen (test)" "$HOURLY_SERVICE" null "$HANA_PARAMS"; done
for k in u1 u2 u3; do add $k "Hugo (Blockers Test)" 0187 blk-hugo@example.com "187 Test Street, Wilmington, DE 19801" "Weekly" 140 null "Laundry and dishes (test)" "$HOURLY_SERVICE" null; done
MIA_PARAMS='[{"name":"2 Maids","quantity":1},{"name":"1 Hour","quantity":1}]'
CALL_OUT='2 Maids for 1 Hour - (Minimum Call out)'
FLAT='Four Bedroom Home: $189 Flat rate'
add y1 "Mia (Blockers Test)" 0189 blk-mia@example.com "189 Test Street, Wilmington, DE 19801" "Weekly (10%OFF)" 125 null "Kitchen only (test)" "$CALL_OUT" null "$MIA_PARAMS"
for k in y2 y3; do add $k "Mia (Blockers Test)" 0189 blk-mia@example.com "189 Test Street, Wilmington, DE 19801" "Weekly (10%OFF)" 108 null "Kitchen only (test)" "$CALL_OUT" null "$MIA_PARAMS"; done
for k in f1 f2 f3; do add $k "Flo (Blockers Test)" 0190 blk-flo@example.com "190 Test Street, Wilmington, DE 19801" "Every 2 Weeks" 189 null "Use the back door (test)" "$FLAT" null '[]'; done
for k in e1 e2; do add $k "Ned (Blockers Test)" 0191 blk-ned@example.com "191 Test Street, Wilmington, DE 19801" "Weekly" 189 null "" "$FLAT" null '[{"name":"Bathrooms","quantity":0}]'; done
KIM_A="191 Test Street, Wilmington, DE 19801"
add k1 "Kim (Blockers Test)" 0192 blk-kim@example.com "$KIM_A" "Weekly" 150 2 "Kim instructions (test)" "" 1 "[]" 990261 "Team B1 (Blockers Test)"
add k2 "Kim (Blockers Test)" 0192 blk-kim@example.com "$KIM_A" "Weekly" 90 2 "Kim instructions (test)" "" 1 "[]" 990261 "Team B1 (Blockers Test)"
for k in k3 k4; do add $k "Kim (Blockers Test)" 0192 blk-kim@example.com "$KIM_A" "Weekly" 150 2 "Kim instructions (test)" "" 1 "[]" 990262 "Team B2 (Blockers Test)"; done
J="$J,$(L27 null kf "Kim (Blockers Test)" 0192 blk-kim@example.com "$KIM_A" "Weekly" 150 2 "Kim instructions (test)" "" 1 "[]" 990262 "Team B2 (Blockers Test)")"   # Launch27 forecast: no ID
add d1 "Dee (Blockers Test)" 0193 blk-dee@example.com "193 Test Street, Wilmington, DE 19801" "Weekly" 150 2 ""
add d1 "Dee (Blockers Test)" 0193 blk-dee@example.com "193 Test Street, Wilmington, DE 19801" "Weekly" 150 2 ""          # the same date and time again
add d2 "Dee (Blockers Test)" 0193 blk-dee@example.com "193 Test Street, Wilmington, DE 19801" "Weekly" 150 2 ""
for k in w1 w2 w3; do add $k "Fran (Blockers Test)" 0194 blk-fran@example.com "194 Test Street, Wilmington, DE 19801" "Every 4 Weeks" 180 2 "Fran instructions (test)" "" 1 "[]" 990262 "Team B2 (Blockers Test)"; done
for k in a1 a2 a3; do add $k "Uma (Blockers Test)" 0195 blk-uma@example.com "195 Test Street, Wilmington, DE 19801" "Every 2 Weeks" 160 2 "" "" 1 "[]" 990269 "Team Gone (Blockers Test)"; done
SIMULATED="[$J]"
[ "$(printf '%s' "$SIMULATED" | grep -o '"id":990260[0-9][0-9],' | sort -u | wc -l | tr -d ' ')" = 44 ] || die "internal: the simulated Launch27 IDs are not unique"
case "$SIMULATED" in *"'"*) die "internal: a quote in the simulated records";; esac

TEST_BOOKINGS="SELECT id FROM (SELECT id FROM bookings WHERE customerName LIKE '% (Blockers Test)') AS t"
# Team portal test logins (staging only): one fictional cleaner account per test team, with a new random password each run,
# shown once at the end of this run and never saved anywhere else. The hash is made by htpasswd (built into macOS).
PORTAL_PW=""; PORTAL_HASH=""
if [ "$MODE" = create ]; then
  HTPASSWD="$(command -v htpasswd || true)"; [ -n "$HTPASSWD" ] || HTPASSWD=/usr/sbin/htpasswd
  [ -x "$HTPASSWD" ] || die "htpasswd not found (it is part of macOS: /usr/sbin/htpasswd)."
  PORTAL_PW="$(LC_ALL=C tr -dc 'A-HJ-NP-Za-km-z2-9' < /dev/urandom 2>/dev/null | head -c 12 || true)"
  [ "${#PORTAL_PW}" = 12 ] || die "internal: could not make the test login password"
  PORTAL_HASH="$("$HTPASSWD" -bnBC 10 "" "$PORTAL_PW" | tr -d ':\n')"
  case "$PORTAL_HASH" in '$2'?'$10$'*) ;; *) die "internal: could not make the test login password";; esac
fi
OTHER_ROWS_SQL="SELECT CONCAT_WS(' / ',
  (SELECT COUNT(*) FROM scheduling_teams WHERE name NOT LIKE 'Team B_ (Blockers Test)'),
  (SELECT COUNT(*) FROM cleaner_profiles WHERE name NOT LIKE 'Team B_ cleaner (Blockers Test)'),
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
DELETE FROM scheduling_teams WHERE DATABASE() = 'leadflow_staging' AND name LIKE 'Team B_ (Blockers Test)';
$(removed "Step R7: test teams")
-- Step R8: the team portal test logins
DELETE FROM cleaner_profiles WHERE DATABASE() = 'leadflow_staging' AND name LIKE 'Team B_ cleaner (Blockers Test)';
$(removed "Step R8: team portal test logins")
SQL
}

create_sql() {
  cat <<SQL
-- Step 1: 2 fictional teams linked to the fictional Launch27 teams 990261 and 990262 (990269 is deliberately not linked)
INSERT INTO scheduling_teams (name, isActive, isArchived, launch27TeamId) SELECT x.n, 1, 0, x.l FROM (SELECT 'Team B1 (Blockers Test)' AS n, 990261 AS l UNION ALL SELECT 'Team B2 (Blockers Test)', 990262) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 1: 2 fictional teams" 2)
-- Step 2: 45 simulated Launch27 bookings (1 a forecast without an ID) of 14 fictional customers (read only by the migration tool, only while Launch27 is not connected)
INSERT INTO app_settings (\`key\`, value, label, description, fieldType) SELECT 'launch27MigrationSimulatedSource', '$SIMULATED', 'Simulated Launch27 bookings (staging test)', 'Staging only: read by the Launch27 migration tool when Launch27 is not connected.', 'textarea' FROM (SELECT 1) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 2: simulated Launch27 bookings" 1)
-- Step 3: 2 team portal test logins (fictional cleaners of Team B1 and Team B2)
INSERT INTO cleaner_profiles (name, email, isActive, payPercent, launch27TeamId, passwordHash) SELECT x.n, x.e, 1, '50', x.l, '$PORTAL_HASH' FROM (SELECT 'Team B1 cleaner (Blockers Test)' AS n, 'blk-team-b1@example.com' AS e, 990261 AS l UNION ALL SELECT 'Team B2 cleaner (Blockers Test)', 'blk-team-b2@example.com', 990262) AS x WHERE DATABASE() = 'leadflow_staging';
$(check "Step 3: 2 team portal test logins" 2)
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
ok "existing (non-test) records unchanged: teams / cleaner logins / bookings / series / assignments / visits / settings = $OTHER_AFTER"
LEFT="$(query "SELECT CONCAT_WS(' ', (SELECT COUNT(*) FROM bookings WHERE customerName LIKE '% (Blockers Test)'), (SELECT COUNT(*) FROM leadflow_jobs WHERE customerName LIKE '% (Blockers Test)' OR launch27BookingId BETWEEN 99026001 AND 99026099),
  (SELECT COUNT(*) FROM scheduling_teams WHERE name LIKE 'Team B_ (Blockers Test)'), (SELECT COUNT(*) FROM app_settings WHERE \`key\` = 'launch27MigrationSimulatedSource' AND value LIKE '%(Blockers Test)%'),
  (SELECT IFNULL(MAX(JSON_LENGTH(value)), 0) FROM app_settings WHERE \`key\` = 'launch27MigrationSimulatedSource' AND value LIKE '%(Blockers Test)%'),
  (SELECT COUNT(*) FROM cleaner_profiles WHERE name LIKE 'Team B_ cleaner (Blockers Test)'))")"
if [ "$MODE" = remove ]; then
  [ "$LEFT" = "0 0 0 0 0 0" ] || die "Test rows still present (bookings, visits, team, simulated source, records, portal logins): $LEFT"
  ok "no Blockers test data remains"
  printf '\n\033[32mDONE: Blockers test data removed.\033[0m\n'
  exit 0
fi
[ "$LEFT" = "0 0 2 1 45 2" ] || die "The test data is not as expected: bookings / visits / team / simulated source / simulated bookings / portal logins = $LEFT (expected 0 0 2 1 45 2). It was saved; run with --remove to delete it. Send this output to Claude."
ok "2 teams, 2 team portal test logins, 45 simulated Launch27 bookings of 14 customers"
printf '  Rae (weekly):  Launch27 visits %s, %s, %s (moved), %s, %s (moved, 2 PM). LeadFlow continues on %s, then weekly.\n' "$(get r1 2)" "$(get r2 2)" "$(get r3 2)" "$(get r4 2)" "$(get r5 2)" "$(get rc 2)"
printf '  Mo (monthly):  Launch27 visits %s, %s, %s (moved). LeadFlow continues on %s.\n' "$(get m1 2)" "$(get m2 2)" "$(get m3 2)" "$(get mc 2)"
printf '  Tess: two visits in one week (%s and %s). Ivy: no bedroom count. Nate: regular weekly, from %s.\n' "$(get t1 2)" "$(get t2 2)" "$(get n1 2)"
printf '  Hana (hourly, every 2 weeks, 2 maids x 3 hours in Launch27): %s at $230, then %s and %s at $210.\n' "$(get h1 2)" "$(get h2 2)" "$(get h3 2)"
printf '  Hugo (hourly, weekly, no hours or cleaners in Launch27): %s, %s, %s at $140.\n' "$(get u1 2)" "$(get u2 2)" "$(get u3 2)"
printf '  Mia (2 Maids for 1 Hour - Minimum Call out, weekly 10%% off): %s at $125, then %s and %s at $108.\n' "$(get y1 2)" "$(get y2 2)" "$(get y3 2)"
printf '  Flo (Four Bedroom Home: $189 Flat rate, every 2 weeks, no bathroom field): %s, %s, %s at $189. Ned (same service, bathroom field without a count): needs review.\n' "$(get f1 2)" "$(get f2 2)" "$(get f3 2)"
printf '  Kim (weekly): %s (Team B1, 9 AM, $150), extra %s (Team B1, 2 PM, $90), %s and %s (Team B2); forecast %s ignored. Later visits: Team B1.\n' "$(get k1 2)" "$(get k2 2)" "$(get k3 2)" "$(get k4 2)" "$(get kf 2)"
printf '  Dee: two visits on %s at 10 AM (duplicate: needs review). Fran (every 4 weeks, $180): %s, %s, %s, then every 28 days. Uma: Launch27 team not in LeadFlow (confirm).\n' "$(get d1 2)" "$(get w1 2)" "$(get w2 2)" "$(get w3 2)"
printf '\n  Team portal test logins (staging only, fictional; this password is new each run and shown only here):\n'
printf '    Team B1: blk-team-b1@example.com   Team B2: blk-team-b2@example.com   password: %s\n' "$PORTAL_PW"
printf '\n\033[32mDONE: Blockers test data created and verified.\033[0m Next: Settings > Launch27 migration, Preview window 90 days (see README).\n'
printf 'To delete it later:  bash %s --remove\n' "$0"
