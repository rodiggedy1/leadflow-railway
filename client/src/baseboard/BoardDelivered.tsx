// Baseboard board feed (owner, 2026-12-18): every automated card arrives as a message from an AI employee (photo, name,
// time and one plain line), and customer and team messages arrive as that person, with a clean card underneath.
// Display only: the cards inside keep every button and action they had. Used only on the Baseboard board (light look);
// Command Chat keeps its own feed.
import type { ReactNode } from "react";
import maya from "@/assets/baseboard-home/maya.jpg";
import felix from "@/assets/baseboard-home/felix.jpg";
import mabel from "@/assets/baseboard-home/mabel.jpg";

/** The prototype's AI employees: Maya (customer success), Felix (operations), Mabel (invoicing). */
export const BOARD_PERSONAS = {
  maya: { name: "Maya", photo: maya },
  felix: { name: "Felix", photo: felix },
  mabel: { name: "Mabel", photo: mabel },
} as const;

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";

export function feedTime(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function BoardDelivered({ name, photo = null, time, line, children, className = "", person = false, tag = null }: {
  name: string; photo?: string | null; time: string; line?: ReactNode; children?: ReactNode; className?: string;
  /** A real person (staff, customer, team): round photo. AI teammates keep the rounded square (owner, 2026-12-18). */
  person?: boolean;
  /** A small tag after the name, e.g. "Text" on a team's text (owner-approved 2026-12-19). */
  tag?: ReactNode;
}) {
  return <article className={`bb-delivered${person ? " is-person" : ""}${className ? ` ${className}` : ""}`}>
    <span className="bb-delivered-avatar" aria-hidden="true">{initialsOf(name)}{photo ? <img src={photo} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} /> : null}</span>
    <div className="bb-delivered-body">
      <div className="bb-delivered-meta"><strong>{name}</strong>{tag}<time>{time}</time></div>
      {line ? <p className="bb-delivered-line">{line}</p> : null}
      {children}
    </div>
  </article>;
}
