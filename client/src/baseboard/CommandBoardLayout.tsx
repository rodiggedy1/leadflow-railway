// Baseboard #mib-command board (owner, 2026-12-18): the middle of Command Chat in the prototype's board design
// (Baseboard v33.2 "room"). Every piece inside (header numbers, tools, team faces, pins, the message feed with all its
// cards, quick actions, the typing box, threads, private messages and every pop-up) is the SAME element Command Chat
// renders, passed in from CommandChatExactLive.tsx, so it saves and behaves exactly the same. Only the arrangement
// and the look change. The checklist is in docs/claude/baseboard/PARITY.md (server/baseboardBoardParity.test.ts).
import { useCallback, useEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BbShell } from "./BbShell";
import { BoardSideResizer } from "./BoardThread";
import { ClaudeCustomerTasksProvider } from "@/components/ClaudeCustomerTasks";
import { CommandChatSlackProvider } from "@/components/CommandChatSlack";
import { CommandChatExtrasProvider } from "@/components/CommandChatSlackExtras";
import { LeadPipelineOpener, type PipelineLeadView } from "./LeadPipelineCard";
import type { NewTextsInfo } from "./NewTextsButton";
import { BOARD_NAME, boardPeopleLabel, type BoardPerson } from "./commandBoard";
import { boardRoom, boardTeam } from "./boardRoom";
import { BoardTasksPanel } from "./BoardTasksPanel";
import { agentColor, workingLabel } from "./workingFaces";
import type { BoardTextConversation } from "./boardTextsModel";
import "./baseboard-leads-text.css";
import "./baseboard-board.css";
import "./baseboard-room.css";

type Props = {
  callerId: string;
  openTask: ComponentProps<typeof ClaudeCustomerTasksProvider>["onOpenConversation"];
  chatIdentity: ComponentProps<typeof CommandChatSlackProvider>["identity"];
  showNotice: (message: string) => void;
  chatExtras: ComponentProps<typeof CommandChatExtrasProvider>["value"];
  /** Tapping a face on the "Leads right now" card opens that lead's texts. */
  openPipelineLead?: (lead: PipelineLeadView) => void;
  people: readonly BoardPerson[];
  headerMetrics: ReactNode;
  /** The top bar search's "Search board messages" row opens this board's message search with the typed words. */
  onSearchMessages: (words: string) => void;
  presenceFaces: ReactNode;
  /** How many photos presenceFaces holds: with a thread open the header shows three and "+N" (owner, 2026-12-28). */
  faceCount?: number;
  conversationTop: ReactNode;
  conversationStream: ReactNode;
  quickActions: ReactNode;
  commandComposer: ReactNode;
  sidePanel: ReactNode;
  overlays: ReactNode;
  unreadCount: number;
  onJumpToUnread: () => void;
  /** Board routing (owner-approved 2026-12-18): "command", or one of the eight department boards (same page, its own cards). */
  boardKey?: string;
  /** Clicking one of a board's AI teammates starts a message to them ("@Name "), as Maya's face does on Command Chat. */
  onAskTeammate?: (name: string) => void;
  /** Who on this board is working right now (same signal as the typing line), for the header photos. */
  working?: { agents: readonly string[]; doing?: Readonly<Record<string, string>> };
  /** Team text numbers (last ten digits → team name), so the tasks panel marks a cleaning team's task with its portrait and Team tag. */
  teamPhones?: ReadonlyMap<string, string>;
  /** Texts in the top bar's one search (owner-approved 2026-12-22): Command Chat's text list, and opening one in its
   *  existing reply drawer. */
  texts?: {
    conversations: readonly BoardTextConversation[];
    onOpen: (conversation: BoardTextConversation) => void;
    portraitFor: (name: string) => string;
    /** "N new texts" in the top bar (owner-approved 2026-12-24). */
    newTexts?: NewTextsInfo;
  };
};

const NO_TEAMS: ReadonlyMap<string, string> = new Map();

/** "+N" after the first three header photos; shown only while a thread is open (baseboard-thread.css). */
export const HEADER_FACES_WITH_THREAD = 3;
function FacesMore({ count }: { count: number }) {
  const more = count - HEADER_FACES_WITH_THREAD;
  return more > 0 ? <span className="bb-faces-more" title={`${more} more`}>+{more}</span> : null;
}

