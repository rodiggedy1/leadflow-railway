/**
 * How an AI teammate's board post is shown (owner-approved demo "agent posts and threads", 2026-12-27): the headline, the
 * booking facts as a grid and a "Needs you" box with buttons, read from the parts the server saved on the message
 * (`postParts`, server/maya/postParts.ts). A post without parts shows as written. Display only.
 */

export type PostFact = { label: string; value: string };
export type PostNeed = { title: string; detail: string | null; answers: string[]; bookingId: number | null };
export type PostParts = { headline: string; rest: string; facts: PostFact[]; needs: PostNeed[] };

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The saved parts on a message's metadata, or null (none saved, or they can't be read). */
export function postPartsFrom(metadata: unknown): PostParts | null {
  let parsed: unknown = metadata;
  if (typeof metadata === "string") {
    try { parsed = JSON.parse(metadata); } catch { return null; }
  }
  const raw = parsed && typeof parsed === "object" ? (parsed as { postParts?: unknown }).postParts : null;
  if (!raw || typeof raw !== "object") return null;
  const parts = raw as Record<string, unknown>;
  const facts = (Array.isArray(parts.facts) ? parts.facts : []).flatMap((fact) => {
    const label = str((fact as PostFact | null)?.label);
    const value = str((fact as PostFact | null)?.value);
    return label && value ? [{ label, value }] : [];
  });
  const needs = (Array.isArray(parts.needs) ? parts.needs : []).flatMap((item) => {
    const need = (item ?? {}) as Record<string, unknown>;
    const title = str(need.title);
    if (!title) return [];
    const answers = (Array.isArray(need.answers) ? need.answers : []).map(str).filter(Boolean);
    const bookingId = typeof need.bookingId === "number" && Number.isSafeInteger(need.bookingId) && need.bookingId > 0 ? need.bookingId : null;
    return [{ title, detail: str(need.detail) || null, answers, bookingId }];
  });
  if (!facts.length && !needs.length) return null;
  return { headline: str(parts.headline), rest: str(parts.rest), facts, needs };
}

/** Paragraphs of a message, split on blank lines. */
export function paragraphs(text: string): string[] {
  return text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
}

/** A long note cut at the last whole word, with "…" (the full text one click away under Show). */
export const NOTE_MAX = 90;
export function cutNote(text: string, max = NOTE_MAX): { short: string; cut: boolean } {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return { short: flat, cut: false };
  const head = flat.slice(0, max);
  const space = head.lastIndexOf(" ");
  const short = (space > max * 0.5 ? head.slice(0, space) : head).replace(/[\s,.;:–-]+$/, "");
  return { short: `${short}…`, cut: true };
}

/** The booking a "Needs you" item opens (the Bookings board with that booking's drawer open). */
export function bookingLink(bookingId: number): string {
  return `/admin/bookings-board?booking=${bookingId}`;
}

/** The thread a tapped answer goes to: the post's own thread, or the thread the post is in. */
export function answerThreadId(post: { id?: number | null; threadParentId?: number | null }): number | null {
  const id = post.threadParentId ?? post.id ?? null;
  return typeof id === "number" && id > 0 ? id : null;
}

/** The reply a tapped answer posts: "@Maya Assign Rosa Lima", so the agent picks it up like any reply to them. */
export function answerText(agent: string, answer: string): string {
  return `@${agent} ${answer}`;
}
