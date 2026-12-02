"use strict";
// REHEARSAL ONLY (scratchpad). Loaded AFTER the staging simulator. Two things, nothing else:
//  1. Requests to https://api.anthropic.com go to the local rehearsal relay (this sandbox has no direct internet; on Railway
//     the app reaches the API directly). The staging firewall stays fully on for every other host.
//  2. Every text the app hands to OpenPhone (already simulated by the staging simulator) is also written in full to
//     REHEARSAL_SMS_LOG, so the rehearsal can check the complete outgoing texts (the simulator's log line is shortened).
const fs = require("fs");
const RELAY = process.env.REHEARSAL_RELAY || "http://127.0.0.1:4790";
const SMS_LOG = process.env.REHEARSAL_SMS_LOG;
const inner = globalThis.fetch;
globalThis.fetch = async function rehearsalFetch(input, init) {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
  if (typeof href === "string" && href.startsWith("https://api.anthropic.com/")) {
    const target = RELAY + href.slice("https://api.anthropic.com".length);
    return typeof input === "string" || input instanceof URL ? inner(target, init) : inner(new Request(target, input), init);
  }
  if (SMS_LOG && typeof href === "string" && /^https:\/\/api\.openphone\.com\/v1\/messages$/.test(href) && String(init?.method || "GET").toUpperCase() === "POST") {
    try {
      const b = JSON.parse(String(init.body));
      fs.appendFileSync(SMS_LOG, JSON.stringify({ at: Date.now(), to: [].concat(b.to || []), from: b.from, content: b.content ?? b.text }) + "\n");
    } catch {}
  }
  return inner(input, init);
};
console.log("[rehearsal] Claude API requests go to the local relay; outgoing texts are recorded in full");
