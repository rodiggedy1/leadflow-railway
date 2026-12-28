/**
 * Board thread pane (owner-approved 2026-12-23, "more like Hyperagent"): the header with the thread's title, the board,
 * the AI teammates in the thread, Add teammate, a "…" menu and close; the composer's blue @names; the pane's drag handle.
 * Used by the thread panel on the boards only; the Command Chat page keeps its own thread panel.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type TextareaHTMLAttributes } from "react";
import { ArrowLeft, Check, Link2, MoreHorizontal, Pin, PinOff, UserMinus, UserPlus, X } from "lucide-react";
import "./baseboard-thread.css";

export type ThreadTeammate = { name: string; role: string; photo: string };

/** The thread's title: the first line of its first message, without formatting, cut at a word near 70 characters. */
export function threadTitle(body: string | null | undefined, from: string, hasPhotos: boolean) {
  const line = (body ?? "").split("\n").map((part) => part.trim()).find(Boolean) ?? "";
  const plain = line.replace(/\*\*|__|`/g, "").replace(/^>\s*/, "").replace(/\s+/g, " ").trim();
  if (!plain) return hasPhotos ? `Photos from ${from}` : `Thread with ${from}`;
  if (plain.length <= 70) return plain;
  const cut = plain.slice(0, 70);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).replace(/[,.;:!?-]+$/, "")}…`;
}

/** Closes a small menu when someone clicks outside it or presses Escape. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey, true); };
  }, [open]);
  return { open, setOpen, ref };
}

export function BoardThreadHeader({ title, boardName, replyCount, team, members, pinned, following = null, onFollow, onTeammate, onCopyLink, onPin, onClose }: {
  /** Slack-style Follow (owner, 2026-12-28): followed threads show a small card for every new reply, no @ needed. */
  following?: boolean | null;
  onFollow?: (following: boolean) => void;
  title: string;
  boardName: string;
  replyCount: number;
  team: readonly ThreadTeammate[];
  members: readonly string[];
  pinned: boolean;
  onTeammate?: (name: string, action: "joined" | "left") => void;
  onCopyLink: () => void;
  onPin: () => void;
  onClose: () => void;
}) {
  const add = useMenu();
  const more = useMenu();
  const inThread = team.filter((member) => members.includes(member.name));
  const replies = replyCount === 1 ? "1 reply" : `${replyCount} replies`;
  return (
    <header className="bb-thread-header">
      <button type="button" className="bb-thread-back" aria-label="Back to the board" onClick={onClose}><ArrowLeft /></button>
      <div className="bb-thread-titles">
        <strong title={title}>{title}</strong>
        <small>{boardName} · {replies}</small>
      </div>
      <div className="bb-thread-actions">
        {inThread.length > 0 && (
          <span className="bb-thread-members" aria-label={`In this thread: ${inThread.map((member) => member.name).join(", ")}`}>
            {inThread.map((member) => <img key={member.name} src={member.photo} alt="" title={`${member.name} is in this thread`} />)}
          </span>
        )}
        {following !== null && onFollow && (
          <button type="button" className={`bb-thread-follow${following ? " is-on" : ""}`} aria-pressed={following}
            title={following ? "You get a card for every new reply. Click to stop." : "Get a card for every new reply, no @ needed"}
            onClick={() => onFollow(!following)}>{following ? "Following" : "Follow"}</button>
        )}
        {team.length > 0 && onTeammate && (
          <div className="bb-thread-menuwrap" ref={add.ref}>
            <button type="button" className="bb-thread-add" aria-haspopup="menu" aria-expanded={add.open} onClick={() => add.setOpen(!add.open)}><UserPlus />Add teammate</button>
            {add.open && (
              <div className="bb-thread-menu bb-thread-team-menu" role="menu" aria-label="AI teammates">
                {/* Every board's AI teammates, this board's first (owner, 2026-12-28). */}
                <p>AI teammates</p>
                {team.map((member) => {
                  const here = members.includes(member.name);
                  return (
                    <button type="button" role="menuitem" key={member.name} onClick={() => { add.setOpen(false); onTeammate(member.name, here ? "left" : "joined"); }}>
                      <img src={member.photo} alt="" />
                      <span><b>{member.name}</b><small>{member.role}</small></span>
                      <em className={here ? "is-remove" : ""}>{here ? <><UserMinus />Remove</> : <><UserPlus />Add</>}</em>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <div className="bb-thread-menuwrap" ref={more.ref}>
          <button type="button" className="bb-thread-icon" aria-label="More thread options" aria-haspopup="menu" aria-expanded={more.open} onClick={() => more.setOpen(!more.open)}><MoreHorizontal /></button>
          {more.open && (
            <div className="bb-thread-menu" role="menu" aria-label="Thread options">
              <button type="button" role="menuitem" onClick={() => { more.setOpen(false); onCopyLink(); }}><Link2 />Copy link</button>
              <button type="button" role="menuitem" onClick={() => { more.setOpen(false); onPin(); }}>{pinned ? <><PinOff />Unpin from the board</> : <><Pin />Pin to the board</>}</button>
            </div>
          )}
        </div>
        <button type="button" className="bb-thread-icon bb-thread-close" aria-label="Close thread" onClick={onClose}><X /></button>
      </div>
    </header>
  );
}

/** "Grant joined the thread" / "Grant left the thread", a quiet line between replies. */
export function ThreadTeammateLine({ text, photo }: { text: string; photo: string | null }) {
  return <div className="bb-thread-joinline" role="note">{photo ? <img src={photo} alt="" /> : <Check />}<span>{text}</span></div>;
}

/** The "3 replies" line under the first message. */
export function ThreadRepliesDivider({ count }: { count: number }) {
  if (count <= 0) return null;
  return <div className="bb-thread-divider" role="separator"><span>{count === 1 ? "1 reply" : `${count} replies`}</span></div>;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Splits the draft so the @names it holds can be drawn in blue behind the text box. */
export function mentionParts(text: string, names: readonly string[]): Array<{ text: string; mention: boolean }> {
  const usable = names.map((name) => name.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!usable.length || !text.includes("@")) return [{ text, mention: false }];
  const pattern = new RegExp(`@(?:${usable.map(escapeRegExp).join("|")})(?![\\w])`, "gi");
  const parts: Array<{ text: string; mention: boolean }> = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const before = match.index > 0 ? text[match.index - 1] : "";
    if (before && /[\w@]/.test(before)) continue;
    if (match.index > last) parts.push({ text: text.slice(last, match.index), mention: false });
    parts.push({ text: match[0], mention: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), mention: false });
  return parts.length ? parts : [{ text, mention: false }];
}

/** A text box whose @names show in blue: the words are drawn by a copy behind the (see-through) box. */
export function MentionTextarea({ value, names, textareaRef, ...rest }: { value: string; names: readonly string[]; textareaRef: RefObject<HTMLTextAreaElement | null> } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value">) {
  const mirrorRef = useRef<HTMLDivElement>(null);
  const parts = mentionParts(value, names);
  const sync = () => { if (mirrorRef.current && textareaRef.current) mirrorRef.current.scrollTop = textareaRef.current.scrollTop; };
  // The box grows with the message up to its max height (owner, 2026-12-23), so a third line doesn't hide the first one.
  useLayoutEffect(() => {
    const box = textareaRef.current;
    if (box) { box.style.height = "auto"; box.style.height = `${box.scrollHeight}px`; }
    sync();
  }, [value]);
  useLayoutEffect(sync);
  return (
    <div className="bb-mention-field">
      <div className="bb-mention-mirror" ref={mirrorRef} aria-hidden="true">
        {parts.map((part, index) => part.mention ? <span key={index} className="bb-mention-hl">{part.text}</span> : <Fragment key={index}>{part.text}</Fragment>)}
        {"\u200b"}
      </div>
      <textarea {...rest} ref={textareaRef as RefObject<HTMLTextAreaElement>} value={value} onScroll={(event) => { sync(); rest.onScroll?.(event); }} />
    </div>
  );
}

const SIDE_WIDTH_KEY = "bb.threadPaneWidth";
const MIN_SIDE = 360;
const MIN_BOARD = 380;

function storedWidth() {
  try { const value = Number(window.localStorage.getItem(SIDE_WIDTH_KEY)); return Number.isFinite(value) && value > 0 ? value : 0; } catch { return 0; }
}

/**
 * The drag handle on the pane's left edge. The pane opens at half the window; dragging sets a width that is kept
 * for next time (this browser only). Double-click puts it back to half. Arrow keys move it too.
 */
export function BoardSideResizer() {
  const ref = useRef<HTMLDivElement>(null);
  const pane = () => ref.current?.parentElement ?? null;
  const clamp = useCallback((width: number) => {
    const aside = pane();
    const main = aside?.previousElementSibling as HTMLElement | null;
    if (!aside || !main) return width;
    const room = aside.getBoundingClientRect().right - main.getBoundingClientRect().left;
    return Math.round(Math.max(MIN_SIDE, Math.min(width, room - MIN_BOARD)));
  }, []);
  const apply = useCallback((width: number | null) => {
    const aside = pane();
    if (!aside) return;
    if (width === null) { aside.style.removeProperty("flex"); return; }
    aside.style.flex = `0 0 ${clamp(width)}px`;
  }, [clamp]);
  const save = (width: number | null) => { try { if (width === null) window.localStorage.removeItem(SIDE_WIDTH_KEY); else window.localStorage.setItem(SIDE_WIDTH_KEY, String(width)); } catch { /* private mode */ } };
  useLayoutEffect(() => { const saved = storedWidth(); if (saved) apply(saved); }, [apply]);
  const [dragging, setDragging] = useState(false);
  const widthFromPointer = (clientX: number) => { const aside = pane(); return aside ? clamp(aside.getBoundingClientRect().right - clientX) : 0; };
  return (
    <div ref={ref} className={`bb-side-resizer${dragging ? " is-dragging" : ""}`} role="separator" aria-orientation="vertical" aria-label="Resize the thread pane" tabIndex={0}
      title="Drag to resize · double-click for half"
      onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); }}
      onPointerMove={(event) => { if (dragging) apply(widthFromPointer(event.clientX)); }}
      onPointerUp={(event) => { if (!dragging) return; setDragging(false); const width = widthFromPointer(event.clientX); apply(width); save(width); }}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={() => { apply(null); save(null); }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const aside = pane();
        if (!aside) return;
        const width = clamp(aside.getBoundingClientRect().width + (event.key === "ArrowLeft" ? 32 : -32));
        apply(width); save(width);
      }} />
  );
}

/** "Jump to newest" over the bottom of the thread when the newest replies are out of view. */
export function JumpToNewest({ show, onJump }: { show: boolean; onJump: () => void }): ReactNode {
  if (!show) return null;
  return <button type="button" className="bb-thread-jump" onClick={onJump}>Jump to newest</button>;
}
