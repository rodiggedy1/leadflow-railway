// Owner, 2026-12-27: "the entire ui for the preferred not preferred section is bad and also looks weird when it has a do not send person
// chosen". Approved demo ("Build it"): one row each with chips, a dashed "+ Add" menu with search, the source line under the chips, a tag
// next to the team's name, and a red / amber bar under the team when the team on the cleaning clashes. Same saves as before.
// Offline, invented data only.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state: { data: any; isLoading: boolean; saved: any[]; avoidSaved: any[] } = { data: null, isLoading: false, saved: [], avoidSaved: [] };
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ teamPreferences: { forBooking: { invalidate: () => undefined } } }),
    teamPreferences: {
      forBooking: { useQuery: () => ({ data: state.data, isLoading: state.isLoading }) },
      setForBooking: { useMutation: () => ({ mutate: (input: any) => state.saved.push(input), isPending: false }) },
      setAvoidForBooking: { useMutation: () => ({ mutate: (input: any) => state.avoidSaved.push(input), isPending: false }) },
    },
  },
}));

import { BookingPreferredTeam, BookingTeamWishTag } from "../client/src/components/BookingPreferredTeam";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const TEAMS = [{ id: 1, name: "Rosa Delgado" }, { id: 2, name: "Ana Torres" }, { id: 3, name: "Lucia Vega" }];
const at = (day: string) => new Date(`${day}T12:00:00`).getTime();
const wish = (teamId: number, teamName: string, source: string, setBy: string, day: string, quote: string | null = null) =>
  ({ teamId, teamName, source, setBy, createdAtMs: at(day), quote });
