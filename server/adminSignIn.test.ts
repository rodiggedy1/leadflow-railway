// One sign-in page for the admin site (owner, 2026-12-25). Pure rules + wiring checks; no network, no database.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ADMIN_ENTRY_PATH, ADMIN_LANDING_PATH, SIGN_IN_PATH, isAdminSitePath, isSignedOut, safeNextPath, signInHref,
} from "../client/src/lib/adminSignIn";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("which pages need the admin sign-in", () => {
  it("covers every admin and agent page", () => {
    for (const p of ["/admin", "/admin/", "/admin/home", "/admin/boards/mib-command", "/admin/command-center", "/admin/leads",
      "/admin/command-chat", "/admin/settings", "/agent", "/agent/x"]) expect(isAdminSitePath(p), p).toBe(true);
  });
  it("leaves the cleaner portal, customer pages, booking pages and the sign-in page alone", () => {
    for (const p of ["/", "/portal-v2", "/portal-v2/jobs", "/cleaner", "/cleaner/login", "/my-home", "/book", "/book/abc",
      "/pay/abc", "/invoice/abc", "/administrator", "/agents", "/agentx", SIGN_IN_PATH, `${SIGN_IN_PATH}/x`]) {
      expect(isAdminSitePath(p), p).toBe(false);
    }
  });
});

describe("where people go after signing in", () => {
  it("goes back to the admin page they were opening, query and anchor kept", () => {
    expect(safeNextPath("/admin/leads-board")).toBe("/admin/leads-board");
    expect(safeNextPath("/admin/boards/schedule?card=42#c")).toBe("/admin/boards/schedule?card=42#c");
    expect(safeNextPath("/agent")).toBe("/agent");
  });
  it("with no page in mind goes to /admin (which lands on the Command board)", () => {
    expect(ADMIN_ENTRY_PATH).toBe("/admin");
    expect(ADMIN_LANDING_PATH).toBe("/admin/boards/mib-command");
    for (const raw of [null, undefined, ""]) expect(safeNextPath(raw)).toBe("/admin");
  });
  it("never sends anyone to another website or outside the admin site", () => {
    for (const raw of ["https://evil.example/admin", "//evil.example/admin", "/\\evil.example", "\\\\evil.example",
      "javascript:alert(1)", "/admin\n/x", "admin/home", "/my-home", "/portal-v2", "/", SIGN_IN_PATH,
      `${SIGN_IN_PATH}?next=/admin/home`, `/${"a".repeat(2100)}`]) {
      expect(safeNextPath(raw), raw).toBe("/admin");
    }
  });
  it("builds the sign-in address with the way back", () => {
    expect(signInHref("/admin/leads-board?x=1")).toBe(`${SIGN_IN_PATH}?next=${encodeURIComponent("/admin/leads-board?x=1")}`);
    expect(signInHref("/admin")).toBe(SIGN_IN_PATH);
    expect(signInHref("https://evil.example")).toBe(SIGN_IN_PATH);
  });
});

describe("who counts as signed out", () => {
  const ok = (data: unknown) => ({ isSuccess: true, data });
  const waiting = { isSuccess: false, data: undefined };
  it("only when both logins answered and neither has a session", () => {
    expect(isSignedOut(ok(null), ok(null))).toBe(true);
    expect(isSignedOut(ok({ id: 1 }), ok(null))).toBe(false); // staff login
    expect(isSignedOut(ok(null), ok({ id: 1 }))).toBe(false); // Manus owner login keeps working
    expect(isSignedOut(waiting, ok(null))).toBe(false); // still checking or the check failed: never sent away
    expect(isSignedOut(ok(null), waiting)).toBe(false);
  });
});

describe("wiring", () => {
  const app = read("client/src/App.tsx");
  it("one sign-in page, every route behind the gate, /admin through the existing permission guard", () => {
    expect(app).toContain('<Route path={"/admin/sign-in"} component={AdminSignIn} />');
    expect(app.indexOf("<AdminSignInGate>")).toBeLessThan(app.indexOf("<Switch>"));
    expect(app.indexOf("</Switch>")).toBeLessThan(app.indexOf("</AdminSignInGate>"));
    expect(app).toContain('<Route path={"/admin"} component={AdminEntryRoute} />');
    expect(app).toMatch(/<AdminPageGuard pageId="command-center"><AdminEntryRedirect \/><\/AdminPageGuard>/);
    expect(app.indexOf('path={"/admin/sign-in"}')).toBeLessThan(app.indexOf('path={"/admin"}'));
  });
  it("the sign-in page uses the same login check as before and only safe return addresses", () => {
    const page = read("client/src/pages/AdminSignIn.tsx");
    expect(page).toContain('fetch("/api/agents/login"');
    expect(page).toContain("safeNextPath(");
    expect(page).not.toMatch(/location\.(replace|href)\s*\(?\s*=?\s*new URLSearchParams/);
  });
  it("signing out of the boards goes to the sign-in page", () => {
    expect(read("client/src/baseboard/BbShell.tsx")).toContain("window.location.href = SIGN_IN_PATH;");
  });
  it("the cleaner portal and customer routes are unchanged", () => {
    for (const r of ['<Route path={"/my-home"} component={CustomerPortal} />', '<Route path={"/book/:token"} component={CustomerBookingLinkLive} />']) {
      expect(app).toContain(r);
    }
  });
});

describe("old Command Chat address", () => {
  const app = readFileSync(resolve(__dirname, "../client/src/App.tsx"), "utf8");
  it("sends /admin/command-chat to the Command board, keeping ?thread= and the rest of the address", () => {
    expect(app).toContain('<Route path={"/admin/command-chat"} component={OldCommandChatRedirect} />');
    expect(app).toContain("window.location.replace(`${ADMIN_LANDING_PATH}${window.location.search}${window.location.hash}`)");
    expect(app).not.toContain("component={AdminCommandChatExactLiveRoute}");
  });
});

describe("Command board skips lists it never shows", () => {
  const page = readFileSync(resolve(__dirname, "../client/src/pages/CommandChatExactLive.tsx"), "utf8");
  it("open issues, today's bookings and the email list load only on the old full page, not on boards", () => {
    expect(page).toContain('trpc.opsChat.listIssues.useQuery({ status: "open", limit: 12 }, { enabled: backgroundReady && layout !== "board",');
    expect(page).toMatch(/bookings\.todayStats\.useQuery\(undefined, \{\s*\.\.\.background,\s*enabled: backgroundReady && layout !== "board",/);
    expect(page).toMatch(/listEmailInboxThreads\.useQuery\(\s*undefined,\s*\{ enabled: isAuthenticated && layout !== "board",/);
  });
});
