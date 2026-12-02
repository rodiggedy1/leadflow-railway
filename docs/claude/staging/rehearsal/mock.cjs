"use strict";
// REHEARSAL DRY RUN ONLY: a local stand-in for Claude's API that answers every request with a plain reply in the enforced
// shape, so the plumbing (webhook -> reply -> recorded text) can be proven before any real API call is paid for.
require("http").createServer((req, res) => {
  let body = ""; req.on("data", c => body += c); req.on("end", () => {
    const r = JSON.parse(body || "{}");
    const text = JSON.stringify({ replyText: "Thanks for your message! (dry run)", task: null, bookingQuote: null, quotePresentationLanguage: "none", qualityComplaint: null });
    res.writeHead(200, { "content-type": "application/json", "request-id": "req_dryrun" });
    res.end(JSON.stringify({ id: "msg_dryrun", type: "message", role: "assistant", model: r.model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }));
  });
}).listen(4791, "127.0.0.1", () => console.log("[mock] Claude API stand-in on 127.0.0.1:4791"));
