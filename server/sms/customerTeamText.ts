/**
 * Team-app texts to customers (owner-approved 2026-12-24, "Approve fix"): "on the way", ETA updates, "almost there",
 * running late (the team app's button and Maya), the running-late call's backup text, the day-before text and the
 * cleaner's ETA answer.
 *
 *  1. Sent from the line the customer last texted (the same rule as staff replies in the inbox,
 *     shared/csInboxPhoneNumberRouting.ts). A customer who never texted gets the customer-service line.
 *  2. Saved into the customer's conversation as soon as it is sent (with Quo's message ID), so it shows in the text
 *     drawer right away. The same helper staff sends use (appendCsOutboundMessage); when Quo reports the text back
 *     later, the message ID stops a second copy.
 *
 * Wording and when each text goes out are unchanged. A failed send is never saved as sent. Saving never blocks or
 * undoes a send.
 */
import { sql } from "drizzle-orm";
import { getInboundPhoneNumberId } from "../../shared/csInboxPhoneNumberRouting";
import { normalizePhone } from "../utils/phone";
import type { SendSmsParams, SendSmsResult } from "../openphone";

/** How these texts are labelled in the conversation. */
export const TEAM_TEXT_SENDER = "Team update";

type Db = { execute: (query: ReturnType<typeof sql>) => Promise<unknown> } & Record<string, any>;

export type CustomerTeamTextDeps = {
  getDb: () => Promise<Db | null | undefined>;
  send: (input: SendSmsParams) => Promise<SendSmsResult>;
  append: (input: { db: any; recipientPhone: string; recipientName?: string; message: string; senderName: string; openPhoneMessageId?: string; customerSessionOnly?: boolean }) => Promise<void>;
  csLine: () => string | undefined;
};

async function defaultDeps(): Promise<CustomerTeamTextDeps> {
  const [{ getDb }, { sendSms }, { appendCsOutboundMessage }, { ENV }] = await Promise.all([
    import("../db"), import("../openphone"), import("./appendCsOutboundMessage"), import("../_core/env"),
  ]);
  return { getDb: getDb as CustomerTeamTextDeps["getDb"], send: sendSms, append: appendCsOutboundMessage, csLine: () => ENV.openPhoneCsNumberId || undefined };
}

function firstRow(result: unknown): Record<string, unknown> | undefined {
  const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  return Array.isArray(rows) ? rows[0] as Record<string, unknown> | undefined : undefined;
}

/** The line this customer last texted (any of their conversations), or the customer-service line. */
export async function customerLineFor(db: Db | null | undefined, phone: string, csLine: string | undefined): Promise<string | undefined> {
  const phone10 = String(phone ?? "").replace(/\D/g, "").slice(-10);
  if (db && phone10.length === 10) {
    try {
      const row = firstRow(await db.execute(sql`SELECT lastInboundPhoneNumberId AS line FROM conversation_sessions
        WHERE RIGHT(REGEXP_REPLACE(leadPhone, '[^0-9]', ''), 10) = ${phone10}
          AND lastInboundPhoneNumberId IS NOT NULL AND lastInboundPhoneNumberId <> ''
        ORDER BY updatedAt DESC LIMIT 1`));
      const line = getInboundPhoneNumberId(row?.line);
      if (line) return line;
    } catch (err) {
      console.warn(`[TeamText] Could not look up the customer's line; using the customer-service line:`, err);
    }
  }
  return csLine;
}

/**
 * Sends one team-app text to a customer from their line and saves it into their conversation. Returns the send result
 * exactly as sendSms does, so callers keep their own logging and records.
 */
export async function sendCustomerTeamText(
  input: { to: string; content: string; customerName?: string | null; fromNumberId?: string | null },
  overrides: Partial<CustomerTeamTextDeps> = {},
): Promise<SendSmsResult> {
  const complete = overrides.getDb && overrides.send && overrides.append && overrides.csLine;
  const deps: CustomerTeamTextDeps = complete ? overrides as CustomerTeamTextDeps : { ...(await defaultDeps()), ...overrides };
  const db = await deps.getDb().catch(() => null);
  const fromNumberId = input.fromNumberId || await customerLineFor(db, input.to, deps.csLine());
  const result = await deps.send({ to: input.to, content: input.content, ...(fromNumberId ? { fromNumberId } : {}) });
  if (result.success && db) {
    // The same conversation Quo's report of this text looks up (cs-inbound, exact +1 number), so its message ID
    // stops a second copy.
    await deps.append({
      db, recipientPhone: normalizePhone(input.to) ?? input.to, customerSessionOnly: true, ...(input.customerName ? { recipientName: input.customerName } : {}), message: input.content,
      senderName: TEAM_TEXT_SENDER, ...(result.messageId ? { openPhoneMessageId: result.messageId } : {}),
    }).catch((err) => console.error(`[TeamText] Sent, but could not save it to the conversation:`, err));
  }
  return result;
}
