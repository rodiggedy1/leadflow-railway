// Thin-line icons copied from the Baseboard v33.2 prototype (same paths and stroke widths).
import type { ReactNode } from "react";

export type BbIconName =
  | "inbox" | "leads" | "calls" | "emails" | "schedule" | "bookings" | "invoices" | "payroll"
  | "settings" | "chevrons" | "customers" | "tasks" | "search" | "bell" | "threads";

const NAV_PATHS: Partial<Record<BbIconName, ReactNode>> = {
  inbox: <path d="M4 4h16l2 10v6H2v-6zM2 14h6l2 3h4l2-3h6" />,
  leads: <><circle cx="9" cy="8" r="3" /><path d="M2 21v-3a7 7 0 0 1 14 0v3M19 8v8m-4-4h8" /></>,
  calls: <path d="M5 3h4l2 5-3 2a14 14 0 0 0 6 6l2-3 5 2v4c0 2-2 3-4 2C9 19 5 15 3 7 2 5 3 3 5 3z" />,
  emails: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 6 9 7 9-7" /></>,
  schedule: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4m10-4v4M3 10h18m-13 4h2m4 0h2m-8 3h2" /></>,
  bookings: <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M7 3v5m10-5v5M3 11h18" /></>,
  invoices: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6m-6 4h6m-6 4h3" />,
  threads: <><path d="M4 5h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" /><path d="M19 9h1a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v2l-3-2h-4" /></>,
  payroll: <><rect x="3" y="5" width="18" height="14" rx="3" /><circle cx="12" cy="12" r="3" /><path d="M6 12h1m10 0h1" /></>,
};

export function BbIcon({ name }: { name: BbIconName }) {
  const navPath = NAV_PATHS[name];
  if (navPath) {
    return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{navPath}</svg>;
  }
  const common = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (name) {
    case "settings":
      return <svg {...common}><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.73l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></svg>;
    case "chevrons":
      return <svg {...common} className="bb-chevrons" width="20" height="20"><path d="m8 9 4-4 4 4M8 15l4 4 4-4" /></svg>;
    case "customers":
      return <svg {...common}><rect x="3" y="3" width="18" height="18" rx="4" /><circle cx="12" cy="9" r="3" /><path d="M6.5 17c0-5 11-5 11 0" /></svg>;
    case "tasks":
      return <svg {...common}><rect x="4" y="4" width="16" height="17" rx="3" /><path d="m7 9 1.5 1.5L11 8m2 2h4m-10 5 1.5 1.5L11 14m2 2h4" /></svg>;
    case "search":
      return <svg {...common}><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></svg>;
    case "bell":
      return <svg {...common}><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg>;
    default:
      return null;
  }
}
