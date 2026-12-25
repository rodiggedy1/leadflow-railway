/**
 * Opens the right-hand Leads column (owner, 2026-12-24: "+N more" on the "Leads right now" card opens the lead column,
 * not the Leads page). Provided by BbShell; null outside it (the card then links to the Leads page as before).
 */
import { createContext } from "react";

export const LeadsColumnOpener = createContext<(() => void) | null>(null);
