// The top bar's one search (owner-approved 2026-12-22: first "Approve search bar" for texts on the boards, then "Build
// option B" / "Approve top bar": one search for texts, customers, boards and pages). Click it (or press ⌘K / Ctrl K) for
// the boards (recent texts are under the texts button, owner 2026-12-25); type to find texts (past texts too), find customers, boards and pages, and on a
// board, search that board's messages. Picking a text opens the existing Command Chat reply drawer (same send, same AI
// draft, same AI pause); customers, boards and pages are ordinary links; "Search board messages" opens the board's
// existing message search. Nothing here sends a text, saves anything or changes a conversation.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Hash, LayoutGrid, MessageSquareText, Search, UserRound, X } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { trpc } from "@/lib/trpc";
import {
  freshSearchName, highlightParts, openTextHref, pastTextResults, searchTexts, textName, textPreview, textStatus, textTime, timeLabel,
  type BoardTextConversation, type DeepSearchRow,
} from "./boardTextsModel";
import { customerPortraitFor } from "./inboxModel";
import { usePreloadTextHistory } from "./textHistory";
import { goToRows, isSearchShortcut, shortcutHint, type GoToRow } from "./commandBarModel";
import { customerHref, displayPhone } from "./utilityModel";
import type { NewTextsInfo } from "./NewTextsButton";
import "./baseboard-texts.css";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;
const PAST_SEARCH_PAUSE_MS = 350;
const CUSTOMER_LIMIT = 8;

export type CommandSearchTexts = {
  conversations: readonly BoardTextConversation[];
  /** Opens the existing reply drawer for this conversation. */
  onOpen: (conversation: BoardTextConversation) => void;
  portraitFor: (name: string) => string;
  /** The boards' "N new texts" button and list (owner-approved 2026-12-24); left out elsewhere. */
  newTexts?: NewTextsInfo;
};

type Props = {
  /** The texts list, on the boards (Command Chat's own text list). Other pages load the same list when the search opens
   *  (owner, 2026-12-22: "put texts on everything"); a text picked there opens on the Command board. */
  texts?: CommandSearchTexts;
  /** On a board: opens the board's existing message search with these words. */
  onSearchMessages?: (words: string) => void;
  /** ⌘K / Ctrl K jumps here (off on the Bookings page, which uses it for its own search). */
  shortcut?: boolean;
};

type Customer = { phone: string; name: string; address: string | null };
type Row =
  | { kind: "text"; conversation: BoardTextConversation }
  | { kind: "go"; row: GoToRow }
  | { kind: "customer"; customer: Customer }
  | { kind: "messages" };

function Highlight({ text, query }: { text: string; query: string }) {
  const parts = highlightParts(text, query);
  if (!parts) return <>{text}</>;
  return <>{parts[0]}<mark>{parts[1]}</mark>{parts[2]}</>;
}

