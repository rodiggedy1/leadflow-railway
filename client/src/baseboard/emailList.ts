// Baseboard Emails list rules (pure, no React). The "waiting on customer" rule is the one the email workspace already
// uses (laneFor in CommandChatEmailDetail.tsx): a thread whose latest sender is our own inbox address is waiting on
// the customer; every other thread needs a reply.

export type EmailFilter = "All" | "Needs reply" | "Sent" | "Unread";

type ThreadLike = { senderEmail: string | null; isUnread: boolean };

export function emailWaitingOnCustomer(thread: ThreadLike, inboxEmail: string) {
  return Boolean(inboxEmail) && thread.senderEmail?.toLowerCase() === inboxEmail.toLowerCase();
}

export function emailFilterMatches(thread: ThreadLike, filter: EmailFilter, inboxEmail: string) {
  if (filter === "Needs reply") return !emailWaitingOnCustomer(thread, inboxEmail);
  if (filter === "Sent") return emailWaitingOnCustomer(thread, inboxEmail);
  if (filter === "Unread") return thread.isUnread;
  return true;
}

/** Up to two initials for the round picture (prototype .emailavatar). */
export function emailInitials(name: string) {
  const words = name.replace(/@.*$/, "").replace(/[^A-Za-z ]/g, " ").split(" ").filter(Boolean);
  return words.slice(0, 2).map((word) => word[0]!.toUpperCase()).join("") || "?";
}
