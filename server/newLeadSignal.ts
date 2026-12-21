// New lead pops up right away (owner-approved 2026-12-21). After a lead card is saved, every open LeadFlow screen is told
// "the Command Chat lead list changed" (the same live refresh hint texts, claims and bookings already send), so the lead
// list, the new-lead popup, its sound and the desktop alert appear within seconds instead of at the screen's next check.
// It carries no lead details and sends nothing to customers. It never throws: a lead is never lost because of it.
import { broadcastOpsUpdate } from "./sseBroadcast";

export function announceNewLead(): void {
  try {
    broadcastOpsUpdate("new_message", { channel: "command" });
  } catch {
    /* the screens still find the lead at their next check */
  }
}
