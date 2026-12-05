import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

/** Settings → Team phones: every active team and its phone; add or fix a number and Save. */
export default function TeamPhonesPanel() {
  const utils = trpc.useUtils();
  const { data: teams = [], isLoading } = trpc.teamPhones.list.useQuery();
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const save = trpc.teamPhones.save.useMutation({
    onSuccess: async (_result, input) => {
      toast.success("Phone saved");
      setDrafts((current) => { const next = { ...current }; delete next[input.teamId]; return next; });
      await utils.teamPhones.list.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const missing = teams.filter((team) => !team.phone).length;
  return <section className="settings-single"><section className="settings-card"><header><div><span>Teams</span><h2>Team phones</h2><p>{isLoading ? "Loading…" : missing ? `${missing} team${missing === 1 ? "" : "s"} missing a phone number.` : "Every team has a phone number."}</p></div></header>
    <div className="settings-team-phones">{isLoading ? <Loader2 className="settings-live-loader animate-spin" /> : teams.map((team) => {
      const value = drafts[team.teamId] ?? team.phone ?? "";
      const dirty = drafts[team.teamId] !== undefined && drafts[team.teamId] !== (team.phone ?? "");
      const saving = save.isPending && save.variables?.teamId === team.teamId;
      return <div key={team.teamId} className="settings-team-phone-row">
        <b>{team.teamName}</b>
        {team.linked
          ? <><input type="tel" placeholder="Missing — add phone" aria-label={`${team.teamName} phone`} className={team.phone ? "" : "is-missing"} value={value} onChange={(event) => setDrafts((current) => ({ ...current, [team.teamId]: event.target.value }))} />
            <button type="button" className="settings-save" disabled={!dirty || saving} onClick={() => save.mutate({ teamId: team.teamId, phone: value })}>{saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}Save</button></>
          : <small className="is-missing">Not linked to a Launch27 team</small>}
      </div>;
    })}{!isLoading && !teams.length && <div className="settings-live-empty">No active teams.</div>}</div>
  </section></section>;
}
