// Baseboard #mib-command board (owner, 2026-12-18): "this will be the main board". It is Command Chat itself
// (CommandChatExactLive) shown in the Baseboard board layout, so every message, card, action and pop-up works
// exactly as on /admin/command-chat. Same access as Command Chat (its own sign-in check). Command Chat is unchanged.
import CommandChatExactLive from "./CommandChatExactLive";

export default function BaseboardBoard() {
  return <CommandChatExactLive layout="board" />;
}
