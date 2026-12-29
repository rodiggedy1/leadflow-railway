// Command Chat feed: finished tasks as a slim two-line card (owner chose option B, 2026-12-12, "and you can also apply it
// to done by instinct cards"). Display only. The real components rendered offline (fake tRPC, no network, invented data).
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).React = React;

vi.mock("@tanstack/react-query", () => ({ useQueries: () => [], useQuery: () => ({ data: undefined, isLoading: false, isError: false, isFetching: false }) }));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ useMutation: () => ({ mutateAsync: async () => ({}) }) });
  const query = (data: unknown) => ({ useQuery: () => ({ data, isLoading: false, isError: false }) });
  return { trpc: {
    useUtils: () => ({ claudeCustomerTasks: { invalidate: async () => {} }, client: {} }),
    claudeCustomerTasks: { bookingActionVersions: query({}), bookingSources: query({ launch27: [], native: [] }), bookingActionVisits: query([]),
      setupBookingAction: mutation(), editBookingAction: mutation(), dismissBookingAction: mutation(), executeBookingAction: mutation(), verifyBookingAction: mutation(),
      beginBookingConfirmation: mutation(), finishBookingConfirmation: mutation(), retryTeamNotice: mutation(), markTeamNotice: mutation() },
    bookings: { teams: query([]) }, leads: { sendMessage: mutation() },
  } };
});

