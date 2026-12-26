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
export function addressArea(address: string | null | undefined): string {
  const parts = String(address ?? "").split(",").map(part => part.trim()).filter(Boolean).filter(part => !/^(usa|us|united states)$/i.test(part));
  if (parts.length < 2) return "";
  const last = parts[parts.length - 1];
  // "…, Bethesda, MD 20814": the last part is only the state (and zip), so the town is the part before it.
  if (parts.length >= 3 && /^[A-Za-z]{2}(\s+\d{5}(-\d{4})?)?$/.test(last)) return `${parts[parts.length - 2]}, ${last}`;
  return last;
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
