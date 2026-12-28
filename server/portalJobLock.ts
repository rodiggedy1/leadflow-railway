/**
 * What a team sees of a job, by its status (owner, 2026-12-26: "a lot of teams do not hit ETA").
 * Like Uber: before the team taps Start driving (sends an ETA), the street address is hidden and only the town shows.
 * Door code, alarm, pets, parking and the customer's instructions open only once the team taps I've arrived.
 * After the job is complete, both lock again. Staff screens, Booking CRM and Instinct are not affected.
 */

/** Statuses on which the street address is shown (the team is on the way or at the home). */
const ADDRESS_OPEN = new Set(["on_the_way", "running_late", "arrived", "in_progress", "finishing_up", "wrapping_up", "issue_at_property"]);
/** Statuses on which entry details and instructions are shown (the team is at the home). */
const NOTES_OPEN = new Set(["arrived", "in_progress", "finishing_up", "wrapping_up", "issue_at_property"]);

export function addressOpenForStatus(status: string | null | undefined): boolean {
  return ADDRESS_OPEN.has(String(status ?? ""));
}

export function notesOpenForStatus(status: string | null | undefined): boolean {
  return NOTES_OPEN.has(String(status ?? ""));
}

/** The town part of an address ("7412 Maple Ridge Rd, Bethesda, MD 20814" → "Bethesda, MD 20814"), never the street. */
const STATE_ZIP = /^([A-Za-z]{2})(?:\s+(\d{5})(?:-\d{4})?)?$/;
const STREET_END = /^(st|street|ave|avenue|rd|road|dr|drive|ln|lane|ct|court|blvd|boulevard|way|pl|place|ter|terrace|cir|circle|pkwy|parkway|hwy|highway|pike|sq|square|trl|trail|row|walk|run)\.?$/i;
const UNIT_WORD = /^(apt|apartment|unit|suite|ste|#\S*|fl|floor)\.?$/i;

/** Town from an address written without commas: "12 Elm St Bethesda MD 20814" → "Bethesda, MD 20814", else "MD 20814". */
function areaWithoutCommas(text: string): string {
  const words = text.replace(/[.,]+$/, "").split(/\s+/).filter(Boolean);
  let end = words.length;
  const zip = /^\d{5}(-\d{4})?$/.test(words[end - 1] ?? "") ? words[--end].slice(0, 5) : "";
  const state = /^[A-Za-z]{2}$/.test(words[end - 1] ?? "") && !STREET_END.test(words[end - 1]) && end > 1 ? words[--end].toUpperCase() : "";
  const tail = [state, zip].filter(Boolean).join(" ");
  if (!state) return zip;
  // The town is the words after the street name (and any unit) and before the state.
  let start = -1;
  for (let i = 0; i < end; i++) {
    if (STREET_END.test(words[i])) start = /^(n|s|e|w|ne|nw|se|sw)\.?$/i.test(words[i + 1] ?? "") ? i + 2 : i + 1;
    else if (UNIT_WORD.test(words[i])) start = i + 2;
  }
  const town = start > 0 ? words.slice(start, end) : [];
  return town.length >= 1 && town.length <= 3 && town.every(word => /^[A-Za-z][A-Za-z'.-]*$/.test(word)) ? `${town.join(" ")}, ${tail}` : tail;
}

/** Town, state and zip only, e.g. "Bethesda, MD 20814": never the street or house number. */
export function addressArea(address: string | null | undefined): string {
  const parts = String(address ?? "").split(",").map(part => part.trim()).filter(Boolean).filter(part => !/^(usa|us|united states)$/i.test(part));
  if (parts.length === 0) return "";
  if (parts.length === 1) return areaWithoutCommas(parts[0]);
  const last = parts[parts.length - 1];
  // "…, Bethesda, MD 20814": the last part is only the state (and zip), so the town is the part before it.
  if (STATE_ZIP.test(last)) {
    const town = parts[parts.length - 2];
    if (parts.length >= 3 || !/\d/.test(town)) return `${town}, ${last}`;
    // "12 Elm St Bethesda, MD 20814": the town is at the end of the street part.
    const found = areaWithoutCommas(`${town} ${last}`);
    return found || last;
  }
  // "12 Elm St, Bethesda MD 20814": the last part holds the town, state and zip.
  return /^\d/.test(last) ? areaWithoutCommas(parts.join(" ")) : last;
}

export type LockedFields = {
  address: string;
  area: string;
  addressLocked: boolean;
  customerNotes: string | null;
  staffNotes: string | null;
  notesLocked: boolean;
};

/** The address and notes a team may see for a job with this status. */
export function lockJobFields(status: string | null | undefined, job: { address: string | null | undefined; customerNotes: string | null | undefined; staffNotes: string | null | undefined }): LockedFields {
  const addressOpen = addressOpenForStatus(status);
  const notesOpen = notesOpenForStatus(status);
  const area = addressArea(job.address);
  return {
    address: addressOpen ? String(job.address ?? "") : area,
    area,
    addressLocked: !addressOpen,
    customerNotes: notesOpen ? job.customerNotes ?? null : null,
    staffNotes: notesOpen ? job.staffNotes ?? null : null,
    notesLocked: !notesOpen,
  };
}
