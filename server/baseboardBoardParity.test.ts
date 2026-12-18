// Baseboard #mib-command board — "no lost functions" check (owner rule, 2026-12-17; see docs/claude/baseboard/PARITY.md).
// Offline, no data. The board is Command Chat itself (CommandChatExactLive with layout="board"): this test fails if a
// function of Command Chat's middle section stops reaching the board, or if the board starts to differ from Command Chat.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const CHAT = read("client/src/pages/CommandChatExactLive.tsx");
const LAYOUT = read("client/src/baseboard/CommandBoardLayout.tsx");
const PAGE = read("client/src/pages/BaseboardBoard.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const BOARD_SECTION = PARITY.slice(PARITY.indexOf("## MIB Command board ("), PARITY.indexOf("## Leads ("));

// The shared pieces: built once in CommandChatExactLive, used by both the full page and the board.
const PIECES = ["headerMetrics", "presenceFaces", "conversationTop", "conversationStream", "quickActions", "commandComposer", "sidePanel", "overlays"] as const;
const BOARD_RETURN = CHAT.slice(CHAT.indexOf("if (layout === \"board\") return <CommandBoardLayout"), CHAT.indexOf("/>;", CHAT.indexOf("if (layout === \"board\") return <CommandBoardLayout")));
const FULL_RETURN = CHAT.slice(CHAT.indexOf("/>;", CHAT.indexOf("if (layout === \"board\") return <CommandBoardLayout")));

/** Each "Kept" or "Added" row of the board section of PARITY.md and the code that proves it reaches the board. */
const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["Message feed with every card type (team messages, call cards, payment declined, Launch27 changes, customer reply confirmations, system alerts, Claude customer tasks, booking announcements, team SMS items)", [[CHAT, "<CommandTimelineFeed messagesLoading={messagesLoading}"], [CHAT, "<IncomingCallHandoffCard"], [CHAT, "<LivePaymentRecoveryCard"], [CHAT, "<CompactPaymentRecoveryCard"], [CHAT, "Launch27ChangeCard"], [CHAT, "<ConfirmationReplyCard"], [CHAT, "<SystemAlertCard"], [CHAT, "<ClaudeCustomerTaskStreamCard"], [CHAT, "\"announce_booking\""], [CHAT, "<TeamSmsFeedMessage"], [LAYOUT, "{props.conversationStream}"]]],
  ["On each message: react, reply with quote, start or open a thread, pin, edit and delete", [[CHAT, "<ReactionPicker"], [CHAT, "<PinMessageButton"], [CHAT, "<ChatMessageChangeTools"], [CHAT, "onThread={() => onOpenThread(entry.message.id)}"], [CHAT, "onReply={() => onReply(entry.message)}"], [CHAT, "onOpenThread={setThreadId} onReply={startQuotedReply} onReaction={handleReaction}"]]],
  ["Thread pane: read and reply in a thread, react, edit and delete replies", [[CHAT, "<ThreadPanel thread={threadDetail}"], [CHAT, "onSend={submitThreadReply}"], [CHAT, "<ChatMessageChangeTools message={changeable} scope=\"channel\""], [LAYOUT, "{props.sidePanel}"]]],
  ["Private message pane (opens from search results and desktop alerts)", [[CHAT, "const sidePanel = dmOpenKey ? <DirectMessagePanel"], [CHAT, "if (result.dmWithKey) { setLeftRailTab(\"direct\"); openDirectMessage(result.dmWithKey, result.id); }"], [CHAT, "onClick: () => { setLeftRailTab(\"direct\"); openDirectMessage(person.key); }"]]],
  ["Typing box: mentions, photos and files, reply-to quote, send", [[CHAT, "<CommandComposer"], [CHAT, "mentionNames={mentionNames}"], [CHAT, "onClearReplyTarget={clearQuotedReply}"], [LAYOUT, "{props.commandComposer}"]]],
  ["Quick actions: away status, start new SMS, open issue, set reminder, pin a note, announce booking, broadcast", [[CHAT, "<AwayStatusControl status="], [CHAT, "<Plus />Start new SMS</button>"], [CHAT, "<AlertTriangle />Open issue</button>"], [CHAT, "<CalendarClock />Set reminder</button>"], [CHAT, "<Pin />Pin a note</button>"], [CHAT, "<Sparkles />Announce booking</button>"], [CHAT, "<Megaphone />Broadcast</button>"], [LAYOUT, "<QuickActionMenu>{props.quickActions}</QuickActionMenu>"]]],
  ["Issues with the open count (opens the issue engine), in the top bar", [[CHAT, "title=\"Issues\" onClick={() => openIssueEngine()}><AlertTriangle />{openIssues.length > 0 && <span className=\"bb-count-bubble\">"], [CHAT, "utilityExtras={boardUtility}"], [LAYOUT, "utilityExtras={props.utilityExtras}"]]],
  ["Team faces with presence, and each person's performance (today, this week, this month)", [[CHAT, "aria-label={`View ${agent.name} performance`}"], [CHAT, "aria-label=\"Performance date range\""], [CHAT, "ccc-live-presence-${agent.presence}"], [LAYOUT, "{props.presenceFaces}"]]],
  ["Top bar: search team chat (the page's one search icon), AI Calls, team availability", [[CHAT, "const boardSearch = <button type=\"button\" className={`bb-iconbtn${teamSearchOpen ? \" is-active\" : \"\"}`} aria-label=\"Search team chat\""], [CHAT, "onClick={() => setTeamSearchOpen((open) => !open)}><Search /></button>;"], [CHAT, "<a className=\"bb-iconbtn\" href=\"/admin/ai-calls\""], [CHAT, "<PhoneCall /></a><TeamAvailabilityButton /></span>;"], [CHAT, "utilitySearch={boardSearch}"], [LAYOUT, "utilitySearch={props.utilitySearch}"]]],
  ["Pinned notes bar and search results", [[CHAT, "<PinsBar pins={commandPins as ChatPin[]}"], [CHAT, "<TeamChatSearchPanel onClose={() => setTeamSearchOpen(false)} onOpenResult={openSearchResult}"], [LAYOUT, "{props.conversationTop}"]]],
  ["Unread line, jump to unread, new-message button, who is typing, seen by", [[CHAT, "<UnreadDivider />"], [CHAT, "<JumpToUnread count={unreadSinceCount} onJump={jumpToUnread}"], [CHAT, "New message from {incomingCommandMessage.from}"], [CHAT, "<TypingLine typers={commandTypers} />"], [CHAT, "<SeenByLine names={seenBy.names} />"], [CHAT, "onJumpToUnread={jumpToUnread}"], [LAYOUT, "onClick={props.onJumpToUnread}>Jump to unread ↓</button>"]]],
  ["Pop-ups: SMS conversation, lead details, email, all threads, photo viewer, super alert, lead booking amount, issue / reminder / pin / booking forms, issue engine, Madison, notices", [[CHAT, "<SmsConversationDrawer conversation={selectedSmsConversation}"], [CHAT, "<LeadDetailPanel lead={selectedLeadDetail}"], [CHAT, "<ExactEmailWorkspaceOverlay threadId={selectedEmailThreadId}"], [CHAT, "<AllThreadsPanel"], [CHAT, "<PhotoLightbox url={lightboxUrl}"], [CHAT, "<SuperAlertOverlay alert={activeSuperAlert}"], [CHAT, "<LeadBookingAmountModal"], [CHAT, "<ActionModal kind={modal}"], [CHAT, "<IssueEngineOverlay"], [CHAT, "<AiConcierge"], [CHAT, "<LiveNewMessageModal"], [LAYOUT, "{props.overlays}"]]],
  ["Service alerts", [[CHAT, "serviceAlerts={<ServiceAlertPanel alerts={serviceAlerts} />}"], [LAYOUT, "{props.serviceAlerts}"]]],
  ["Claude customer tasks (Open, Mine, Done, claim, details, open conversation) in a Tasks tab with the open count", [[CHAT, "openTask={openSmsDrawerFromTask}"], [LAYOUT, "<ClaudeCustomerTasksProvider callerId={props.callerId} onOpenConversation={props.openTask}>"], [LAYOUT, "<ClaudeCustomerTasksQueue />"], [LAYOUT, "Tasks · {openTasks}"]]],
  ["Board pill: #mib-command with how many people and how many are online", [[LAYOUT, "<strong>#{BOARD_NAME}</strong>"], [LAYOUT, "boardPeopleLabel(props.people)"], [CHAT, "people={headerAgentPresence}"]]],
];

