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
const SHELL = read("client/src/baseboard/BbShell.tsx");
const UTILITY = read("client/src/baseboard/BbUtility.tsx");
const TEXTS = read("client/src/baseboard/BoardTexts.tsx");
const PAGE = read("client/src/pages/BaseboardBoard.tsx");
const PARITY = read("docs/claude/baseboard/PARITY.md");
const BOARD_SECTION = PARITY.slice(PARITY.indexOf("## MIB Command board ("), PARITY.indexOf("## Leads ("));

// The shared pieces: built once in CommandChatExactLive, used by both the full page and the board.
const PIECES = ["headerMetrics", "presenceFaces", "conversationTop", "conversationStream", "quickActions", "commandComposer", "sidePanel", "overlays"] as const;
// The board layout sits inside the shared card-people provider (owner-approved card redesign, 2026-12-18).
const BOARD_START = "if (layout === \"board\") return <BoardPeople.Provider value={boardPeople}><CommandBoardLayout";
const BOARD_RETURN = CHAT.slice(CHAT.indexOf(BOARD_START), CHAT.indexOf("/></BoardPeople.Provider>;", CHAT.indexOf(BOARD_START)));
const FULL_RETURN = CHAT.slice(CHAT.indexOf("/></BoardPeople.Provider>;", CHAT.indexOf(BOARD_START)));

