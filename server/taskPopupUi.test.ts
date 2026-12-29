// Task popup (owner-approved 2026-12-07): every task opens in a popup; Claim, Take over and Mark done stay available on
// the card and in the popup's footer (owner: "make sure you can claim and mark done from the tasks still"). The real
// component rendered offline (fake tRPC, no network, invented data).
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

const actor = (id: string, name: string) => ({ id, name });
const task = (extra: any = {}): any => ({ id: 41, version: 1, kind: "claude_customer_task", sessionId: 7, customerName: "Jordan Ellis", customerPhone: "+12025550148",
  sourceMessageId: "m1", sourceText: "Please tell them to park on the street.", receivedAt: Date.UTC(2026, 11, 7, 19, 41), receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100",
  title: "Update parking instructions", items: [{ id: "i1", title: "Update parking instructions", evidenceQuote: "park on the street", completedBy: null, completedAt: null }],
  status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
  reply: { text: "Got it, we'll let the team know.", status: "sent", providerMessageId: "x" }, activity: [{ action: "created", actor: null, at: 1, note: null }], ...extra });
const actions = { claim: async () => {}, completeItem: async () => {}, complete: async () => {} };
const render = async (props: any) => {
  const { TaskCard } = await import("../client/src/components/ClaudeCustomerTasks");
  return renderToStaticMarkup(React.createElement(TaskCard, { callerId: "11", actions, now: Date.UTC(2026, 11, 7, 20, 0), ...props })).replace(/<!-- -->/g, "");
};
const footer = (html: string) => html.match(/<footer class="cct-popup-foot">[\s\S]*?<\/footer>/)?.[0] ?? "";

describe("task popup: inside the popup", () => {
  it("unclaimed: the customer at the top, Claim task in the footer next to Open conversation", async () => {
    const html = await render({ task: task(), defaultExpanded: true });
    expect(html).toContain('<span class="cct-popup-avatar" aria-hidden="true">JE</span>');
    expect(html).toContain("<strong>Jordan Ellis</strong>"); expect(html).toContain("(202) 555-0148 · SMS · ");
    expect(html).toContain(">19 minutes ago</time>");
    expect(html).toContain('<span class="cct-popup-chip cct-popup-chip-open">Unclaimed</span>');
    // Layout (owner, 2026-12-07): the request is the title of the body, not a second header line.
    expect(html).toContain('<h3 class="tp-title">Update parking instructions</h3>'); expect(html).not.toContain("cct-popup-title");
    expect(footer(html)).toContain("Open conversation</button>"); expect(footer(html)).toContain('<button type="button" class="cct-primary">Claim task</button>');
    expect(footer(html)).not.toContain("Mark done");
  });
  it("claimed by me: Mark done in the footer (the existing confirmation popup)", async () => {
    const html = await render({ task: task({ status: "claimed", owner: actor("11", "Ana"), claimedAt: 2 }), defaultExpanded: true });
    expect(html).toContain('<span class="cct-popup-chip cct-popup-chip-claimed">Claimed by Ana</span>');
    expect(footer(html)).toContain('class="cct-primary" title="Confirm all actions in this task are complete">Mark done</button>');
    expect(footer(html)).not.toContain(">Claim</button>");
  });
  it("claimed by someone else: Take over in the footer", async () => {
    const html = await render({ task: task({ status: "claimed", owner: actor("12", "Ben"), claimedAt: 2 }), defaultExpanded: true });
    expect(footer(html)).toContain("Take over"); expect(footer(html)).not.toContain("Mark done");
  });
  it("done: who closed it, and no buttons to claim or close again", async () => {
    const html = await render({ task: task({ status: "done", owner: actor("11", "Ana"), completedBy: actor("11", "Ana"), completedAt: 3 }), defaultExpanded: true });
    expect(html).toContain('<span class="cct-popup-chip cct-popup-chip-done">Done · Ana</span>');
    expect(footer(html)).not.toMatch(/Claim|Take over|Mark done/);
  });
});

describe("task popup: header details", () => {
  it("initials from words only, and a US number written the usual way", async () => {
    const html = await render({ task: task({ customerName: "Dana (Staging Test)", customerPhone: "+12025550104" }), defaultExpanded: true });
    expect(html).toContain('<span class="cct-popup-avatar" aria-hidden="true">DS</span>'); expect(html).toContain("(202) 555-0104 · SMS");
  });
});

describe("task popup: the card in the list", () => {
  it("keeps Claim and Mark done on the card; the arrow opens the popup instead of expanding in the narrow panel", async () => {
    const open = await render({ task: task() });
    expect(open).toContain(">Claim</button>"); expect(open).toContain('<button type="button" class="cct-open" aria-haspopup="dialog" aria-label="Task details: '); expect(open).toContain('</svg>Details</button>');
    expect(open).not.toContain("cct-popup-foot"); expect(open).not.toContain('aria-label="Expand task"');
    const mine = await render({ task: task({ status: "claimed", owner: actor("11", "Ana"), claimedAt: 2 }) });
    expect(mine).toContain(">Mark done</button>");
  });
  it("the popup reuses the same card (same claim/complete handlers) and the conversation's task dialog uses the same popup", () => {
    const source = readFileSync("client/src/components/ClaudeCustomerTasks.tsx", "utf8");
    expect(source).toContain('<DialogContent className="cct-task-popup" {...look} onOpenAutoFocus={focusPopup} onEscapeKeyDown={keepPopupForEditor}>');
    expect(source).toContain("{popupOpen && <TaskCard task={task} callerId={callerId} pending={pending} actions={actions} placement={placement} now={now} defaultExpanded");
    expect(source).toContain('<DialogContent className="cct-task-popup cct-related-task-dialog" {...look} onOpenAutoFocus={focusPopup} onEscapeKeyDown={keepPopupForEditor}');
    // Mark done still goes through the existing confirmation (ticked box) before anything is saved.
    expect(source).toContain("<TaskCompletionConfirm task={task} note={note} pending={busy} error={error} allowed={canComplete}");
    expect(source.match(/actions\.complete\(/g)?.length).toBe(1);
    // Claim and Take over: the popup's buttons plus the board card's own (owner-approved card redesign, 2026-12-18),
    // all through the same actions.claim handler.
    expect(source.match(/actions\.claim\(/g)?.length).toBe(4);
  });
});
