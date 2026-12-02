# Real-AI rehearsal of the staging text pipeline (testing tool, not part of the app)

Owner request, 2026-12-02: real Claude API answers through the entire staging SMS pipeline, with checks on database
changes, prices, simulated outgoing texts and task outcomes, important scenarios repeated. Nothing is released until it passes.

What runs: the STAGING build of this tree, started exactly as staging starts it (staging simulator/firewall, PREVIEW_MODE=true,
scheduled jobs off, simulated OpenPhone), on a throwaway local TiDB with invented customers. Simulated customer texts go into
the real OpenPhone webhook route. Only `relay.cjs` can reach the internet, and only api.anthropic.com.

Files: `run.sh` (start everything and run), `drive.ts` (customers, scenarios, checks), `relay.cjs` (Claude API relay: records
every real answer to `work/out-*/rec/`, running cost, hard budget stop), `redirect.cjs` (sends the app's Claude requests to the
relay and records outgoing texts in full), `mock.cjs` (free dry run stand-in), `schema/` (table definitions, no data).

## Run it (Claude Code cloud session)
1. Key: the owner's environment variable `LEADFLOW_REHEARSAL_ANTHROPIC_KEY` (Claude Code environment "leadflow-railway").
   Only the relay reads it; it is never printed and never given to the app (the app gets a placeholder).
2. Tools: a local `tidb-server` (for example built with Go from github.com/pingcap/tidb, cmd/tidb-server) and a mysql 8 client
   (Ubuntu package mysql-client-core-8.0). `pnpm install`.
3. Build this tree: `STRIPE_PUBLISHABLE_KEY=pk_test_offlinebuildplaceholder npx vite build` then
   `npx esbuild server/_core/index.ts --platform=node --packages=external --bundle --format=esm --outfile=dist/index.js`.
4. Free plumbing check (no internet): `unshare -n bash -c "MODE=dry REPS=1 TIDB=... MYSQL=... bash docs/claude/staging/rehearsal/run.sh"`
5. Real rehearsal, every scenario at its repeat count: `MODE=real REPS=0 PAR=4 BUDGET=15 TIDB=... MYSQL=... bash docs/claude/staging/rehearsal/run.sh`
   (`ONLY=word,word` runs matching scenarios only). Results: `work/out-real/results.jsonl`, `drive.log`, `relay.log`, `rec/`.
