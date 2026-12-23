// Under an AI teammate's message (owner-approved 2026-12-23): what they actually did, one line each, and the exact words of
// any text, email or portal answer they sent. Display only (./agentActionLinesModel).
import React from "react";
import { AlertCircle, Check } from "lucide-react";
import { actionLines, chatWrapUp } from "./agentActionLinesModel";
import { WrapUpLine } from "./CardFold";
import "./agent-actions.css";

export function AgentActionLines({ metadata, author, repliedAt = null }: { metadata: string | null | undefined; author?: string; repliedAt?: number | null }) {
  const lines = actionLines(metadata);
  if (!lines.length) return null;
  // Done, nothing left over: the green line closes it, like the demo (owner-approved 2026-12-23).
  const wrap = author ? chatWrapUp(metadata, author, repliedAt) : null;
  // A text, email or portal answer shows as the words themselves in a quote, captioned with who it went to (owner's pick,
  // 2026-12-23); everything else is a soft grey line with a check.
  return <><div className="bb-act-lines">{lines.map((line, index) => line.quote
    // The caption is left off when the green line below already says it ("Texted Theo" once, not twice).
    ? <blockquote key={index} className="bb-act-quote">{line.quote}{wrap?.summary?.startsWith(line.text) ? null : <small>{line.text}</small>}</blockquote>
    : <div key={index} className={`bb-act${line.failed ? " is-failed" : ""}`}>
      <div className="bb-act-line">{line.failed ? <AlertCircle aria-hidden="true" /> : <Check aria-hidden="true" />}
        <span>{line.text}{line.detail ? <small> · {line.detail}</small> : null}</span></div>
    </div>)}</div>
    {wrap ? <div className="bb-thread-wrapup bb-chat-wrapup"><WrapUpLine info={wrap} /></div> : null}</>;
}
