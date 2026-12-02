#!/bin/bash
# REHEARSAL ONLY: one command that prepares everything, in parallel (local TiDB, mysql client, dependencies, app build).
# Then:  source docs/claude/staging/rehearsal/work/tools.env && MODE=real REPS=0 PAR=4 BUDGET=15 bash docs/claude/staging/rehearsal/run.sh
set -e
HERE=$(cd "$(dirname "$0")" && pwd); WT=$(cd "$HERE/../../../.." && pwd); W=$HERE/work; mkdir -p $W/bin $W/my8
TIDB_VERSION=v1.1.0-beta.0.20261125082154-4ea460f09ce0   # the TiDB source used for every local database test so far
( cd /tmp && go mod download github.com/pingcap/tidb@$TIDB_VERSION && D=$(go env GOMODCACHE)/github.com/pingcap/tidb@$TIDB_VERSION \
  && rm -rf $W/tidbsrc && cp -r $D/. $W/tidbsrc/ && chmod -R u+w $W/tidbsrc && cd $W/tidbsrc && GOFLAGS=-mod=mod go build -o $W/bin/tidb-server ./cmd/tidb-server ) > $W/setup-tidb.log 2>&1 &
A=$!
( cd $W/my8 && apt-get download mysql-client-core-8.0 && dpkg -x mysql-client-core-8.0*.deb ext ) > $W/setup-mysql.log 2>&1 &
B=$!
( cd $WT && pnpm install --frozen-lockfile && rm -rf dist && STRIPE_PUBLISHABLE_KEY=pk_test_offlinebuildplaceholder npx vite build --logLevel error \
  && npx esbuild server/_core/index.ts --platform=node --packages=external --bundle --format=esm --outfile=dist/index.js --log-level=error ) > $W/setup-app.log 2>&1 &
C=$!
ok=1
wait $A || { echo "TiDB build failed (see $W/setup-tidb.log)"; ok=0; }
wait $B || { echo "mysql client failed (see $W/setup-mysql.log)"; ok=0; }
wait $C || { echo "app build failed (see $W/setup-app.log)"; ok=0; }
[ $ok = 1 ] || exit 1
printf 'export TIDB=%s\nexport MYSQL=%s\nexport DIST=%s\n' "$W/bin/tidb-server" "$W/my8/ext/usr/bin/mysql" "$WT/dist" > $W/tools.env
echo "ready: source $W/tools.env"
