import { trpc } from "@/lib/trpc";

/**
 * The customer's preferred team, right under the team picker (owner-approved 2026-12-25, "Approve team plan"): "it should
 * note it right next to the team assignment". Red when the assigned team is a different one. Staff can set or clear it;
 * that never moves a visit (the team picker above does that).
 */
export function BookingPreferredTeam({ bookingId, assignedTeamId, teams }: {
  bookingId: number;
  assignedTeamId: number | null;
  teams: Array<{ id: number; name: string }>;
}) {
  const utils = trpc.useUtils();
  const query = trpc.teamPreferences.forBooking.useQuery({ bookingId }, { staleTime: 0 });
  const save = trpc.teamPreferences.setForBooking.useMutation({
    onSuccess: () => utils.teamPreferences.forBooking.invalidate({ bookingId }),
  });
  const preference = query.data?.preference ?? null;
  const different = Boolean(preference?.teamId && preference.teamId !== assignedTeamId);
  const who = preference ? (preference.source === "customer_text" ? "customer's text" : preference.setBy) : null;
  const when = preference ? new Date(preference.createdAtMs).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;
  return (
    <div className="bcr-preferred-team" data-different={different ? "true" : undefined}>
      <small className="bcr-v10-label">Preferred team</small>
      <span>
        <strong>{query.isLoading ? "Loading…" : preference?.teamName ?? "None"}</strong>
        {preference && (
          <small>
            {different ? "Not the assigned team · " : ""}
            {who} · {when}
            {preference.quote ? ` · “${preference.quote}”` : ""}
          </small>
        )}
      </span>
      <select
        aria-label="Set preferred team"
        value={preference?.teamId ?? ""}
        disabled={save.isPending || query.isLoading}
        onChange={event => save.mutate({ bookingId, teamId: event.target.value ? Number(event.target.value) : null })}
      >
        <option value="">{preference ? "Clear preferred team" : "Set preferred team"}</option>
        {preference?.teamId && !teams.some(team => team.id === preference.teamId) && (
          <option value={preference.teamId} disabled>{preference.teamName}</option>
        )}
        {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
      </select>
    </div>
  );
}
