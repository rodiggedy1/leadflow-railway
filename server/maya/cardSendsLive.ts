/**
 * Send it / Don't send on a card, wired to the live app (./cardSends): the same tools the teammates use, with exactly what was
 * shown on the card. No AI call.
 */
import type { ChatRow } from "./chat";
import { answerCardSend, type CardSendDeps } from "./cardSends";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export async function answerCardSendLive(db: Db, input: { messageId: number; send: boolean; by: string; person?: { id: string; name: string } }) {
  const [{ createMayaTools }, { broadcastOpsUpdate }, { sendPushToAll }] = await Promise.all([import("./tools"), import("../sseBroadcast"), import("../webPush")]);
  const broadcast: CardSendDeps["broadcast"] = (event, data) => broadcastOpsUpdate(event as never, data as never);
  return answerCardSend(db, input, {
    broadcast,
    run: async ({ item, card, teammate, messageId, by }) => {
      if (item.tool === "reply_in_portal" || item.tool === "reply_by_email") return (await (await import("./followThroughTools")).createCardTools(db, card, teammate)).run(item.tool, item.input);
      const asked: ChatRow = { ...card, id: messageId, threadParentId: card.id, authorName: by, authorRole: "office", quickAction: null, metadata: null, replyToId: null };
      const tools = await createMayaTools(db, asked, { teammate, ...(item.files ? { attached: item.files } : {}), post: { broadcast, push: (push) => sendPushToAll(push as never) } });
      const result = await tools.run(item.tool, item.input);
      // A call starts here; how it went comes in the card's thread.
      if (result.action?.ok) await tools.afterReply?.();
      return result;
    },
  });
}
