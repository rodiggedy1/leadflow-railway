// One card look (owner-approved 2026-12-31, "Build the card look"): the Texts, Leads and Tasks buttons slide their latest
// 10 in as the same cards as the arrival cards; a card opens in place; a finished task shrinks to a slim Done line and never
// disappears; the full Leads and Tasks panels stay one click away. Offline, invented data only.
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CustomerTask } from "@shared/claudeCustomerTasks";
import { BbCard, CardList, LATEST_CARDS, LIST_LEAVE_MS, cardListLabel } from "../client/src/baseboard/cardLook";
import { taskCardsShown } from "../client/src/baseboard/boardTasksModel";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const decode = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const SHELL = read("client/src/baseboard/BbShell.tsx");
const RUNTIME = read("client/src/baseboard/BoardLeadsRuntime.tsx");
const TASKS = read("client/src/baseboard/TaskCards.tsx");
const CARD = read("client/src/baseboard/cardLook.tsx");
const CSS = read("client/src/baseboard/cards.css");

let next = 1;
function task(over: Partial<Record<string, unknown>> = {}): CustomerTask {
  const id = next++;
  return {
    id, version: 1, kind: "claude_customer_task", sessionId: 100 + id, customerName: "Jordan Ellis", customerPhone: "+12025550117",
    sourceMessageId: `m-${id}`, sourceText: "Can you come Friday?", receivedAt: 1_000 + id,
    receivingPhoneNumberId: "PN1", receivingPhoneNumber: "+12025550100", title: "Move the cleaning",
    items: [{ id: "i1", title: "Move it", evidenceQuote: "Friday", completedBy: null, completedAt: null }],
    status: "unclaimed", owner: null, claimedAt: null, completedAt: null, completedBy: null, completionNote: null,
    reply: { text: "Sure!", status: "prepared", providerMessageId: null }, activity: [],
    ...over,
  } as CustomerTask;
}

