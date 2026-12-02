#!/bin/bash
# REHEARSAL ONLY (scratchpad). The STAGING build (dist-so = origin/staging + claude/structured-answers), started exactly as
# staging starts it (staging simulator/firewall, PREVIEW_MODE=true, scheduled jobs off, simulated OpenPhone), on a throwaway
# local TiDB with invented customers. Instinct text replies are switched on as in production.
#   MODE=dry  : inside `unshare -n` (no internet at all); Claude's API is a local stand-in (plumbing check, no cost).
#   MODE=real : Claude's real API through the relay (only api.anthropic.com; the key is added by the session's network proxy).
# Usage: MODE=dry|real REPS=0|1|n ONLY=substr PAR=4 RUN=name bash rh/run.sh
set -e
# Tools (not in the repository): TIDB = a local tidb-server binary, MYSQL = a mysql 8 client, DIST = a build of THIS tree
# (see README.md). Everything else is in this folder.
HERE=$(cd "$(dirname "$0")" && pwd); WT=$(cd "$HERE/../../../.." && pwd); WORK=${WORK:-$HERE/work}; RH=$HERE
TIDB=${TIDB:?set TIDB to a tidb-server binary}; MYSQL=${MYSQL:?set MYSQL to a mysql client}; DIST=${DIST:-$WT/dist}
MODE=${MODE:-dry}; RUN=${RUN:-$MODE}; OUT=$WORK/out-$RUN; DBP=4031; APPP=3996
[ "$MODE" = dry ] && ip link set lo up
rm -rf $OUT $WORK/tidb; mkdir -p $OUT $WORK/tidb
TZ=America/New_York $TIDB -store unistore -path $WORK/tidb/data -P $DBP -status 10131 -host 127.0.0.1 > $WORK/tidb/log 2>&1 &
T=$!; trap 'kill $APP $T $REL $MOCK 2>/dev/null' EXIT
M="$MYSQL -h127.0.0.1 -P$DBP -uroot"
for i in $(seq 1 60); do $M -e "select 1" >/dev/null 2>&1 && break; sleep 1; done
$M -e "CREATE DATABASE leadflow_staging COLLATE utf8mb4_unicode_ci"
$M --force leadflow_staging < $WT/docs/claude/staging/staging-base-schema.sql >/dev/null 2>&1 || true; $M --force leadflow_staging < $HERE/schema/full-schema.sql >/dev/null 2>&1 || true; $M --force leadflow_staging < $HERE/schema/l27-schema.sql >/dev/null 2>&1 || true
for f in $WT/server/versioned-migrations/0*.sql; do $M --force leadflow_staging < $f >/dev/null 2>&1 || true; done
$M --force leadflow_staging < $HERE/schema/madison-table.sql >/dev/null 2>&1 || true
echo "tables: $($M -N leadflow_staging -e 'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE()')"

if [ "$MODE" = dry ]; then node $RH/mock.cjs > $OUT/mock.log 2>&1 & MOCK=$!; TARGET=http://127.0.0.1:4791; else TARGET=https://api.anthropic.com; fi
# The relay is the ONLY process with a route to the internet, and it only ever calls $TARGET.
RELAY_TARGET=$TARGET RELAY_OUT=$OUT/rec RELAY_BUDGET_USD=${BUDGET:-15} NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt node $RH/relay.cjs > $OUT/relay.log 2>&1 &
REL=$!
START_AT=$(date -u -d '-1 hour' +%Y-%m-%dT%H:%M:%SZ)
cd $WT
env -i PATH="$PATH" HOME="$HOME" TZ=America/New_York RAILWAY_ENVIRONMENT_NAME=staging PREVIEW_MODE=true CRON_DISABLED=true NODE_ENV=production PORT=$APPP \
  JWT_SECRET=rehearsal-local-only DATABASE_URL="mysql://root:@127.0.0.1:$DBP/leadflow_staging" \
  OPENPHONE_API_KEY=SIM-not-a-real-key OPENPHONE_PHONE_NUMBER_ID=PNsim0000001 OPENPHONE_CS_PHONE_NUMBER_ID=PNsim0000002 OPENPHONE_FROM_NUMBER=+19992000001 \
  CLAUDE_CUSTOMER_SMS_ENABLED=true CLAUDE_CUSTOMER_SMS_START_AT=$START_AT STAGING_ALLOW_ANTHROPIC=true ANTHROPIC_API_KEY=placeholder-the-network-proxy-adds-the-real-key \
  REHEARSAL_RELAY=http://127.0.0.1:4790 REHEARSAL_SMS_LOG=$OUT/sms.jsonl \
  node --require $WT/docs/claude/staging/sim/outbound-sim.cjs --require $RH/redirect.cjs $DIST/index.js > $OUT/app.log 2>&1 &
APP=$!
timeout 120 sh -c "until curl -sf -o /dev/null 'http://127.0.0.1:$APPP/api/trpc/system.health?input=%7B%22json%22%3A%7B%22timestamp%22%3A0%7D%7D'; do sleep 1; done" || { echo "app did not start"; tail -30 $OUT/app.log; exit 1; }
grep -m1 "staging-sim\] ACTIVE" $OUT/app.log || { echo "staging firewall not active"; exit 1; }
set +e
DB_URL="mysql://root:@127.0.0.1:$DBP/leadflow_staging" APP_URL=http://127.0.0.1:$APPP SMS_LOG=$OUT/sms.jsonl OUT=$OUT REPS=${REPS:-1} PAR=${PAR:-4} ONLY="$ONLY" \
  TZ=America/New_York timeout ${LIMIT:-5400} npx tsx $HERE/drive.ts 2>&1 | tee $OUT/drive.log | grep -v "^\s*at "
echo "== Claude API calls: $(grep -c '^\[relay\] #' $OUT/relay.log)  $(tail -1 $OUT/relay.log)"
echo "== texts the app tried to send (simulator): $(grep -c 'SIMULATED OpenPhone POST' $OUT/app.log)"
echo "== blocked outside connections: $(grep -c 'BLOCKED outbound' $OUT/app.log)"; grep 'BLOCKED outbound' $OUT/app.log | sed 's/.*connection to //' | sort | uniq -c | head
