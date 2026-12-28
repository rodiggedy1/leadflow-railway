/**
 * "Maya is building the board…" (owner, 2026-12-26): what the Leads and Today's jobs cards show under the agent's reply
 * until their data arrives, so the reply's sentence never sits there alone. The same frame as the finished card (header,
 * soft placeholder rows) with a short line saying which teammate is building it. Display only.
 */
import React from "react";
import "./todays-jobs.css";

export function BoardBuilding({ agent, title, icon, what }: { agent?: string | null; title: string; icon: React.ReactNode; what: string }) {
  const who = agent && agent.trim() ? agent.trim().split(/\s+/)[0] : "Maya";
  return <section className="tj-card tj-building" aria-label={`${title}: ${who} is building it`} aria-busy="true">
    <header className="tj-head">
      <span className="tj-head-icon" aria-hidden="true">{icon}</span>
      <div className="tj-head-text"><h3>{title}</h3><p role="status"><span className="tj-dots" aria-hidden="true"><i /><i /><i /></span>{who} is building the board · {what}</p></div>
    </header>
    <div className="tj-skel" aria-hidden="true">
      <span className="tj-skel-line is-wide" />
      <span className="tj-skel-line" />
      <div className="tj-skel-cols">{[0, 1, 2, 3, 4].map((n) => <span key={n} className="tj-skel-box" style={{ animationDelay: `${n * 90}ms` }} />)}</div>
    </div>
  </section>;
}
