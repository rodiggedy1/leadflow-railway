/**
 * What LeadFlow remembers about a visit, in the Booking CRM drawer (owner-approved 2026-12-17). Display only:
 *  - next to the team picker: the team the customer asked for (Launch27 preferred team, or a clear request in the
 *    booking's notes), red when the assigned team does not match;
 *  - in the visit summary: the notes from the visit's confirmation call ("Dog home · Lockbox").
 * One read-only lookup (bookings.visitMemory), shared by both pieces. Nothing is saved, copied or sent.
 */
import { Phone } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { confirmationNotesLine, noteRequestStatus, requestedTeamStatus, type VisitMemory } from "@shared/visitMemory";

type VisitRef = { bookingId?: number; leadflowJobId?: number };

function useVisitMemory({ bookingId, leadflowJobId }: VisitRef) {
  const input = { ...(bookingId ? { bookingId } : {}), ...(leadflowJobId ? { leadflowJobId } : {}) };
  const query = trpc.bookings.visitMemory.useQuery(input, { enabled: Boolean(bookingId || leadflowJobId), staleTime: 60_000, refetchOnWindowFocus: false, retry: 1 });
  return query.data as VisitMemory | undefined;
}

const TONE = { match: "is-match", mismatch: "is-mismatch", unassigned: "is-unassigned" } as const;

export function BookingTeamRequest({ bookingId, leadflowJobId, assignedTeamId, assignedTeamName }: VisitRef & { assignedTeamId?: number | null; assignedTeamName?: string | null }) {
  const memory = useVisitMemory({ bookingId, leadflowJobId });
  if (!memory) return null;
  const chips: Array<{ key: string; tone: keyof typeof TONE; label: string; title: string }> = [];
  const launch27 = memory.launch27RequestedTeam;
  const launch27Status = requestedTeamStatus(launch27, assignedTeamName);
  if (launch27 && launch27Status) {
    chips.push({
      key: "launch27", tone: launch27Status,
      label: `Requested: ${launch27}${launch27Status === "mismatch" ? " · not assigned" : launch27Status === "match" ? " ✓" : ""}`,
      title: launch27Status === "mismatch" ? `The customer asked for ${launch27} in Launch27; this appointment is assigned to ${assignedTeamName}.` : `The customer asked for ${launch27} in Launch27.`,
    });
  }
  const note = memory.noteRequest;
  const noteStatus = noteRequestStatus(note, assignedTeamId, assignedTeamName);
  // The same team already shown from Launch27 is not repeated.
  const repeats = note?.kind === "want" && launch27 && requestedTeamStatus(launch27, note.teamName) === "match";
  if (note && noteStatus && !repeats) {
    chips.push({
      // Not sending a team the customer avoided is shown plainly (amber), never as a green tick.
      key: "note", tone: note.kind === "avoid" && noteStatus !== "mismatch" ? "unassigned" : noteStatus,
      label: note.kind === "avoid" ? `Asked not to send ${note.teamName}` : `Asked for ${note.teamName}${noteStatus === "mismatch" ? " · not assigned" : noteStatus === "match" ? " ✓" : ""}`,
      title: `From the booking notes: “${note.quote}”`,
    });
  }
  if (!chips.length) return null;
  return <span className="bcr-team-requests" aria-label="Team requests">
    {chips.map(chip => <span key={chip.key} className={`bcr-team-request ${TONE[chip.tone]}`} title={chip.title}>{chip.label}</span>)}
  </span>;
}

export function BookingConfirmationNotes({ bookingId, leadflowJobId }: VisitRef) {
  const memory = useVisitMemory({ bookingId, leadflowJobId });
  const line = confirmationNotesLine(memory?.confirmation);
  return line ? <p className="bcr-confirm-notes"><Phone size={12} aria-hidden="true" />{line}</p> : null;
}
