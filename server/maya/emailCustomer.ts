/**
 * email_customer (owner-approved 2026-12-27): every teammate can email a customer, the same way they text one.
 * - If the customer already has an email conversation with us (the Emails page's threads), the email is a reply in it.
 *   Otherwise it starts a new email with the teammate's subject.
 * - It goes out from the company Gmail with the same senders the Emails page uses, and can carry the PDFs the teammate
 *   made this turn (a proposal from make_proposal, or attach_document).
 * - Before a reply it runs the same check a staff reply runs: if Instinct's automatic email reply in that conversation is
 *   sending or its result is unclear, nothing is sent.
 * - The sent email is recorded with the teammate's name, so the Emails page shows who sent it.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { StoredDocument } from "./documents";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const EMAIL_CUSTOMER_TOOL: Anthropic.Tool = {
  name: "email_customer",
  description: "Email a customer or lead from the company email, only when the person in the chat told you to. If they already have an email conversation with us, it goes in as a reply there; otherwise it starts a new email with your subject. Use the email address on their record or lead, or the one a person gave you. Set attachPdfs true to attach the PDFs you made this turn (a proposal from make_proposal, or attach_document).",
  input_schema: { type: "object", properties: {
    email: { type: "string", description: "Their email address." },
    customerName: { type: "string", description: "Their full name (LeadFlow checks the email is theirs)." },
    record: { type: "string", description: "Their LeadFlow record key from find_customer (for example booking:123): LeadFlow checks the email is theirs. Give it, or their name." },
    subject: { type: "string", description: "The subject, for a new email (a reply keeps its conversation's subject)." },
    text: { type: "string", description: "The email, plain text, warm and short, signed as Maids in Black." },
    attachPdfs: { type: "boolean", description: "true to attach the PDFs you made this turn." },
  }, required: ["email", "text"] },
};

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

export type EmailToSend = { to: string; subject: string; bodyHtml: string; threadId: string | null;
  attachments: { url: string; filename: string; mimeType: string }[] };
export type EmailCustomerDeps = {
  /** The customer's latest email conversation with us (gmail_thread_meta), or null. */
  findThread?(db: Db, email: string): Promise<{ threadId: string; subject: string | null } | null>;
  /** Instinct's check before a person replies in a conversation; throws when its reply is sending or unclear. */
  guardReply?(threadId: string): Promise<void>;
  send?(email: EmailToSend): Promise<{ messageId: string; threadId: string }>;
  /** Records who sent it (gmail_sent_log), for the Emails page. */
  record?(db: Db, sent: { threadId: string; messageId: string; agentId: string; agentName: string }): Promise<void>;
};

export type EmailCustomerResult = { ok: true; to: string; threadId: string; reply: boolean; attached: string[] } | { ok: false; error: string };

async function liveFindThread(db: Db, email: string) {
  const { sql } = await import("drizzle-orm");
  const result = await db.execute(sql`SELECT threadId, subject FROM gmail_thread_meta WHERE LOWER(senderEmail) = ${email} ORDER BY lastMessageAt DESC LIMIT 1`);
  const rows = (Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result) as Array<{ threadId?: unknown; subject?: unknown }>;
  const row = Array.isArray(rows) ? rows[0] : undefined;
  return row && typeof row.threadId === "string" && row.threadId ? { threadId: row.threadId, subject: typeof row.subject === "string" ? row.subject : null } : null;
}

/** The conversation an email to this address goes in (its subject is the one that goes out). */
export const emailThreadWith = (db: Db, email: string) => liveFindThread(db, email);

async function liveSend(email: EmailToSend) {
  const gmail = await import("../gmailService");
  if (email.threadId) {
    return email.attachments.length
      ? gmail.sendGmailReplyWithAttachments({ threadId: email.threadId, to: email.to, subject: email.subject, bodyHtml: email.bodyHtml, attachments: email.attachments })
      : gmail.sendGmailReply({ threadId: email.threadId, to: email.to, subject: email.subject, bodyHtml: email.bodyHtml });
  }
  return email.attachments.length
    ? gmail.sendNewGmailEmailWithAttachment({ to: email.to, subject: email.subject, bodyHtml: email.bodyHtml, attachments: email.attachments })
    : gmail.sendNewGmailEmail({ to: email.to, subject: email.subject, bodyHtml: email.bodyHtml });
}

async function liveRecord(db: Db, sent: { threadId: string; messageId: string; agentId: string; agentName: string }) {
  const { gmailSentLog } = await import("../../drizzle/schema");
  await db.insert(gmailSentLog).values({ threadId: sent.threadId, messageId: sent.messageId, agentOpenId: sent.agentId.slice(0, 64), agentName: sent.agentName, agentPhotoUrl: null })
    .onDuplicateKeyUpdate({ set: { agentName: sent.agentName } });
}

export async function emailCustomer(db: Db, input: Record<string, unknown>, from: { agentId: string; agentName: string; pdfs: StoredDocument[] },
  deps: EmailCustomerDeps = {}): Promise<EmailCustomerResult> {
  const to = text(input.email).replace(/^.*<([^>]+)>.*$/, "$1").toLowerCase();
  const body = text(input.text).slice(0, 10000);
  if (!EMAIL.test(to)) return { ok: false, error: "That isn't an email address." };
  if (!body) return { ok: false, error: "The email is empty." };
  const thread = await (deps.findThread ?? liveFindThread)(db, to);
  const subject = thread ? (thread.subject || text(input.subject) || "Maids in Black") : (text(input.subject) || "Maids in Black");
  if (thread) {
    try { await (deps.guardReply ?? (await import("../instinct/claudeCustomerEmailApplication")).guardClaudeCustomerEmailHumanReply)(thread.threadId); }
    catch (error) {
      return { ok: false, error: error instanceof Error && error.message === "CUSTOMER_EMAIL_IN_FLIGHT_OR_UNCERTAIN"
        ? "Not sent: Instinct's automatic email reply in this conversation is sending or needs review."
        : "Not sent: the automatic email reply's status couldn't be checked." };
    }
  }
  const pdfs = input.attachPdfs === true ? from.pdfs : [];
  const { customerEmailReplyHtml } = await import("../instinct/claudeCustomerEmailApplication");
  const sent = await (deps.send ?? liveSend)({ to, subject, bodyHtml: customerEmailReplyHtml(body), threadId: thread?.threadId ?? null,
    attachments: pdfs.map((pdf) => ({ url: pdf.url, filename: /\.pdf$/i.test(pdf.name) ? pdf.name : `${pdf.name}.pdf`, mimeType: "application/pdf" })) });
  // The email is already sent: a failed record only loses the name on the Emails page.
  try { await (deps.record ?? liveRecord)(db, { threadId: sent.threadId, messageId: sent.messageId, agentId: from.agentId, agentName: from.agentName }); }
  catch (error) { console.error("[email_customer] sent, but who sent it wasn't recorded:", error instanceof Error ? error.message : error); }
  return { ok: true, to, threadId: sent.threadId, reply: Boolean(thread), attached: pdfs.map((pdf) => pdf.name) };
}