export function CommandSearch({ texts: boardTexts, onSearchMessages, shortcut = true }: Props) {
  const [query, setQuery] = useState("");
  const [fieldName, setFieldName] = useState(freshSearchName);
  const [open, setOpen] = useState(false);
  // Not on a board: the same text list as the boards (read only), loaded when the search opens.
  const pageTexts = trpc.commandCenter.listCommandChatInbox.useQuery(undefined, { ...QUIET, enabled: !boardTexts && open, staleTime: 30_000 });
  const texts = useMemo<CommandSearchTexts | undefined>(() => {
    if (boardTexts) return boardTexts;
    if (!pageTexts.data) return undefined;
    const conversations = (pageTexts.data as unknown as BoardTextConversation[]).filter((conversation) => Boolean(conversation.leadPhone));
    return { conversations, onOpen: (conversation) => navigate(openTextHref(conversation)), portraitFor: customerPortraitFor };
  }, [boardTexts, pageTexts.data]);
  const [active, setActive] = useState(0);
  // Instant texts (owner-approved 2026-12-22): the highlighted text is loaded ahead, so it is ready when picked.
  const { preload: preloadText, cancel: cancelPreload } = usePreloadTextHistory();
  const [now, setNow] = useState(() => Date.now());
  const [pastTerm, setPastTerm] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const term = query.trim();
  const conversations = texts?.conversations;
  const hint = useMemo(() => shortcutHint(typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent), []);

  // Wait times move while the list is open; the texts themselves refresh with Command Chat's existing text list.
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [open]);

  // ⌘K / Ctrl K jumps into the search from anywhere on the page.
  useEffect(() => {
    if (!shortcut) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isSearchShortcut(event)) return;
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
      setOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcut]);

  // Past texts and customers are searched after a short pause, with the same read-only searches as before (the old
  // inbox's past-text search and the old search panel's customer search).
  useEffect(() => {
    const timer = window.setTimeout(() => setPastTerm(term), PAST_SEARCH_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [term]);
  const settled = pastTerm === term;
  const past = trpc.leads.searchCsInbox.useQuery({ q: pastTerm || " " }, { ...QUIET, enabled: Boolean(texts) && open && pastTerm.length >= 3, staleTime: 30_000 });
  const people = trpc.opsChat.searchCustomers.useQuery({ query: pastTerm || " " }, { ...QUIET, enabled: open && pastTerm.length >= 2, staleTime: 30_000 });

  const recent = useMemo(() => (conversations ? searchTexts(conversations, term) : []), [conversations, term]);
  const found = useMemo(
    () => (conversations && term.length >= 3 && settled ? pastTextResults(recent, conversations, (past.data ?? []) as DeepSearchRow[]) : []),
    [recent, conversations, past.data, term, settled],
  );
  const customers = useMemo(
    () => (term.length >= 2 && settled ? ((people.data as { customers?: Customer[] } | undefined)?.customers ?? []).slice(0, CUSTOMER_LIMIT) : []),
    [people.data, term, settled],
  );
  const goTo = useMemo(() => goToRows(term), [term]);

  // With nothing typed: the boards (no recent texts: they are under the texts button, owner 2026-12-25). With words
  // typed: matching boards and pages first (a few at most), then texts, past texts, customers, and on a board, the
  // board's own message search.
  const groups = useMemo(() => {
    const list: Array<{ label: string; rows: Row[] }> = [];
    const goRows: Row[] = goTo.map((row) => ({ kind: "go", row }));
    if (term && goRows.length) list.push({ label: "Go to", rows: goRows });
    if (term && recent.length) list.push({ label: "Texts", rows: recent.map((conversation) => ({ kind: "text", conversation })) });
    if (found.length) list.push({ label: "Found in past texts", rows: found.map((conversation) => ({ kind: "text", conversation })) });
    if (customers.length) list.push({ label: "Customers", rows: customers.map((customer) => ({ kind: "customer", customer })) });
    if (!term && goRows.length) list.push({ label: "Boards", rows: goRows });
    if (onSearchMessages) list.push({ label: "This board", rows: [{ kind: "messages" }] });
    return list;
  }, [goTo, recent, found, customers, term, onSearchMessages]);
  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const searching = open && term.length >= 2 && (!settled || people.isFetching || (Boolean(texts) && term.length >= 3 && past.isFetching));

  useEffect(() => { setActive(0); }, [term]);
  const highlighted = open ? rows[active] : undefined;
  const highlightedTextId = highlighted?.kind === "text" ? highlighted.conversation.id : 0;
  useEffect(() => {
    if (highlightedTextId > 0) preloadText(highlightedTextId); else cancelPreload();
  }, [highlightedTextId, preloadText, cancelPreload]);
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

  const close = () => { setOpen(false); inputRef.current?.blur(); };
  const pickText = (conversation: BoardTextConversation) => { close(); texts?.onOpen(conversation); };
  const searchMessages = () => { close(); onSearchMessages?.(term); };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setActive((value) => Math.min(rows.length - 1, value + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((value) => Math.max(0, value - 1)); }
    else if (event.key === "Enter" && open && rows[active]) {
      // The highlighted row does what a click on it does (links go through the app's own page switching).
      event.preventDefault();
      listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.click();
    }
  };

  const rowProps = (index: number) => ({
    role: "option" as const, "aria-selected": index === active, "data-index": index,
    onMouseEnter: () => setActive(index), onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
  });
  const rowClass = (index: number, extra = "") => `bb-textsearch-row${extra}${index === active ? " is-active" : ""}`;

  const textRow = (conversation: BoardTextConversation, index: number) => {
    const name = textName(conversation);
    const status = textStatus(conversation, now);
    const at = textTime(conversation);
    return (
      <button key={`t-${index}-${conversation.id}`} type="button" {...rowProps(index)} className={rowClass(index)} onClick={() => pickText(conversation)}>
        <img className="bb-textsearch-face" src={texts?.portraitFor(name)} alt="" />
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

  const renderRow = (row: Row, index: number) => {
    if (row.kind === "text") return textRow(row.conversation, index);
    if (row.kind === "go") {
      return (
        <a key={`g-${row.row.key}`} href={row.row.href} {...rowProps(index)} className={rowClass(index, " is-compact")} onClick={() => setOpen(false)}>
          <span className="bb-textsearch-icon" aria-hidden="true">{row.row.kind === "board" ? <Hash /> : <LayoutGrid />}</span>
          <span className="bb-textsearch-copy"><strong><Highlight text={row.row.label} query={term.replace(/^#/, "")} /></strong></span>
          <span className="bb-textsearch-kind">{row.row.kind === "board" ? "Board" : "Page"}</span>
        </a>
      );
    }
    if (row.kind === "customer") {
      const { customer } = row;
      return (
        <a key={`c-${customer.phone}-${customer.name}`} href={customerHref(customer.phone, customer.name)} {...rowProps(index)} className={rowClass(index, " is-compact")} onClick={() => setOpen(false)}>
          <span className="bb-textsearch-icon" aria-hidden="true"><UserRound /></span>
          <span className="bb-textsearch-copy">
            <strong><Highlight text={customer.name || displayPhone(customer.phone)} query={term} /></strong>
            <small>{customer.address || displayPhone(customer.phone)}</small>
          </span>
        </a>
      );
    }
    return (
      <button key="messages" type="button" {...rowProps(index)} className={rowClass(index, " is-compact")} onClick={searchMessages}>
        <span className="bb-textsearch-icon" aria-hidden="true"><MessageSquareText /></span>
        <span className="bb-textsearch-copy"><strong>{term ? <>Search board messages for “{term}”</> : "Search board messages"}</strong></span>
      </button>
    );
  };

  let index = 0;
  return (
    <div className={`bb-textsearch${open ? " is-open" : ""}`} ref={boxRef}>
      <label className="bb-textsearch-field">
        <Search aria-hidden="true" />
        <input ref={inputRef} value={query} placeholder="Search or jump to anything…" aria-label="Search texts, customers, boards and pages"
          role="combobox" aria-expanded={open} aria-controls="bb-textsearch-list" spellCheck={false}
          // Chrome ignores autocomplete="off" for its saved-address popup, which covered the list (owner, 2026-12-22).
          // A value Chrome does not recognise makes it leave the box alone; the other marks keep password managers out.
          // Its list of words typed before is kept per name: the name is new each time the box loses focus.
          name={fieldName} autoComplete="bb-no-autofill" autoCorrect="off" autoCapitalize="off"
          data-lpignore="true" data-1p-ignore="true" data-form-type="other"
          onBlur={() => setFieldName(freshSearchName())}
          onFocus={() => setOpen(true)} onChange={(event) => { setQuery(event.target.value); setOpen(true); }} onKeyDown={onKeyDown} />
        {query ? (
          <button type="button" className="bb-textsearch-clear" aria-label="Clear search"
            onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(""); inputRef.current?.focus(); }}>
            <X aria-hidden="true" />
          </button>
        ) : shortcut ? <kbd className="bb-textsearch-kbd" aria-hidden="true">{hint}</kbd> : null}
      </label>
      {open ? (
        <div className="bb-textsearch-drop" id="bb-textsearch-list" role="listbox" aria-label="Search results" ref={listRef}>
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <p className="bb-textsearch-group">{group.label}</p>
              {group.rows.map((row) => renderRow(row, index++))}
            </div>
          ))}
          {searching ? <p className="bb-textsearch-more">Searching…</p> : null}
          {!searching && term && !rows.some((row) => row.kind !== "messages") ? <p className="bb-textsearch-empty">Nothing matches “{term}”.</p> : null}
          <p className="bb-textsearch-foot">{texts ? "Texts, customers, boards and pages. Click a text to reply." : "Customers, boards and pages."}</p>
        </div>
      ) : null}
    </div>
  );
}
