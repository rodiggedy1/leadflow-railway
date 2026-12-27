/**
 * Cards and tables in threads (owner, 2026-12-26: "make sure all cards and tables work in threads as well", approved A and B).
 * A: every card under a message is drawn by one shared piece (MessageCards), used by the feed and by threads.
 * B: a thread that starts from a card shows that card at its top.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const page = readFileSync(join(__dirname, "../client/src/pages/CommandChatExactLive.tsx"), "utf8");
const between = (start: string, end: string) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
const cardsPiece = between("function MessageCards(", "type ThreadEntryLike");
const feedMessage = between("function LiveMessage(", "function DeletedLiveMessage(");
const threadEntry = between("function LiveThreadEntry(", "function LeadBookingAmountModal(");
const rootCard = between("function ThreadRootCard(", "function threadRootHasCard(");

const CARDS = ["<AgentCallResult", "<AgentTimers", "<GroupTextCard", "<InvoiceSetupCard", "<InvoicePersonPanel", "<AgentCleaningPhotos",
  "<LeadPipelineCard", "<FollowUpsCard", "<TodaysJobsCard", "<MoneyDeskCard", "<AgentActionLines", "<HandoffOpenCard"];

describe("A: the same cards in the feed and in threads", () => {
  it("every card is in the shared piece, and only there", () => {
    for (const card of CARDS) {
      expect(cardsPiece, card).toContain(card);
      expect(feedMessage, card).not.toContain(card);
      expect(threadEntry, card).not.toContain(card);
    }
  });
  it("the feed and threads both draw the shared piece", () => {
    expect(feedMessage).toContain("<MessageCards id={message.id} from={message.from} role={message.role} metadata={message.metadata} ts={message.ts} />");
    expect(threadEntry).toContain("<MessageCards id={entry.id} from={entry.from} role={entry.role} metadata={entry.metadata ?? null} ts={entry.ts} inThread />");
  });
  it("a plan or morning update shows as its list in threads too", () => {
    expect(feedMessage).toContain("agentPlanBody(message.body, message.metadata, mentionPattern)");
    expect(threadEntry).toContain("agentPlanBody(entry.body, entry.metadata ?? null, extras.mentionPattern)");
  });
  it("the Today's jobs table under a thread reply (the owner's screenshot)", () => {
    expect(cardsPiece).toContain("const todaysJobs = agent ? todaysJobsFromMetadata(metadata) : null;");
    expect(cardsPiece).toContain("{agent && todaysJobs && <TodaysJobsCard meta={todaysJobs} agent={from} />}");
  });
});

describe("B: the card a thread starts from, at its top", () => {
  it("draws the same card as the feed for each kind", () => {
    for (const card of ["<ClaudeCustomerTaskStreamCard", "<BoardPaymentCard", "<LivePaymentRecoveryCard", "<BoardLaunch27Card", "<LiveLaunch27ChangeCard",
      "<LockoutCaseCard", "<EmergencyCaseCard", "<BoardConfirmationReply", "<ConfirmationReplyCard", "<IncomingCallHandoffCard", "<BoardAlertCard", "<SystemAlertCard"]) {
      expect(rootCard, card).toContain(card);
    }
  });
  it("only at the top of a thread, in place of the card's text; plain messages are unchanged", () => {
    expect(threadEntry).toContain("const rootCard = root && threadRootHasCard(entry);");
    expect(threadEntry).toContain(': rootCard ? <div className="bb-thread-root-card"><ThreadRootCard entry={entry} /></div> : ');
  });
  it("a task card needs the task list; on the Threads page (no list) the text shows instead of an error", () => {
    expect(rootCard).toContain("return hasTasks ? <ClaudeCustomerTaskStreamCard taskId={customerTaskIdFromMessage(message)} /> : null;");
    expect(readFileSync(join(__dirname, "../client/src/components/ClaudeCustomerTasks.tsx"), "utf8")).toContain("return useContext(TaskContext) !== null;");
  });
});

// Owner, 2026-12-27: "in threads you need to resize cards to fit the viewing space. biggest issue are the big cards like job status".
describe("cards fit the thread pane", () => {
  const css = (file: string) => readFileSync(join(__dirname, "../client/src", file), "utf8");
  const pageCss = css("pages/command-chat-exact-live.css");
  const threadCss = css("baseboard/baseboard-thread.css");

  it("a reply's cards sit in their own box, so the name line's side-by-side layout never squeezes a card into a column", () => {
    expect(threadEntry).toContain('<section className="ccc-thread-cards"><MessageCards id={entry.id}');
    expect(pageCss).toContain(".ccc-live-thread-entry>div>div{display:flex"); // the name line's rule is unchanged
    expect(pageCss).toContain(".ccc-live-thread-entry .ccc-thread-cards{display:block;min-width:0;max-width:100%}");
  });

  it("the reply's text styles (bold names, times, chat bubbles) stay off the cards", () => {
    for (const rule of [".ccc-live-thread-entry strong:not(.ccc-thread-cards *){", ".ccc-live-thread-entry time:not(.ccc-thread-cards *){",
      ".ccc-live-thread-entry p:not(.ccc-thread-cards *){", ".ccc-live-thread-entry.is-mine p:not(.ccc-thread-cards *){", ".ccc-live-thread-entry.is-root p:not(.ccc-thread-cards *){"]) {
      expect(pageCss).toContain(rule);
    }
    for (const rule of [".ccc-live-thread-entry strong:not(.ccc-thread-cards *) {", ".ccc-live-thread-entry time:not(.ccc-thread-cards *) {",
      ".ccc-live-thread-entry p:not(.ccc-thread-cards *),", ".ccc-live-thread-entry.is-mine p:not(.ccc-thread-cards *),", ".ccc-live-thread-entry.is-root p:not(.ccc-thread-cards *) {"]) {
      expect(threadCss).toContain(rule);
    }
  });

  it("Today's jobs follows its own width: smaller team column and every other hour, then every third hour", () => {
    const jobs = css("baseboard/todays-jobs.css");
    expect(jobs).toContain(".tj-card { container: tj-card / inline-size; }");
    expect(jobs).toContain("@container tj-card (max-width: 700px) {");
    expect(jobs).toContain(".tj-tick:nth-child(even) { visibility: hidden; }");
    expect(jobs).toContain("@container tj-card (max-width: 460px) {");
    expect(jobs).toContain(".tj-tick:not(:nth-child(3n+1)) { visibility: hidden; }");
    expect(jobs).toContain("@media (max-width: 560px)"); // the small-window rules stay
    expect(css("baseboard/TodaysJobsCard.tsx")).toContain("left: `clamp(28px, ${view.nowPct}%, calc(100% - 28px))`");
  });

  it("Money Desk folds by its own width too", () => {
    const md = css("baseboard/money-desk.css");
    expect(md).toContain(".bb-root .md-board-card { container: md-card / inline-size; }");
    expect(md).toContain("@container md-card (max-width: 640px) {");
    expect(md).toContain("@media (max-width: 760px) {");
  });
});
