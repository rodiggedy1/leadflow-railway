// The new salesperson's switch card (owner-approved 2026-12-15): the real component rendered offline (fake tRPC, no network).
// It reads and saves through the admin-staff calls, shows OFF by default, and tells non-admins they can't change it.
import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).React = React;

const h = vi.hoisted(() => ({ state: { data: undefined as undefined | { enabled: boolean; testPhones?: string }, isLoading: false, isError: false }, saved: [] as unknown[] }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ settings: { salesAgentSwitch: { invalidate: async () => {} } } }),
  settings: {
    salesAgentSwitch: { useQuery: () => h.state },
    setSalesAgentSwitch: { useMutation: () => ({ mutate: (input: unknown) => h.saved.push(input), isPending: false, error: null }) },
    setSalesAgentTestPhones: { useMutation: () => ({ mutate: (input: unknown) => h.saved.push(input), isPending: false, error: null }) },
    setSalesAgentModel: { useMutation: () => ({ mutate: (input: unknown) => h.saved.push(input), isPending: false, error: null }) },
  },
} }));

const render = async () => {
  const { SalesAgentSwitchLive } = await import("../../../client/src/pages/SettingsExactLive");
  return renderToStaticMarkup(React.createElement(SalesAgentSwitchLive));
};

describe("Settings > General: the AI salesperson card", () => {
  it("shows the switch OFF when it is off (the default)", async () => {
    h.state = { data: { enabled: false }, isLoading: false, isError: false };
    const html = await render();
    expect(html).toContain("AI salesperson");
    expect(html).toContain("AI: new salesperson for new customers");
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Disabled");
  });
  it("shows it ON when it is on", async () => {
    h.state = { data: { enabled: true }, isLoading: false, isError: false };
    const html = await render();
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Enabled");
  });
  it("non-admin staff see that only admin staff can change it (no switch)", async () => {
    h.state = { data: undefined, isLoading: false, isError: true };
    const html = await render();
    expect(html).toContain("Only admin staff can view or change this setting.");
    expect(html).not.toContain("aria-pressed");
  });
  it("test numbers: empty means every new customer; listed numbers are shown (owner-approved 2026-12-15)", async () => {
    h.state = { data: { enabled: true, testPhones: "" }, isLoading: false, isError: false };
    let html = await render();
    expect(html).toContain("Test numbers only");
    expect(html).toContain("Empty: every new customer gets the AI salesperson while it&#x27;s on.");
    h.state = { data: { enabled: true, testPhones: "(302) 555-0101" }, isLoading: false, isError: false };
    html = await render();
    expect(html).toContain("Only these numbers get the AI salesperson: (302) 555-0101. Everyone else stays with the existing AI.");
    expect(html).toContain('value="(302) 555-0101"');
  });
});