/** Each "Kept" or "Added" row of the board section of PARITY.md and the code that proves it reaches the board. */
const CHECKLIST: Array<[string, Array<[string, string]>]> = [
  ["Message feed with every card type (team messages, call cards, payment declined, Launch27 changes, customer reply confirmations, system alerts, Claude customer tasks, booking announcements, team SMS items)", [[CHAT, "<CommandTimelineFeed messagesLoading={feedLoading || boardChatStillComing}"], [CHAT, "<IncomingCallHandoffCard"], [CHAT, "<LivePaymentRecoveryCard"], [CHAT, "<CompactPaymentRecoveryCard"], [CHAT, "Launch27ChangeCard"], [CHAT, "<ConfirmationReplyCard"], [CHAT, "<SystemAlertCard"], [CHAT, "<ClaudeCustomerTaskStreamCard"], [CHAT, "\"announce_booking\""], [CHAT, "<TeamSmsFeedMessage"], [LAYOUT, "{props.conversationStream}"]]],
  ["Call cards on the board in the prototype's plain style: caller, number, outcome, call type, date, time, length, summary, the recording (plain player) and \"View transcript\" (loaded when opened). Command Chat keeps its own call card", [[CHAT, "<section className=\"bcd-card bcd-call\" aria-label={`AI-handled inbound call from ${handoff.callerName}`}>"], [CHAT, "<summary>View transcript</summary>"], [CHAT, "return <article className=\"ccc-voice-handoff\""]]],
  ["Task cards on the board in the light look: finished-task rows (\"Done by …\") and Instinct cards as single white cards, each still opening the task popup", [[read("client/src/components/ClaudeCustomerTasks.tsx"), "{...look} data-task-id={task.id}"], [read("client/src/components/ClaudeCustomerTasks.tsx"), "<SlimDoneCard title={task.title} onOpen={open}"]]],
  ['Every card in the board feed arrives as a message (photo, name, time, one line) with one clean card underneath: Maya delivers calls and customer tasks (the Sales AI announces a booking the AI made), Mabel declined payments, Felix Launch27 changes, notices and confirmation replies (with the customer, cleaning and reply); team members (team texts) appear as themselves. Every button stays: Claim, Take over, Mark done, Open task, View conversation, Retry, Card link, Move/Cancel visit, Got it, recording and transcript; confirmation replies and escalations add Text, Call and Customer profile (the Open Confirmation Calls link was removed at the owner\'s request, 2026-12-18). Command Chat keeps its own cards. Email requests use the prototype\'s email card (mail tile, From / Subject, message in a grey box, buttons on the right)', [[CHAT, "BoardDelivered"], [CHAT, "const who = poster(BOARD_PERSONAS.mabel);"], [CHAT, "<BoardPaymentCard message={message} />);"], [CHAT, "<BoardLaunch27Card message={message} />);"], [CHAT, "<BoardConfirmationReply alert={confirmationReply}"], [CHAT, "<CardLink onClick={() => openConversation(phone, name)}>Open the conversation</CardLink>"], [CHAT, "href={telHref(phone)}>Call {first ?? \"customer\"}</a>"], [CHAT, "const who = poster(BOARD_PERSONAS.maya);\n      return wrap(who, <AgentLine messageId={message.id} agent={who.name} status={line} />, <IncomingCallHandoffCard"], [CHAT, "View conversation and reply →</button>"], [read("client/src/components/ClaudeCustomerTasks.tsx"), "<BoardDelivered name={announcer.name} photo={announcer.photo}"], [read("client/src/components/ClaudeCustomerTasks.tsx"), "boardTeam(\"sales\")[0] ?? BOARD_PERSONAS.maya : BOARD_PERSONAS.maya"], [read("client/src/components/ClaudeCustomerTasks.tsx"), "{openButton}\n        {task.status === \"unclaimed\" && <CardButton primary"], [read("client/src/components/ClaudeCustomerTasks.tsx"), ": canOpenConversation ? <CardLink onClick={() => { if (onOpenConversation) onOpenConversation(task); }}>"]]],
  ["On each message: react, reply with quote, start or open a thread, pin, edit and delete", [[CHAT, "<ReactionPicker"], [CHAT, "<PinMessageButton"], [CHAT, "<ChatMessageChangeTools"], [CHAT, "onThread={() => onOpenThread(entry.message.id)}"], [CHAT, "onReply={() => onReply(entry.message)}"], [CHAT, "onOpenThread={setThreadId} onReply={startQuotedReply} onReaction={handleReaction}"]]],
  ["Thread pane: read and reply in a thread, react, edit and delete replies", [[CHAT, "<ThreadPanel thread={threadShown}"], [CHAT, "onSend={submitThreadReply}"], [CHAT, "<ChatMessageChangeTools message={changeable} scope=\"channel\""], [LAYOUT, "{props.sidePanel}"]]],
  ["Private message pane (opens from search results and desktop alerts)", [[CHAT, "const sidePanel = dmOpenKey ? <DirectMessagePanel"], [CHAT, "if (result.dmWithKey) { setLeftRailTab(\"direct\"); openDirectMessage(result.dmWithKey, result.id); }"], [CHAT, "onClick: () => { setLeftRailTab(\"direct\"); openDirectMessage(person.key); }"]]],
  ["Typing box: mentions, photos and files, reply-to quote, send", [[CHAT, "<CommandComposer"], [CHAT, "mentionNames={mentionNames}"], [CHAT, "onClearReplyTarget={clearQuotedReply}"], [LAYOUT, "{props.commandComposer}"]]],
  ["Quick actions: away status, start new SMS, open issue, set reminder, pin a note, announce booking, broadcast", [[CHAT, "<AwayStatusControl status="], [CHAT, "<Plus />Start new SMS</button>"], [CHAT, "<AlertTriangle />Open issue</button>"], [CHAT, "<CalendarClock />Set reminder</button>"], [CHAT, "<Pin />Pin a note</button>"], [CHAT, "<Sparkles />Announce booking</button>"], [CHAT, "<Megaphone />Broadcast</button>"], [LAYOUT, "<QuickActionMenu>{props.quickActions}</QuickActionMenu>"]]],
  ["Team faces with presence, and each person's performance (today, this week, this month)", [[CHAT, "aria-label={`View ${agent.name} performance`}"], [CHAT, "aria-label=\"Performance date range\""], [CHAT, "ccc-live-presence-${agent.presence}"], [LAYOUT, "{props.presenceFaces}"]]],
  ["Top bar: search team chat (now a row in the one search bar, owner 2026-12-22), AI Calls, team availability", [[CHAT, "const searchBoardMessages = (words: string) => { setTeamSearchWords(words); setTeamSearchOpen(true); };"], [TEXTS, "Search board messages"], [UTILITY, "<a className=\"bb-iconbtn\" href={AI_CALLS_HREF} aria-label=\"Open AI Calls\""], [UTILITY, "<TeamAvailabilityButton />"], [SHELL, "<UtilityCallsAndAvailability />"], [CHAT, "onSearchMessages={searchBoardMessages}"], [LAYOUT, "onSearchMessages={props.onSearchMessages}"]]],
  ["Pinned notes bar and search results", [[CHAT, "<PinsBar pins={commandPins as ChatPin[]}"], [CHAT, "<TeamChatSearchPanel key={teamSearchWords} startWords={teamSearchWords} onClose={() => { setTeamSearchOpen(false); setTeamSearchWords(\"\"); }} onOpenResult={openSearchResult}"], [LAYOUT, "{props.conversationTop}"]]],
  ["Unread line, jump to unread, new-message button, who is typing, seen by", [[CHAT, "<UnreadDivider />"], [CHAT, "<JumpToUnread count={unreadSinceCount} onJump={jumpToUnread}"], [CHAT, "New message from {incomingCommandMessage.from}"], [CHAT, "<TypingLine typers={commandTypers.names} agents={commandTypers.agents}"], [CHAT, "<SeenByLine names={seenBy.names} />"], [CHAT, "onJumpToUnread={jumpToUnread}"], [LAYOUT, "onClick={props.onJumpToUnread}>Jump to unread ↓</button>"]]],
  ["Pop-ups: SMS conversation, lead details, email, all threads, photo viewer, super alert, lead booking amount, issue / reminder / pin / booking forms, issue engine, Madison, notices", [[CHAT, "<SmsConversationDrawer conversation={selectedSmsConversation}"], [CHAT, "<LeadDetailPanel lead={selectedLeadDetail}"], [CHAT, "<ExactEmailWorkspaceOverlay threadId={selectedEmailThreadId}"], [CHAT, "<AllThreadsPanel"], [CHAT, "<PhotoLightbox urls={lightbox.urls}"], [CHAT, "<SuperAlertOverlay alert={activeSuperAlert}"], [CHAT, "<LeadBookingAmountModal"], [CHAT, "<ActionModal kind={modal}"], [CHAT, "<IssueEngineOverlay"], [CHAT, "<AiConcierge"], [CHAT, "<LiveNewMessageModal"], [LAYOUT, "{props.overlays}"]]],
  ["Claude customer tasks: task cards in the feed open the light task popup; the task list is the Tasks page (left menu, with the open count on the top bar)", [[CHAT, "openTask={openSmsDrawerFromTask}"], [CHAT, "<ClaudeCustomerTaskStreamCard"], [LAYOUT, "<ClaudeCustomerTasksProvider callerId={props.callerId} onOpenConversation={props.openTask}>"], [read("client/src/baseboard/shellModel.ts"), '{ key: "tasks", label: "Tasks", href: "/admin/tasks", icon: "tasks" }'], [SHELL, '<UtilityTasksLink onOpen={() => toggleCardList("tasks")} active={cardList === "tasks" || tasksActive} />'], [SHELL, "if (!tasksActive) (onOpenTasks ?? toggleOwnTasks)();"]]],
  ["Tasks panel beside the board (owner-approved 2026-12-19): the top-bar Tasks button opens Open / Mine / Done with the same Claim, Take over and Open text; Looks good closes an AI-handled task in one click and Mark done shows only the small completion box (owner, 2026-12-19)", [[LAYOUT, "<BoardTasksPanel onClose={closeTasks} teams={teams} />"], [read("client/src/baseboard/BbUtility.tsx"), "<BbIcon name=\"tasks\" />\n      <span>{counterLabel(open, \"task\", \"tasks\")}</span>"], [LAYOUT, "onOpenTasks={toggleTasks}"], [CHAT, "teamPhones={teamPhones}"], [read("client/src/baseboard/BoardTasksPanel.tsx"), "context.actions.claim(task.id, expectedOwnerId)"], [read("client/src/baseboard/BoardTasksPanel.tsx"), "<CustomerTaskPopup task={popupTask} open"]]],
  ["Board pill: Command Chat (was #mib-command) with how many people and how many are online", [[LAYOUT, "<strong>{BOARD_NAME}</strong>"], [LAYOUT, "boardPeopleLabel(props.people)"], [CHAT, "people={headerAgentPresence}"]]],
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
    expect(CHAT).toContain("export default function CommandChatExactLive({ layout = \"full\", board }: { layout?: \"full\" | \"board\"; board?: string } = {})");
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
    // One search in the top bar (owner, 2026-12-22): texts, customers, boards, pages and this board's messages.
    expect(shell).toContain("<CommandSearch texts={searchTexts} onSearchMessages={onSearchMessages} shortcut={shortcutOnPage(active)} />");
    expect(shell).not.toContain("UtilitySearch");
    // AI Calls and team availability come from the shell on every page now (owner, 2026-12-19), not from the board.
    expect(shell).not.toContain("utilityExtras");
    expect(CHAT).not.toContain("boardUtility");
    expect(LAYOUT).not.toContain("utilityExtras");
    const css = read("client/src/baseboard/baseboard-board.css");
    for (const hidden of ["ccc-header-metric-threads", "[aria-label$=\"bookings today\"]", "ccc-header-metric-money", "ccc-header-metric-issues", "ccc-header-metric-mentions"]) expect(css).toContain(`.ccc-reference-header-metrics > ${hidden.startsWith("[") ? hidden : "." + hidden}`);
    expect(css).toContain(".bb-board-faces .ccc-live-presence-agent:not(:has(img)) { display: none; }");
    // Faces at the prototype size: 76px photo + 3px white frame + 1px border = 84px.
    expect(css).toMatch(/\.ccc-live-presence-trigger \{ display: block; width: 84px; height: 84px; padding: 3px;/);
    // Owner 2026-12-19: no "Conversation" row/line under the header; Jump to unread floats only when needed.
    expect(LAYOUT).not.toContain('<span className="bb-board-tab is-active">Conversation</span>');
    expect(LAYOUT).toContain('props.unreadCount > 0 ? <span className="bb-board-tabs-end bb-board-jump-float">');
    expect(css).toContain(".bb-root .bb-board-head { padding-bottom: 4px; }");
    expect(css).toContain(".bb-root .bb-board-jump-float { position: absolute;");
    // The thin line under the header stays (owner: "put back the line ... just don't extend it down again").
    expect(css).toContain(".bb-root .bb-board-convo { border-top: 1px solid #ecece9; }");
    // Message bar on wide screens: one centered row like the SMS drawer's box (75% wide, at most 1100px); phones keep the old bar.
    const slim = css.slice(css.indexOf("/* Message bar (owner, 2026-12-19"));
    expect(slim).toMatch(/^[^]*?@media \(min-width: 701px\) \{/);
    expect(slim).toContain("width: min(1100px, 75%, calc(100% - 176px))");
    expect(slim).toContain("border: 1px solid #e5e5e1; border-radius: 26px;");
    expect(slim).toContain("textarea { flex: 1 1 0;");
    // Every button stays: "+" menu, attach, voice, check mark, Send.
    for (const kept of ['aria-label="Attach photo or file"', 'aria-label={recording ? "Stop voice recording" : "Record voice note"}', 'aria-label="Add check mark"', 'className="ccc-send"']) expect(CHAT).toContain(kept);
    expect(LAYOUT).toContain("<QuickActionMenu>{props.quickActions}</QuickActionMenu>");
    expect(LAYOUT).not.toMatch(/ClaudeCustomerTasksQueue|serviceAlerts|Tasks · /);
    expect(CHAT).not.toContain("bb-board-issues");
  });

  it("cards in the feed (owner, 2026-12-18): prototype call card on the board with every call-card function; light task cards", () => {
    const card = CHAT.slice(CHAT.indexOf("function IncomingCallHandoffCard("), CHAT.indexOf("function renderMentionBody("));
    const board = card.slice(card.indexOf("if (boardLook) {"), card.indexOf('return <article className="ccc-voice-handoff"'));
    // Board only: the card switches on the Baseboard look, so Command Chat keeps its own call card unchanged.
    expect(card).toContain('const boardLook = Boolean(useTaskPopupLook()["data-cct-look"]);');
    expect(card).toContain('return <article className="ccc-voice-handoff"');
    for (const piece of ["{handoff.callerName}", "formatPhoneDisplay(handoff.callerPhone)", "{outcomeLabel(handoff.outcome)}", '["Inbound", cue, dateLabel(timestamp), formatTime(timestamp), duration].filter(Boolean).join(" · ")',
      "{detailText ? <p>{detailText}</p> : null}", "<audio controls preload=\"none\" src={recordingUrl}", "<summary>View transcript</summary>", "transcriptLines(transcript)", "Loading transcript…"]) {
      expect(board, `board call card keeps ${piece}`).toContain(piece);
    }
    // The transcript still loads only when it is opened, through the same lookup.
    expect(board).toContain("onToggle={(event) => setDetailsOpen(");
    expect(card).toContain("enabled: detailsOpen && !preloadedTranscript && Boolean(evidence?.hasTranscript && handoff.vapiCallId)");
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain('${slim ? " cct-card-slim" : ""}${boardFeed ? " bb-task-delivered" : ""}`} {...look} data-task-id={task.id}');
    const css = read("client/src/baseboard/baseboard-board.css");
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .cct-card.cct-card-slim,");
    expect(read("client/src/components/task-popup-light.css")).toContain('[data-cct-look="light"] .cct-slim { border: 1px solid #e5e5e1; background: #ffffff; }');
  });

  it("delivered feed (owner, 2026-12-18): board only, same cards and buttons inside, Command Chat unchanged", () => {
    const start = CHAT.indexOf("  if (boardLook && message.quickAction !== CLAUDE_CUSTOMER_TASK_ACTION) {\n    const at = feedTime(message.ts);");
    const end = CHAT.indexOf("  if (message.quickAction === CLAUDE_CUSTOMER_TASK_ACTION) return", start);
    expect(start).toBeGreaterThan(0);
    const live = CHAT.slice(start, end);
    // Owner-approved card redesign (2026-12-18): the board shows the new cards; Command Chat keeps its own cards.
    for (const card of ["<BoardPaymentCard message={message} />", "<BoardLaunch27Card message={message} />", "<IncomingCallHandoffCard handoff={resolvedCallHandoff}"]) expect(live).toContain(card);
    for (const card of ["<LivePaymentRecoveryCard message={message} />", "<LiveLaunch27ChangeCard message={message} />", "<IncomingCallHandoffCard handoff={resolvedCallHandoff}"]) expect(CHAT.slice(end)).toContain(card);
    // Command Chat's own feed after the board block is unchanged.
    expect(CHAT).toContain("if (confirmationReply) return <ConfirmationReplyCard alert={confirmationReply} timestamp={message.ts} />;");
    expect(CHAT).toContain("if (systemAlert) return <SystemAlertCard alert={systemAlert} timestamp={message.ts} />;");
    expect(CHAT).toContain('return <article className="ccc-group-message ccc-group-message-team ccc-group-message-left ccc-live-team-sms-message">');
    // The task card switches only on the board look, in the feed, outside the popup; the popup and confirmation stay.
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    expect(tasks).toContain('const boardFeed = Boolean(look["data-cct-look"]) && placement === "stream" && !inline;');
    expect(tasks).toContain("{boardCard ? boardCard\n      : compactInstinct ?");
    expect(tasks).toContain("{!inline && <Dialog open={popupOpen} onOpenChange={setPopupOpen}>");
    expect(tasks).toContain("<Dialog open={confirmOpen} onOpenChange={(open) => { if (!busy) setConfirmOpen(open); }}>");
    const delivered = read("client/src/baseboard/BoardDelivered.tsx");
    for (const persona of ['maya: { name: "Maya", photo: maya }', 'felix: { name: "Felix", photo: felix }', 'mabel: { name: "Mabel", photo: mabel }']) expect(delivered).toContain(persona);
    expect(delivered).not.toMatch(/trpc\.|useMutation|useQuery|fetch\(/);
    const css = read("client/src/baseboard/baseboard-board.css");
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .bb-delivered {");
    expect(css).toContain(".bb-root .bb-board.ccc-live.ccc-widget-app .cct-card.bb-task-delivered {");
  });

  it("the board layout adds no lookups or actions of its own", () => {
    expect(LAYOUT).not.toMatch(/trpc\.|useMutation|useQuery|fetch\(/);
  });

  it("email requests on the board use the prototype's email card (owner, 2026-12-18) with the same task buttons", () => {
    const tasks = read("client/src/components/ClaudeCustomerTasks.tsx");
    const css = read("client/src/baseboard/baseboard-board.css");
    const start = tasks.indexOf("const boardCard = boardFeed ?");
    const card = tasks.slice(start, tasks.indexOf("</BoardDelivered> : null;", start));
    // Owner-approved card redesign (2026-12-18): one shared card frame with the Gmail logo, From and Subject rows,
    // the email text, and the same task buttons (Claim / Take over / Mark done, Open task, the email thread).
    expect(card).toContain('"email" in task ? <GmailIcon />');
    expect(card).toContain('["From", <>{name}');
    expect(card).toContain('"email" in task && task.email.subject.trim() ? ["Subject", task.email.subject] : null');
    expect(card).toContain("{excerpt ? <p>");
    expect(card).toContain('"Open the email thread"');
    expect(card.split("{boardFoot}").length - 1).toBe(1);
    expect(tasks).toContain('const openButton = <CardButton aria-haspopup="dialog" aria-label={`Task details: ${task.title}`} onClick={open}>Open task</CardButton>;');
    for (const button of ['"Claim"}</CardButton>}', '"Take over"}</CardButton>}', ">Mark done</CardButton>}"]) expect(tasks).toContain(button);
    // Command Chat keeps its own card: the board card is built only for the board feed.
    expect(tasks).toContain("{boardCard ? boardCard\n      : compactInstinct ?");
  });

  it("team messages on the board have clear rows and spacing (owner, 2026-12-18: \"looks jumbled\"), board only", () => {
    const css = read("client/src/baseboard/baseboard-board.css");
    const P = ".bb-root .bb-board.ccc-live.ccc-widget-app ";
    expect(css).toContain(`${P}.ccc-group-message:hover { background: #f2f2ef; }`);
    expect(css).toContain(`${P}.ccc-message-meta em::before { content: none; }`);
    expect(css).toContain(`${P}.ccc-group-message .ccc-live-grouped-meta { top: 10px !important; left: 4px !important;`);
    expect(css).toContain(`${P}.ccc-group-message p { max-width: 760px; }`);
    // The old left: -54px put follow-up times off the screen; the new rule comes later and wins.
    expect(css.lastIndexOf("left: 4px !important")).toBeGreaterThan(css.lastIndexOf("left: -54px !important"));
    // Every new rule is scoped to the board, so Command Chat keeps its look.
    const block = css.slice(css.indexOf("/* Team messages on the board (owner, 2026-12-18"));
    for (const line of block.split("\n").filter((row) => row.startsWith("."))) expect(line.startsWith(P), line).toBe(true);
  });
});
