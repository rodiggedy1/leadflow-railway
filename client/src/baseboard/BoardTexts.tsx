// Texts on the boards (owner-approved 2026-12-22, "Approve board texts"): the waiting strip under the board title, the
// texts dock on the right edge (T) and quick find (⌘K / Ctrl K). Every reply opens the existing Command Chat reply drawer
// (same send, same AI draft, same AI pause), so nothing here sends a text, saves anything or changes a conversation.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, Clock3, MessageSquareText, Search, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import {
  agoLabel, CAUGHT_UP_SHOW_MS, deepResultConversation, groupTexts, highlightParts, inScope, isDockKey, isFindKey, isWaiting,
  lastReplyAt, matchesText, newlyWaiting, phoneTen, stripMode, stripPeople, textName, textPreview, textTime, waitLabel, waitTone,
  type BoardOf, type BoardTextConversation, type TextsScope, type TextsTab,
} from "./boardTextsModel";
import "./baseboard-texts.css";

const QUIET = { retry: false, throwOnError: false, refetchOnWindowFocus: false } as const;
const SCOPE_KEY = "bb-texts-scope";
const PULSE_MS = 2_400;
const RECENT_LIMIT = 30;

type Props = {
  conversations: readonly BoardTextConversation[];
  boardKey: string;
  /** Opens the existing reply drawer for this conversation. */
  onOpen: (conversation: BoardTextConversation) => void;
  portraitFor: (name: string) => string;
  /** The right edge is taken (tasks panel, thread or a reply drawer): the dock tab steps aside. */
  edgeHidden: boolean;
};

function readScope(): TextsScope {
  try { return window.localStorage.getItem(SCOPE_KEY) === "board" ? "board" : "all"; } catch { return "all"; }
}
function saveScope(scope: TextsScope) {
  try { window.localStorage.setItem(SCOPE_KEY, scope); } catch { /* private window: the choice lasts until reload */ }
}
function isTyping(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  if (!element) return false;
  const tag = element.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable;
}
const firstName = (name: string) => name.split(/\s+/)[0] || name;

function Highlight({ text, query }: { text: string; query: string }) {
  const parts = highlightParts(text, query);
  if (!parts) return <>{text}</>;
  return <>{parts[0]}<mark>{parts[1]}</mark>{parts[2]}</>;
}

function Avatar({ conversation, portraitFor }: { conversation: BoardTextConversation; portraitFor: (name: string) => string }) {
  const name = textName(conversation);
  return <img className={`bb-texts-face${conversation.personType === "team" ? " is-team" : ""}`} src={portraitFor(name)} alt="" />;
}

function WaitPill({ conversation, now }: { conversation: BoardTextConversation; now: number }) {
  const waited = now - textTime(conversation);
  return <span className={`bb-texts-wait is-${waitTone(waited)}`}><Clock3 aria-hidden="true" />Waiting {waitLabel(waited)}</span>;
}

/**
 * The texts UI for one board. Returns the strip (placed under the board title) and the layer (dock tab, dock panel and
 * quick find, placed in a fixed layer over the page).
 */
