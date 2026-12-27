// An AI teammate's board post in parts (owner-approved demo "agent posts and threads", 2026-12-27): the headline, the
// booking facts as a grid, and a yellow "Needs you" box. A tapped answer posts it as a reply in the thread ("@Maya Assign
// Rosa Lima"), so the teammate does it with their usual tools; "Open booking" opens the booking, where a person edits it.
// Display only: nothing here changes anything by itself (./agentPostModel).
import React, { useState, type ReactNode } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { answerText, bookingLink, paragraphs, type PostParts } from "./agentPostModel";
import "./agent-actions.css";

type Props = {
  parts: PostParts;
  agent: string;
  /** Draws a paragraph of the agent's words (mentions as chips, links), as the page draws message text. */
  renderText: (text: string) => ReactNode;
  /** Posts a tapped answer in the post's thread. Without it (nowhere to post), the answers show without buttons. */
  onAnswer?: ((text: string) => Promise<void> | void) | null;
};

export function AgentPostBody({ parts, agent, renderText, onAnswer }: Props) {
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answer = async (choice: string) => {
    if (!onAnswer || busy) return;
    setBusy(true);
    try { await onAnswer(answerText(agent, choice)); setSent(choice); } finally { setBusy(false); }
  };
  return <div className="bb-post">
    {parts.headline ? <div className="bb-post-headline">{renderText(parts.headline)}</div> : null}
    {parts.facts.length ? <dl className="bb-post-facts">{parts.facts.map((fact, index) => <div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl> : null}
    {parts.needs.length ? <section className="bb-post-needs" aria-label="Needs you">
      <header><AlertTriangle aria-hidden="true" />Needs you · {parts.needs.length}</header>
      <ol>{parts.needs.map((need, index) => <li key={index}>
        <strong>{need.title}</strong>
        {need.detail ? <p>{renderText(need.detail)}</p> : null}
        {need.answers.length || need.bookingId ? <div className="bb-post-actions">
          {need.bookingId ? <a className="bb-post-btn is-dark" href={bookingLink(need.bookingId)}>Open booking<ExternalLink aria-hidden="true" /></a> : null}
          {onAnswer ? need.answers.map((choice, at) => <button type="button" key={choice} disabled={busy || sent !== null}
            className={`bb-post-btn${at === 0 && !need.bookingId ? " is-dark" : ""}${sent === choice ? " is-sent" : ""}`} onClick={() => void answer(choice)}>{choice}</button>) : null}
        </div> : null}
      </li>)}</ol>
      {sent ? <p className="bb-post-sent">You answered “{sent}”. {agent} will pick it up in the thread.</p> : null}
    </section> : null}
    {parts.rest ? paragraphs(parts.rest).map((text, index) => <p key={index} className="bb-post-para">{renderText(text)}</p>) : null}
  </div>;
}
