# Real-AI rehearsal of the staging text pipeline (testing tool, not part of the app)

Owner request, 2026-12-02: real Claude API answers through the entire staging SMS pipeline, with checks on database
changes, prices, simulated outgoing texts and task outcomes, important scenarios repeated. Nothing is released until it passes.

What runs: the STAGING build of this tree, started exactly as staging starts it (staging simulator/firewall, PREVIEW_MODE=true,
scheduled jobs off, simulated OpenPhone), on a throwaway local TiDB with invented customers. Simulated customer texts go into
the real OpenPhone webhook route. Only `relay.cjs` can reach the internet, and only api.anthropic.com.

Files: `run.sh` (start everything and run), `drive.ts` (customers, scenarios, checks), `relay.cjs` (Claude API relay: records
every real answer to `work/out-*/rec/`, running cost, hard budget stop), `redirect.cjs` (sends the app's Claude requests to the
relay and records outgoing texts in full), `mock.cjs` (free dry run stand-in), `schema/` (table definitions, no data).

## Run it (Claude Code cloud session, "leadflow-railway" environment)
1. Key: environment variable `LEADFLOW_REHEARSAL_ANTHROPIC_KEY`. Only the relay reads it; never printed, never given to the app.
2. `bash docs/claude/staging/rehearsal/setup.sh` (local TiDB, mysql client, dependencies and app build, in parallel).
3. `source docs/claude/staging/rehearsal/work/tools.env`
4. Free plumbing check: `unshare -n bash -c "MODE=dry REPS=1 ONLY=supplies TIDB=$TIDB MYSQL=$MYSQL DIST=$DIST bash docs/claude/staging/rehearsal/run.sh"`
5. Real rehearsal, every scenario at its repeat count: `MODE=real REPS=0 PAR=4 BUDGET=15 bash docs/claude/staging/rehearsal/run.sh`
   (`ONLY=word,word` runs matching scenarios only). Results: `work/out-real/results.jsonl`, `drive.log`, `relay.log`, `rec/`.
