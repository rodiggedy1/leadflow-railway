// Threads only (owner-approved 2026-12-27; "this was supposed to be for threads"): under an AI teammate's thread reply, what
// they actually did as its own short message from them ("Here's everything I've done so far:") with a "Done · N steps" box,
// one line each, and the exact words of any text, email or portal answer they sent. The board feed keeps AgentActionLines.
// Display only (./agentActionLinesModel).
import React, { useState } from "react";
import { AlertCircle, Check } from "lucide-react";
import { actionLines, type ActionLine } from "./agentActionLinesModel";
import { cutNote } from "./agentPostModel";
import { teammatePhoto } from "./boardRoom";
import "./agent-actions.css";
import "./thread-posts.css";

const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(ms));

/** A note longer than a line or so: cut at a whole word, with Show for the rest. */
function Detail({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const note = cutNote(text);
  if (!note.cut || open) return <small>{text}</small>;
  return <small>{note.short} <button type="button" className="bb-done-show" onClick={() => setOpen(true)}>Show</button></small>;
}

function Row({ line }: { line: ActionLine }) {
  return <li className={`bb-done-row${line.failed ? " is-failed" : ""}`}>
    <i aria-hidden="true">{line.failed ? <AlertCircle /> : <Check />}</i>
    <div><span>{line.failed ? <b className="bb-done-failed">Didn't work: </b> : null}{line.text.replace(/^Didn't work: /, "")}</span>
      {line.quote ? <blockquote className="bb-act-quote">{line.quote}</blockquote> : line.detail ? <Detail text={line.detail} /> : null}</div>
  </li>;
}

export function AgentDoneMessage({ metadata, author, repliedAt = null }: { metadata: string | null | undefined; author?: string; repliedAt?: number | null }) {
  const lines = actionLines(metadata, { fullNotes: true });
  if (!lines.length) return null;
  const name = author || "AI teammate";
  const photo = author ? teammatePhoto(author) : null;
  return <div className="bb-done-msg">
    {author ? <header className="bb-done-msg-head">
      <span className="bb-done-msg-face">{photo ? <img src={photo} alt="" /> : name.slice(0, 1)}</span>
      <strong>{name}</strong><em className="bb-ai-tag">AI</em>{repliedAt ? <time>{clock(repliedAt)}</time> : null}
    </header> : null}
    {author ? <p className="bb-done-msg-intro">Here's everything I've done so far:</p> : null}
    <section className="bb-done-box" aria-label="What was done">
      <header><span>Done · {lines.length} step{lines.length === 1 ? "" : "s"}</span>{author ? <em>by {name}</em> : null}</header>
      <ol>{lines.map((line, index) => <Row key={index} line={line} />)}</ol>
    </section>
  </div>;
}
