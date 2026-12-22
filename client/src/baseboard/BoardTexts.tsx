// Texts search bar in the top bar of every board (owner-approved 2026-12-22, "Approve search bar"; the waiting strip,
// texts tab and ⌘K pop-up were dropped at the owner's request). Click it for the recent texts and their status, type a
// name, number or word to narrow them (past texts too), and pick one to open it in the existing Command Chat reply drawer
// (same send, same AI draft, same AI pause). Nothing here sends a text, saves anything or changes a conversation.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Search, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import {
  highlightParts, pastTextResults, searchTexts, textName, textPreview, textStatus, textTime, timeLabel,
  type BoardTextConversation, type DeepSearchRow,
} from "./boardTextsModel";
import "./baseboard-texts.css";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;
const PAST_SEARCH_PAUSE_MS = 350;

type Props = {
  conversations: readonly BoardTextConversation[];
  /** Opens the existing reply drawer for this conversation. */
  onOpen: (conversation: BoardTextConversation) => void;
  portraitFor: (name: string) => string;
};

function Highlight({ text, query }: { text: string; query: string }) {
  const parts = highlightParts(text, query);
  if (!parts) return <>{text}</>;
  return <>{parts[0]}<mark>{parts[1]}</mark>{parts[2]}</>;
}

export function TextsSearchBar({ conversations, onOpen, portraitFor }: Props) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [pastTerm, setPastTerm] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const term = query.trim();

  // Wait times move while the list is open; the texts themselves refresh with Command Chat's existing text list.
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [open]);

  // Past texts are searched after a short pause, with the search the old inbox uses (read-only).
  useEffect(() => {
    const timer = window.setTimeout(() => setPastTerm(term), PAST_SEARCH_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [term]);
  const past = trpc.leads.searchCsInbox.useQuery({ q: pastTerm || " " }, { ...QUIET, enabled: open && pastTerm.length >= 3, staleTime: 30_000 });

  const recent = useMemo(() => searchTexts(conversations, term), [conversations, term]);
  const found = useMemo(
    () => (term.length >= 3 && pastTerm === term ? pastTextResults(recent, conversations, (past.data ?? []) as DeepSearchRow[]) : []),
    [recent, conversations, past.data, term, pastTerm],
  );
  const rows = useMemo(() => [...recent, ...found], [recent, found]);
  const searchingPast = open && term.length >= 3 && (pastTerm !== term || past.isFetching);

  useEffect(() => { setActive(0); }, [term]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // Clicking anywhere outside closes the list.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (!boxRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (conversation: BoardTextConversation) => {
    setOpen(false);
    inputRef.current?.blur();
    onOpen(conversation);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") { event.preventDefault(); setOpen(false); inputRef.current?.blur(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setActive((value) => Math.min(rows.length - 1, value + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((value) => Math.max(0, value - 1)); }
    else if (event.key === "Enter") { const row = rows[active]; if (open && row) { event.preventDefault(); pick(row); } }
  };

  const row = (conversation: BoardTextConversation, index: number) => {
    const name = textName(conversation);
    const status = textStatus(conversation, now);
    const at = textTime(conversation);
    return (
      <button key={`${index}-${conversation.id}`} type="button" role="option" aria-selected={index === active} data-index={index}
        className={`bb-textsearch-row${index === active ? " is-active" : ""}`}
        onMouseEnter={() => setActive(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(conversation)}>
        <img className="bb-textsearch-face" src={portraitFor(name)} alt="" />
        <span className="bb-textsearch-copy">
          <span className="bb-textsearch-top">
            <strong><Highlight text={name} query={term} /></strong>
            {conversation.personType === "team" ? <i className="bb-textsearch-tag">Team</i> : null}
            <time>{at ? timeLabel(now - at) : ""}</time>
          </span>
          <small>
            {conversation.leadPhone ? <><Highlight text={conversation.leadPhone} query={term} /> · </> : null}
            <Highlight text={textPreview(conversation)} query={term} />
          </small>
          {status ? <span className={`bb-textsearch-status is-${status.kind}`}>{status.label}</span> : null}
        </span>
      </button>
    );
  };

  return (
    <div className={`bb-textsearch${open ? " is-open" : ""}`} ref={boxRef}>
      <label className="bb-textsearch-field">
        <Search aria-hidden="true" />
        <input ref={inputRef} value={query} placeholder="Search texts — name, number or words" aria-label="Search texts"
          role="combobox" aria-expanded={open} aria-controls="bb-textsearch-list" autoComplete="off" spellCheck={false}
          onFocus={() => setOpen(true)} onChange={(event) => { setQuery(event.target.value); setOpen(true); }} onKeyDown={onKeyDown} />
        {query ? (
          <button type="button" className="bb-textsearch-clear" aria-label="Clear search"
            onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(""); inputRef.current?.focus(); }}>
            <X aria-hidden="true" />
          </button>
        ) : null}
      </label>
      {open ? (
        <div className="bb-textsearch-drop" id="bb-textsearch-list" role="listbox" aria-label="Texts" ref={listRef}>
          {recent.length ? <p className="bb-textsearch-group">Recent texts</p> : null}
          {recent.map((conversation, index) => row(conversation, index))}
          {found.length ? <p className="bb-textsearch-group">Found in past texts</p> : null}
          {found.map((conversation, index) => row(conversation, recent.length + index))}
          {!rows.length ? (
            <p className="bb-textsearch-empty">{searchingPast ? "Searching past texts…" : term ? `No texts match “${term}”.` : "No texts yet."}</p>
          ) : searchingPast ? <p className="bb-textsearch-more">Searching past texts…</p> : null}
          <p className="bb-textsearch-foot">Searches every customer and team text. Click one to reply.</p>
        </div>
      ) : null}
    </div>
  );
}