export function CommandBoardLayout(props: Props) {
  return (
    <ClaudeCustomerTasksProvider callerId={props.callerId} onOpenConversation={props.openTask}>
      <CommandChatSlackProvider identity={props.chatIdentity} onNotice={props.showNotice}>
        <CommandChatExtrasProvider value={props.chatExtras}>
          <LeadPipelineOpener.Provider value={props.openPipelineLead ?? null}>
            <BoardBody {...props} />
          </LeadPipelineOpener.Provider>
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
  // A department board shows its three AI teammates and its name; Command Chat shows the people here now.
  const room = props.boardKey && props.boardKey !== "command" ? boardRoom(props.boardKey) : null;
  const team = room ? boardTeam(room.key) : [];
  // Tasks panel (owner-approved 2026-12-19; every board since "click on tasks from any page", 2026-12-19). One right-hand
  // pane at a time: tasks while open, else the thread / private message. Opening a thread or private message closes
  // tasks; the top-bar Tasks button brings them back.
  const [tasksOpen, setTasksOpen] = useState(false);
  const hasSidePanel = Boolean(props.sidePanel);
  const hadSidePanel = useRef(hasSidePanel);
  useEffect(() => {
    if (hasSidePanel && !hadSidePanel.current) setTasksOpen(false);
    hadSidePanel.current = hasSidePanel;
  }, [hasSidePanel]);
  const closeTasks = useCallback(() => setTasksOpen(false), []);
  const toggleTasks = useCallback(() => setTasksOpen((value) => !value), []);
  const teams = props.teamPhones ?? NO_TEAMS;
  return (
    <>
      {/* Owner, 2026-12-18 ("let's fix the header"): AI Calls and team availability are in the top bar (every page's, since
          2026-12-19), whose search icon
          opens this board's message search; the numbers row, desktop-alerts switch, Alerts button and Tasks tab are not
          shown. Tasks open in the panel beside the board (top-bar Tasks button); the Tasks page stays in the left menu. */}
      <BbShell active={null} activeBoard={room?.key ?? "command"} searchTexts={props.texts} onSearchMessages={props.onSearchMessages}
        onOpenTasks={toggleTasks} tasksOpen={tasksOpen} aside={tasksOpen ? (
        <BoardTasksPanel onClose={closeTasks} teams={teams} />
      ) : props.sidePanel ? (
        <aside className="bb-board-side ccc-app ccc-widget-app ccc-live" aria-label="Thread or private message">
          <BoardSideResizer />
          <div className="ccc-command-panel ccc-right-panel ccc-right-panel-thread-open">{props.sidePanel}</div>
        </aside>
      ) : undefined}>
        <section className={`bb-board ccc-widget-app ccc-live${room ? " bb-roomboard" : ""}`} aria-label={room ? `${room.label} board` : "MIB Command board"}>
          {room ? (
            <header className="bb-board-head">
              <div className="bb-roomfaces" aria-label="AI on this board">
                {team.map((member) => {
                  // Owner, 2026-12-23: "still doesn't work". The other boards draw their own photos here, so they get the
                  // same working look as the MIB Command board: hop, outline in the agent's colour, label above.
                  const doing = workingLabel(member.name, props.working?.agents ?? [], props.working?.doing);
                  return (
                    <span key={member.name} className={`bb-roomface${doing ? " is-working" : ""}`} title={doing ? `${member.name} · ${doing}` : `${member.name} · ${member.role}`}
                      style={{ "--bb-agent-c": agentColor(member.name) } as CSSProperties}>
                      {doing && <span className="bb-face-doing" role="status">{doing}</span>}
                      <button type="button" aria-label={`Ask ${member.name}`} onClick={() => props.onAskTeammate?.(member.name)}><img src={member.photo} alt={member.name} /></button>
                    </span>
                  );
                })}
                <FacesMore count={team.length} />
              </div>
              <div className="bb-board-pill">
                <strong>{room.label}</strong>
                <small>{team.map((member) => member.name).join(" · ")}</small>
              </div>
            </header>
          ) : (
            <header className="bb-board-head">
              <div className="bb-board-faces" aria-label="Team on this board">
                {/* Same faces as Command Chat: click one for that person's performance. */}
                {props.presenceFaces}
                <FacesMore count={props.faceCount ?? 0} />
              </div>
              <div className="bb-board-pill">
                <strong>{BOARD_NAME}</strong>
                <small>{boardPeopleLabel(props.people)}</small>
              </div>
            </header>
          )}
          {/* Only a person's performance (opened by clicking a face) shows here; the other numbers are hidden in CSS. */}
          <div className="bb-board-metrics ccc-reference-chat-header">{props.headerMetrics}</div>
          {/* No "Conversation" row or line under the header (owner, 2026-12-19: "we really don't need that line and
              conversation we can use up more of that space for scroll"). Jump to unread floats over the top of the
              conversation, only when there is something unread. */}
          <div className="bb-board-convo ccc-center-panel">
            {props.unreadCount > 0 ? <span className="bb-board-tabs-end bb-board-jump-float"><button type="button" className="bb-board-jump" onClick={props.onJumpToUnread}>Jump to unread ↓</button></span> : null}
            {props.conversationTop}
            {props.conversationStream}
            <div className="bb-board-composer">
              <QuickActionMenu>{props.quickActions}</QuickActionMenu>
              {props.commandComposer}
            </div>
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
