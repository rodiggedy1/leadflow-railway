"use strict";
// REHEARSAL ONLY (scratchpad, never part of the app). A local relay between the staging app and Claude's API:
//   app (firewalled by the staging simulator)  ->  http://127.0.0.1:RELAY_PORT  ->  https://api.anthropic.com only
// It forwards /v1/messages requests unchanged, records each real request/answer pair (invented data only) for the report
// and for permanent replay tests, and keeps a running cost total with a hard budget stop.
// The API key is never seen here: the app sends a placeholder and the session's network proxy puts in the real key.
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.RELAY_PORT || 4790);
const TARGET = process.env.RELAY_TARGET || "https://api.anthropic.com"; // a local mock origin for the offline dry run
const OUT = process.env.RELAY_OUT || path.join(__dirname, "rec");
const BUDGET = Number(process.env.RELAY_BUDGET_USD || 20);
const PRICE = { in: 2, out: 10, read: 0.1, write1h: 4, write5m: 2.5 }; // Claude Sonnet 5.5, $ per million tokens
fs.mkdirSync(OUT, { recursive: true });
let n = 0, spent = 0;
const KEY = (process.env.LEADFLOW_REHEARSAL_ANTHROPIC_KEY || "").trim();

function cost(u) {
  if (!u) return 0;
  const w = u.cache_creation || {};
  const w1h = Number(w.ephemeral_1h_input_tokens || 0), w5m = Number(w.ephemeral_5m_input_tokens || 0);
  const wOther = Math.max(0, Number(u.cache_creation_input_tokens || 0) - w1h - w5m);
  return (Number(u.input_tokens || 0) * PRICE.in + Number(u.output_tokens || 0) * PRICE.out + Number(u.cache_read_input_tokens || 0) * PRICE.read
    + w1h * PRICE.write1h + (w5m + wOther) * PRICE.write5m) / 1e6;
}

http.createServer((req, res) => {
  const chunks = [];
  req.on("data", c => chunks.push(c));
  req.on("end", async () => {
    const id = ++n, started = Date.now(), body = Buffer.concat(chunks);
    if (!/^\/v1\/messages(\?|$)/.test(req.url) || req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" }); return res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "rehearsal relay: only POST /v1/messages" } }));
    }
    if (spent >= BUDGET) {
      console.log(`[relay] #${id} REFUSED: rehearsal budget $${BUDGET} reached`);
      res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "REHEARSAL_BUDGET_REACHED" } }));
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (/^(x-api-key|anthropic-version|anthropic-beta|content-type|accept)$/i.test(k)) headers[k] = v;
    // The real key lives only in this relay's environment (never in the app, never printed); the app sends a placeholder.
    if (KEY) { for (const k of Object.keys(headers)) if (/^x-api-key$/i.test(k)) delete headers[k]; headers["x-api-key"] = KEY; }
    let status = 0, text = "";
    try {
      const response = await fetch(TARGET + req.url, { method: "POST", headers, body });
      status = response.status; text = await response.text();
      const out = {}; response.headers.forEach((v, k) => { if (/^(content-type|request-id|retry-after|anthropic-ratelimit-.*)$/i.test(k)) out[k] = v; });
      res.writeHead(status, out); res.end(text);
    } catch (error) {
      status = 599; text = JSON.stringify({ type: "error", error: { type: "api_error", message: `relay could not reach the API: ${error?.cause?.code || error?.message}` } });
      res.writeHead(502, { "content-type": "application/json" }); res.end(text);
    }
    let answer = null; try { answer = JSON.parse(text); } catch {}
    const usage = answer?.usage, c = cost(usage); spent += c;
    let request = null; try { request = JSON.parse(body.toString("utf8")); } catch {}
    fs.writeFileSync(path.join(OUT, `${String(id).padStart(4, "0")}.json`), JSON.stringify({ id, at: new Date(started).toISOString(), ms: Date.now() - started, status, costUsd: c,
      request, answer: answer ?? text.slice(0, 2000) }, null, 1));
    const fmt = request?.output_config?.format ? "schema" : "no-schema";
    console.log(`[relay] #${id} ${status} ${fmt} ${Date.now() - started}ms stop=${answer?.stop_reason ?? "-"} in=${usage?.input_tokens ?? "-"} out=${usage?.output_tokens ?? "-"} ` +
      `cacheRead=${usage?.cache_read_input_tokens ?? "-"} cacheWrite=${usage?.cache_creation_input_tokens ?? "-"} cost=$${c.toFixed(4)} total=$${spent.toFixed(3)}`);
  });
}).listen(PORT, "127.0.0.1", () => console.log(`[relay] listening on 127.0.0.1:${PORT} -> ${TARGET} (budget $${BUDGET})`));
