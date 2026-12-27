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
    expect(threadEntry).toContain("<MessageCards id={entry.id} from={entry.from} role={entry.role} metadata={entry.metadata ?? null} ts={entry.ts} />");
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
