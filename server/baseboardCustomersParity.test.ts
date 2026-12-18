// Baseboard Customers — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. Fails if a function of the Customer Profile page disappears from the Customers page, or if the
// page stops using the same read-only lookups.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const PAGE = read("client/src/pages/BaseboardCustomers.tsx");
const OLD = read("client/src/pages/CustomerProfileExactLive.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const SECTION = PARITY.slice(PARITY.indexOf("## Customers (`/admin/customers`)"));

const SAME = {
  directory: "trpc.leadflowJobs.customerDirectory.useQuery({ query: ",
  session: "trpc.leadflowJobs.customerConversationSession.useQuery({ phone: requestedPhone }, { enabled: !hasSession && ",
  conversation: "trpc.leads.getCsConversation.useQuery({ sessionId",
  profile: "trpc.leadflowJobs.customerProfile.useQuery({ phone",
  notice: "Continue in the existing SMS workspace to send this reply through its established routing and safeguards.",
  dirError: "Customer records could not be loaded. Try again from this page.",
  noMatch: "No customer records match that search.",
  profileError: "LeadFlow service context could not be loaded for this customer.",
  placeholder: "placeholder=\"Search customer, phone, email, or address\"",
};

const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["Search customers by name, phone, email or address", [[PAGE, SAME.directory], [OLD, SAME.directory], [PAGE, SAME.placeholder], [OLD, SAME.placeholder]]],
  ["Open a customer's profile", [[PAGE, "setLocation(customerHref(customer.phone, customer.name))"], [PAGE, SAME.session], [OLD, SAME.session], [PAGE, SAME.profile], [OLD, SAME.profile]]],
  ["Overview, Bookings, Communication, Payments and My Home tabs", [[PAGE, "{ id: \"overview\", label: \"Overview\" }, { id: \"bookings\", label: \"Bookings\" }, { id: \"messages\", label: \"Communication\" }"], [PAGE, "{ id: \"payments\", label: \"Payments\" }, { id: \"my-home\", label: \"My Home\" }"]]],
  ["Customer messages and recorded calls, with call playback", [[PAGE, SAME.conversation], [OLD, SAME.conversation], [PAGE, "proxyRecordingUrl(call.recordingUrl)"], [OLD, "proxyRecordingUrl(call.recordingUrl)"], [PAGE, "<audio ref={audio} controls"]]],
  ["Reply draft with the \"Continue in the existing SMS workspace\" notice (sends nothing)", [[PAGE, SAME.notice], [OLD, SAME.notice], [PAGE, ">Continue in SMS</button>"]]],
  ["Link to the SMS workspace (now the Baseboard Inbox)", [[PAGE, "const SMS_WORKSPACE_HREF = \"/admin/sms\";"], [PAGE, "href={SMS_WORKSPACE_HREF}>Open Inbox</a>"]]],
  ["Loading and error messages", [[PAGE, SAME.dirError], [OLD, SAME.dirError], [PAGE, SAME.noMatch], [OLD, SAME.noMatch], [PAGE, SAME.profileError], [OLD, SAME.profileError], [PAGE, "Loading customer records…"]]],
  ["Recurring / One-time filter and the three counts", [[PAGE, "matchesCustomerFilter(customer.frequency, filter)"], [PAGE, "<span>Recurring customers</span>"], [PAGE, "<span>Upcoming services</span>"]]],
];

describe("Baseboard Customers — no lost functions (PARITY.md)", () => {
  it("every Kept and Added function in the checklist is there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist and PARITY.md list the same functions", () => {
    const rows = [...SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((match) => match[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("reads only: no data changes on this page", () => {
    expect(PAGE).not.toMatch(/useMutation/);
  });
});