const NOW = Date.UTC(2026, 11, 12, 15, 0);
const actor = (id: string, name: string) => ({ id, name });
const AI = { id: "leadflow-ai", name: "LeadFlow AI" };
const task = (extra: any = {}): any => ({ id: 41, version: 1, kind: "claude_customer_task", sessionId: 7, customerName: "Sade Example", customerPhone: "+12025550148",
  sourceMessageId: "m1", sourceText: "When will the team get here?", receivedAt: NOW - 5 * 60_000, receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100",
  title: "Customer is asking for the team's ETA", items: [{ id: "i1", title: "Send the team's ETA", evidenceQuote: "When will the team get here?", completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "Let me check with the team.", status: "sent", providerMessageId: "x" }, activity: [{ action: "created", actor: null, at: 1, note: null }], ...extra });
const doneTask = (extra: any = {}) => task({ status: "done", owner: actor("11", "Rohan Example"), claimedAt: 2, completedBy: actor("11", "Rohan Example"), completedAt: NOW - 60_000, ...extra });
const actions = { claim: async () => {}, completeItem: async () => {}, complete: async () => {} };
const clean = (html: string) => html.replace(/<!-- -->/g, "");
const card = async (props: any) => {
  const { TaskCard } = await import("../client/src/components/ClaudeCustomerTasks");
  return clean(renderToStaticMarkup(React.createElement(TaskCard, { callerId: "11", actions, now: NOW, onOpenConversation: () => {}, ...props })));
};

describe("a task staff finished, in the Command Chat feed", () => {
  it("is the slim card: title, then customer · channel · Done by · age, and a Details button; no buttons or links", async () => {
    const html = await card({ task: doneTask(), placement: "stream" });
    expect(html).toContain('class="cct-card cct-card-stream cct-card-slim"');
    expect(html).toContain('<div class="cct-slim"><span class="cct-slim-icon" aria-hidden="true">');
    expect(html).toContain('<strong title="Customer is asking for the team&#x27;s ETA">Customer is asking for the team&#x27;s ETA</strong>');
    expect(html).toMatch(/<small>Sade Example · SMS · <span class="cct-slim-by">Done by Rohan Example<\/span> · <time [^>]*>5m<\/time><\/small>/);
    expect(html).toContain('<button type="button" class="cct-open" aria-haspopup="dialog" aria-label="Task details: Customer is asking for the team&#x27;s ETA">');
    expect(html).toContain("</svg>Details</button>");
    expect(html).not.toContain("Completed by"); expect(html).not.toContain("Open full conversation");
    expect(html).not.toMatch(/>Claim<|Take over|Mark done/);
  });
  it("says Staff when nobody is recorded, and shows names as text", async () => {
    expect(await card({ task: doneTask({ completedBy: null }), placement: "stream" })).toContain('<span class="cct-slim-by">Done by Staff</span>');
    const html = await card({ task: doneTask({ completedBy: actor("9", "<b>Ana</b> & co") }), placement: "stream" });
    expect(html).toContain("Done by &lt;b&gt;Ana&lt;/b&gt; &amp; co"); expect(html).not.toContain("<b>Ana</b>");
  });
  it("Details still opens the same popup: who closed it, and Open conversation in its footer", async () => {
    const popup = await card({ task: doneTask(), placement: "stream", defaultExpanded: true });
    expect(popup).toContain('<span class="cct-popup-chip cct-popup-chip-done">Done · Rohan Example</span>');
    expect(popup).toMatch(/<footer class="cct-popup-foot">[\s\S]*Open conversation<\/button>/);
    expect(popup).not.toContain("cct-slim");
  });
});

describe("everything else keeps its card", () => {
  it("open tasks in the feed: the full card with Claim / Mark done and the conversation link", async () => {
    const unclaimed = await card({ task: task(), placement: "stream" });
    expect(unclaimed).not.toContain("cct-slim"); expect(unclaimed).toContain(">Claim</button>"); expect(unclaimed).toContain("Open full conversation</button>");
    const mine = await card({ task: task({ status: "claimed", owner: actor("11", "Rohan Example"), claimedAt: 2 }), placement: "stream" });
    expect(mine).not.toContain("cct-slim"); expect(mine).toContain(">Mark done</button>");
  });
  it("finished tasks in the side task list are unchanged", async () => {
    const queue = await card({ task: doneTask(), placement: "queue" });
    expect(queue).not.toContain("cct-slim"); expect(queue).toContain("<span>Completed by Rohan Example</span>"); expect(queue).toContain("Open full conversation</button>");
  });
});

// Instinct cards (the same fixture as the autopilot card test: a skipped cleaning, verified, confirmation sent).
const instinctTask: any = { ...task(), id: 9, title: "Skip next week's cleaning", sourceText: "Can we skip next week's cleaning?",
  items: [{ id: "item-1", title: "Skip", evidenceQuote: "x", completedBy: AI, completedAt: NOW - 120_000 }] };
const record = (extra: any = {}) => ({ version: 1, taskId: 9, source: "claude", itemId: "item-1", revision: 1, status: "closed",
  request: { type: "skip_visit", visitDate: "2026-12-04", jobId: null, newDate: null, newTime: null, evidenceQuote: "x", scope: "visit", instructions: null, teamId: null, teamName: null },
  execution: { by: AI, at: 1, bookingId: 77, jobId: 601, publicBookingNumber: "B-1", canonicalVisit: false, previous: { date: "2026-12-04", time: "09:00" },
    expected: { date: "2026-12-04", time: "09:00", arrivalWindow: null, cancelled: false }, availabilityConfirmed: false, lateRescheduleWarning: false,
    change: { kind: "skip_visit", scope: "visit", wholeBooking: false, changedJobIds: [601], instructions: null, team: null, original: { teamId: 1, teamName: "T", notesSha: "x" },
      continuation: { jobId: 603, date: "2026-12-11", time: "09:00", created: true }, protectedJobIds: [], protectedFingerprint: "f" } },
  verification: { outcome: "verified", method: "direct_readback", explanation: "The visit is skipped; the next one is kept.", checkedAt: 2, attempts: 1 },
  confirmation: { text: "Hi, your cleaning has been skipped.", status: "sent", by: AI, at: 3 }, history: [{ action: "proposed", actor: null, at: 1, note: null }],
  autopilot: { outcome: "resolved", at: 4, done: ["Skipped"], remaining: [], completedAt: NOW - 120_000 }, ...extra });
const instinct = async (rec: any, t: any, placement: "queue" | "stream") => {
  const mod = await import("../client/src/components/InstinctCompletion");
  const state = mod.instinctOutcome(t, { enabled: true, visits: [], assessment: null, record: rec } as any)!;
  return clean(renderToStaticMarkup(React.createElement(mod.InstinctCompactCard, { task: t, state, placement, now: NOW, onReview: () => {} })));
};

describe("Instinct cards in the Command Chat feed", () => {
  it("handled and every step checked: the slim card, marked Handled by Instinct, with Details", async () => {
    const html = await instinct(record(), instinctTask, "stream");
    expect(html).toContain('<div class="cct-slim cct-slim-instinct'); expect(html).not.toContain("ici-chat");
    expect(html).toMatch(/<small>Sade Example · <span class="cct-slim-by">Handled by Instinct<\/span> · <time [^>]*>2m<\/time><\/small>/);
    expect(html).toContain("</svg>Details</button>");
    const reviewed = await instinct(record(), { ...instinctTask, status: "done" }, "stream");
    expect(reviewed).toContain('<span class="cct-slim-by">Handled by Instinct</span> · Reviewed · ');
  });
  it("partly handled, or a step not confirmed: the full card stays so staff see what is left", async () => {
    const partial = record({ status: "verified", confirmation: { text: "Hi", status: "ready", by: null, at: null },
      autopilot: { outcome: "open", at: 4, done: ["Skipped"], remaining: ["The customer confirmation was not sent: send it from the card."], completedAt: null } });
    const html = await instinct(partial, instinctTask, "stream");
    expect(html).toContain('class="ici-chat ici-partial'); expect(html).not.toContain("cct-slim"); expect(html).toContain("Needs staff: The customer confirmation was not sent");
    const uncertain = await instinct(record({ confirmation: { text: "Hi", status: "uncertain", by: AI, at: 3 } }), instinctTask, "stream");
    expect(uncertain).toContain("ici-chat"); expect(uncertain).not.toContain("cct-slim");
  });
  it("once staff marked it done, even a partly handled one is slim", async () => {
    const partial = record({ autopilot: { outcome: "open", at: 4, done: ["Skipped"], remaining: ["Still to do: Add fridge"], completedAt: null } });
    const html = await instinct(partial, { ...instinctTask, status: "done" }, "stream");
    expect(html).toContain("cct-slim"); expect(html).toContain('<span class="cct-slim-by">Partially handled by Instinct</span> · Reviewed · ');
  });
  it("the side task list keeps its compact Instinct card", async () => {
    const html = await instinct(record(), instinctTask, "queue");
    expect(html).toContain('class="ici-compact ici-handled'); expect(html).not.toContain("cct-slim");
  });
  it("Instinct work without a booking change (cleaner texts, YES confirmations): slim in the feed, unchanged in the list", async () => {
    const { InstinctWorkCard } = await import("../client/src/components/InstinctCompletion");
    const render = (placement: "queue" | "stream", t: any = instinctTask) => clean(renderToStaticMarkup(React.createElement(InstinctWorkCard, { task: t, at: NOW - 3 * 60_000, placement, now: NOW, onReview: () => {} })));
    const stream = render("stream");
    expect(stream).toContain('<div class="cct-slim cct-slim-instinct'); expect(stream).not.toContain("Consider it handled");
    expect(stream).toMatch(/<small>Sade Example · <span class="cct-slim-by">Handled by Instinct<\/span> · <time [^>]*>3m<\/time><\/small>/);
    expect(render("stream", { ...instinctTask, status: "done" })).toContain("Handled by Instinct</span> · Reviewed · ");
    const queue = render("queue");
    expect(queue).toContain('class="ici-compact ici-handled'); expect(queue).toContain("Review"); expect(queue).not.toContain("cct-slim");
  });
});

describe("styles", () => {
  it("two short lines that never wrap or overflow, at most as wide as the old card; open cards untouched", () => {
    const css = readFileSync("client/src/components/instinct-completion.css", "utf8");
    expect(css).toContain(".cct-card.cct-card-slim, .cct-card.cct-card-instinct.cct-card-slim { padding: 0; border: 0; background: none; }");
    expect(css).toMatch(/\.cct-slim \{[^}]*display: flex;[^}]*max-width: 540px;[^}]*padding: 8px 12px;/);
    expect(css).toContain(".cct-slim-text strong, .cct-slim-text small { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }");
    expect(css).toContain(".cct-slim-text { flex: 1; min-width: 0; }");
  });
});
