// Baseboard Emails page (owner, 2026-12-17): route, sidebar link, filters, paging, scoped styles. Offline, no data.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BB_NAV_ITEMS } from "../client/src/baseboard/shellModel";
import { emailFilterMatches, emailInitials, emailWaitingOnCustomer } from "../client/src/baseboard/emailList";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const APP = read("client/src/App.tsx");
const PAGE = read("client/src/pages/BaseboardEmails.tsx");
const CSS = read("client/src/baseboard/baseboard-emails.css");

describe("Baseboard Emails — page", () => {
  it("has its own route; the old Emails page keeps its route", () => {
    // Smooth pages (2026-12-21): the page loads ahead of time; the same page file, through boardNav.ts.
    expect(APP).toContain('const BaseboardEmails = SidebarEmailsPage; // smooth pages: loads ahead of time (boardNav.ts)');
    expect(readFileSync(new URL("../client/src/baseboard/boardNav.ts", import.meta.url), "utf8")).toContain('export const SidebarEmailsPage = preloadableLazy(() => import("@/pages/BaseboardEmails"));');
    expect(APP).toContain('<Route path={"/admin/emails-board"} component={BaseboardEmails} />');
    expect(APP).toContain('<Route path={"/admin/emails"} component={AdminEmailsExactLiveRoute} />');
  });

  it("the sidebar's Emails link opens the new page", () => {
    expect(BB_NAV_ITEMS.find((item) => item.key === "emails")?.href).toBe("/admin/emails-board");
  });

  it("the page itself only reads; sending and resolving happen in Command chat's own panel", () => {
    expect(PAGE).not.toContain("useMutation");
    expect(PAGE).not.toMatch(/\.mutate(Async)?\(/);
    const queries = [...PAGE.matchAll(/trpc\.([\w.]+)\.useQuery\(/g)].map((m) => m[1]).sort();
    expect(queries).toEqual(["agents.me", "opsChat.listEmailInboxThreads"]);
  });

  it("shows 50 emails at a time and says how many there are", () => {
    expect(PAGE).toContain("export const EMAILS_PAGE_SIZE = 50;");
    expect(PAGE).toContain("const shown = visible.slice(0, shownCount);");
    expect(PAGE).toContain("Showing {shown.length.toLocaleString()} of {visible.length.toLocaleString()} emails");
    expect(PAGE).toContain("Emails could not be loaded.");
  });

  it("filters: Needs reply and Sent use the email workspace's rule for who sent the latest email", () => {
    const inbox = "office@example.com";
    const customer = { senderEmail: "pat@example.com", isUnread: true };
    const ours = { senderEmail: "Office@Example.com", isUnread: false };
    expect(emailWaitingOnCustomer(ours, inbox)).toBe(true);
    expect(emailWaitingOnCustomer(customer, inbox)).toBe(false);
    expect(emailWaitingOnCustomer(ours, "")).toBe(false);
    expect(emailFilterMatches(customer, "Needs reply", inbox)).toBe(true);
    expect(emailFilterMatches(ours, "Needs reply", inbox)).toBe(false);
    expect(emailFilterMatches(ours, "Sent", inbox)).toBe(true);
    expect(emailFilterMatches(customer, "Unread", inbox)).toBe(true);
    expect(emailFilterMatches(ours, "Unread", inbox)).toBe(false);
    expect(emailFilterMatches(ours, "All", inbox)).toBe(true);
    // Same rule as laneFor in CommandChatEmailDetail.tsx.
    expect(read("client/src/pages/CommandChatEmailDetail.tsx")).toContain("const isOutbound = Boolean(inboxEmail) && thread.senderEmail?.toLowerCase() === inboxEmail;");
  });

  it("initials for the round picture", () => {
    expect(emailInitials("Jamie Rivera")).toBe("JR");
    expect(emailInitials("pat@example.com")).toBe("P");
    expect(emailInitials("")).toBe("?");
  });

  it("keeps every style inside the Baseboard root, so Command chat keeps its own look", () => {
    const selectors = CSS.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((block) => block.split("{")[0]).join(",")
      .split(",").map((part) => part.trim()).filter((part) => part && !part.startsWith("@media"));
    expect(selectors.length).toBeGreaterThan(60);
    for (const selector of selectors) expect(selector, selector).toMatch(/^\.bb-root \.bb-emails/);
  });
});
