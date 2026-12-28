// Money Desk page (owner, 2026-12-28: "it should be a page … in the left nav after threads", built to the owner's demo
// "Cohort studio inside the Money Desk board"): small pure helpers for the page (tested in
// server/moneyDeskStudioModel.test.ts). Cohorts on the left, the people in the middle, the text, Send and the board chat
// on the right.

export type StudioCohortKey = "hot" | "cooling" | "late" | "quiet" | "one_time";
export type StudioRow = {
  phone: string; name: string; detail: string; priceCents: number | null; worthCents: number | null; worthLabel: string | null;
  city: string | null; state: string | null; isNew: boolean; gets: boolean; why: string | null; putBack: boolean;
};

/** The page refreshes its cohorts while it is on screen. */
export const STUDIO_POLL_MS = 8_000;
/** Most a cohort text can be (the server checks the same). */
export const TEXT_LIMIT = 480;

/** The dot beside each cohort, as in the demo. */
export const COHORT_COLOR: Record<StudioCohortKey, string> = { hot: "#C2571A", cooling: "#B8860B", late: "#1F7A6B", quiet: "#8A4FB8", one_time: "#2E5E8C" };
/** Cohorts whose worth is a year of visits (the quotes are worth one cleaning). */
const YEARLY: readonly StudioCohortKey[] = ["late", "quiet", "one_time"];

export function dollars(cents: number | null | undefined): string {
  if (cents == null) return "";
  const value = cents / 100;
  if (value >= 10_000) return `$${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

/** "$2,140" for the quotes, "$18.4k / yr" for the regulars. */
export function worthLabel(key: StudioCohortKey, cents: number): string {
  if (!cents) return "";
  return YEARLY.includes(key) ? `${dollars(cents)} / yr` : dollars(cents);
}

export const peopleWord = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

export function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first && !/^\+?\d/.test(first) ? first : "there";
}

/** "DW" for Dana Whitfield ("?" for a phone number). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => /^[A-Za-z]/.test(word));
  return (words.map((word) => word[0]!.toUpperCase()).join("").slice(0, 2)) || "?";
}

const AVATAR_COLORS = ["#2E5E8C", "#8A4FB8", "#B4541A", "#1F7A6B", "#7A6A1F", "#A23B62", "#3D6B2F", "#5A6470"];
/** The same colour for the same name every time, as in the demo. */
export function avatarColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]!;
}

/** The text as one person gets it ({name} and {price} filled in), for the "As Dana ›" preview. */
export function previewText(text: string, row: Pick<StudioRow, "name" | "priceCents"> | null): string {
  if (!row) return text;
  return text.replace(/\{\s*name\s*\}/gi, firstName(row.name)).replace(/\{\s*price\s*\}/gi, () => dollars(row.priceCents)).trim();
}

/** Who to show in the preview: the first person who gets the text, then the next one on each tap. */
export function previewRow(rows: readonly StudioRow[], index: number): StudioRow | null {
  const getting = rows.filter((row) => row.gets);
  if (!getting.length) return null;
  return getting[((index % getting.length) + getting.length) % getting.length] ?? null;
}

/** "166 characters · 2 texts" under the preview. */
export function lengthLine(text: string): string {
  return `${text.length} characters · ${text.length > 160 ? "2 texts" : "1 text"}`;
}

/** The short area column ("NW DC", "Arlington"). */
export function areaLabel(row: Pick<StudioRow, "city" | "state">): string {
  return row.city ?? row.state ?? "";
}

/** The right-hand word on a row: "Gets it", "Removed", "Texted today" or "Left out" (why, in its tooltip). */
export function rowNote(row: Pick<StudioRow, "gets" | "why">): { label: string; tone: "gets" | "out" | "sent" } {
  if (row.gets) return { label: "Gets it", tone: "gets" };
  if (row.why === "Texted today") return { label: "Texted today", tone: "sent" };
  if (row.why === "Taken off") return { label: "Removed", tone: "out" };
  return { label: "Left out", tone: "out" };
}

/** Whether + can bring a left-out person back (someone texted today, or with no price for a {price} text, can't). */
export const canPutBack = (row: Pick<StudioRow, "gets" | "why">) => !row.gets && row.why !== "Texted today" && row.why !== "No price for the text";

/** The fine-tune pills, in the demo's order. The area pill is "Only DC" unless Rafael picked another area. */
export type TuneChoices = { state: string | null; skipTexted: boolean; minCents: number | null; onlyNew: boolean };
export type TuneChange = { state?: string | null; skipTexted?: boolean; minDollars?: number | null; onlyNew?: boolean };
export function tunePills(choices: TuneChoices): Array<{ id: string; label: string; on: boolean; change: TuneChange }> {
  const area = choices.state ?? "DC";
  return [
    { id: "area", label: `Only ${area}`, on: Boolean(choices.state), change: { state: choices.state ? null : "DC" } },
    { id: "texted", label: "Skip texted this week", on: choices.skipTexted, change: { skipTexted: !choices.skipTexted } },
    { id: "big", label: "$180 and up", on: (choices.minCents ?? 0) >= 18_000, change: { minDollars: (choices.minCents ?? 0) >= 18_000 ? 0 : 180 } },
    { id: "new", label: "Only new today", on: choices.onlyNew, change: { onlyNew: !choices.onlyNew } },
  ];
}

/** A typed board-chat message goes to Rafael unless it already tags someone (board teammates answer when tagged). */
export function forRafael(text: string): string {
  const body = text.trim();
  return body.includes("@") ? body : `@Rafael ${body}`;
}

/** The quick asks under the board chat: each just sends that message to Rafael, naming the cohort on screen. */
export function quickAsks(cohortName: string): Array<{ label: string; message: string }> {
  return [
    { label: "Who's new today?", message: `@Rafael who's new today on ${cohortName}?` },
    { label: "Only DC", message: `@Rafael only DC for ${cohortName}` },
    { label: "Warmer", message: `@Rafael make the ${cohortName} text warmer, less salesy, same length` },
    { label: "$20 off", message: `@Rafael add $20 off if they book this week to the ${cohortName} text` },
    { label: "Send it", message: `@Rafael send ${cohortName}` },
  ];
}

/** The Send button's words. */
export function sendLabel(gets: number, sending: boolean): string {
  if (sending) return "Sending…";
  return gets ? `Send to ${gets} now` : "Nobody left to text";
}
