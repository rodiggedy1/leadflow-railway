// Baseboard Home — the daily briefing from the Baseboard v33.2 prototype (owner, 2026-12-17: "just use the exact thing").
// Everything here is the prototype's own sample content, copied word for word. It is NOT live data and nothing on the
// page reads or changes the business's records. The "audio" is the browser reading the update aloud (speech synthesis),
// exactly as the prototype does; no sound files and no outside service.
import maya from "@/assets/baseboard-home/maya.jpg";
import bloom from "@/assets/baseboard-home/bloom.jpg";
import mabel from "@/assets/baseboard-home/mabel.jpg";
import felix from "@/assets/baseboard-home/felix.jpg";
import sprig from "@/assets/baseboard-home/sprig.jpg";
import bronwen from "@/assets/baseboard-home/bronwen.jpg";
import dana from "@/assets/baseboard-home/dana.jpg";
import marco from "@/assets/baseboard-home/marco.jpg";
import priya from "@/assets/baseboard-home/priya.jpg";

export type Briefing = { key: string; dept: string; room: string; title: string; summary: string; detail: string; priority: string; action: string };

export const BRIEFINGS: Briefing[] = [
  { key: "maya", dept: "Same-day operations", room: "same-day-operations", title: "One arrival needs attention", summary: "18 of 32 cleanings are complete. Team Pilar is running 45 minutes behind. I’m prioritizing the customer update.", detail: "Review the late arrival and confirm the revised arrival window.", priority: "Needs attention", action: "Open operations" },
  { key: "bloom", dept: "Sales", room: "sales", title: "Four leads are waiting for contact", summary: "We have 12 new inquiries and 8 bookings today. Four prospects still need their first contact.", detail: "The sales team should prioritize new inquiries before scheduled follow-ups.", priority: "Needs attention", action: "Open sales" },
  { key: "mabel", dept: "Payments", room: "accounts", title: "Payment follow-ups are underway", summary: "I’m monitoring outstanding payment methods and preparing secure payment links where needed.", detail: "Review payment exceptions in the accounts room.", priority: "In progress", action: "Open accounts" },
  { key: "felix", dept: "Scheduling", room: "crew-schedule", title: "Afternoon schedule is on track", summary: "Eight cleanings are in progress and six are upcoming. I’m keeping an eye on team availability.", detail: "Review upcoming appointments and team assignments.", priority: "On track", action: "Open schedule" },
  { key: "sprig", dept: "Marketing", room: "marketing", title: "Campaign drafts ready for review", summary: "The latest campaign drafts are ready. No urgent marketing issues have been flagged.", detail: "Review the campaign discussion when convenient.", priority: "For review", action: "Open marketing" },
];

export const HUMAN_UPDATES: Record<string, string> = {
  bronwen: "The campaign drafts are ready for review. I have prepared the next email and would like your feedback before sending.",
  dana: "Four new inquiries still need first contact. I am working through the follow-up list this morning.",
  marco: "Team Pilar is running behind. I am checking the revised arrival time and coordinating with the office.",
};

export type Presence = "online" | "away" | "busy" | "offline";
export const HUMAN_TEAM: Array<{ key: string; role: string; presence: Presence }> = [
  { key: "bronwen", role: "Marketing", presence: "away" },
  { key: "dana", role: "Sales", presence: "online" },
  { key: "marco", role: "Operations", presence: "busy" },
  { key: "priya", role: "Office manager", presence: "offline" },
];

export const NAMES: Record<string, string> = {
  maya: "Maya", bloom: "Bloom", mabel: "Mabel", felix: "Felix", sprig: "Sprig",
  bronwen: "Bronwen Boyd", dana: "Dana Whitfield", marco: "Marco Diaz", priya: "Priya Nair",
};

export const PORTRAITS: Record<string, string> = { maya, bloom, mabel, felix, sprig, bronwen, dana, marco, priya };

/** In the prototype Felix's update starts as already heard. */
export const INITIALLY_HEARD = ["felix"];

export const PRESENCE_LABEL: Record<Presence, string> = { online: "Online", away: "Away", busy: "Busy", offline: "Offline" };

export function updateText(key: string): string | undefined {
  const briefing = BRIEFINGS.find((item) => item.key === key);
  return briefing ? `${briefing.summary} ${briefing.detail}` : HUMAN_UPDATES[key];
}

/** The pill's length label, worked out the prototype's way (about 2.4 words a second). */
export function updateSeconds(text: string): number {
  return Math.ceil(text.split(/\s+/).length / 2.4);
}

export function allUpdateKeys(): string[] {
  return [...BRIEFINGS.map((item) => item.key), ...Object.keys(HUMAN_UPDATES)].filter((key) => Boolean(updateText(key)));
}

export function unreadUpdateKeys(heard: ReadonlySet<string>): string[] {
  return allUpdateKeys().filter((key) => !heard.has(key));
}