describe("Baseboard #mib-command board — no lost functions (PARITY.md)", () => {
  it("every Kept and Added function in the checklist is there", () => {
    for (const [feature, evidence] of CHECKLIST) {
      for (const [source, snippet] of evidence) expect(source, `${feature}: missing ${snippet}`).toContain(snippet);
    }
  });

  it("the checklist file and this test list the same functions", () => {
    const rows = [...BOARD_SECTION.matchAll(/^\| (.+?) \| (Kept|Added) \|$/gm)].map((m) => m[1]);
    expect(rows).toEqual(CHECKLIST.map(([feature]) => feature));
  });

  it("the board page is Command Chat itself, in the board layout", () => {
    expect(PAGE).toContain("return <CommandChatExactLive layout=\"board\" />;");
    expect(CHAT).toContain("export default function CommandChatExactLive({ layout = \"full\" }: { layout?: \"full\" | \"board\" } = {})");
  });

  it("each shared piece is built once and used by both the full page and the board", () => {
    for (const piece of PIECES) {
      expect(CHAT.match(new RegExp(`const ${piece} = `, "g")), piece).toHaveLength(1);
      expect(BOARD_RETURN, `board gets ${piece}`).toContain(`${piece}={${piece}}`);
      expect(FULL_RETURN, `full page still shows ${piece}`).toMatch(new RegExp(`\\{${piece}( \\?\\?|\\})`));
      expect(LAYOUT, `layout shows ${piece}`).toContain(`props.${piece}`);
    }
  });

  it("the board signs in, chats and saves exactly like Command Chat: same identity, same providers", () => {
    expect(BOARD_RETURN).toContain("callerId={String(agentMe.id)}");
    expect(BOARD_RETURN).toContain("chatIdentity={chatIdentity} showNotice={showNotice} chatExtras={chatExtras}");
    expect(LAYOUT).toContain("<CommandChatSlackProvider identity={props.chatIdentity} onNotice={props.showNotice}>");
    expect(LAYOUT).toContain("<CommandChatExtrasProvider value={props.chatExtras}>");
    // The board comes after Command Chat's own sign-in checks, so it has the same access.
    expect(CHAT.indexOf("if (!agentMe) return <LoginGate")).toBeLessThan(CHAT.indexOf("if (layout === \"board\") return"));
  });

  it("header clean-up (owner, 2026-12-18): one search, no numbers row or alerts switch, Command Chat unchanged", () => {
    expect(LAYOUT).not.toContain("headerTools");
    expect(BOARD_RETURN).not.toContain("headerTools");
    expect(FULL_RETURN).toContain("{headerTools}{presenceFaces}");
    const shell = read("client/src/baseboard/BbShell.tsx");
    expect(shell).toContain("{utilitySearch ?? <UtilitySearch />}");
    expect(shell).toContain("{utilityExtras}");
    const css = read("client/src/baseboard/baseboard-board.css");
    for (const hidden of ["ccc-header-metric-threads", "[aria-label$=\"bookings today\"]", "ccc-header-metric-money", "ccc-header-metric-issues", "ccc-header-metric-mentions"]) expect(css).toContain(`.ccc-reference-header-metrics > ${hidden.startsWith("[") ? hidden : "." + hidden}`);
    expect(css).toContain(".bb-board-faces .ccc-live-presence-agent:not(:has(img)) { display: none; }");
    expect(css).toMatch(/\.bb-root \.bb-board-tabs \{ position: relative; justify-content: center;/);
  });

  it("the board layout adds no lookups or actions of its own", () => {
    expect(LAYOUT).not.toMatch(/trpc\.|useMutation|useQuery|fetch\(/);
  });
});
