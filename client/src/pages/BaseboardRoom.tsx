// Baseboard boards (owner, 2026-12-18): "build out the boards, for now put three of the ai that we are using as the top
// pictures for each of the other boards"; then "a different team of three bots for each board" (BOARD_TEAMS in
// baseboard/boardRoom.ts). Board routing (owner-approved 2026-12-18): "Every incoming message should be classified and
// routed directly to the appropriate departmental board." Each board (Announcements, Same day operations, Sales,
// Renewals, Payments, Schedule, Outbound Sales (now Human resources), Office (now Quality control)) at /admin/boards/<key> is the same board page as Command Chat
// (CommandChatExactLive, layout="board"), showing the cards routed to it plus its own team chat, with every card's
// buttons and pop-ups unchanged. Messages typed here go to the board's own chat channel.
import { BbShell } from "@/baseboard/BbShell";
import { COMMAND_CHAT_HREF } from "@/baseboard/shellModel";
import { boardRoom } from "@/baseboard/boardRoom";
import CommandChatExactLive from "./CommandChatExactLive";
import "@/baseboard/baseboard-board.css";
import "@/baseboard/baseboard-room.css";

export default function BaseboardRoom({ params }: { params: { key?: string } }) {
  const room = boardRoom(params.key);
  if (!room) {
    return (
      <BbShell active={null}>
        <section className="bb-board bb-roomboard" aria-label="Board">
          <p className="bb-roomnote">That board doesn't exist. <a href={COMMAND_CHAT_HREF}>Open Command Chat</a>.</p>
        </section>
      </BbShell>
    );
  }
  // A new page per board, so nothing from one board (scroll, drafts, read position) carries into the next.
  return <CommandChatExactLive key={room.key} layout="board" board={room.key} />;
}
