// One sign-in page for the admin site (owner, 2026-12-25). On any /admin or /agent page, a person who is not signed in
// is sent to /admin/sign-in, which brings them back to the same page afterwards. Signed-in people see no delay: the page
// shows at once and this only acts once the existing "who am I" checks say nobody is signed in. Someone signed in with
// the Manus owner login counts as signed in (Manus keeps working unchanged). A failed check (network) never sends anyone
// away. Every other page (cleaner portal, customer pages, booking) is untouched.
import { useEffect, type ReactNode } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { isAdminSitePath, isSignedOut, signInHref } from "@/lib/adminSignIn";

export default function AdminSignInGate({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const adminSite = isAdminSitePath(location);
  const agent = trpc.agents.me.useQuery(undefined, { enabled: adminSite, retry: false });
  const owner = trpc.auth.me.useQuery(undefined, { enabled: adminSite, retry: false, refetchOnWindowFocus: false });
  const signedOut = adminSite && isSignedOut(agent, owner);
  useEffect(() => {
    if (signedOut) window.location.replace(signInHref(`${window.location.pathname}${window.location.search}${window.location.hash}`));
  }, [signedOut]);
  if (signedOut) return null;
  return <>{children}</>;
}
