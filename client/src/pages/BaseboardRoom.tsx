// Baseboard boards (owner, 2026-12-18): "build out the boards, for now put three of the ai that we are using as the top
// pictures for each of the other boards. after you build them I will give you the rules for these boards"; then "a
// different team of three bots for each board" (see BOARD_TEAMS in baseboard/boardRoom.ts).
// One team chat room per board (Announcements, Same day operations, Sales, Renewals, Payments, Schedule, Outbound Sales,
// Office) at /admin/boards/<key>, in the light Baseboard look. Messages use the existing ops chat send and list, the
// same ones Command Chat uses, in the board's own channel. The AI does not post or act here until the owner sets rules.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { trpc } from "@/lib/trpc";
import { BbShell } from "@/baseboard/BbShell";
import { BOARD_PERSONAS, feedTime } from "@/baseboard/BoardDelivered";
import { COMMAND_CHAT_HREF } from "@/baseboard/shellModel";
import { BOARD_TEAMS, boardRoom, boardTeam, newestMessageId, roomInitials, roomPlaceholder, roomRows, type RoomMessage } from "@/baseboard/boardRoom";
import "@/baseboard/baseboard-board.css";
import "@/baseboard/baseboard-room.css";

// Every AI teammate's picture by name, for their messages on any board.
const AI_PHOTOS: Record<string, string> = Object.fromEntries([...Object.values(BOARD_PERSONAS), ...Object.values(BOARD_TEAMS).flat()].map((bot) => [bot.name.toLowerCase(), bot.photo]));

export default function BaseboardRoom({ params }: { params: { key?: string } }) {
  const room = boardRoom(params.key);
  const team = boardTeam(room?.key);
  const utils = trpc.useUtils();
  const me = trpc.agents.me.useQuery(undefined, { retry: false, staleTime: 5 * 60_000 });
  const myName = (me.data as { name?: string } | null | undefined)?.name ?? "";
  const signedIn = Boolean(me.data);
  const channel = room?.key ?? "";
  const list = trpc.opsChat.listChannelMessages.useQuery({ channel }, {
    enabled: Boolean(room) && signedIn, retry: false, refetchInterval: 8_000, refetchOnWindowFocus: true,
  });
  const staff = trpc.opsChat.directMessageInbox.useQuery(undefined, { enabled: signedIn, retry: false, staleTime: 5 * 60_000 });
  const photos = useMemo(() => {
    const map = new Map<string, string>(Object.entries(AI_PHOTOS));
    for (const person of (staff.data ?? []) as Array<{ name: string; photoUrl: string | null }>) {
      if (person.photoUrl) map.set(person.name.toLowerCase(), person.photoUrl);
    }
    return map;
  }, [staff.data]);
  const messages = list.data as RoomMessage[] | undefined;
  const rows = useMemo(() => roomRows(messages), [messages]);

  // Read up to the newest message while the board is open (the sidebar number then clears).
  const markRead = trpc.opsChat.markBoardRead.useMutation({ onSuccess: () => void utils.opsChat.boardUnreadCounts.invalidate() });
  const markedUpTo = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!room) return;
    const newest = newestMessageId(messages);
    if (newest > (markedUpTo.current[room.key] ?? 0) && document.visibilityState === "visible") {
      markedUpTo.current[room.key] = newest;
      markRead.mutate({ channel: room.key as Parameters<typeof markRead.mutate>[0]["channel"], lastMessageId: newest });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, room?.key]);

  // Keep the newest message in view (unless the person has scrolled up to read older ones).
  const stream = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  useEffect(() => {
    const element = stream.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [rows.length]);

  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const send = trpc.opsChat.sendMessage.useMutation({
    onSuccess: () => {
      setDraft("");
      stickToBottom.current = true;
      void utils.opsChat.listChannelMessages.invalidate({ channel });
    },
    onError: (failure) => setError(failure.message || "The message didn't send. Try again."),
  });
  const submit = () => {
    const body = draft.trim();
    if (!room || !body || send.isPending) return;
    setError(null);
    send.mutate({ channel: room.key, body, authorName: myName || "MIB Team", authorRole: "office" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <BbShell active={null} activeBoard={room?.key}>
      <section className="bb-board bb-roomboard" aria-label={room ? `${room.label} board` : "Board"}>
        {!room ? (
          <p className="bb-roomnote">That board doesn't exist. <a href={COMMAND_CHAT_HREF}>Open Command Chat</a>.</p>
        ) : (
          <>
            <header className="bb-board-head">
              <div className="bb-roomfaces" aria-label="AI on this board">
                {team.map((member) => (
                  <span key={member.name} className="bb-roomface" title={`${member.name} · ${member.role}`}>
                    <img src={member.photo} alt={member.name} />
                  </span>
                ))}
              </div>
              <div className="bb-board-pill">
                <strong>{room.label}</strong>
                <small>{team.map((member) => member.name).join(" · ")}</small>
              </div>
            </header>
            <div className="bb-board-convo">
              <div className="bb-roomstream" ref={stream} onScroll={(event) => {
                const element = event.currentTarget;
                stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
              }}>
                {me.isLoading ? <p className="bb-roomnote">Loading…</p>
                  : !signedIn ? <p className="bb-roomnote">Please sign in on <a href={COMMAND_CHAT_HREF}>Command Chat</a> to see this board.</p>
                  : list.isLoading ? <p className="bb-roomnote">Loading messages…</p>
                  : list.isError ? <p className="bb-roomnote">Messages couldn't load. <button type="button" onClick={() => void list.refetch()}>Try again</button></p>
                  : rows.length === 0 ? (
                    <div className="bb-roomempty">
                      <strong>This is the start of {room.label}.</strong>
                      <span>Messages you send here are seen by the whole team.</span>
                    </div>
                  ) : rows.map((row) => row.kind === "day" ? (
                    <div key={row.key} className="bb-roomday"><span>{row.label}</span></div>
                  ) : (
                    <article key={row.key} className={`bb-roommsg${row.grouped ? " is-grouped" : ""}`}>
                      {row.grouped ? <time className="bb-roommsg-side">{feedTime(row.message.ts)}</time> : (
                        <span className="bb-roommsg-avatar" aria-hidden="true">
                          {roomInitials(row.message.from)}
                          {photos.get(row.message.from.toLowerCase()) ? <img src={photos.get(row.message.from.toLowerCase())} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} /> : null}
                        </span>
                      )}
                      <div className="bb-roommsg-body">
                        {row.grouped ? null : <div className="bb-roommsg-meta"><strong>{row.message.from}</strong><time>{feedTime(row.message.ts)}</time></div>}
                        <p>{row.message.body}</p>
                      </div>
                    </article>
                  ))}
              </div>
              {signedIn ? (
                <form className="bb-board-composer bb-roomcomposer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
                  <textarea rows={1} value={draft} placeholder={roomPlaceholder(room.label)} aria-label={roomPlaceholder(room.label)}
                    onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} maxLength={4000} />
                  <button type="submit" className="bb-roomsend" disabled={!draft.trim() || send.isPending}>{send.isPending ? "Sending…" : "Send"}</button>
                </form>
              ) : null}
              {error ? <p className="bb-roomerror" role="alert">{error}</p> : null}
            </div>
          </>
        )}
      </section>
    </BbShell>
  );
}
