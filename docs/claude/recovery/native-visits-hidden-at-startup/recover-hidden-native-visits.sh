#!/bin/bash
# Recovery for native LeadFlow visits that earlier production restarts wrongly marked "missing from Launch27".
# (Cause, fixed separately: the startup step marked every LeadFlow-made recurring visit without a Launch27 ID,
# including next visits of NATIVE bookings created when a visit was moved or skipped. See README.md.)
#
#   bash recover-hidden-native-visits.sh                          REPORT ONLY (default): lists the hidden native visits
#                                                                 and what would happen to each. Reads only; changes nothing.
#   bash recover-hidden-native-visits.sh --restore                brings back the safe ones dated today or later
#   bash recover-hidden-native-visits.sh --restore --include-past also brings back the safe past ones
#   bash recover-hidden-native-visits.sh --undo <undo-file.txt>   undoes a restore, using the undo file it wrote
#
# Only rows that are ALL of these are ever looked at: a LeadFlow-made recurring visit (origin leadflow_recurrence),
# linked to a native booking, with no Launch27 ID, currently "missing_from_launch27". Launch27 visits, cancelled,
# skipped or rescheduled visits and every other record are never read for change or written.
# A hidden visit is brought back only if its booking is still active and recurring, its schedule was not ended,
# it is not before the booking's own date and no other visit of that booking exists on the same day. Everything
# else stays hidden and is listed for staff with the reason. Nothing is sent, charged or deleted.
#
# Asks for the DATABASE_URL (hidden; never shown, saved or logged). Writes need you to type the database name.
# A restore runs as ONE transaction that re-checks every row first: if anything changed, nothing is saved.
# Before a restore it writes an undo file (visit IDs and their original hidden-at times only; no customer data).
# Needs the mysql client (Homebrew: mysql-client@8.4).
set -euo pipefail

MODE=report; PAST=0; UNDO_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --restore) MODE=restore ;;
    --include-past) PAST=1 ;;
    --undo) MODE=undo; UNDO_FILE="${2:-}"; shift ;;
    *) echo "Usage: bash $0 [--restore [--include-past] | --undo <undo-file.txt>]"; exit 2 ;;
  esac
  shift
done
[ "$PAST" = 0 ] || [ "$MODE" = restore ] || { echo "--include-past only goes with --restore"; exit 2; }
if [ "$MODE" = undo ]; then [ -n "$UNDO_FILE" ] && [ -f "$UNDO_FILE" ] || { echo "Undo file not found: ${UNDO_FILE:-<none>}"; exit 2; }; fi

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

echo "Paste the DATABASE_URL of the site to check (Railway > environment > service > Variables > DATABASE_URL)."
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
DB="${BASH_REMATCH[6]}"
unset URL
[[ "$DB" =~ ^[A-Za-z0-9_]+$ ]] || die "Unexpected database name in the connection string."

