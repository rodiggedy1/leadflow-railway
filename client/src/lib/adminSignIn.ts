// One sign-in page for the admin site (owner, 2026-12-25: "i need one login page for all signed out people", "one path
// like a worldclass site"). Anyone signed out on an /admin or /agent page goes to /admin/sign-in and, once signed in,
// straight back to the page they were opening. The cleaner portal and customer pages are not part of this.

export const SIGN_IN_PATH = "/admin/sign-in";
// Where people land after signing in (owner, 2026-12-25: "they should land in command board not home").
export const ADMIN_LANDING_PATH = "/admin/boards/mib-command";
// After sign-in with no page in mind, go to /admin: it sends people to the Command board, or, for staff whose page
// permissions leave out the AI Center, to the first page they are allowed to see (the existing page guard, as before).
export const ADMIN_ENTRY_PATH = "/admin";

const underPrefix = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** True for pages of the main admin site that need a staff sign-in (not the sign-in page itself). */
export function isAdminSitePath(pathname: string): boolean {
  if (underPrefix(pathname, SIGN_IN_PATH)) return false;
  return underPrefix(pathname, "/admin") || underPrefix(pathname, "/agent");
}

/**
 * Where to go after signing in. Only a page of the admin site on this same website is accepted; anything else
 * (another website, "//host", a backslash trick, the sign-in page itself) falls back to /admin (the Command board).
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || raw.length > 2000) return ADMIN_ENTRY_PATH;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\u0000-\u001f]/.test(raw)) return ADMIN_ENTRY_PATH;
  let url: URL;
  try {
    url = new URL(raw, "https://leadflow.invalid");
  } catch {
    return ADMIN_ENTRY_PATH;
  }
  if (url.origin !== "https://leadflow.invalid" || !isAdminSitePath(url.pathname)) return ADMIN_ENTRY_PATH;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in page address that brings the person back to `current` (path + query) afterwards. */
export function signInHref(current: string): string {
  const next = safeNextPath(current);
  return next === ADMIN_ENTRY_PATH ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`;
}

/** Signed out only when both existing "who am I" checks (staff login, Manus owner login) answered and neither found a session. */
export function isSignedOut(agent: { isSuccess: boolean; data: unknown }, owner: { isSuccess: boolean; data: unknown }): boolean {
  return agent.isSuccess && !agent.data && owner.isSuccess && !owner.data;
}
