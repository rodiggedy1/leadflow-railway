/**
 * Names used by speed timing (owner-approved 2027-01-02, speed stage 1), shared by staff browsers and the server so both
 * make the same safe names. A name says which page or button, never whose record: record numbers, links and tokens in an
 * address become ":id", and a button is named only by its tag and a fixed style name from the code.
 */

/** "/admin/bookings/123?x=1" → "/admin/bookings/:id". Only plain lower-case words survive; anything else is ":id". */
export function speedPagePattern(pathname: string): string {
  const path = String(pathname || "/").split(/[?#]/)[0];
  const parts = path.split("/").filter(Boolean).slice(0, 6);
  if (parts.length === 0) return "/";
  return "/" + parts.map(part => (/^[a-z][a-z-]{0,30}$/.test(part) ? part : ":id")).join("/");
}

type ElementLike = {
  tagName?: string;
  className?: unknown;
  closest?: (selector: string) => ElementLike | null;
};

const CLICKABLE = "button, a, [role=button], [role=tab], [role=menuitem], [role=option], input, select, textarea, label, summary";

/** The clicked thing as "tag" or "tag.style-name": no text, no labels, nothing typed. */
export function speedElementName(target: unknown): string {
  const start = target as ElementLike | null;
  if (!start || typeof start.tagName !== "string") return "page";
  const element = (typeof start.closest === "function" ? start.closest(CLICKABLE) : null) ?? start;
  const tag = String(element.tagName || "").toLowerCase();
  if (!/^[a-z][a-z0-9]{0,15}$/.test(tag)) return "page";
  const classes = typeof element.className === "string" ? element.className.split(/\s+/) : [];
  const style = classes.find(name => /^[A-Za-z_-]{3,40}$/.test(name) && name.includes("-"))
    ?? classes.find(name => /^[A-Za-z_-]{3,40}$/.test(name));
  return style ? `${tag}.${style}` : tag;
}

const PROCEDURE = /^[A-Za-z][A-Za-z0-9]{0,60}(?:\.[A-Za-z][A-Za-z0-9]{0,60}){1,3}$/;

/** The request names in a tRPC address ("/api/trpc/a.b,c.d?batch=1" → ["a.b", "c.d"]); anything odd is left out. */
export function speedRequestNames(url: string): string[] {
  const marker = "/api/trpc/";
  const at = String(url || "").indexOf(marker);
  if (at < 0) return [];
  const list = String(url).slice(at + marker.length).split(/[?#]/)[0];
  let decoded = list;
  try {
    decoded = decodeURIComponent(list);
  } catch {
    return [];
  }
  return decoded.split(",").filter(name => PROCEDURE.test(name)).slice(0, 40);
}
