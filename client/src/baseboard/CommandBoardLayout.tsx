// Baseboard #mib-command board (owner, 2026-12-18): the middle of Command Chat in the prototype's board design
// (Baseboard v33.2 "room"). Every piece inside (header numbers, tools, team faces, pins, the message feed with all its
// cards, quick actions, the typing box, threads, private messages and every pop-up) is the SAME element Command Chat
// renders, passed in from CommandChatExactLive.tsx, so it saves and behaves exactly the same. Only the arrangement
// and the look change. The checklist is in docs/claude/baseboard/PARITY.md (server/baseboardBoardParity.test.ts).
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BbShell } from "./BbShell";
import { ClaudeCustomerTasksProvider, ClaudeCustomerTasksQueue, useOpenCustomerTaskCount } from "@/components/ClaudeCustomerTasks";
import { CommandChatSlackProvider } from "@/components/CommandChatSlack";
import { CommandChatExtrasProvider } from "@/components/CommandChatSlackExtras";
import { BOARD_NAME, boardPeopleLabel, type BoardPerson } from "./commandBoard";
import "./baseboard-leads-text.css";
import "./baseboard-board.css";

type Props = {
  callerId: string;
  openTask: ComponentProps<typeof ClaudeCustomerTasksProvider>["onOpenConversation"];
  chatIdentity: ComponentProps<typeof CommandChatSlackProvider>["identity"];
  showNotice: (message: string) => void;
  chatExtras: ComponentProps<typeof CommandChatExtrasProvider>["value"];
  people: readonly BoardPerson[];
  headerMetrics: ReactNode;
  utilityExtras: ReactNode;
  utilitySearch: ReactNode;
  presenceFaces: ReactNode;
  serviceAlerts: ReactNode;
  conversationTop: ReactNode;
  conversationStream: ReactNode;
  quickActions: ReactNode;
  commandComposer: ReactNode;
  sidePanel: ReactNode;
  overlays: ReactNode;
  unreadCount: number;
  onJumpToUnread: () => void;
};

export function CommandBoardLayout(props: Props) {
  return (
    <ClaudeCustomerTasksProvider callerId={props.callerId} onOpenConversation={props.openTask}>
      <CommandChatSlackProvider identity={props.chatIdentity} onNotice={props.showNotice}>
        <CommandChatExtrasProvider value={props.chatExtras}>
          <BoardBody {...props} />
        </CommandChatExtrasProvider>
      </CommandChatSlackProvider>
    </ClaudeCustomerTasksProvider>
  );
}

/** The prototype's "+" button: the Command Chat quick actions (away status, new SMS, issue, reminder, pin, booking, broadcast). */
function QuickActionMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div className="bb-board-plus" ref={wrap}>
      <button type="button" className="bb-board-plus-btn" aria-label="Board actions" aria-expanded={open} onClick={() => setOpen((value) => !value)}>+</button>
      {/* Kept mounted (hidden when closed) so the away-status choice and every action keep their state. */}
      <div className="bb-board-plus-menu" role="menu" hidden={!open}
        onClick={(event) => {
          const button = (event.target as HTMLElement).closest("button");
          // The away-status control opens its own list; every other action closes the menu after it runs.
          if (button && !button.closest(".ccc-live-away-control, .ccc-live-away-menu, [class*='away']")) setOpen(false);
        }}>
        {children}
      </div>
    </div>
  );
}

function BoardBody(props: Props) {
  const [tab, setTab] = useState<"conversation" | "tasks">("conversation");
  const openTasks = useOpenCustomerTaskCount();

  return (
    <>
      {/* Owner, 2026-12-18 ("let's fix the header"): Issues, AI Calls and team availability are in the top bar, whose
          search icon opens this board's message search; the numbers row and the desktop-alerts switch are not shown. */}
      <BbShell active={null} activeBoard="command" utilityExtras={props.utilityExtras} utilitySearch={props.utilitySearch} aside={props.sidePanel ? (
        <aside className="bb-board-side ccc-app ccc-widget-app ccc-live" aria-label="Thread or private message">
          <div className="ccc-command-panel ccc-right-panel ccc-right-panel-thread-open">{props.sidePanel}</div>
        </aside>
      ) : undefined}>
        <section className="bb-board ccc-widget-app ccc-live" aria-label="MIB Command board">
          <header className="bb-board-head">
            <div className="bb-board-faces" aria-label="Team on this board">
              {/* Same faces as Command Chat: click one for that person's performance. */}
              {props.presenceFaces}
            </div>
            <div className="bb-board-pill">
              <strong>#{BOARD_NAME}</strong>
              <small>{boardPeopleLabel(props.people)}</small>
            </div>
          </header>
          {/* Only a person's performance (opened by clicking a face) shows here; the other numbers are hidden in CSS. */}
          <div className="bb-board-metrics ccc-reference-chat-header">{props.headerMetrics}</div>
          <nav className="bb-board-tabs" aria-label="Board views">
            <button type="button" className={tab === "conversation" ? "is-active" : ""} aria-pressed={tab === "conversation"} onClick={() => setTab("conversation")}>Conversation</button>
            <button type="button" className={tab === "tasks" ? "is-active" : ""} aria-pressed={tab === "tasks"} onClick={() => setTab("tasks")}>Tasks · {openTasks}</button>
            <span className="bb-board-tabs-end">
              {props.serviceAlerts}
              {tab === "conversation" && props.unreadCount > 0 ? <button type="button" className="bb-board-jump" onClick={props.onJumpToUnread}>Jump to unread ↓</button> : null}
            </span>
          </nav>
          {/* Both views stay mounted so switching tabs never loses the feed position, a draft or a task in progress. */}
          <div className="bb-board-convo ccc-center-panel" hidden={tab !== "conversation"}>
            {props.conversationTop}
            <div className="ccc-day-divider bb-board-day"><span>Today</span></div>
            {props.conversationStream}
            <div className="bb-board-composer">
              <QuickActionMenu>{props.quickActions}</QuickActionMenu>
              {props.commandComposer}
            </div>
          </div>
          <div className="bb-board-tasks" hidden={tab !== "tasks"}>
            <ClaudeCustomerTasksQueue />
          </div>
        </section>
      </BbShell>
      {createPortal(
        <div className="ccc-app ccc-widget-app ccc-live bb-root bb-leads-text bb-board-overlays" style={{ position: "fixed", inset: 0, height: 0, minHeight: 0, overflow: "visible", background: "transparent", zIndex: 60 }}>
          {props.overlays}
        </div>,
        document.body,
      )}
    </>
  );
}