describe("the card", () => {
  const card = (props: Partial<React.ComponentProps<typeof BbCard>> = {}) => renderToStaticMarkup(React.createElement(BbCard, {
    tone: "task", open: false, onToggle: () => undefined, label: "Task: Move the cleaning", face: React.createElement("span", null, "M"),
    name: "Move the cleaning", tag: React.createElement("span", { className: "bb-acard-tag" }, "Task"), when: "5m", line: "Casey Lark · Friday",
    more: React.createElement("p", null, "More here"), buttons: React.createElement("button", { type: "button", className: "is-primary" }, "Mark done"),
    onClose: () => undefined, ...props,
  }));

  it("face, name, tag, time, message and buttons; the more part is there but shut until the card is opened", () => {
    const html = card();
    expect(decode(html)).toBe("M Move the cleaning Task 5m Casey Lark · Friday More here Mark done");
    expect(html).toContain('class="bb-acard is-task"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/<div inert="">\s*<p>More here<\/p>/);
    expect(html).toContain('aria-label="Close"');
    const opened = card({ open: true });
    expect(opened).toContain('class="bb-acard is-task is-open"');
    expect(opened).toContain('aria-expanded="true"');
    expect(opened).not.toContain("inert");
  });

  it("done: a slim green line with the name, time and Done ✓ — no buttons, no tag, no close, it does not disappear", () => {
    const html = card({ done: true });
    expect(html).toContain('class="bb-acard is-task is-done"');
    expect(decode(html)).toBe("M Move the cleaning 5m · Done ✓ More here");
    expect(html).toMatch(/<div inert="">\s*<p>More here<\/p>/);
    expect(html).not.toMatch(/Mark done|bb-acard-x/);
    expect(CSS).toContain(".bb-root .bb-acard.is-done { grid-template-columns: 28px minmax(0, 1fr); gap: 10px; padding: 10px 14px; background: #f3f9f4;");
  });

  it("the list: a small label with Close, the cards slide in one after another; nothing while closed", () => {
    const html = renderToStaticMarkup(React.createElement(CardList, { open: true, label: "Latest 10 leads", onClose: () => undefined,
      extra: React.createElement("button", { type: "button" }, "All leads") }, React.createElement("p", null, "cards")));
    expect(decode(html)).toBe("Latest 10 leads All leads Close cards");
    expect(renderToStaticMarkup(React.createElement(CardList, { open: false, label: "x", onClose: () => undefined }, "cards"))).toBe("");
    expect(LATEST_CARDS).toBe(10);
    expect(LIST_LEAVE_MS).toBeGreaterThanOrEqual(280 + 9 * 20);
    expect(cardListLabel("tasks", 10)).toBe("Latest 10 tasks");
    expect(cardListLabel("tasks", 4)).toBe("Latest tasks");
    // Esc closes it, except while a popup is open (Esc closes the popup first).
    expect(CARD).toContain(`if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("[role='dialog'][data-state='open']")) onClose();`);
  });

  it("demo look: 44px face, 20px corners, blue main button, grey second button, green ring on leads; scoped to the Baseboard shell", () => {
    expect(CSS).toContain(".bb-root .bb-acard-btns button.is-primary { background: #2d5be3; color: #ffffff; }");
    expect(CSS).toContain("background: #f1f2f4; color: #1f2024;");
    expect(CSS).toContain("0 0 0 2px #3f8f4a");
    expect(CSS).toContain("@keyframes bb-acard-in { from { opacity: 0; transform: translate(28px, -8px) scale(.94); }");
    expect(CSS).toContain("@keyframes bb-acard-out { to { opacity: 0; transform: translate(-40px, -70px) scale(.35); } }");
    const selectors = CSS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "")
      .split("}").map((block) => block.split("{")[0]!.trim()).filter((head) => head && !head.startsWith("@"))
      .flatMap((head) => head.split(",").map((part) => part.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    for (const selector of selectors) expect(selector).toMatch(/^\.bb-root[ .]/);
    expect(CSS).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("the top bar buttons", () => {
  it("Texts slides in its latest 10; Leads and Tasks open their full panels straight away (owner, 2027-01-01)", () => {
    expect(SHELL).toContain("const toggleCardList = (kind: CardListKind) => setCardList((current) => current === kind ? null : kind);");
    expect(SHELL).toContain('onToggleList={() => toggleCardList("texts")}');
    expect(SHELL).toContain("const toggleLeads = () => { if (leadsOpen) closeLeads(); else openLeads(); };");
    expect(SHELL).toContain("<UtilityLeadsButton onOpen={toggleLeads} active={leadsOpen}");
    expect(SHELL).toContain("<UtilityTasksLink onOpen={onOpenTasks ?? toggleOwnTasks} active={tasksActive} />");
    expect(SHELL).not.toContain('toggleCardList("leads")');
    expect(SHELL).not.toContain('toggleCardList("tasks")');
    // The full panels' cards still swoop in when the panel opens.
    expect(CSS).toContain("animation: bb-pcard-swoop .55s");
    expect(SHELL).toContain('listOpen={cardList === "leads"} onCloseList={closeCardList} />');
    expect(SHELL).toContain('<TaskCardList open={cardList === "tasks"} onClose={closeCardList} onOpenConversation={openTaskConversation}');
    // Opening the full Leads or Tasks panel puts the list away.
    expect(SHELL).toContain("    setCardList(null);\n    setLeadsOpen(true);");
    expect(SHELL).toContain("if (tasksActive && !tasksWereOpen.current) { setLeadsOpen(false); setCardList(null); }");
    const stack = read("client/src/baseboard/arrivalStack.tsx");
    expect(stack).toContain('<div className="bb-arrivals-list" ref={setList} />');
  });

  it("nothing is lost: the full panels open from All leads / All tasks, and every other way in still opens them", () => {
    expect(RUNTIME).toContain('extra={<button type="button" onClick={() => { onCloseList(); onOpen(); }}>All leads</button>}');
    expect(TASKS).toContain('extra={<button type="button" onClick={onOpenAll}>All tasks</button>}');
    expect(SHELL).toContain("onOpenAll={() => { setCardList(null); if (!tasksActive) (onOpenTasks ?? toggleOwnTasks)(); }}");
    expect(SHELL).toContain("<LeadsColumnOpener.Provider value={openLeads}>");
    expect(RUNTIME).toContain('<aside id="bb-leads-panel" className="bb-tasks-side bb-leads-side" aria-label="Leads">');
  });
});

describe("lead cards", () => {
  it("the latest 10 leads, newest first (the All leads order), with Call and Claim; a click opens the facts with Text and Details", () => {
    expect(RUNTIME).toContain("{lists.all.slice(0, LATEST_CARDS).map((lead, index) => (");
    const card = RUNTIME.slice(RUNTIME.indexOf("function LeadCard("), RUNTIME.indexOf("/** waitingSince"));
    expect(card).toContain("onClick={() => void data.callLead(lead)}");
    expect(card).toContain("onClick={() => data.claimLead(lead)}>Claim</button>");
    expect(card).toContain("onClick={() => data.openText(lead)}>Text</button>");
    expect(card).toContain("onClick={() => onDetails(lead)}>Details</button>");
    expect(card).not.toMatch(/useMutation|trpc\./);
  });

  it("the new-lead arrival card keeps all four actions and stays until claimed or hidden", () => {
    const alert = RUNTIME.slice(RUNTIME.indexOf("function NewLeadAlert("), RUNTIME.indexOf("function LeadCard("));
    for (const snippet of ["Claim &amp; call", "Claim &amp; text", ">View</button>", ">Hide for me</button>", 'closeLabel="Hide for me"', "+{leads.length - 1} more",
      '<span className="bb-acard-tag is-lead">New lead</span>', "<WaitClock since={leadReceivedAt(lead)} />"]) expect(alert, snippet).toContain(snippet);
    expect(alert).not.toMatch(/setTimeout|setInterval/);
  });
});

describe("task cards", () => {
  it("the latest 10 open tasks, newest first; one already shown stays (as Done) after it is finished", () => {
    const tasks = Array.from({ length: 14 }, (_, i) => task({ receivedAt: 10_000 + i }));
    tasks[13] = { ...tasks[13]!, status: "done" } as CustomerTask;
    const first = taskCardsShown(tasks, new Set());
    expect(first.map((t) => t.receivedAt)).toEqual(Array.from({ length: 10 }, (_, i) => 10_012 - i));
    const seen = new Set(first.map((t) => t.id));
    // The newest one is finished: it stays (slim Done line); nothing new is pushed out of view.
    const done = tasks.map((t) => t.id === first[0]!.id ? { ...t, status: "done" } as CustomerTask : t);
    const after = taskCardsShown(done, seen);
    expect(after[0]!.id).toBe(first[0]!.id);
    expect(after[0]!.status).toBe("done");
    expect(after.filter((t) => t.status !== "done")).toHaveLength(10);
    expect(taskCardsShown([], new Set())).toEqual([]);
  });

  it("every button is the tasks panel's own action: Claim, Mark done (same confirmation box), Looks good, Open text, Open task", () => {
    expect(TASKS).toContain("void context.actions.claim(task.id, expectedOwnerId).catch(() => setError(FAILED));");
    expect(TASKS).toContain("await context.actions.complete(task.id, closeNote);");
    expect(TASKS).toContain("<TaskCompletionConfirm task={task} note={note} pending={pending} error={closeError} allowed={canClose}");
    expect(TASKS).toContain("if (!canClose || pending) return; // the box calls this only once its confirmation is ticked");
    expect(TASKS).toContain('>Mark done</button>');
    expect(TASKS).toContain('"Looks good"');
    expect(TASKS).toContain('{"email" in task ? "Open email" : "Open text"}');
    expect(TASKS).toContain("<CustomerTaskPopup task={popupTask} open");
    // Same close rules as the panel.
    const panel = read("client/src/baseboard/BoardTasksPanel.tsx");
    const rule = `&& (task.status === "unclaimed" || mine || (handled && task.status === "claimed" && ownerId === LEADFLOW_AI_ACTOR.id));`;
    expect(panel).toContain(rule);
    expect(TASKS).toContain(rule);
    expect(TASKS).toContain('done={task.status === "done"}');
  });

  it("uses the board's task list where there is one, else loads the same list only while open", () => {
    expect(TASKS).toContain("return pageTasks ? inner : <ClaudeCustomerTasksProvider callerId=\"\" onOpenConversation={onOpenConversation}>{inner}</ClaudeCustomerTasksProvider>;");
    expect(TASKS).toContain("if (!shown) return null;");
  });
});

// Full panels (owner-approved 2026-12-31, demo "full panels" + "let's do swoop"): every row in "All leads" and in the Tasks
// panel is the same card; nothing the rows had is lost; the cards swoop in from the right only when a panel opens or a tab
// changes, and stay still for anyone whose computer is set to reduce motion.
describe("full Leads and Tasks panels as cards", () => {
  const PANEL = read("client/src/baseboard/BoardTasksPanel.tsx");
  const leadRow = RUNTIME.slice(RUNTIME.indexOf("function LeadRow("), RUNTIME.indexOf("function NewLeadAlert("));
  const taskRow = PANEL.slice(PANEL.indexOf("function TaskRow("), PANEL.indexOf("export function BoardTasksPanel("));

  it("every lead row is a card with its position for the stagger, and keeps every action", () => {
    expect(leadRow).toContain('<BbCard tone="lead" index={index} open={expanded} onToggle={onToggle} label={`Lead: ${lead.name}`}');
    for (const action of ["void data.callLead(lead)", "data.claimLead(lead)", "data.openText(lead)", "data.requestLeadBooked(lead)",
      "void data.unbookLead(lead)", "void data.unclaimLead(lead)", "onDetails(lead)", "<LeadFollowUpStrip", "onLost={onLost}"]) {
      expect(leadRow).toContain(action);
    }
    expect(RUNTIME).toContain("const row = (mode: RowMode, from = 0) => (lead: CommandLead, at: number) => (");
    expect(RUNTIME).toContain('<ul>{lists.upcoming.map(row("coming", lists.now.length))}</ul>');
  });

  it("the Leads panel keeps its tabs, groups, hint, Lost undo, Show more, details and booking popups", () => {
    for (const kept of ["Needs you now <span>{lists.now.length}</span>", "Coming up <span>{lists.upcoming.length}</span>", '"Newest first"',
      "<LeadLostUndoBar key={lostUndo.sessionId}", ">Show more</button>", "<BookingAmountDialog", "<LeadCallNotesDialog",
      'title="Refresh" aria-label="Refresh leads"', 'event.key === "Escape"']) {
      expect(RUNTIME).toContain(kept);
    }
  });

  it("every task row is a card; a finished task is the slim Done line with who closed it; every action stays", () => {
    expect(taskRow).toContain('<BbCard tone="task" index={index} open={expanded} onToggle={onToggle} done={task.status === "done"} label={`Task: ${title}`}');
    expect(taskRow).toContain("side={<TaskClaimer task={task} teams={teams} hideEmpty={rowClaim} />}");
    for (const action of ["onClick={looksGood}>", ">Mark done</button>", 'title="Claim this task" onClick={() => claim()}', "onClick={() => claim(task.owner!.id)}",
      "context.onOpenConversation!(task)", ">Open task</button>", "<TaskCompletionConfirm task={task}", '<p className="bb-acard-error" role="alert">{error}</p>']) {
      expect(taskRow).toContain(action);
    }
    // One Open task button at a time: in the row when nothing else can be done, else inside the opened card.
    expect(taskRow.match(/>Open task<\/button>/g)).toHaveLength(2);
    expect(PANEL).toContain("<ul>{byDay.overdue.map(row(byDay.today.length))}</ul>");
    expect(PANEL).toContain('<div className="bb-tp-chips" role="group" aria-label="Closed by">');
  });

  it("a done card keeps its side (who closed it) and hides the rest", () => {
    const h = React.createElement;
    const html = renderToStaticMarkup(h(BbCard, { tone: "task", done: true, name: "Move the cleaning", side: h("span", null, "Jo"), sub: "Jordan Ellis",
      line: "Friday", buttons: h("button", { type: "button" }, "Mark done") }));
    expect(decode(html)).toBe("Move the cleaning · Done ✓ Jo");
    const open = renderToStaticMarkup(h(BbCard, { tone: "lead", name: "Casey Lark", side: h("span", null, "Rita"), sub: "Thumbtack · Arlington", line: "2 bed" }));
    expect(decode(open)).toContain("Casey Lark Rita 2 bed Thumbtack · Arlington");
  });

  it("Swoop: only the two panels' cards, delayed one after another (capped), on a grey panel, off for reduced motion", () => {
    expect(CSS).toContain(".bb-root #bb-leads-panel .bb-tp-list, .bb-root #bb-tasks-panel .bb-tp-list { border-top: 1px solid #ecece8; background: #f4f4f1; }");
    expect(CSS).toContain("animation: bb-pcard-swoop .55s cubic-bezier(.34, 1.45, .64, 1) both; animation-delay: calc(min(var(--bb-i, 0), 8) * 70ms); }");
    expect(CSS).toContain("@keyframes bb-pcard-swoop { from { opacity: 0; transform: translateX(160px) rotate(5deg) scale(.88); } 60% { opacity: 1; } }");
    const reduced = CSS.slice(CSS.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced.slice(0, reduced.indexOf("}"))).toContain(".bb-root .bb-pcard .bb-acard { animation: none;");
    expect(CSS).not.toContain("!important");
    // Stable keys: opening a card, a refresh or a button press never replays the swoop; a new lead mounts and swoops in.
    expect(RUNTIME).toContain("<LeadRow key={lead.id}");
    expect(PANEL).toContain("<TaskRow key={task.id}");
  });
});

// Fixes after the card look went live (owner, 2027-01-01): "the headers of both the leads and the tasks lost their styling",
// "when you click to text on a lead ... the lead list remains open so you can't text", "if you claim should be able to see
// your photo", and "audit these two lists to make sure that we don't lose functionality".
describe("card look fixes", () => {
  const PANEL = read("client/src/baseboard/BoardTasksPanel.tsx");
  const TEXTS = read("client/src/baseboard/NewTextsButton.tsx");
  const leadCard = RUNTIME.slice(RUNTIME.indexOf("function LeadCard("), RUNTIME.indexOf("/** waitingSince"));
  const leadRow = RUNTIME.slice(RUNTIME.indexOf("function LeadRow("), RUNTIME.indexOf("function NewLeadAlert("));
  const taskCard = TASKS.slice(TASKS.indexOf("function TaskCard("), TASKS.indexOf("function TaskCardsInner("));
  const h = React.createElement;

  it("headers: the panel header, tabs and hint stay white as before; only the list behind the cards is grey", () => {
    expect(CSS).not.toMatch(/#bb-leads-panel, \.bb-root #bb-tasks-panel \{ background/);
    expect(CSS).toContain(".bb-root #bb-leads-panel .bb-tp-list, .bb-root #bb-tasks-panel .bb-tp-list { border-top: 1px solid #ecece8; background: #f4f4f1; }");
    expect(read("client/src/baseboard/baseboard-tasks-panel.css")).toContain("overflow: hidden; border-left: 1px solid #e5e5e1; background: #ffffff;");
  });

  it("a finished task opens again (message, Open text, Open task) and closes back to the slim line", () => {
    const props = { tone: "task" as const, done: true, onToggle: () => undefined, label: "Task: Move the cleaning", face: h("span", null, "M"), name: "Move the cleaning",
      side: h("span", null, "Jo"), line: "Casey Lark", more: h("p", null, "Quote here"), buttons: h("button", { type: "button" }, "Open task") };
    const shut = renderToStaticMarkup(h(BbCard, { ...props, open: false }));
    expect(decode(shut)).toBe("M Move the cleaning · Done ✓ Jo Quote here");
    expect(shut).toContain('aria-expanded="false"');
    expect(shut).not.toContain("disabled");
    const opened = renderToStaticMarkup(h(BbCard, { ...props, open: true }));
    expect(opened).toContain('class="bb-acard is-task is-open is-done"');
    expect(decode(opened)).toBe("M Move the cleaning · Done ✓ Jo Casey Lark Quote here Open task");
    // Without a "more" part a done card stays the plain line.
    expect(renderToStaticMarkup(h(BbCard, { ...props, more: undefined, open: true }))).toContain("disabled");
    expect(CARD).toContain("if ((event.target as Element).closest(\"button, a, input, textarea, select, [role='dialog']\")) return;");
    expect(CARD).not.toContain("Boolean(more) && !done");
  });

  it("who claimed it: photo and name on the slide-in lead and task cards, the same as in the panels", () => {
    expect(RUNTIME).toContain("function LeadClaimer({ lead, callerName, photoFor }");
    expect(leadCard).toContain("side={<LeadClaimer lead={lead} callerName={callerName} photoFor={photoFor} />}");
    expect(leadRow).toContain("side={<LeadClaimer lead={lead} callerName={callerName} photoFor={photoFor} />}");
    expect(RUNTIME).toContain("data={data} callerName={callerName} photoFor={photoFor} onDetails={(item) => setDetailsId(item.id)}");
    expect(PANEL).toContain("export function TaskClaimer({ task, teams, hideEmpty = false }");
    expect(taskCard).toContain('side={<TaskClaimer task={task} teams={teams} hideEmpty={task.status === "unclaimed" && !handled} />}');
    expect(TASKS).toContain('import { KIND_ICONS, TaskClaimer, aiHandled, canOpenText, displayContact, taskAge } from "./BoardTasksPanel";');
  });

  it("the old \"Not claimed yet\" circle is back for a task nobody has and that has no Claim button of its own", () => {
    expect(PANEL).toContain('if (who.kind === "none") return hideEmpty ? null : <span className="bb-tp-unclaimed" title="Not claimed yet" aria-label="Not claimed yet" />;');
  });

  it("opening a text, details or booking from a slide-in list slides the list away so it never covers them", () => {
    expect(RUNTIME).toContain("if (listOpenNow.current && (detailsId !== null || textOpen || data.leadBookingDraft || callNotesLead)) onCloseList();");
    expect(RUNTIME).toContain("}, [callNotesLead, data.leadBookingDraft, detailsId, onCloseList, textOpen]);");
    // Texts: the button opens the texts box again (owner, 2027-01-01); picking a person opens the drawer and closes the box.
    expect(TEXTS).toContain("onClick={() => { texts.onOpen(conversation); onClose(); }}");
    expect(taskCard).toContain('onClick={() => { context.onOpenConversation!(task); onLeave(); }}>{"email" in task ? "Open email" : "Open text"}</button>');
    expect(TASKS).toContain("onPopup={() => setPopupId(task.id)} onLeave={onClose} />");
    // The task popup and Mark done box sit above the list (they stay; closing the list would close them).
    expect(taskCard).not.toMatch(/onPopup\(\);\s*onLeave|setConfirming\(true\); onLeave/);
  });

  it("one Open task button per slide-in task card (in the row when nothing else can be done, else inside)", () => {
    expect(taskCard).toContain('{canClose || task.status === "unclaimed" ? <button type="button" onClick={onPopup}>Open task</button> : null}');
    expect(taskCard).toContain('{!canClose && task.status !== "unclaimed" ? <button type="button" onClick={onPopup}>Open task</button> : null}');
  });

  it("audit against the rows before the card look: every action is still on the lead and task cards", () => {
    for (const action of ["void data.callLead(lead)", "data.claimLead(lead)", "data.openText(lead)", "data.requestLeadBooked(lead)", "void data.unbookLead(lead)",
      "void data.unclaimLead(lead)", "onDetails(lead)", "<LeadFollowUpStrip", "onLost={onLost}", "bought.label"]) expect(leadRow, action).toContain(action);
    for (const action of ["onClick={looksGood}", ">Mark done</button>", "onClick={() => claim()}", "onClick={() => claim(task.owner!.id)}",
      "context.onOpenConversation!(task)", ">Open task</button>", "<TaskCompletionConfirm task={task}"]) expect(PANEL, action).toContain(action);
    for (const control of [">Show more</button>", ">Try again</button>", 'aria-label="Refresh leads"', 'aria-label="Close leads"', 'className="bb-lp-undo',
      'className="bb-lp-pagelink', 'className="bb-lp-hint']) expect(RUNTIME, control).toContain(control);
    for (const control of ['aria-label="Refresh tasks"', 'aria-label="Close tasks"', 'aria-label="Closed by"', 'className="bb-tp-grpfaces']) expect(PANEL, control).toContain(control);
  });
});