const html = (assignedTeamId: number | null, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(React.createElement(BookingPreferredTeam, { bookingId: 7, assignedTeamId, teams: TEAMS, onAssignTeam: () => undefined, ...extra }));
const tag = (assignedTeamId: number | null) => renderToStaticMarkup(React.createElement(BookingTeamWishTag, { bookingId: 7, assignedTeamId }));

beforeEach(() => { state.data = { preference: null, avoided: [] }; state.isLoading = false; state.saved = []; state.avoidSaved = []; });

describe("team section: nothing set", () => {
  it("shows the two rows with only the dashed add buttons, no warning bar and no tag", () => {
    const out = html(1);
    expect(out).toContain(">Preferred</small>");
    expect(out).toContain(">Don&#x27;t send</small>");
    expect(out).toContain("Add preferred team");
    expect(out).toContain("Add team");
    expect(out).not.toContain("bcr-wish-alert");
    expect(out).not.toContain("bcr-wish-chip");
    expect(tag(1)).toBe("");
  });
  it("the old cut-off dropdowns are gone", () => {
    const out = html(1);
    expect(out).not.toContain("<select");
    expect(out).not.toContain("Set preferred team");
  });
});

describe("team section: a preferred team", () => {
  it("on this cleaning: a green chip with the customer's words, a ★ Preferred tag, no bar", () => {
    state.data = { preference: wish(1, "Rosa Delgado", "customer_text", "Maya", "2026-12-24", "Please send Rosa's team again"), avoided: [] };
    const out = html(1);
    expect(out).toContain('data-kind="preferred"');
    expect(out).toContain("Rosa Delgado");
    expect(out).toContain("From the customer&#x27;s text · Dec 24");
    expect(out).toContain("<q>Please send Rosa&#x27;s team again</q>");
    expect(out).toContain('aria-label="Clear preferred team"');
    expect(out).not.toContain("Add preferred team");
    expect(out).not.toContain("bcr-wish-alert");
    expect(tag(1)).toContain("★ Preferred");
  });
  it("a different team on the cleaning: an amber bar with Switch to the preferred team", () => {
    state.data = { preference: wish(1, "Rosa Delgado", "staff", "Office", "2026-12-20"), avoided: [] };
    const out = html(3);
    expect(out).toContain('data-tone="warn"');
    expect(out).toContain("The customer prefers Rosa Delgado.");
    expect(out).toContain("Switch to Rosa Delgado");
    expect(out).toContain("Set by Office · Dec 20");
    expect(tag(3)).toBe("");
  });
  it("no Switch button when the preferred team is not an active team or there is nothing to switch with", () => {
    state.data = { preference: wish(9, "Old Team", "staff", "Office", "2026-12-20"), avoided: [] };
    expect(html(3)).not.toContain("Switch to");
    state.data = { preference: wish(1, "Rosa Delgado", "staff", "Office", "2026-12-20"), avoided: [] };
    expect(html(3, { onAssignTeam: undefined })).not.toContain("Switch to");
  });
});

describe("team section: don't-send teams", () => {
  it("the team on the cleaning is a don't-send team: red bar with Change team, red tag, red chips, each team's source line", () => {
    state.data = {
      preference: null,
      avoided: [wish(2, "Ana Torres", "customer_text", "Maya", "2026-12-26", "Please don't send that team again"), wish(3, "Lucia Vega", "staff", "Office", "2026-11-30")],
    };
    const out = html(2);
    expect(out).toContain('data-tone="bad"');
    expect(out).toContain("The customer asked us not to send Ana Torres.");
    expect(out).toContain(">Change team</button>");
    expect(out.match(/data-kind="avoid"/g)).toHaveLength(2);
    expect(out).toContain('aria-label="Take Ana Torres off don&#x27;t send"');
    expect(out).toContain("<b>Ana Torres</b> · from the customer&#x27;s text · Dec 26");
    expect(out).toContain("<b>Lucia Vega</b> · set by Office · Nov 30");
    expect(tag(2)).toContain("⊘ Don&#x27;t send");
  });
  it("set by the office: the bar does not say the customer asked", () => {
    state.data = { preference: null, avoided: [wish(2, "Ana Torres", "staff", "Office", "2026-12-26")] };
    const out = html(2);
    expect(out).toContain("Ana Torres is on this customer&#x27;s don&#x27;t-send list.");
    expect(out).not.toContain("The customer asked");
  });
  it("a don't-send team that is not on the cleaning: chips only, no bar, no tag", () => {
    state.data = { preference: null, avoided: [wish(3, "Lucia Vega", "staff", "Office", "2026-11-30")] };
    const out = html(1);
    expect(out).not.toContain("bcr-wish-alert");
    expect(out).toContain("Lucia Vega");
    expect(out).toContain("Set by Office · Nov 30");
    expect(tag(1)).toBe("");
  });
});

describe("team section: wiring", () => {
  it("still uses the same three requests and saves; the drawer passes the team picker's own save to Switch", () => {
    const source = read("client/src/components/BookingPreferredTeam.tsx");
    expect(source).toContain("trpc.teamPreferences.forBooking.useQuery({ bookingId }");
    expect(source).toContain("save.mutate({ bookingId, teamId: null })");
    expect(source).toContain("save.mutate({ bookingId, teamId })");
    expect(source).toContain("saveAvoid.mutate({ bookingId, teamId: one.teamId, avoid: false })");
    expect(source).toContain("saveAvoid.mutate({ bookingId, teamId, avoid: true })");
    const drawer = read("client/src/pages/BookingsCRMExactLive.tsx");
    expect(drawer).toContain("onAssignTeam={teamId => model.assignActiveBookingTeam(teamId)}");
    expect(drawer).toContain("<BookingTeamWishTag bookingId={active.id} assignedTeamId={active.assignedTeamId ?? null} />");
  });
  it("Change team opens the same team picker above (it never moves a visit by itself)", () => {
    const source = read("client/src/components/BookingPreferredTeam.tsx");
    expect(source).toContain('select[aria-label="Assign cleaning team"]');
    expect(source).toContain("picker.showPicker?.()");
  });
  it("while loading: no add buttons yet", () => {
    state.isLoading = true; state.data = undefined;
    const out = html(1);
    expect(out).toContain("Loading…");
    expect(out).not.toContain("bcr-wish-add");
  });
});