export function useBoardTexts({ conversations, boardKey, onOpen, portraitFor, edgeHidden }: Props): { strip: ReactNode; layer: ReactNode } {
  const [now, setNow] = useState(() => Date.now());
  const [dockOpen, setDockOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [tab, setTab] = useState<TextsTab>("waiting");
  const [scope, setScopeState] = useState<TextsScope>(readScope);
  const [dockQuery, setDockQuery] = useState("");
  const setScope = useCallback((next: TextsScope) => { setScopeState(next); saveScope(next); }, []);

  // Timers move on their own; the list itself refreshes with Command Chat's existing 15-second text list.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // "This board": which board each conversation is on (read-only lookup), only while that switch is chosen.
  const phones = useMemo(() => Array.from(new Set(conversations.map((c) => phoneTen(c.leadPhone)).filter((p): p is string => Boolean(p)))).sort().slice(0, 400), [conversations]);
  const boardsQuery = trpc.opsChat.textBoards.useQuery({ phones }, { ...QUIET, enabled: scope === "board" && phones.length > 0, staleTime: 60_000, refetchInterval: 60_000 });
  const boards: BoardOf | null = boardsQuery.data?.boards ?? null;
  const boardsFailed = scope === "board" && boardsQuery.isError;
  const effectiveScope: TextsScope = boardsFailed ? "all" : scope;
  const scoped = useMemo(() => conversations.filter((c) => inScope(c, effectiveScope, boardKey, boards)), [conversations, effectiveScope, boardKey, boards]);
  const groups = useMemo(() => groupTexts(scoped), [scoped]);
  const strip = useMemo(() => stripPeople(scoped, now), [scoped, now]);
  const lastReply = useMemo(() => lastReplyAt(scoped), [scoped]);

  // All caught up: spelled out for a few seconds (on arrival, or when the last person is answered), then a quiet check.
  const [caughtUpSince, setCaughtUpSince] = useState<number | null>(() => Date.now());
  const waitingCount = strip.length;
  const hadWaiting = useRef(waitingCount > 0);
  useEffect(() => {
    if (hadWaiting.current && waitingCount === 0) setCaughtUpSince(Date.now());
    hadWaiting.current = waitingCount > 0;
  }, [waitingCount]);
  useEffect(() => {
    if (caughtUpSince === null) return;
    const left = CAUGHT_UP_SHOW_MS - (Date.now() - caughtUpSince);
    if (left <= 0) return;
    const timer = window.setTimeout(() => setNow(Date.now()), left + 50);
    return () => window.clearTimeout(timer);
  }, [caughtUpSince]);
  const mode = stripMode(waitingCount, caughtUpSince, now);

  // One soft pulse for someone who just started waiting (not for everyone already there when the board opened).
  const seenWaiting = useRef<Set<number> | null>(null);
  const [pulseIds, setPulseIds] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    const fresh = newlyWaiting(seenWaiting.current, strip);
    seenWaiting.current = new Set(strip.map((c) => c.id));
    if (!fresh.length) return;
    setPulseIds(new Set(fresh));
    const timer = window.setTimeout(() => setPulseIds(new Set()), PULSE_MS);
    return () => window.clearTimeout(timer);
  }, [strip]);

  const open = useCallback((conversation: BoardTextConversation) => { setDockOpen(false); setFindOpen(false); onOpen(conversation); }, [onOpen]);

  // Keys: T opens or closes the dock (never while typing); ⌘K / Ctrl K opens quick find; Esc closes the dock.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isFindKey(event)) { event.preventDefault(); setDockOpen(false); setFindOpen(true); return; }
      if (findOpen) return;
      if (event.key === "Escape" && dockOpen) { setDockOpen(false); return; }
      if (isDockKey(event, isTyping(event.target))) { event.preventDefault(); setDockOpen((value) => !value); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dockOpen, findOpen]);

  const stripNode = (
    <div className={`bb-texts-strip is-${mode}`} aria-live="polite">
      {mode === "waiting" ? (
        <div className="bb-texts-strip-row">
          <span className="bb-texts-strip-label" title="Waiting on us"><Clock3 aria-hidden="true" /><span>Waiting on us</span></span>
          <div className="bb-texts-chips" role="list">
            {strip.map((conversation) => {
              const name = textName(conversation);
              const waited = now - textTime(conversation);
              return <button key={conversation.id} type="button" role="listitem" className={`bb-texts-chip${pulseIds.has(conversation.id) ? " is-new" : ""}`}
                title={`${name}: ${textPreview(conversation)}`} onClick={() => open(conversation)}>
                <Avatar conversation={conversation} portraitFor={portraitFor} />
                <span>{firstName(name)}</span>
                <b className={`is-${waitTone(waited)}`}>{waitLabel(waited)}</b>
              </button>;
            })}
          </div>
          <button type="button" className="bb-texts-strip-find" onClick={() => setFindOpen(true)} aria-label="Find a text"><Search aria-hidden="true" /><kbd>⌘K</kbd></button>
        </div>
      ) : mode === "caught-up" ? (
        <div className="bb-texts-caughtup"><span className="bb-texts-check"><Check aria-hidden="true" /></span>All caught up{lastReply ? <small> · last reply {agoLabel(now - lastReply)}</small> : null}</div>
      ) : (
        <button type="button" className="bb-texts-quietcheck" onClick={() => setDockOpen(true)}
          title={`All caught up${lastReply ? ` · last reply ${agoLabel(now - lastReply)}` : ""}. Press T for texts, ⌘K to find one.`} aria-label="All caught up. Open texts">
          <Check aria-hidden="true" />
        </button>
      )}
    </div>
  );

  const list = tab === "waiting" ? groups.waiting : tab === "team" ? groups.team : groups.all;
  const filtered = dockQuery.trim() ? list.filter((c) => matchesText(c, dockQuery)) : list;

  const dockNode = (
    <>
      {!dockOpen && !edgeHidden ? (
        <button type="button" className={`bb-texts-tab${groups.waiting.length ? " has-waiting" : ""}`} onClick={() => setDockOpen(true)}
          aria-label={groups.waiting.length ? `Texts: ${groups.waiting.length} waiting` : "Texts"} title="Texts (T)">
          <MessageSquareText aria-hidden="true" /><span>Texts</span>{groups.waiting.length ? <b>{groups.waiting.length}</b> : null}
        </button>
      ) : null}
      {dockOpen ? (
        <>
          <div className="bb-texts-scrim" onMouseDown={() => setDockOpen(false)} aria-hidden="true" />
          <aside className="bb-texts-dock" aria-label="Texts">
            <header className="bb-texts-dock-head">
              <h3>Texts</h3>
              <button type="button" className="bb-texts-icon" onClick={() => { setDockOpen(false); setFindOpen(true); }} aria-label="Find a text" title="Find a text (⌘K)"><Search /></button>
              <button type="button" className="bb-texts-icon" onClick={() => setDockOpen(false)} aria-label="Close texts"><X /></button>
            </header>
            <label className="bb-texts-search"><Search aria-hidden="true" /><input value={dockQuery} onChange={(event) => setDockQuery(event.target.value)} placeholder="Search names, numbers, words" autoFocus /></label>
            <div className="bb-texts-scope" role="tablist" aria-label="Which texts">
              <button type="button" role="tab" aria-selected={scope === "board"} onClick={() => setScope("board")}>This board</button>
              <button type="button" role="tab" aria-selected={scope === "all"} onClick={() => setScope("all")}>All boards</button>
            </div>
            {boardsFailed ? <p className="bb-texts-note">Couldn't tell which board each text is on, so all texts are shown.</p> : null}
            <div className="bb-texts-tabs" role="tablist" aria-label="Text lists">
              {([["waiting", "Waiting on us", groups.waiting.length], ["team", "Team", groups.team.length], ["all", "All", groups.all.length]] as const).map(([key, label, count]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}<span>{count}</span></button>
              ))}
            </div>
            <div className="bb-texts-list">
              {scope === "board" && !boards && !boardsFailed && phones.length ? <p className="bb-texts-empty">Loading this board's texts…</p>
                : filtered.length ? filtered.map((conversation) => {
                  const name = textName(conversation);
                  const waiting = isWaiting(conversation);
                  const at = textTime(conversation);
                  return <button key={conversation.id} type="button" className="bb-texts-row" onClick={() => open(conversation)}>
                    <Avatar conversation={conversation} portraitFor={portraitFor} />
                    <span className="bb-texts-row-copy">
                      <strong>{name}{conversation.personType === "team" ? <i>Team</i> : null}</strong>
                      <small><Highlight text={textPreview(conversation)} query={dockQuery} /></small>
                      {waiting ? <WaitPill conversation={conversation} now={now} /> : null}
                    </span>
                    <span className="bb-texts-row-meta"><time>{at ? agoLabel(now - at).replace(" ago", "") : ""}</time>{waiting ? <i className="bb-texts-dot" /> : null}</span>
                  </button>;
                }) : (
                  <div className="bb-texts-empty">
                    {tab === "waiting" && !dockQuery.trim() ? <><span className="bb-texts-check is-big"><Check aria-hidden="true" /></span><strong>Nobody is waiting.</strong><small>{lastReply ? `Last reply ${agoLabel(now - lastReply)}.` : "Every text has an answer."}</small></>
                      : dockQuery.trim() ? <>No texts match “{dockQuery.trim()}”. <button type="button" className="bb-texts-link" onClick={() => { setDockOpen(false); setFindOpen(true); }}>Search every past text</button></>
                      : "No texts here."}
                  </div>
                )}
            </div>
          </aside>
        </>
      ) : null}
    </>
  );

  const layer = (
    <>
      {dockNode}
      {findOpen ? <QuickFind conversations={conversations} now={now} portraitFor={portraitFor} onOpen={open} onClose={() => setFindOpen(false)} /> : null}
    </>
  );

  return { strip: stripNode, layer };
}