TMP="$(mktemp -d)"; chmod 700 "$TMP"; trap 'rm -rf "$TMP"' EXIT
q() { local s="${1//\\/\\\\}"; printf '"%s"' "${s//\"/\\\"}"; }
{
  echo "[client]"
  echo "host=$DB_HOST"
  echo "port=$DB_PORT"
  echo "user=$(q "$DB_USER")"
  echo "password=$(q "$DB_PASS")"
  echo "ssl-mode=${DB_SSL_MODE:-VERIFY_IDENTITY}"
  if [ "${DB_SSL_MODE:-VERIFY_IDENTITY}" != DISABLED ]; then echo "ssl-ca=${DB_SSL_CA:-/etc/ssl/cert.pem}"; fi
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
ok "connected; database is $GOT_DB"
TODAY="$(query "SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/New_York'), '%Y-%m-%d')")"
[[ "$TODAY" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || die "The database could not work out today's date in New York time (got: ${TODAY:-nothing})."
ok "today in New York: $TODAY"

# The hidden native visits and the decision for each. Read only. The same rules are re-checked inside the restore.
HIDDEN="j.origin = 'leadflow_recurrence' AND j.bookingId IS NOT NULL AND j.launch27BookingId IS NULL AND j.bookingStatus = 'missing_from_launch27'"
DECISION_SQL="SELECT j.id AS id, j.jobDate AS jobDate, IFNULL(b.publicBookingNumber, '-') AS booking, REPLACE(IFNULL(j.customerName, '-'), '\t', ' ') AS customer,
  REPLACE(IFNULL(j.teamName, '-'), '\t', ' ') AS team, IFNULL(DATE_FORMAT(j.missingFromLaunch27At, '%Y-%m-%d %H:%i:%s.%f'), 'NULL') AS missingAt,
  CASE
    WHEN b.id IS NULL THEN 'KEEP HIDDEN: booking not found'
    WHEN LOWER(b.status) IN ('cancelled', 'canceled', 'completed') THEN CONCAT('KEEP HIDDEN: booking is ', LOWER(b.status))
    WHEN b.recurrence = 'one-time' THEN 'KEEP HIDDEN: booking is no longer recurring'
    WHEN EXISTS (SELECT 1 FROM booking_series s WHERE s.bookingId = b.id AND LOWER(s.status) = 'cancelled') THEN 'KEEP HIDDEN: recurring schedule was ended'
    WHEN j.missingFromLaunch27At IS NULL THEN 'KEEP HIDDEN: no hidden-at time'
    WHEN j.jobDate < b.requestedLocalDate THEN 'KEEP HIDDEN: dated before the booking date'
    WHEN EXISTS (SELECT 1 FROM leadflow_jobs o WHERE o.bookingId = j.bookingId AND o.jobDate = j.jobDate AND o.id <> j.id) THEN 'KEEP HIDDEN: another visit of this booking exists that day'
    WHEN j.jobDate < '$TODAY' THEN 'PAST: restore only with --include-past'
    ELSE 'RESTORE'
  END AS decision,
  IF(EXISTS (SELECT 1 FROM booking_assignments a WHERE a.bookingId = j.bookingId AND LOWER(a.status) = 'assigned'), 'assigned', 'unassigned') AS restoreAs
FROM leadflow_jobs j LEFT JOIN bookings b ON b.id = j.bookingId
WHERE $HIDDEN"

if [ "$MODE" != undo ]; then
  { query "$DECISION_SQL ORDER BY j.jobDate, j.id"; echo; } | grep . > "$TMP/decisions.tsv" || true
  TOTAL=$(grep -c . "$TMP/decisions.tsv" || true)
  echo; echo "Native LeadFlow visits currently hidden as \"missing from Launch27\": $TOTAL"
  if [ "$TOTAL" -gt 0 ]; then
    printf '  %-8s %-10s %-14s %-28s %-22s %s\n' "Visit" "Date" "Booking" "Customer" "Team" "Decision (comes back as)"
    while IFS=$'\t' read -r id date booking customer team _missing decision as; do
      case "$decision" in RESTORE|PAST*) decision="$decision ($as)" ;; esac
      printf '  %-8s %-10s %-14s %-28.28s %-22.22s %s\n' "$id" "$date" "$booking" "$customer" "$team" "$decision"
    done < "$TMP/decisions.tsv"
  fi
  N_FUTURE=$(awk -F'\t' '$7 == "RESTORE"' "$TMP/decisions.tsv" | grep -c . || true)
  N_PAST=$(awk -F'\t' '$7 ~ /^PAST/' "$TMP/decisions.tsv" | grep -c . || true)
  N_KEEP=$(awk -F'\t' '$7 ~ /^KEEP/' "$TMP/decisions.tsv" | grep -c . || true)
  echo; echo "Summary: $N_FUTURE today or later can come back · $N_PAST past can come back with --include-past · $N_KEEP stay hidden for staff to check"
fi

if [ "$MODE" = report ]; then
  printf '\n\033[32mREPORT ONLY: nothing was changed.\033[0m\n'
  exit 0
fi

confirm_database() {
  echo
  echo "$1"
  printf 'To confirm, type the database name (%s): ' "$DB"
  read -r TYPED
  [ "$TYPED" = "$DB" ] || die "Not confirmed. Nothing was changed."
}
check() { echo "SELECT CONCAT(RPAD('$1', 60, '.'), ' ', ROW_COUNT(), ' rows (expected $2) ', JSON_UNQUOTE(CAST(IF(ROW_COUNT() = $2, '\"OK\"', 'STOP_UNEXPECTED_ROW_COUNT') AS JSON)));"; }
run_tx() {
  if ! sql -N -B < "$1" 2>"$TMP/err"; then
    [ -n "${2:-}" ] && rm -f "$2"  # a restore that saved nothing needs no undo file
    if grep -q -E '3140|Invalid JSON' "$TMP/err"; then MSG="a re-check or row count was not what was expected (something changed since the report)"; else MSG="$(grep -v 'Using a password' "$TMP/err")"; fi
    die "$MSG
Nothing was saved: the whole run was undone. Send this message to Claude."
  fi
}

if [ "$MODE" = restore ]; then
  if [ "$PAST" = 1 ]; then PICK='$7 == "RESTORE" || $7 ~ /^PAST/'; else PICK='$7 == "RESTORE"'; fi
  awk -F'\t' "$PICK" "$TMP/decisions.tsv" > "$TMP/pick.tsv"
  N=$(grep -c . "$TMP/pick.tsv" || true)
  [ "$N" -gt 0 ] || { printf '\n\033[32mNothing to restore: no change made.\033[0m\n'; exit 0; }
  IDS="$(cut -f1 "$TMP/pick.tsv" | paste -sd, -)"
  for id in $(cut -f1 "$TMP/pick.tsv"); do [[ "$id" =~ ^[0-9]+$ ]] || die "Unexpected visit ID: $id"; done
  # What the rows must still look like at the moment of the restore (ID, decision, comes back as, hidden-at time).
  EXPECTED="$(awk -F'\t' '{print $1 "|" $7 "|" $8 "|" $6}' "$TMP/pick.tsv" | sort -t'|' -k1,1n | paste -sd';' -)"
  N_ASSIGNED=$(awk -F'\t' '$8 == "assigned"' "$TMP/pick.tsv" | grep -c . || true)
  N_UNASSIGNED=$(awk -F'\t' '$8 == "unassigned"' "$TMP/pick.tsv" | grep -c . || true)
  confirm_database "Ready to bring back $N hidden native visit(s) in $DB on $DB_HOST ($N_ASSIGNED as assigned, $N_UNASSIGNED as unassigned).
Only run this AFTER the startup fix is live on this site; otherwise the next restart hides them again."

  STAMP="$(date +%Y%m%d-%H%M%S)-$$"
  UNDO_OUT="native-visit-recovery-undo-$DB-$STAMP.txt"
  [ ! -e "$UNDO_OUT" ] || die "An undo file named $UNDO_OUT already exists here. Nothing was changed; run this again."
  {
    echo "-- Undo file for the native-visit recovery of $STAMP on database $DB ($N visit(s))."
    echo "-- Use it only with:  bash recover-hidden-native-visits.sh --undo $UNDO_OUT"
    echo "-- Puts each visit back to hidden with its original hidden-at time, only if it is still exactly as the restore left it."
    awk -F'\t' '{printf "%s\t%s\t%s\n", $1, $8, $6}' "$TMP/pick.tsv"
  } > "$UNDO_OUT"
  chmod 600 "$UNDO_OUT"
  ok "undo file written first: $UNDO_OUT"

  # The same rules, evaluated again inside the restore transaction: every picked visit must still look exactly as reported.
  RECHECK="SELECT IFNULL(GROUP_CONCAT(CONCAT(x.id, '|', x.decision, '|', x.restoreAs, '|', x.missingAt) ORDER BY x.id SEPARATOR ';'), '') FROM ($DECISION_SQL) AS x WHERE x.id IN ($IDS)"
  ROW_GUARD="origin = 'leadflow_recurrence' AND bookingId IS NOT NULL AND launch27BookingId IS NULL AND bookingStatus = 'missing_from_launch27'"
  {
    echo "SET SESSION group_concat_max_len = 4194304;"
    echo "START TRANSACTION;"
    echo "SELECT CONCAT(RPAD('Locked the $N picked visit(s)', 60, '.'), ' ', COUNT(*)) FROM leadflow_jobs WHERE id IN ($IDS) FOR UPDATE;"
    echo "SELECT CONCAT(RPAD('Re-check: the $N visit(s) are exactly as reported', 60, '.'), ' ', JSON_UNQUOTE(CAST(IF(($RECHECK) = '$EXPECTED', '\"OK\"', 'STOP_CHANGED_SINCE_REPORT') AS JSON)));"
    A_IDS="$(awk -F'\t' '$8 == "assigned" {print $1}' "$TMP/pick.tsv" | paste -sd, -)"
    U_IDS="$(awk -F'\t' '$8 == "unassigned" {print $1}' "$TMP/pick.tsv" | paste -sd, -)"
    if [ -n "$A_IDS" ]; then
      echo "UPDATE leadflow_jobs SET bookingStatus = 'assigned', missingFromLaunch27At = NULL WHERE id IN ($A_IDS) AND $ROW_GUARD;"
      check "Brought back as assigned (booking has its team)" "$N_ASSIGNED"
    fi
    if [ -n "$U_IDS" ]; then
      echo "UPDATE leadflow_jobs SET bookingStatus = 'unassigned', missingFromLaunch27At = NULL WHERE id IN ($U_IDS) AND $ROW_GUARD;"
      check "Brought back as unassigned (booking has no team)" "$N_UNASSIGNED"
    fi
    echo "COMMIT;"
  } > "$TMP/run.sql"
  echo; echo "Restoring (one transaction; any difference undoes everything):"
  run_tx "$TMP/run.sql" "$UNDO_OUT"
  AFTER="$(query "SELECT COUNT(*) FROM leadflow_jobs WHERE id IN ($IDS) AND bookingStatus IN ('assigned', 'unassigned') AND missingFromLaunch27At IS NULL")"
  [ "$AFTER" = "$N" ] || die "After the restore, $AFTER of $N visits are visible. Send this output to Claude."
  ok "$N visit(s) visible again; nothing else was changed"
  printf '\n\033[32mDONE.\033[0m Keep %s: it is the only way to undo this restore.\n' "$UNDO_OUT"
  exit 0
fi

# --undo
grep -v '^--' "$UNDO_FILE" | grep . > "$TMP/undo.tsv" || true
N=$(grep -c . "$TMP/undo.tsv" || true)
[ "$N" -gt 0 ] || die "The undo file lists no visits."
grep -q "on database $DB " "$UNDO_FILE" || die "This undo file was not made for database $DB."
while IFS=$'\t' read -r id as missing; do
  [[ "$id" =~ ^[0-9]+$ ]] && [[ "$as" =~ ^(assigned|unassigned)$ ]] && [[ "$missing" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9:.]+$ ]] || die "The undo file has an unexpected line: $id $as $missing"
done < "$TMP/undo.tsv"
IDS="$(cut -f1 "$TMP/undo.tsv" | paste -sd, -)"
STILL="$(query "SELECT COUNT(*) FROM leadflow_jobs WHERE id IN ($IDS) AND origin = 'leadflow_recurrence' AND bookingId IS NOT NULL AND launch27BookingId IS NULL AND missingFromLaunch27At IS NULL AND bookingStatus IN ('assigned', 'unassigned')")"
echo; echo "Visits in the undo file: $N · still exactly as the restore left them: $STILL (any others were changed by staff since, and are left alone)"
confirm_database "Ready to hide these $STILL visit(s) again in $DB on $DB_HOST, as they were before the restore."
{
  echo "START TRANSACTION;"
  while IFS=$'\t' read -r id as missing; do
    echo "UPDATE leadflow_jobs SET bookingStatus = 'missing_from_launch27', missingFromLaunch27At = '$missing' WHERE id = $id AND bookingStatus = '$as' AND missingFromLaunch27At IS NULL AND origin = 'leadflow_recurrence' AND bookingId IS NOT NULL AND launch27BookingId IS NULL;"
  done < "$TMP/undo.tsv"
  echo "SELECT CONCAT(RPAD('Hidden again', 60, '.'), ' ', (SELECT COUNT(*) FROM leadflow_jobs WHERE id IN ($IDS) AND bookingStatus = 'missing_from_launch27'), ' of $N');"
  echo "COMMIT;"
} > "$TMP/run.sql"
run_tx "$TMP/run.sql"
ok "undo finished"
printf '\n\033[32mDONE: the restore was undone.\033[0m\n'
