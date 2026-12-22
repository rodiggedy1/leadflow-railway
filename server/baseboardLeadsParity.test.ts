// Baseboard Leads — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of Command chat's Leads column disappears from the new Leads page, or if the
// copied lead list and lead actions drift from Command chat's (same server calls, same inputs).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE_FILE = read("client/src/pages/BaseboardLeads.tsx");
const HOOK = read("client/src/baseboard/useBaseboardLeads.ts");
const CMD = read("client/src/pages/CommandChatExactLive.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const PAGE = PAGE_FILE + HOOK;
const LEADS_SECTION = PARITY.slice(PARITY.indexOf("## Leads ("), PARITY.indexOf("## Inbox ("));

/** Each "Kept" row of the Leads section of PARITY.md and the code that proves it is still on the page. */
const CHECKLIST: Array<[string, string[]]> = [
  ["Lead list: quote forms, Thumbtack and found leads, newest first", ["rootMessages.map(leadFromCommandMessage)", "nativeLeads.map(nativeLeadToCommandLead)", "unlistedLeadToCommandLead(entry as UnlistedLeadEntry)", "combineThumbtackCards(allLeads, unlistedLeadCards,", "newestFirst(withoutLostLeads(leads, board))"]],
  ["Lost leads leave the list; Bark leads without a real phone stay hidden", ["withoutLostLeads(leads, board)", ".filter((lead) => !isHiddenBarkLead(lead))"]],
  ["Booked status and who booked it", ["trpc.opsChat.getLeadSessionStatuses.useQuery(", "bookedByAgentName: status.bookedByAgentName", "lead.bookedByAgentName"]],
  ["Calls, follow-ups and next call for every lead, refreshed every 30 seconds", ["trpc.leadBoard.board.useQuery(leadBoardInput,", "includeUnlisted: true", "refetchInterval: 30_000"]],
  ["\"Needs you now\" and \"Coming up\"", ["followUpStream(orderedLeads, board)", "Needs you now", "Coming up"]],
  ["Badges: Replied, Called us, Follow-up due, Callback due, Call due, New", ["leadCardTone(entry)", "tone?.badge ?? status.label"]],
  ["Blinking tabs for new leads and for leads that newly need you", ["updateLeadTabAlerts(", "readLeadTabAlertMemory(storage)", "writeLeadTabAlertMemory(storage, result.memory)", "bb-leads-flash"]],
  ["Notice when a lead replies, calls in, or a follow-up or callback comes due", ["replied — needs you", "called and nobody picked up — call back", "— follow-up due", "— callback due", "leads need you now"]],
  ["Status (New, Texted, Replied, Booked), received and called times", ["leadCardStatus(lead, smsInbox)", "Received ${formatRelative(lead.receivedAt ?? lead.ts)}", "Called ${formatRelative(conversation.calledAt)}"]],
  ["Phone, service, location, details and price", ["formatPhoneDisplay(lead.phone)", "lead.location", "lead.serviceType || lead.detail", "lead.priceLabel"]],
  ["Claim and Unclaim, including Thumbtack and found leads", ["trpc.opsChat.claimLead.useMutation(", "trpc.opsChat.unclaimLead.useMutation()", "leadClaimRoute(lead)", "Already claimed by", "onClaim(lead)", "onUnclaim(lead)"]],
  ["Book (asks for the amount and announces it in Command chat) and Unbook", ["trpc.opsChat.markLeadBooked.useMutation()", "trpc.opsChat.announceBooking.useMutation(", "Enter a whole-dollar amount greater than $0.", "trpc.opsChat.unbookLead.useMutation()", "Booked amount", "<BookingAmountDialog "]],
  ["Call through the office", ["trpc.commandCenter.startTwilioLeadBridge.useMutation()", "Office bridge started for", "Bridge call"]],
  ["Text: the same text conversation, with the Claude first-text draft for Thumbtack leads", ["<SmsConversationDrawer ", "THUMBTACK_FIRST_RESPONSE_PROMPT", "buildThumbtackLeadDraftContext(lead)", 'className="ccc-app ccc-live bb-root bb-leads-text"', "onText(lead)"]],
  ["Call notes", ["trpc.voice.getLeadCallNotesAvailability.useQuery(", "<LeadCallNotesButton ", "<LeadCallNotesDialog "]],
  ["Log call, Follow up / Change / Done, Lost with a reason, call dots, last call, automatic texts, Offer sent", ["<LeadFollowUpStrip entry={entry} lead={lead}"]],
  ["Undo after Lost", ["<LeadLostUndoBar ", "onLost={onLost}"]],
  ["Lead details: Thumbtack fields, request, proposed times, payload references", ["All Thumbtack request fields", "Customer request summary", "Original customer request", "Proposed time windows", "Native payload references", "Thumbtack lead price", "Negotiation ID", "Travel preferences"]],
  ["Calls and follow-up history", ["<LeadCallHistory entry={entry} />"]],
  ["Copy phone", ["navigator.clipboard?.writeText(phone)"]],
  ["Open CRM link", ["href={leadHref(lead)}", "Open CRM"]],
  ["Live updates", ["useOpsStream({", "onLeadUpdate: () => {", "utils.commandCenter.listCommandChatInbox.invalidate()"]],
];

describe("Baseboard Leads — no lost functions (PARITY.md)", () => {
  it("every Kept function in the checklist is still on the page", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const snippet of evidence) expect(PAGE, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same Kept functions", () => {
    const rows = [...LEADS_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
    expect(LEADS_SECTION).toMatch(/\| Not yet \|/);
  });

  it("the lead list and lead actions are Command chat's, line for line", () => {
    for (const line of [
      // The list
      "const nonThumbtackLegacyLeads = parsedLeads.filter((lead) => lead.queue !== \"incoming\" || lead.sourceLabel.trim().toLowerCase() !== \"thumbtack\");",
      "const nativeCards = nativeThumbtackLoading ? [] : nativeLeads.map(nativeLeadToCommandLead);",
      "const booked = unbooked ? { ...hydrated, isBooked: false, bookedByAgentName: null } : optimisticBookedBy ? { ...hydrated, isBooked: true, bookedByAgentName: optimisticBookedBy } : hydrated;",
      "return { key: String(lead.id), sessionId: lead.sessionId, phone: lead.phone, receivedAtMs: Number.isFinite(received) ? Math.max(0, Math.round(received)) : Date.now(), isBooked: lead.isBooked };",
      "...feed, id: found.id, unlisted: true, sessionId: found.sessionId, name: found.name, phone: found.phone ?? feed.phone,",
      "receivedAt: found.receivedAt, ts: found.ts, queue: found.queue, claimedBy: feed.claimedBy ?? found.claimedBy, isBooked: found.isBooked || feed.isBooked,",
      "location: feed.location ?? found.location, address: feed.address ?? found.address, messageId: null, claimMessageId: feed.id > 0 ? feed.id : null,",
      "for (const entry of leadBoardData.unlisted) map.set(String(unlistedLeadId(entry.sessionId)), entry as LeadBoardEntry);",
      "if (seenLeadMoments.current === null) { seenLeadMoments.current = new Set(moments.map((moment) => moment.key)); return; }",
      // Claim / Unclaim
      "claimCommandLead.mutate({ messageId: lead.id, ...(lead.sessionId ? { sessionId: lead.sessionId } : {}),",
      "...(lead.negotiationId ? { nativeNegotiationId: lead.negotiationId } : {}),",
      "await unclaimCommandLead.mutateAsync({ messageId: route.unclaimMessageId ?? lead.id, ...(lead.sessionId ? { sessionId: lead.sessionId } : {}),",
      "...(route.unclaimFoundSessionId ? { foundSessionId: route.unclaimFoundSessionId } : {}) });",
      // Book / Unbook
      "await markLeadBookedMutation.mutateAsync({ sessionId: lead.sessionId, bookedAmount });",
      "amount: `$${bookedAmount.toLocaleString()}`,",
      "if (!/^\\d+$/.test(amountText) || Number(amountText) <= 0 || !Number.isSafeInteger(Number(amountText))) {",
      "showNotice(`${lead.name} marked as booked and announced.`);",
      "await unbookLeadMutation.mutateAsync({ sessionId: lead.sessionId });",
      // Office call
      "mutateAsync({ leadPhone: lead.phone, leadName: lead.name, sessionId: lead.sessionId });",
      // Text, with the Claude first-text draft
      "scenario: `${THUMBTACK_FIRST_RESPONSE_PROMPT}\\n\\nThumbtack lead:\\n${buildThumbtackLeadDraftContext(lead)}`,",
      "id: lead.sourceLabel === \"Thumbtack\" && phone ? 0 : lead.sessionId ?? 0,",
      "showNotice(\"A Command Chat text conversation is not available for this lead yet.\");",
    ]) {
      expect(CMD, `Command chat has: ${line}`).toContain(line);
      expect(HOOK, `Leads page has: ${line}`).toContain(line);
    }
  });

  it("the tabs, blinking and call-notes rules are Command chat's, line for line", () => {
    for (const line of [
      "newestFirst(withoutLostLeads(leads, board))",
      "alertMemory.current = { memory: stored, warmUntil: stored ? 0 : Date.now() + 60_000 };",
      "leads: orderedLeads.map((lead) => ({ key: String(lead.id), receivedAtMs: lead.receivedAt ?? lead.ts, entry: board.get(String(lead.id)) ?? null })),",
      "needingYou: followUps.now.flatMap((lead) => { const entry = board.get(String(lead.id)); return entry ? [{ key: String(lead.id), entry }] : []; }),",
      "const callNotesAvailabilityInput = useMemo(() => ({ leads: leads.map(lead => ({ key: String(lead.id), sessionId: lead.sessionId, phone: lead.phone })) }), [leads]);",
      "void callNotesUtils.voice.getLeadCallNotesAvailability.invalidate(callNotesAvailabilityInput);",
    ]) {
      expect(CMD, `Command chat has: ${line}`).toContain(line);
      expect(PAGE_FILE, `Leads page has: ${line}`).toContain(line);
    }
  });
});
