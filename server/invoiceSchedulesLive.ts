/**
 * The live pieces for ./invoiceSchedules (owner-approved 2026-12-25): the existing invoice service, its Gmail send (PDF
 * attached), a plain Gmail send for reminders, the chat's file storage for the invoice PDF, and board posts as the teammate
 * who set it up. Nothing here runs on its own: the morning job, the card's buttons and the teammates' tools call it.
 */
import { randomBytes } from "node:crypto";
import { opsChatMessages } from "../drizzle/schema";
import { getDb, getPool } from "./db";
import { InvoiceError } from "../shared/payableInvoice";
import { invoiceConfiguration } from "./payableInvoiceConfig";
import type { InvoiceAutomationDeps } from "./invoiceSchedules";

const pool = async () => {
  await getDb();
  const value = getPool();
  if (!value) throw new InvoiceError("INVOICE_STORAGE_UNAVAILABLE", 503, "Invoice storage is unavailable.");
  return value;
};

export function liveInvoiceDeps(): InvoiceAutomationDeps {
  return {
    pool,
    service: {
      lookup: async (...args) => (await import("./payableInvoiceRoutes")).runtimeInvoiceService().lookup(...args),
      issue: async input => (await import("./payableInvoiceRoutes")).runtimeInvoiceService().issue(input),
      adminInvoice: async id => (await import("./payableInvoiceRoutes")).runtimeInvoiceService().adminInvoice(id),
    },
    paymentsReady: () => invoiceConfiguration().paymentsReady,
    sendInvoice: async (invoice, url, to) => (await import("./payableInvoiceDelivery")).sendPayableInvoiceEmail(invoice, url, to),
    sendEmail: async message => (await import("./gmailService")).sendNewGmailEmail(message),
    storePdf: async (invoice, url) => {
      const [{ generatePayableInvoicePdf }, { chatFileStoragePlan }, { storagePut }] = await Promise.all([
        import("./payableInvoiceDelivery"), import("./commandChatSlack"), import("./storage")]);
      const bytes = await generatePayableInvoicePdf(invoice, url);
      const plan = chatFileStoragePlan({ filename: `Invoice ${invoice.number}.pdf`, byteLength: bytes.byteLength }, Date.now(), randomBytes(6).toString("hex"));
      const { url: stored } = await storagePut(plan.key, Buffer.from(bytes), plan.contentType);
      return { url: stored, name: plan.name };
    },
    post: async (place, body, extras = {}) => {
      const db = await getDb();
      if (!db) return null;
      try {
        const [insert] = await db.insert(opsChatMessages).values({
          channel: place.channel, authorName: place.teammate, authorRole: "agent", body: body.slice(0, 4000),
          threadParentId: place.threadParentId,
          ...(extras.mediaUrl ? { mediaUrl: extras.mediaUrl } : {}),
          ...(extras.metadata ? { metadata: JSON.stringify(extras.metadata) } : {}),
          ...(extras.dedupKey ? { activeDedupKey: extras.dedupKey.slice(0, 128) } : {}),
        });
        const { broadcastOpsUpdate } = await import("./sseBroadcast");
        broadcastOpsUpdate("new_message" as never, { channel: place.channel, threadParentId: place.threadParentId ?? undefined } as never);
        return Number((insert as { insertId?: number })?.insertId ?? 0) || null;
      } catch (error) {
        if ((error as { code?: string })?.code === "ER_DUP_ENTRY" || /Duplicate entry/.test(String((error as Error)?.message))) return null;
        throw error;
      }
    },
    now: () => Date.now(),
  };
}
