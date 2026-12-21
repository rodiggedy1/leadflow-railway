/**
 * Which pages each board's AI teammates can read (owner-approved 2026-12-21: "i need the agents to have full read access
 * to all the pages that are useful for what they are looking for", "also the pages like payroll etc depending on the
 * agent's board access", and "give them all acceess to Bookings, Customers, Inbox, Calls, Emails").
 *
 * Only READ tools are gated by page. Every action (texting, booking, changing a booking, calls, tasks, notes, reminders,
 * timers, plans, PDFs, posting on a board) stays available to every teammate exactly as before: the owner asked for read
 * access by board, not for new limits on what agents can do.
 *
 * A tool that is not on the board's pages is left out of the teammate's tool list, and if it is asked for anyway the
 * answer is "not available on this board" (never an error that stops the reply).
 */

export const PAGES = ["bookings", "customers", "inbox", "calls", "emails", "leads", "metrics", "schedule", "payments", "payroll", "hiring", "team", "quality"] as const;
export type Page = (typeof PAGES)[number];

/** How each page is named to the AI and to people. */
export const PAGE_LABELS: Readonly<Record<Page, string>> = {
  bookings: "Bookings (Booking CRM)", customers: "Customers", inbox: "Inbox (texts)", calls: "Calls", emails: "Emails",
  leads: "Leads", metrics: "Metrics", schedule: "Schedule and team availability", payments: "Invoices and payment checks",
  payroll: "Payroll", hiring: "Hiring", team: "Team members", quality: "Ratings and quality",
};

/** Every board reads these (owner, 2026-12-21: "give them all acceess to Bookings, Customers, Inbox, Calls, Emails"). */
export const EVERY_BOARD_PAGES: readonly Page[] = ["bookings", "customers", "inbox", "calls", "emails"];

/** The pages each board reads on top of EVERY_BOARD_PAGES, by chat channel (shared/boardTeams.ts). Command Chat: all. */
export const BOARD_EXTRA_PAGES: Readonly<Record<string, readonly Page[]>> = {
  command: PAGES,
  sales: ["leads", "metrics"],
  renewals: ["schedule", "metrics"],
  payments: ["payments", "payroll"],
  schedule: ["schedule"],
  "same-day-operations": ["schedule"],
  office: ["schedule", "quality"],
  "outbound-sales": ["hiring", "payroll", "team"],
  announcements: ["metrics", "schedule"],
};

/** The pages a board's teammates read. An unknown board gets only the pages every board has. */
export function boardPages(channel: string | null | undefined): Page[] {
  const extra = BOARD_EXTRA_PAGES[channel ?? "command"] ?? [];
  return PAGES.filter((page) => EVERY_BOARD_PAGES.includes(page) || extra.includes(page));
}

/**
 * The page behind each read tool. Tools not listed are not gated (actions, and the lookups that actions need: find_team,
 * find_team_member, open_tasks, get_price, plans, duties, timers, board history and the rest).
 * read_customer is the customer's whole file (texts, calls, emails, bookings): every board has all of those pages.
 */
export const READ_TOOL_PAGES: Readonly<Record<string, Page>> = {
  find_customer: "customers",
  read_customer: "customers",
  upcoming_visits: "customers",
  bookings_report: "bookings",
  metrics_report: "metrics",
  schedule_for_day: "schedule",
  team_availability: "schedule",
  sales_check: "leads",
  payments_check: "payments",
  quality_check: "quality",
  ratings: "quality",
};

/** hr_check covers two pages: its hiring checks are the Hiring page, its payroll checks the Payroll page. */
export const HIRING_CHECKS = ["new_applications", "waiting_on_decision", "interviews_scheduled", "stuck_applicants", "missing_requirements", "hiring_numbers"] as const;
export const PAYROLL_CHECKS = ["unpaid_cleanings", "zero_pay", "pay_adjustments", "pay_percent_changes", "pay_totals", "pay_changed_after_done"] as const;

/** The hr_check checks a board may run (empty: none, so the tool is left out). */
export function allowedHrChecks(pages: readonly Page[]): string[] {
  return [...(pages.includes("hiring") ? HIRING_CHECKS : []), ...(pages.includes("payroll") ? PAYROLL_CHECKS : [])];
}

export function toolAllowed(tool: string, pages: readonly Page[]): boolean {
  if (tool === "hr_check") return allowedHrChecks(pages).length > 0;
  const page = READ_TOOL_PAGES[tool];
  return !page || pages.includes(page);
}

/** The board's tool list: read tools for pages it doesn't have are left out; hr_check keeps only the checks it may run. */
export function toolsForBoard<T extends { name: string; description?: string; input_schema: unknown }>(definitions: readonly T[], pages: readonly Page[]): T[] {
  const hr = allowedHrChecks(pages);
  const all = HIRING_CHECKS.length + PAYROLL_CHECKS.length;
  return definitions.filter((tool) => toolAllowed(tool.name, pages)).map((tool) => {
    if (tool.name !== "hr_check" || hr.length === all) return tool;
    const schema = tool.input_schema as { properties?: { checks?: { items?: Record<string, unknown>; description?: string } } };
    const checks = schema.properties?.checks;
    const onlyPayroll = !pages.includes("hiring");
    const note = onlyPayroll ? "On this board only the payroll checks are available." : "On this board only the hiring checks are available.";
    return { ...tool, description: `${tool.description ?? ""} ${note}`.trim(),
      input_schema: { ...schema, properties: { ...schema.properties, checks: { ...checks, items: { ...checks?.items, enum: hr },
        description: `Which checks to run. Empty or left out: all ${hr.length} available here.` } } } } as T;
  });
}

/** The answer when a tool for a page this board doesn't read is asked for anyway. */
export function notOnBoard(tool: string, pages: readonly Page[]): { error: string } {
  const page = tool === "hr_check" ? null : READ_TOOL_PAGES[tool];
  const what = page ? PAGE_LABELS[page] : "That";
  return { error: `${what} isn't available on this board. This board reads: ${pages.map((one) => PAGE_LABELS[one]).join(", ")}. Say so, and that someone on Command Chat (Maya) can look it up.` };
}

/** One line for the teammate's instructions: what they can read here. */
export function pagesLine(channel: string | null | undefined): string {
  const pages = boardPages(channel);
  if (pages.length === PAGES.length) return "You can read every page in LeadFlow with your lookups.";
  return `The pages you can read on this board with your lookups: ${pages.map((page) => PAGE_LABELS[page]).join(", ")}. For anything else, say it isn't on this board and that Maya in Command Chat can look it up.`;
}
