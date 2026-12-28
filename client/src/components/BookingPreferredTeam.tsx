import React, { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";

/**
 * The customer's preferred team and don't-send teams, right under the team picker (owner-approved 2026-12-25, "Approve team plan"): "it should
 * note it right next to the team assignment". Staff can set or clear them; that never moves a visit (the team picker above does that).
 * Redesigned per the owner's demo (2026-12-27, "Build it"): one row each with chips, a small add menu with search, the source line under
 * the chips, and a warning bar under the team when the team on the cleaning is a don't-send team or not the preferred one.
 */
type Team = { id: number; name: string };
type Avatar = (name: string) => { initials: string; color: string };
type Wish = { teamId: number | null; teamName: string; source: string; setBy: string; createdAtMs: number; quote?: string | null };

const plainAvatar: Avatar = name => ({
  initials: name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "?",
  color: "#4e9a72",
});
const dateOf = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const fromWho = (wish: Wish, lower = false) =>
  `${wish.source === "customer_text" ? (lower ? "from" : "From") + " the customer's text" : (lower ? "set" : "Set") + ` by ${wish.setBy}`}`;

function Face({ name, avatar }: { name: string; avatar: Avatar }) {
  const face = avatar(name);
  return <i className="bcr-wish-face" style={{ background: face.color }} aria-hidden="true">{face.initials}</i>;
}

function WhyLine({ wish, named }: { wish: Wish; named?: boolean }) {
  return (
    <small className="bcr-wish-why">
      {named && <><b>{wish.teamName}</b> · </>}
      {fromWho(wish, named)} · {dateOf(wish.createdAtMs)}
      {wish.quote ? <> · <q>{wish.quote}</q></> : null}
    </small>
  );
}

/** The add menu: search plus the team list, opened from the dashed + button. */
function AddMenu({ label, teams, avatar, notes, disabled, onPick }: {
  label: string;
  teams: Team[];
  avatar: Avatar;
  notes: (team: Team) => { note?: string; off?: boolean };
  disabled: boolean;
  onPick: (teamId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0 });
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) searchBox.current?.focus({ preventScroll: true }); }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    // The menu floats above the drawer (fixed), so it closes when the drawer scrolls instead of drifting away from its button.
    const scrolled = (event: Event) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", scrolled);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", scrolled);
    };
  }, [open]);
  const toggle = () => {
    const rect = button.current?.getBoundingClientRect();
    if (rect) {
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - 258));
      // Opens below the button, or above it when there isn't room below.
      setPlace(window.innerHeight - rect.bottom < 320 && rect.top > 320
        ? { left, bottom: window.innerHeight - rect.top + 6 }
        : { left, top: rect.bottom + 6 });
    }
    setSearch("");
    setOpen(value => !value);
  };
  const shown = teams.filter(team => team.name.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <span className="bcr-wish-menuwrap" ref={box}>
      <button type="button" className="bcr-wish-add" aria-haspopup="listbox" aria-expanded={open} disabled={disabled}
        ref={button} onClick={toggle}>
        <span aria-hidden="true">+</span> {label}
      </button>
      {open && (
        <div className="bcr-wish-menu" role="listbox" aria-label={label} style={place}>
          <input type="text" placeholder="Search teams…" aria-label="Search teams" value={search} ref={searchBox}
            onChange={event => setSearch(event.target.value)} />
          {shown.length === 0 && <p>No teams found</p>}
          {shown.map(team => {
            const { note, off } = notes(team);
            return (
              <button type="button" role="option" aria-selected={false} key={team.id} disabled={off}
                onClick={() => { setOpen(false); onPick(team.id); }}>
                <Face name={team.name} avatar={avatar} />
                <span>{team.name}</span>
                {note && <small>{note}</small>}
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}

/** The small tag next to the team's name: ★ Preferred or ⊘ Don't send. */
export function BookingTeamWishTag({ bookingId, assignedTeamId }: { bookingId: number; assignedTeamId: number | null }) {
  const query = trpc.teamPreferences.forBooking.useQuery({ bookingId }, { staleTime: 0 });
  if (assignedTeamId == null) return null;
  if ((query.data?.avoided ?? []).some(one => one.teamId === assignedTeamId)) {
    return <em className="bcr-wish-tag" data-tone="bad">⊘ Don't send</em>;
  }
  if (query.data?.preference?.teamId === assignedTeamId) return <em className="bcr-wish-tag" data-tone="good">★ Preferred</em>;
  return null;
}

export function BookingPreferredTeam({ bookingId, assignedTeamId, teams, avatar = plainAvatar, onAssignTeam, assignDisabled }: {
  bookingId: number;
  assignedTeamId: number | null;
  teams: Team[];
  avatar?: Avatar;
  onAssignTeam?: (teamId: number) => void;
  assignDisabled?: boolean;
}) {
  const utils = trpc.useUtils();
  const query = trpc.teamPreferences.forBooking.useQuery({ bookingId }, { staleTime: 0 });
  const save = trpc.teamPreferences.setForBooking.useMutation({
    onSuccess: () => utils.teamPreferences.forBooking.invalidate({ bookingId }),
  });
  const saveAvoid = trpc.teamPreferences.setAvoidForBooking.useMutation({
    onSuccess: () => utils.teamPreferences.forBooking.invalidate({ bookingId }),
  });
  const alertRef = useRef<HTMLDivElement>(null);
  const avoided = (query.data?.avoided ?? []) as Wish[];
  const preference = (query.data?.preference ?? null) as Wish | null;
  const sendingAvoided = avoided.find(one => one.teamId != null && one.teamId === assignedTeamId) ?? null;
  const different = Boolean(preference?.teamId && preference.teamId !== assignedTeamId);
  const canSwitch = Boolean(different && preference?.teamId && onAssignTeam && teams.some(team => team.id === preference.teamId));
  const openTeamPicker = () => {
    const picker = alertRef.current?.closest("section")?.querySelector<HTMLSelectElement>('select[aria-label="Assign cleaning team"]');
    if (!picker) return;
    picker.focus();
    try { picker.showPicker?.(); } catch { /* focus is enough where the browser can't open it */ }
  };
  const onCleaning = (team: Team) => (team.id === assignedTeamId ? "On this cleaning" : undefined);
  return (
    <>
    {sendingAvoided && (
      <div className="bcr-wish-alert" data-tone="bad" role="alert" ref={alertRef}>
        <span>⚠︎ {sendingAvoided.source === "customer_text"
          ? `The customer asked us not to send ${sendingAvoided.teamName}.`
          : `${sendingAvoided.teamName} is on this customer's don't-send list.`}</span>
        <button type="button" onClick={openTeamPicker} disabled={assignDisabled}>Change team</button>
      </div>
    )}
    {different && preference && (
      <div className="bcr-wish-alert" data-tone="warn" ref={sendingAvoided ? undefined : alertRef}>
        <span>The customer prefers {preference.teamName}.</span>
        {canSwitch && (
          <button type="button" disabled={assignDisabled} onClick={() => preference.teamId != null && onAssignTeam?.(preference.teamId)}>
            Switch to {preference.teamName}
          </button>
        )}
      </div>
    )}
    <div className="bcr-wish-row bcr-preferred-team" data-different={different ? "true" : undefined}>
      <small className="bcr-v10-label">Preferred</small>
      <div className="bcr-wish-items">
        {query.isLoading && <span className="bcr-wish-none">Loading…</span>}
        {preference && (
          <span className="bcr-wish-chip" data-kind="preferred">
            <span className="bcr-wish-icon" aria-hidden="true">★</span>
            <Face name={preference.teamName} avatar={avatar} />
            <strong>{preference.teamName}</strong>
            <button type="button" aria-label="Clear preferred team" disabled={save.isPending}
              onClick={() => save.mutate({ bookingId, teamId: null })}>×</button>
          </span>
        )}
        {!query.isLoading && !preference && (
          <AddMenu label="Add preferred team" teams={teams} avatar={avatar} disabled={save.isPending}
            notes={team => ({ note: avoided.some(one => one.teamId === team.id) ? "Don't send" : onCleaning(team) })}
            onPick={teamId => save.mutate({ bookingId, teamId })} />
        )}
        {preference && <WhyLine wish={preference} />}
      </div>
    </div>
    {/* Don't-send teams (owner, 2026-12-25: "don't send that team again"). */}
    <div className="bcr-wish-row bcr-dont-send" data-different={sendingAvoided ? "true" : undefined}>
      <small className="bcr-v10-label">Don't send</small>
      <div className="bcr-wish-items">
        {query.isLoading && <span className="bcr-wish-none">Loading…</span>}
        {avoided.map(one => (
          <span key={one.teamId ?? one.teamName} className="bcr-wish-chip bcr-dont-send-team" data-kind="avoid"
            data-assigned={one.teamId === assignedTeamId ? "true" : undefined}>
            <span className="bcr-wish-icon" aria-hidden="true">⊘</span>
            <Face name={one.teamName} avatar={avatar} />
            <strong>{one.teamName}</strong>
            <button type="button" aria-label={`Take ${one.teamName} off don't send`} disabled={saveAvoid.isPending}
              onClick={() => one.teamId != null && saveAvoid.mutate({ bookingId, teamId: one.teamId, avoid: false })}>×</button>
          </span>
        ))}
        {!query.isLoading && (
          <AddMenu label="Add team" teams={teams.filter(team => !avoided.some(one => one.teamId === team.id))} avatar={avatar}
            disabled={saveAvoid.isPending}
            notes={team => (team.id === preference?.teamId ? { note: "Preferred", off: true } : { note: onCleaning(team) })}
            onPick={teamId => saveAvoid.mutate({ bookingId, teamId, avoid: true })} />
        )}
        {avoided.map(one => <WhyLine key={`why-${one.teamId ?? one.teamName}`} wish={one} named={avoided.length > 1} />)}
      </div>
    </div>
    </>
  );
}