type FindRow = { key: string; conversation: BoardTextConversation; group: "Waiting on us" | "Recent" | "Found in past texts" };

/** ⌘K: one box for every name, number and text. The loaded list is searched at once; past texts are searched after a
 *  short pause, with the search the old inbox uses (leads.searchCsInbox). Enter opens the reply drawer. */
function QuickFind({ conversations, now, portraitFor, onOpen, onClose }: {
  conversations: readonly BoardTextConversation[]; now: number; portraitFor: (name: string) => string;
  onOpen: (conversation: BoardTextConversation) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [deepTerm, setDeepTerm] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setDeepTerm(query.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [query]);
  const deep = trpc.leads.searchCsInbox.useQuery({ q: deepTerm || " " }, { ...QUIET, enabled: deepTerm.length >= 3, staleTime: 30_000 });

  const rows = useMemo<FindRow[]>(() => {
    const term = query.trim();
    const groups = groupTexts(conversations);
    const matching = term ? groups.all.filter((c) => matchesText(c, term)) : groups.all;
    const waiting = matching.filter(isWaiting).sort((a, b) => textTime(a) - textTime(b));
    const recent = matching.filter((c) => !isWaiting(c)).slice(0, RECENT_LIMIT);
    const shownPhones = new Set(matching.map((c) => phoneTen(c.leadPhone)).filter(Boolean));
    const knownPhones = new Map(conversations.map((c) => [phoneTen(c.leadPhone), c] as const));
    const found: FindRow[] = [];
    if (term.length >= 3 && deepTerm === term) {
      for (const row of deep.data ?? []) {
        const ten = phoneTen(row.leadPhone);
        if (!ten || shownPhones.has(ten)) continue;
        shownPhones.add(ten);
        const loaded = knownPhones.get(ten);
        found.push({ key: `d-${row.id}`, conversation: loaded ?? deepResultConversation(row as Parameters<typeof deepResultConversation>[0]), group: "Found in past texts" });
      }
    }
    return [
      ...waiting.map((conversation): FindRow => ({ key: `w-${conversation.id}`, conversation, group: "Waiting on us" })),
      ...recent.map((conversation): FindRow => ({ key: `r-${conversation.id}`, conversation, group: "Recent" })),
      ...found,
    ];
  }, [conversations, query, deepTerm, deep.data]);

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Escape") { event.preventDefault(); onClose(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); setActive((value) => Math.min(rows.length - 1, value + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((value) => Math.max(0, value - 1)); }
    else if (event.key === "Enter") { const row = rows[active]; if (row) { event.preventDefault(); onOpen(row.conversation); } }
  };

  const searching = query.trim().length >= 3 && (deepTerm !== query.trim() || deep.isFetching);
  let lastGroup = "";
  return (
    <div className="bb-texts-find-wrap" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="bb-texts-find" role="dialog" aria-label="Find a text" onKeyDown={onKeyDown}>
        <label className="bb-texts-find-input"><Search aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a text, customer or number" autoFocus
            aria-controls="bb-texts-find-list" aria-activedescendant={rows[active] ? `bb-find-${rows[active].key}` : undefined} />
          <kbd>Esc</kbd>
        </label>
        <div className="bb-texts-find-list" id="bb-texts-find-list" role="listbox" ref={listRef}>
          {rows.map((row, index) => {
            const heading = row.group !== lastGroup ? row.group : null;
            lastGroup = row.group;
            const name = textName(row.conversation);
            const at = textTime(row.conversation);
            return <div key={row.key}>
              {heading ? <p className="bb-texts-find-group">{heading}</p> : null}
              <button type="button" id={`bb-find-${row.key}`} role="option" aria-selected={index === active} data-index={index}
                className={`bb-texts-row${index === active ? " is-active" : ""}`} onMouseEnter={() => setActive(index)} onClick={() => onOpen(row.conversation)}>
                <Avatar conversation={row.conversation} portraitFor={portraitFor} />
                <span className="bb-texts-row-copy">
                  <strong><Highlight text={name} query={query} />{row.conversation.personType === "team" ? <i>Team</i> : null}</strong>
                  <small>{row.conversation.leadPhone ? <span className="bb-texts-phone"><Highlight text={row.conversation.leadPhone} query={query} /> · </span> : null}<Highlight text={textPreview(row.conversation)} query={query} /></small>
                  {isWaiting(row.conversation) ? <WaitPill conversation={row.conversation} now={now} /> : null}
                </span>
                <span className="bb-texts-row-meta"><time>{at ? agoLabel(now - at).replace(" ago", "") : ""}</time></span>
              </button>
            </div>;
          })}
          {!rows.length ? <p className="bb-texts-empty">{searching ? "Searching past texts…" : query.trim() ? `Nothing matches “${query.trim()}”.` : "No texts yet."}</p> : null}
          {rows.length && searching ? <p className="bb-texts-find-more">Searching past texts…</p> : null}
        </div>
        <footer className="bb-texts-find-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span><span className="bb-texts-find-hint">Searches names, numbers and every past text</span></footer>
      </div>
    </div>
  );
}
