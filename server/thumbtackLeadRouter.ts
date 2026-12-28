import { opsChatProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { sql } from "drizzle-orm";
import { sharedRead } from "./commandChatInboxShared";
import { PHONE10_INDEX_HINT } from "./leads/phone10";
import { projectThumbtackNativeLead, type ThumbtackNativeLeadPayload as NativePayload } from "../shared/thumbtackNativeLead";

function namesMatch(left: string, right: string) {
  const a = left.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const b = right.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  return a.length >= 2 && b.length >= 2 && a[0] === b[0] && (a[1] === b[1] || a[1][0] === b[1][0]);
}

function metadataSessionId(metadata: string | null): number | null {
  try {
    const value = (JSON.parse(metadata ?? "{}") as Record<string, unknown>).sessionId;
    const id = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : null;
    return id && Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

function metadataClaimedBy(metadata: string | null): string | null {
  try {
    const value = (JSON.parse(metadata ?? "{}") as Record<string, unknown>).claimedBy;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

type SessionRow = { id: number; isBooked: number; bookedByAgentName: string | null };
type LeadListDb = { execute(query: ReturnType<typeof sql>): Promise<unknown> };

/**
 * Database cost (owner-approved 2026-12-28). The leads list is refreshed every 30 seconds by every open board. Thumbtack's
 * raw lead payload never changes after it arrives (only `processed` is ever updated), so each refresh now reads only the
 * ids of the latest 100 leads (from the new index) and fetches the payload of ids it has not seen yet. The full id list is
 * read fresh every time, so a lead that commits late, or out of id order, still shows on the next refresh. Payloads of
 * ids that leave the latest 100 are dropped, so this holds at most 100 payloads.
 */
const payloadCache = new Map<string, string>();
export function resetNativeLeadPayloadCacheForTests() { payloadCache.clear(); }

async function latestNativeLeadPayloads(db: LeadListDb): Promise<string[]> {
  const idRows = ((await db.execute(sql`
    SELECT id
    FROM webhook_events
    WHERE source = ${"thumbtack"} AND event_type = ${"NegotiationCreatedV4"}
    ORDER BY id DESC
    LIMIT 100
  `)) as any)[0] as Array<{ id: number | string }>;
  const ids = idRows.map(row => String(row.id));
  const missing = ids.filter(id => !payloadCache.has(id));
  if (missing.length) {
    const fetched = ((await db.execute(sql`
      SELECT id, raw_payload FROM webhook_events WHERE id IN (${sql.join(missing.map(id => sql`${id}`), sql`, `)})
    `)) as any)[0] as Array<{ id: number | string; raw_payload: string }>;
    for (const row of fetched) payloadCache.set(String(row.id), row.raw_payload);
  }
  const latest = new Set(ids);
  for (const id of Array.from(payloadCache.keys())) if (!latest.has(id)) payloadCache.delete(id);
  // Same order as before (newest first); an id deleted between the two reads is skipped, as the old single read would have.
  return ids.flatMap(id => payloadCache.has(id) ? [payloadCache.get(id)!] : []);
}

export async function listNativeThumbtackLeads(db: LeadListDb): Promise<Array<Record<string, unknown>>> {
    const rows = (await latestNativeLeadPayloads(db)).map(raw_payload => ({ raw_payload }));
    const messageRows = (await db.execute(sql`
      SELECT id, metadata, sessionId
      FROM ops_chat_messages
      WHERE channel = ${"command"} AND quickAction = ${"new_lead"}
      ORDER BY id DESC LIMIT 500
    `) as any)[0] as Array<{ id: number; metadata: string | null; sessionId: number | null }>;
    // Each card's metadata is read once (it used to be re-read for every lead). A card whose metadata cannot be read never
    // matches, as before.
    const cards = messageRows.flatMap(message => {
      try {
        const metadata = JSON.parse(message.metadata ?? "{}") as Record<string, unknown>;
        const cardPhone = typeof metadata.leadPhone === "string" ? metadata.leadPhone : "";
        const cardName = typeof metadata.leadName === "string" ? metadata.leadName : "";
        return [{ message, cardPhone10: cardPhone.replace(/\D/g, "").slice(-10), cardName }];
      } catch { return []; }
    });
    const seen = new Set<string>();
    const leads: Array<Record<string, unknown>> = [];
    const pending: Array<{ payload: NativePayload; customer: NonNullable<NonNullable<NativePayload["data"]>["customer"]>; phone: string | null; phoneDigits: string; hasRealPhone: boolean }> = [];

    for (const row of rows) {
      let payload: NativePayload;
      try { payload = JSON.parse(row.raw_payload) as NativePayload; } catch { continue; }
      const data = payload.data;
      const negotiationId = data?.negotiationID?.trim();
      if (!negotiationId || seen.has(negotiationId)) continue;
      seen.add(negotiationId);
      const customer = data?.customer ?? {};
      const phone = customer.phone?.trim() || null;
      const phoneDigits = phone?.replace(/\D/g, "").slice(-10) ?? "";
      pending.push({ payload, customer, phone, phoneDigits, hasRealPhone: phoneDigits.length === 10 });
    }

    // One lookup for every real phone instead of one per lead: the newest conversation for each phone, exactly as the
    // per-lead "ORDER BY id DESC LIMIT 1" picked it. Same phone expression, so the same rows match.
    const newestByPhone = new Map<string, SessionRow>();
    const realPhones = Array.from(new Set(pending.filter(lead => lead.hasRealPhone).map(lead => lead.phoneDigits)));
    if (realPhones.length) {
      const phoneRows = (await db.execute(sql`
        SELECT ${PHONE10_INDEX_HINT} id, isBooked, bookedByAgentName, leadPhone10 AS phone10
        FROM conversation_sessions
        WHERE leadPhone10 IN (${sql.join(realPhones.map(digits => sql`${digits}`), sql`, `)})
      `) as any)[0] as Array<SessionRow & { phone10: string }>;
      for (const { phone10, ...session } of phoneRows) {
        const key = String(phone10);
        const known = newestByPhone.get(key);
        if (!known || Number(session.id) > Number(known.id)) newestByPhone.set(key, session);
      }
    }

    for (const { payload, customer, phone, phoneDigits, hasRealPhone } of pending) {
      const linkedMessage = cards.find(card => hasRealPhone
        ? card.cardPhone10 === phoneDigits
        : Boolean(card.cardName && namesMatch(card.cardName, [customer.firstName, customer.lastName].filter(Boolean).join(" "))))?.message;
      const linkedSessionId = linkedMessage ? metadataSessionId(linkedMessage.metadata) : null;
      const linkedClaimedBy = linkedMessage ? metadataClaimedBy(linkedMessage.metadata) : null;
      // Card metadata can point to an email/placeholder session even when the
      // card has the real phone. Verify the actual session phone first.
      const sessionRows: SessionRow[] = hasRealPhone
        ? (newestByPhone.has(phoneDigits) ? [newestByPhone.get(phoneDigits)!] : [])
        : linkedSessionId
        ? (await db.execute(sql`
            SELECT id, isBooked, bookedByAgentName FROM conversation_sessions
            WHERE id = ${linkedSessionId}
            LIMIT 1
          `) as any)[0] as Array<{ id: number; isBooked: number; bookedByAgentName: string | null }>
        : phone
          ? (await db.execute(sql`
              SELECT id, isBooked, bookedByAgentName FROM conversation_sessions
              WHERE leadPhone LIKE ${`%${phone.replace(/[^0-9]/g, "").slice(-10)}`}
              ORDER BY id DESC LIMIT 1
            `) as any)[0] as Array<{ id: number; isBooked: number; bookedByAgentName: string | null }>
          : [];
      const linkedSession = sessionRows[0] ?? null;
      leads.push({
        ...projectThumbtackNativeLead(payload),
        sessionId: hasRealPhone ? linkedSession?.id ?? null : linkedSessionId ?? linkedSession?.id ?? null,
        messageId: linkedMessage?.id ?? null,
        claimedBy: linkedClaimedBy,
        isBooked: linkedSession?.isBooked === 1,
        bookedByAgentName: linkedSession?.bookedByAgentName ?? null,
      });
    }
    return leads;
}

export const thumbtackLeadRouter = router({
  // One shared copy for every open board (owner, 2026-12-28: database cost); see ./commandChatInboxShared.
  listNative: opsChatProcedure.query(() => sharedRead("board", "thumbtackLead.listNative", async () => {
    const db = await getDb();
    if (!db) return [];
    return listNativeThumbtackLeads(db);
  })),
});
