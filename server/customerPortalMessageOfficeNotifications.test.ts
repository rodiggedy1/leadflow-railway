import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("customer portal message office notifications", () => {
  it("keeps the existing signed-customer and booking guards while notifying Command Chat, Customer Service, and the assigned cleaner", async () => {
    const source = await readFile(path.resolve(root, "server/customerPortalRouter.ts"), "utf8");
    const reply = source.slice(source.indexOf("  replyToMessageThread:"), source.indexOf("  me: publicProcedure"));

    expect(reply).toContain("getCustomerPortalSessionFromRequest(ctx.req)");
    expect(reply).toContain("account.customerPhone !== session.customerPhone");
    expect(reply).toContain("RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}");
    expect(reply).toContain('ne(leadflowJobs.bookingStatus, "cancelled")');
    expect(reply).toContain('ne(leadflowJobs.bookingStatus, "rescheduled")');
    expect(reply).toContain('ne(leadflowJobs.bookingStatus, "missing_from_launch27")');
    expect(reply).toContain("db.insert(leadflowBookingMessages).values");
    expect(reply).toContain("const officeMessage");
    // One card per booking (owner-approved 2026-12-22): the Command Chat card is posted by server/customerPortalCard.ts with
    // the same channel, author and kind; a later message within 24 hours goes under the booking's open card.
    expect(reply).toContain("postPortalMessageCard(db, { leadflowJobId: job.id, customerName: job.customerName, customerPhone: account.customerPhone, jobDate: job.jobDate, officeMessage, body: input.body })");
    expect(reply).toContain('broadcastOpsUpdate("new_message", posted.kind === "card" ? { channel: "command" } : { channel: "command", threadParentId: posted.cardId })');
    const card = await readFile(path.resolve(root, "server/customerPortalCard.ts"), "utf8");
    expect(card).toContain('channel: "command", cleanerJobId: null, authorName: "Customer Portal", authorRole: "system", body: input.officeMessage');
    expect(card).toContain('export const PORTAL_MESSAGE_ACTION = "customer_portal_message"');
    expect(reply).toContain("sendSms({ to: CS_OFFICE_SMS_NUMBER, content: officeMessage })");
    expect(reply).toContain("sendSms({ to: cleaner.phone, content })");
    expect(reply).not.toContain("db.update(leadflowJobs)");
    expect(reply).not.toContain("db.update(bookings)");
  });
});
