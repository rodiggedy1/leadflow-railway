// The one sign-in page for the admin site (owner, 2026-12-25: "i need one login page for all signed out people").
// Same email + password check as before (POST /api/agents/login, unchanged); afterwards the person goes back to the page
// they were opening, or to the Command board. Page permissions are still applied by the existing page guard there.
import { useEffect, useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc";
import { safeNextPath } from "@/lib/adminSignIn";
import "./admin-sign-in.css";

export default function AdminSignIn() {
  const next = safeNextPath(new URLSearchParams(window.location.search).get("next"));
  const agent = trpc.agents.me.useQuery(undefined, { retry: false });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  // Already signed in: go straight on.
  useEffect(() => {
    if (agent.data) window.location.replace(next);
  }, [agent.data, next]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/agents/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) {
        setError(result.error || "Sign in failed. Please try again.");
        setPending(false);
        return;
      }
      window.location.replace(next);
    } catch {
      setError("Sign in failed. Please check your connection and try again.");
      setPending(false);
    }
  };

  return (
    <main className="asi-page">
      <form className="asi-card" onSubmit={submit} noValidate>
        <div className="asi-brand"><span className="asi-logo" aria-hidden="true">✣</span> Maids in Black</div>
        <h1>Sign in</h1>
        <p className="asi-sub">Use your LeadFlow email and password.</p>
        <label>Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label>Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <p className="asi-error" role="alert">{error}</p>}
        <button type="submit" disabled={pending || !email.trim() || !password}>{pending ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}
