/**
 * Makes a cleaning proposal (owner-approved 2026-12-25): its "Accept and book" link (an existing customer booking link:
 * the customer picks the time, gives the address and email if we don't have them, books, then saves the card on the same
 * page), the PDF, and the PDF's short public link (https://<app>/proposal/<code>) to text the customer.
 * No database change: the booking link is the same kind of record staff and Madison create today, and the PDF is stored
 * where chat files are (R2), under a random code. Nothing is sent here.
 */
import { randomBytes } from "node:crypto";
import { planProposal, type ProposalPlan, type ProposalRequest } from "./proposalPlan";

type Db = NonNullable<Awaited<ReturnType<typeof import("../db").getDb>>>;

/** The PDF's name in the chat's file list and in storage. */
export const PROPOSAL_FILE = "Maids-in-Black-proposal.pdf";
const CODE = /^[a-f0-9]{20}$/;
export const proposalKey = (code: string) => `proposals/${code}/${PROPOSAL_FILE}`;

/** This app's public address: the staging/preview domain there, production otherwise (as the team report links). */
export async function appOrigin(): Promise<string> {
  const { ENV } = await import("../_core/env");
  const domain = ENV.isPreviewMode ? process.env.RAILWAY_PUBLIC_DOMAIN : undefined;
  return domain ? `https://${domain}` : "https://quote.maidinblack.com";
}

export interface ProposalDeps {
  today: string;
  origin?: string;
  /** Stores the PDF (default: storagePut, where chat files go). */
  store?: (key: string, bytes: Uint8Array) => Promise<{ url: string }>;
  /** The booking link (default: the existing createCustomerBookingLink). */
  createLink?: (db: Db, input: ProposalPlan["bookingLink"], agentName: string) => Promise<{ token: string; urlPath: string }>;
}
export type ProposalOutcome =
  | { ok: true; plan: ProposalPlan; code: string; proposalUrl: string; bookUrl: string | null; token: string | null; document: { url: string; name: string } }
  | { ok: false; problem: string };

export async function makeProposal(db: Db, request: ProposalRequest, deps: ProposalDeps): Promise<ProposalOutcome> {
  const planned = planProposal(request, deps.today);
  if (!planned.ok) return planned;
  const plan = planned.plan;
  const origin = deps.origin ?? await appOrigin();
  const createLink = deps.createLink ?? (async (database, input, agentName) =>
    (await import("../customerBookingLinkService")).createCustomerBookingLink(database, input, { agentId: null, agentName }));
  const store = deps.store ?? (async (key, bytes) => (await import("../storage")).storagePut(key, Buffer.from(bytes), "application/pdf"));
  // No phone or no date yet: no booking link, the proposal says to email us (owner, 2026-12-30: "you can skip the link").
  // A link that can't be made doesn't stop the proposal either ("ZERO BLOCKERS").
  let link: { token: string; urlPath: string } | null = null;
  if (plan.bookable) {
    try {
      link = await createLink(db, plan.bookingLink, `${plan.preparedBy} (proposal)`.slice(0, 255));
    } catch (error) {
      plan.adjustments.push(`The booking link could not be made (${error instanceof Error ? error.message.slice(0, 120) : "error"}): the proposal says to email us to book.`);
    }
  }
  const code = randomBytes(10).toString("hex");
  const bookUrl = link ? `${origin}${link.urlPath}` : null;
  const proposalUrl = `${origin}/proposal/${code}`;
  try {
    const { proposalPdf } = await import("./proposalPdf");
    const stored = await store(proposalKey(code), await proposalPdf(plan, bookUrl));
    return { ok: true, plan, code, proposalUrl, bookUrl, token: link?.token ?? null, document: { url: stored.url, name: PROPOSAL_FILE } };
  } catch (error) {
    return { ok: false, problem: `The PDF could not be made or saved (${error instanceof Error ? error.message.slice(0, 120) : "error"}).${bookUrl ? ` The booking link was made: ${bookUrl}` : ""}` };
  }
}

/** Where /proposal/<code> sends the browser: the stored PDF through the app's existing file proxy; null for a bad code. */
export function proposalRedirect(code: string): string | null {
  if (!CODE.test(code)) return null;
  // The same public address storagePut gives a stored file.
  const base = (process.env.R2_PUBLIC_URL ?? process.env.R2_ENDPOINT ?? "").replace(/\/+$/, "");
  if (!base) return null;
  return `/api/media-proxy?url=${encodeURIComponent(`${base}/${proposalKey(code)}`)}`;
}
