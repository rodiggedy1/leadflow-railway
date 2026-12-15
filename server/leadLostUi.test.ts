// "Lost" button with Undo, and the temporary hiding of Bark leads without a real phone number (owner-approved 2026-12-13).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { HIDE_BARK_LEADS_WITHOUT_PHONE, LOST_REASON_OPTIONS, LOST_UNDO_MS, isHiddenBarkLead, isRealLeadPhone } from "../client/src/components/leadFollowUpModel";
import { LOST_REASONS, safePrevious } from "./leads/leadLostStore";
import { isTextableLeadPhone } from "./leads/leadFollowUpTexts";

const read = (path: string) => readFileSync(path, "utf8");

describe("Bark leads without a real phone number (temporary)", () => {
  it("only real US numbers count as phones", () => {
    for (const check of [isRealLeadPhone, isTextableLeadPhone]) {
      expect(check("+12155550101")).toBe(true);
      expect(check("(215) 555-0101")).toBe(true);
      expect(check("215.555.0101")).toBe(true);
      expect(check("bark-sms-1796648284946")).toBe(false);
      expect(check("bark-1796648284946")).toBe(false);
      expect(check("+1796648284946")).toBe(false); // 13 digits
      expect(check("5550101")).toBe(false);
      expect(check("")).toBe(false);
      expect(check(null)).toBe(false);
    }
  });
  it("hides Bark leads whose phone is a Bark ID or missing, and nothing else", () => {
    expect(HIDE_BARK_LEADS_WITHOUT_PHONE).toBe(true);
    expect(isHiddenBarkLead({ phone: "bark-sms-1796648284946", sourceLabel: "Bark Sms", name: "Bark Lead" })).toBe(true);
    expect(isHiddenBarkLead({ phone: "bark-sms-1796648284946", sourceLabel: "Incoming lead", name: "Jo" })).toBe(true);
    expect(isHiddenBarkLead({ phone: null, sourceLabel: "Bark.com", name: "Jo" })).toBe(true);
    expect(isHiddenBarkLead({ phone: "+12155550101", sourceLabel: "Bark.com", name: "Bark Lead" })).toBe(false); // real number stays
    expect(isHiddenBarkLead({ phone: null, sourceLabel: "Thumbtack", name: "Jo" })).toBe(false);
    expect(isHiddenBarkLead({ phone: null, sourceLabel: "Quote form", name: "Barkley Smith" })).toBe(false);
  });
  it("the lead list filters them before every count (All leads, groups, Leads tab badge, hot cards)", () => {
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    // Since 2026-12-15 the list also shows a Claim the moment it is pressed (optimistic name), after the Bark filter.
    expect(page).toMatch(/const leadQueueLeads = useMemo\(\(\) => combineThumbtackCards\(allLeads, unlistedLeadCards, [\s\S]*?\}\)\)\.filter\(\(lead\) => !isHiddenBarkLead\(lead\)\)\.map\(/);
    expect(page).toMatch(/const followUpNowCount = useMemo\(\(\) => leadBoard \? followUpStream\(leadQueueLeads, leadBoard\)\.now\.length/);
    expect(page).toMatch(/const moments = leadQueueLeads\.flatMap/);
    expect(page).toMatch(/<LeadQueue title="All leads"[^\n]*leads=\{leadQueueLeads\}/);
  });
  it("the automatic text job never texts a Bark ID", () => {
    expect(read("server/leads/leadFollowUpTextJob.ts")).toMatch(/\.filter\(lead => isTextableLeadPhone\(lead\.leadPhone\)\)/);
  });
});

describe("Lost button with Undo", () => {
  it("offers the same reasons the existing markAsLost accepts", () => {
    expect(LOST_REASON_OPTIONS.map(option => option.value)).toEqual([...LOST_REASONS]);
    expect(read("server/routers.ts")).toContain('lostReason: z.enum(["price", "timing", "no_response", "competitor", "other"]).optional()');
    expect(LOST_REASON_OPTIONS.map(option => option.label)).toEqual(["Price", "Timing", "No response", "Went with someone else", "Other"]);
    expect(LOST_UNDO_MS).toBe(10_000);
  });
  it("Undo only writes known stages and 0/1 flags", () => {
    expect(safePrevious({ stage: "QUOTE_SENT", aiMode: 1, isBooked: 0, lostReason: null })).toEqual({ stage: "QUOTE_SENT", aiMode: 1, isBooked: 0, lostReason: null });
    expect(safePrevious({ stage: "QUOTE_SENT", aiMode: "7", isBooked: 2, lostReason: "  " })).toEqual({ stage: "QUOTE_SENT", aiMode: 0, isBooked: 0, lostReason: null });
    expect(safePrevious({ stage: "LOST", aiMode: 0, isBooked: 0, lostReason: null })).toBeNull();
    expect(safePrevious({ stage: "DROP TABLE", aiMode: 0, isBooked: 0, lostReason: null })).toBeNull();
    expect(safePrevious(null)).toBeNull();
  });
  it("the card has a Lost button with the reason picker, and the list shows Undo", () => {
    const strip = read("client/src/components/LeadFollowUp.tsx");
    expect(strip).toContain("trpc.leadBoard.markLost.useMutation()");
    expect(strip).toContain("trpc.leadBoard.undoLost.useMutation()");
    expect(strip).toMatch(/aria-label=\{`Mark \$\{lead\.name\} as lost`\}[^\n]*>Lost<\/button>/);
    expect(strip).toContain("Why lost? Nothing is sent to the customer.");
    const page = read("client/src/pages/CommandChatExactLive.tsx");
    expect(page).toContain("onLost={setLostUndo}");
    expect(page).toMatch(/\{lostUndo && <LeadLostUndoBar key=\{lostUndo\.sessionId\} undo=\{lostUndo\}/);
  });
  it("sends nothing: no texting, calling, booking or payment code in the Lost path", () => {
    const store = read("server/leads/leadLostStore.ts");
    const router = read("server/leadBoardRouter.ts");
    const procedures = router.slice(router.indexOf("  markLost: agentProcedure"), router.indexOf("  /** Automatic lead follow-up texts (Phase B1"));
    expect(procedures).toContain("undoLost: agentProcedure");
    for (const source of [store, procedures]) {
      expect(source).not.toMatch(/sendSms|openphone|twilio|vapi|stripe|appendCsOutboundMessage|logActivity|import\(/i);
    }
    expect(store.match(/UPDATE conversation_sessions/g)?.length).toBe(2);
    expect(store).not.toMatch(/INSERT|DELETE|ALTER|CREATE/);
  });
});

describe("Found leads: city from the lead note (read only)", () => {
  it("reads the city from notes like Thumbtack text leads carry", async () => {
    const { cityFromLeadNote } = await import("./leads/leadCallStore");
    expect(cityFromLeadNote("City: Cherry Hill | Link: https://example.test/x")).toBe("Cherry Hill");
    expect(cityFromLeadNote("City: Voorhees")).toBe("Voorhees");
    expect(cityFromLeadNote("Thumbtack ID: 123")).toBeNull();
    expect(cityFromLeadNote(null)).toBeNull();
  });
});
