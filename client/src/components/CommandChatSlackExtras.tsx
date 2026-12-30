/**
 * Command Chat, Slack-style basics (owner-approved 2026-12-12), part 2:
 *   - a "New messages" line and "Jump to unread";
 *   - a reaction picker (24 emojis) on messages and thread replies;
 *   - files (PDF, Word, Excel, CSV, text; 12 MB at most) next to photos;
 *   - "Typing…" and "Seen by";
 *   - several pins, simple formatting (*bold*, _italic_, ~strike~, `code`, "- " bullets) and short link chips.
 * Formatting and link chips apply only inside team chat (ChatTextStyleContext); texts to customers look exactly as before.
 * The server (server/commandChatSlack.ts) checks every rule; this file only shows what the server allows.
 */
import type { LiveCall } from "@/baseboard/LiveCallCard";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowUp, Download, ExternalLink, File as FileIcon, FileSpreadsheet, FileText, Loader2, Maximize2, Minus, Pin, PinOff, Plus, SmilePlus, X } from "lucide-react";
import { trpc } from "@/lib/trpc";

// ── Formatting and link chips (team chat only) ──────────────────────────────────────────────────────────────

export type ChatTextStyle = { mentionPattern: RegExp | null };
/** null everywhere except team chat messages, so customer texts keep their full links and plain words. */
export const ChatTextStyleContext = createContext<ChatTextStyle | null>(null);

export function TeamChatText({ mentionPattern, children }: { mentionPattern: RegExp | null; children: ReactNode }) {
  const value = useMemo(() => ({ mentionPattern }), [mentionPattern]);
  return <ChatTextStyleContext.Provider value={value}>{children}</ChatTextStyleContext.Provider>;
}

/** The site name only: "https://www.example.com/a/b?c" → "example.com". */
export function linkDomain(url: string): string {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./i, "") || url;
  } catch {
    return url;
  }
}

function linkHref(url: string) {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

export function ChatLinkChip({ url }: { url: string }) {
  return <a className="ccc-live-link-chip" href={linkHref(url)} target="_blank" rel="noreferrer" title={url}><ExternalLink aria-hidden="true" /><span>{linkDomain(url)}</span></a>;
}

/** A link inside a message: a short chip in team chat, otherwise exactly the link that was there before. */
export function ChatMessageLink({ url, plain }: { url: string; plain: ReactNode }) {
  return useContext(ChatTextStyleContext) ? <ChatLinkChip url={url} /> : <>{plain}</>;
}

export type ChatFormatPiece = { kind: "text" | "bold" | "italic" | "strike" | "code"; text: string };

const FORMAT_KIND: Record<string, ChatFormatPiece["kind"]> = { "**": "bold", "*": "bold", _: "italic", "~": "strike", "`": "code" };
// A marker only counts at a word edge, so names like file_name_v2 or 2*3*4 stay as typed.
// **bold** (two stars, as the AI agents write it) is bold too (owner-approved 2026-12-19: the stars showed in their messages).
// (No look-behind: older Safari versions cannot read it.)
const FORMAT_PATTERN = /(^|[^\w*_~`])(\*\*|[*_~`])(?=\S)([^\n]*?\S)\2(?![\w*_~`])/g;

/** Splits text into plain and formatted pieces. Lines that start with "- " become bullets ("• "). */
export function chatFormatPieces(text: string): ChatFormatPiece[] {
  const bulleted = text.replace(/(^|\n)([ \t]*)- (?=\S)/g, "$1$2• ");
  const pieces: ChatFormatPiece[] = [];
  let cursor = 0;
  for (const match of Array.from(bulleted.matchAll(FORMAT_PATTERN))) {
    const start = (match.index ?? 0) + match[1].length;
    if (start > cursor) pieces.push({ kind: "text", text: bulleted.slice(cursor, start) });
    pieces.push({ kind: FORMAT_KIND[match[2]], text: match[3] });
    cursor = (match.index ?? 0) + match[0].length;
  }
  if (cursor < bulleted.length) pieces.push({ kind: "text", text: bulleted.slice(cursor) });
  return pieces;
}

function formattedNodes(text: string, renderPlain: (value: string) => ReactNode): ReactNode {
  const pieces = chatFormatPieces(text);
  return pieces.map((piece, index) => {
    if (piece.kind === "text") return <React.Fragment key={index}>{renderPlain(piece.text)}</React.Fragment>;
    if (piece.kind === "code") return <code className="ccc-live-chat-code" key={index}>{piece.text}</code>;
    const inner = renderPlain(piece.text);
    if (piece.kind === "bold") return <strong key={index}>{inner}</strong>;
    if (piece.kind === "italic") return <em key={index}>{inner}</em>;
    return <s key={index}>{inner}</s>;
  });
}

/** Words between links. Team chat gets formatting (and @mentions even where the caller passed none). */
export function ChatTextSegment({ text, mentionPattern, renderMentions }: { text: string; mentionPattern: RegExp | null; renderMentions: (value: string, pattern: RegExp | null) => ReactNode }) {
  const style = useContext(ChatTextStyleContext);
  if (!style) return <>{renderMentions(text, mentionPattern)}</>;
  const pattern = mentionPattern ?? style.mentionPattern;
  return <>{formattedNodes(text, (value) => renderMentions(value, pattern))}</>;
}

const BODY_URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** For private messages: formatting and link chips, no @mention highlighting. */
export function FormattedChatBody({ body }: { body: string }) {
  const content: ReactNode[] = [];
  let cursor = 0;
  for (const match of Array.from(body.matchAll(BODY_URL_PATTERN))) {
    const start = match.index ?? 0;
    if (start > cursor) content.push(<React.Fragment key={`t${cursor}`}>{formattedNodes(body.slice(cursor, start), (value) => value)}</React.Fragment>);
    const raw = match[0];
    const punctuation = raw.match(/[.,!;:]+$/)?.[0] ?? "";
    const url = punctuation ? raw.slice(0, -punctuation.length) : raw;
    content.push(<ChatLinkChip key={`${start}-${url}`} url={url} />);
    if (punctuation) content.push(punctuation);
    cursor = start + raw.length;
  }
  if (cursor < body.length) content.push(<React.Fragment key={`t${cursor}`}>{formattedNodes(body.slice(cursor), (value) => value)}</React.Fragment>);
  return <>{content}</>;
}

// ── Reactions ──────────────────────────────────────────────────────────────────────────────────────────────────

export const REACTION_EMOJIS = ["👍", "👎", "❤️", "😂", "😮", "😢", "🙏", "🎉", "🔥", "✅", "👀", "💯", "👏", "🙌", "😊", "😅", "🤔", "💪", "⭐", "🚀", "☕", "🧹", "🏠", "⚠️"] as const;

export type ReactionSummary = Record<string, { count: number; names: string[] }>;

export function ReactionPicker({ onPick, label = "Add reaction" }: { onPick: (emoji: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);
  return <span className="ccc-live-reaction-picker" ref={rootRef}>
    <button type="button" aria-label={label} aria-expanded={open} title={label} onClick={() => setOpen((value) => !value)}><SmilePlus /></button>
    {open && <span className="ccc-live-reaction-grid" role="menu" aria-label="Choose a reaction">{REACTION_EMOJIS.map((emoji) => <button type="button" role="menuitem" key={emoji} aria-label={`React with ${emoji}`} onClick={() => { setOpen(false); onPick(emoji); }}>{emoji}</button>)}</span>}
  </span>;
}

/** The reaction counts plus the picker, for thread replies (channel messages keep their own row). */
export function ReactionRow({ reactions, onReaction }: { reactions: ReactionSummary; onReaction: (emoji: string) => void }) {
  return <>{Object.entries(reactions).map(([emoji, value]) => <button type="button" className="ccc-live-reaction-count" key={emoji} onClick={() => onReaction(emoji)} title={value.names.join(", ")}>{emoji} {value.count}</button>)}<ReactionPicker onPick={onReaction} /></>;
}

// ── Attachments: photos and files ──────────────────────────────────────────────────────────────────────────

export const MAX_CHAT_FILE_BYTES = 12 * 1024 * 1024;
/** uploadOpsPhoto accepts 15 MB of base64, which is about 11 MB of photo. */
export const MAX_CHAT_PHOTO_BYTES = 11 * 1024 * 1024;
/** The message's attachment column holds 512 characters. */
export const MAX_MEDIA_JSON_LENGTH = 512;
export const CHAT_FILE_EXTENSIONS = ["pdf", "doc", "docx", "xls", "xlsx", "csv", "txt"] as const;
export const CHAT_ATTACH_ACCEPT = "image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt";

export function chatFileExtension(nameOrUrl: string): string | null {
  const last = nameOrUrl.split(/[?#]/)[0].split("/").pop() ?? "";
  if (!last.includes(".")) return null;
  const ext = last.split(".").pop()?.toLowerCase() ?? "";
  return (CHAT_FILE_EXTENSIONS as readonly string[]).includes(ext) ? ext : null;
}

export function isChatFileUrl(url: string) {
  return chatFileExtension(url) !== null;
}

export function chatFileName(url: string) {
  const last = url.split(/[?#]/)[0].split("/").pop() ?? "";
  try { return decodeURIComponent(last) || "File"; } catch { return last || "File"; }
}

/** Opens PDFs in a new tab; other files download with their own name. Stored files go through the media proxy. */
export function chatFileHref(url: string) {
  if (!/^https?:\/\//i.test(url)) return url;
  const pdf = chatFileExtension(url) === "pdf";
  return `/api/media-proxy?url=${encodeURIComponent(url)}${pdf ? "" : `&download=1&filename=${encodeURIComponent(chatFileName(url))}`}`;
}

/** What a message with no words says: "Photo", "File", or "Photo and file". */
export function attachmentOnlyBody(urls: readonly string[]) {
  const files = urls.filter(isChatFileUrl).length;
  if (!files) return "Photo";
  return files === urls.length ? "File" : "Photo and file";
}

export function mediaFits(urls: readonly string[]) {
  return JSON.stringify(urls).length <= MAX_MEDIA_JSON_LENGTH;
}

function FileGlyph({ url }: { url: string }) {
  const ext = chatFileExtension(url);
  if (ext === "xls" || ext === "xlsx" || ext === "csv") return <FileSpreadsheet aria-hidden="true" />;
  if (ext === "pdf" || ext === "doc" || ext === "docx" || ext === "txt") return <FileText aria-hidden="true" />;
  return <FileIcon aria-hidden="true" />;
}

const FILE_KINDS: Record<string, { kind: string; label: string }> = {
  pdf: { kind: "pdf", label: "PDF document" }, doc: { kind: "doc", label: "Word document" }, docx: { kind: "doc", label: "Word document" },
  xls: { kind: "sheet", label: "Excel sheet" }, xlsx: { kind: "sheet", label: "Excel sheet" }, csv: { kind: "sheet", label: "CSV file" }, txt: { kind: "text", label: "Text file" },
};
const TRAILING_DAY = /[\s,]+((?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day)[\s,]+(January|February|March|April|May|June|July|August|September|October|November|December)[\s,]+(\d{1,2})$/i;

/** A readable name for a file card: "Desmond-morning-report-Sunday-December-20.pdf" → "Desmond morning report" / "Sunday, December 20". */
export function chatFileDisplay(url: string): { title: string; subtitle: string; badge: string; kind: string } {
  const name = chatFileName(url);
  const ext = chatFileExtension(url);
  const info = (ext && FILE_KINDS[ext]) || { kind: "file", label: "File" };
  let title = ext ? name.slice(0, -(ext.length + 1)) : name;
  if (!/\s/.test(title)) title = title.replace(/[-_]+/g, " ").trim();
  let subtitle = info.label;
  const day = title.match(TRAILING_DAY);
  if (day && day.index) {
    title = title.slice(0, day.index).trim();
    subtitle = `${day[1][0].toUpperCase()}${day[1].slice(1)}, ${day[2][0].toUpperCase()}${day[2].slice(1)} ${day[3]}`;
  }
  return { title: title || name, subtitle, badge: (ext ?? "file").toUpperCase(), kind: info.kind };
}

export function ChatFileChip({ url }: { url: string }) {
  const name = chatFileName(url);
  const ext = chatFileExtension(url);
  const card = chatFileDisplay(url);
  // The compact chip is what the dark Command Chat page shows; the light boards show the page-preview card instead.
  return <a className="ccc-live-file-chip" data-kind={card.kind} href={chatFileHref(url)} target="_blank" rel="noreferrer" download={ext === "pdf" ? undefined : name} title={name}>
    <span className="ccc-file-paper" aria-hidden="true"><span className="ccc-file-sheet"><i /><i /><i /><i /><i /><i /><i /></span></span>
    <FileGlyph url={url} /><span><b>{name}</b><small>{(ext ?? "file").toUpperCase()}</small></span>
    <span className="ccc-file-card-foot"><em>{card.badge}</em><span className="ccc-file-card-text"><strong>{card.title}</strong><small>{card.subtitle}</small></span></span>
  </a>;
}

/** A cleaning proposal's PDF (server/proposals/makeProposal: stored under proposals/<code>/). */
export function isProposalPdf(url: string) {
  return chatFileExtension(url) === "pdf" && /\/proposals\/[a-f0-9]{20}\//.test(url.split(/[?#]/)[0]);
}

/** "Maids in Black proposal for Jordan Ellis" (the PDF's title) → "Jordan Ellis". */
export function proposalCustomerName(pdfTitle: unknown) {
  const match = typeof pdfTitle === "string" ? pdfTitle.match(/proposal for (.+)$/i) : null;
  return match ? match[1].trim().slice(0, 80) : null;
}

/** Most pages drawn in chat (a proposal has 2). */
const PROPOSAL_MAX_PAGES = 6;

/** Draws the proposal's pages as pictures into `holder` with the PDF reader (loaded only when a proposal is on screen).
 *  Closed, the card shows only the top of page 1; open, it shows every page. */
async function drawProposalPages(href: string, holder: HTMLElement, width?: number) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  const pdf = await pdfjs.getDocument({ url: href, disableRange: true, disableStream: true }).promise;
  try {
    const title = (await pdf.getMetadata().catch(() => null))?.info as { Title?: unknown } | undefined;
    const cssWidth = width ?? Math.min(holder.clientWidth || 640, 760);
    const pixels = Math.min(window.devicePixelRatio || 1, 2, 2400 / cssWidth); // full view: at most 2400 pixels across
    const canvases: HTMLCanvasElement[] = [];
    for (let number = 1; number <= Math.min(pdf.numPages, PROPOSAL_MAX_PAGES); number += 1) {
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: (cssWidth * pixels) / page.getViewport({ scale: 1 }).width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      canvases.push(canvas);
    }
    holder.replaceChildren(...canvases);
    return proposalCustomerName(title?.Title);
  } finally {
    void pdf.destroy();
  }
}

/** Zoom steps in the full view; 100 is "Fit" (the page as wide as the space). */
const PROPOSAL_ZOOMS = [50, 75, 100, 125, 150];

/** The full view (owner, 2026-12-26: "it should expand horizontally as well and fill out the screen"): the proposal
 *  covers the board's main area (the whole window on a page without the Baseboard sidebar), its pages as wide as the
 *  space at Fit, with back (or Esc), zoom, download and open-in-new-tab. */
function ProposalFullView({ href, fileName, title, host, onClose }: {
  href: string; fileName: string; title: string; host: HTMLElement; onClose: () => void;
}) {
  const pagesRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const [zoom, setZoom] = useState(100);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    let live = true;
    const holder = pagesRef.current;
    if (!holder) return;
    const width = Math.min(1600, Math.max(holder.clientWidth, 800));
    drawProposalPages(href, holder, width).then(() => { if (live) setState("ready"); }, () => { if (live) setState("failed"); });
    return () => { live = false; };
  }, [href]);
  useEffect(() => {
    backRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const step = (by: number) => setZoom((current) => {
    const at = PROPOSAL_ZOOMS.indexOf(current);
    return PROPOSAL_ZOOMS[Math.min(PROPOSAL_ZOOMS.length - 1, Math.max(0, at + by))];
  });
  return createPortal(<div className="ccc-proposal-full" data-host={host === document.body ? "page" : "main"} role="dialog" aria-modal="true" aria-label={title}>
    <div className="ccc-proposal-full-bar">
      <button ref={backRef} type="button" className="ccc-proposal-tool" aria-label="Back to the board" title="Back (Esc)" onClick={onClose}><ArrowLeft size={20} /></button>
      <FileText aria-hidden="true" />
      <b>{title}</b>
      <div className="ccc-proposal-zoom">
        <button type="button" aria-label="Zoom out" disabled={zoom === PROPOSAL_ZOOMS[0]} onClick={() => step(-1)}><Minus size={16} /></button>
        <span>{zoom === 100 ? "Fit" : `${zoom}%`}</span>
        <button type="button" aria-label="Zoom in" disabled={zoom === PROPOSAL_ZOOMS[PROPOSAL_ZOOMS.length - 1]} onClick={() => step(1)}><Plus size={16} /></button>
      </div>
      <a className="ccc-proposal-tool" href={href} download={fileName} aria-label="Download the PDF" title="Download the PDF"><Download size={19} /></a>
      <a className="ccc-proposal-tool" href={href} target="_blank" rel="noreferrer" aria-label="Open the PDF in a new tab" title="Open the PDF in a new tab"><ExternalLink size={19} /></a>
    </div>
    <div className="ccc-proposal-full-scroll">
      <div ref={pagesRef} className="ccc-proposal-full-pages" data-state={state} style={{ width: `${zoom}%` }} aria-hidden="true" />
      {state === "failed" && <p className="ccc-proposal-full-failed">The proposal could not be shown here. <a href={href} target="_blank" rel="noreferrer">Open the PDF</a></p>}
    </div>
  </div>, host);
}

/** Proposals (owner asked 2026-12-25): the card shows the top of page 1 with the expand icon. Expanding opens the full
 *  view over the board (owner, 2026-12-26). The name opens the PDF in a new tab. */
function ProposalPreview({ url }: { url: string }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [name, setName] = useState<string | null>(null);
  const pagesRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const href = chatFileHref(url);
  useEffect(() => {
    let live = true;
    const holder = pagesRef.current;
    if (!holder) return;
    drawProposalPages(href, holder).then((customer) => { if (live) { setName(customer); setState("ready"); } }, () => { if (live) setState("failed"); });
    return () => { live = false; };
  }, [href]);
  const open = () => setHost(cardRef.current?.closest<HTMLElement>(".bb-main") ?? document.body);
  const close = useCallback(() => setHost(null), []);
  const title = name ? `${name} · Proposal` : "Cleaning proposal";
  const label = "Expand proposal";
  return <div className="ccc-proposal-preview">
    <div className="ccc-proposal-card" data-state={state} ref={cardRef}>
      <button type="button" className="ccc-proposal-shot" onClick={open} aria-label={label} hidden={state === "failed"}>
        <span ref={pagesRef} className="ccc-proposal-pages" aria-hidden="true" />
      </button>
      <div className="ccc-proposal-bar">
        <FileText aria-hidden="true" />
        <a href={href} target="_blank" rel="noreferrer" title="Open the PDF in a new tab"><b>{title}</b></a>
        <span>Proposal</span>
        {state !== "failed" && <button type="button" className="ccc-proposal-expand" aria-expanded={host !== null} aria-label={label} onClick={open}>
          <Maximize2 size={17} />
        </button>}
      </div>
    </div>
    {host && <ProposalFullView href={href} fileName={chatFileName(url)} title={title} host={host} onClose={close} />}
  </div>;
}

export function ChatFileList({ urls }: { urls: readonly string[] }) {
  if (!urls.length) return null;
  const files = urls.filter((url) => !isProposalPdf(url));
  const proposals = urls.filter(isProposalPdf);
  return <>
    {files.length > 0 && <div className="ccc-live-file-list">{files.map((url) => <ChatFileChip key={url} url={url} />)}</div>}
    {proposals.map((url) => <ProposalPreview key={`preview-${url}`} url={url} />)}
  </>;
}

/** A photo or file waiting to be sent, with a remove button. */
export function PendingAttachment({ url, displayUrl, onRemove }: { url: string; displayUrl: (url: string) => string; onRemove: () => void }) {
  return <span className={isChatFileUrl(url) ? "ccc-live-pending-file" : undefined}>
    {isChatFileUrl(url) ? <><FileGlyph url={url} /><b>{chatFileName(url)}</b></> : <img src={displayUrl(url)} alt="Pending command attachment" />}
    <button type="button" aria-label={isChatFileUrl(url) ? "Remove file" : "Remove photo"} onClick={onRemove}><X /></button>
  </span>;
}

function fileToBase64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Checks a picked file before uploading. Returns the plain-language reason it can't be attached, or null. */
export function chatAttachmentProblem(file: { name: string; type: string; size: number }): string | null {
  const image = file.type.startsWith("image/");
  if (!image && !chatFileExtension(file.name)) return "Only photos, PDF, Word, Excel, CSV and text files can be attached.";
  if (!file.size) return "That file is empty.";
  if (image && file.size > MAX_CHAT_PHOTO_BYTES) return "That photo is too large (11 MB at most).";
  if (!image && file.size > MAX_CHAT_FILE_BYTES) return "That file is too large (12 MB at most).";
  return null;
}

/** Uploads one photo or file and adds its link to `current`, or explains why it couldn't. */
export function useChatAttachmentUpload(onNotice: (message: string) => void) {
  const uploadPhoto = trpc.opsChat.uploadOpsPhoto.useMutation();
  const uploadFile = trpc.opsChat.uploadChatFile.useMutation();
  const photoAsync = uploadPhoto.mutateAsync;
  const fileAsync = uploadFile.mutateAsync;
  const upload = useCallback(async (file: File | undefined, current: readonly string[]): Promise<string | null> => {
    if (!file) return null;
    const problem = chatAttachmentProblem(file);
    if (problem) { onNotice(problem); return null; }
    try {
      const dataBase64 = await fileToBase64(file);
      const { url } = file.type.startsWith("image/")
        ? await photoAsync({ filename: file.name, mimeType: file.type, dataBase64 })
        : await fileAsync({ filename: file.name, dataBase64 });
      if (!mediaFits([...current, url])) { onNotice("That's as many attachments as fit in one message. Send the rest in a second message."); return null; }
      return url;
    } catch (error) {
      const message = error instanceof Error && error.message && !/fetch|network/i.test(error.message) ? error.message : "";
      onNotice(message || "Upload failed. Please try again.");
      return null;
    }
  }, [fileAsync, onNotice, photoAsync]);
  return { upload, uploading: uploadPhoto.isPending || uploadFile.isPending };
}

// ── Typing and seen ────────────────────────────────────────────────────────────────────────────────────────

function usePageVisible() {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/** Tells the others "I'm typing" (at most once every 2.5 seconds) and stops 4 seconds after the last key. */
export function useTypingSender(channelKey: string) {
  const setTyping = trpc.opsChat.setTyping.useMutation();
  const mutateRef = useRef(setTyping.mutate);
  mutateRef.current = setTyping.mutate;
  const lastSentRef = useRef(0);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyRef = useRef(channelKey);
  const stop = useCallback(() => {
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    stopTimerRef.current = null;
    if (lastSentRef.current && keyRef.current) mutateRef.current({ channelKey: keyRef.current, isTyping: false });
    lastSentRef.current = 0;
  }, []);
  useEffect(() => {
    keyRef.current = channelKey;
    return () => stop();
  }, [channelKey, stop]);
  const typed = useCallback(() => {
    if (!keyRef.current) return;
    const now = Date.now();
    if (now - lastSentRef.current > 2_500) {
      lastSentRef.current = now;
      mutateRef.current({ channelKey: keyRef.current, isTyping: true });
    }
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    stopTimerRef.current = setTimeout(stop, 4_000);
  }, [stop]);
  return { typed, stop };
}

/** Who else is typing here, and which of them are AI teammates working on an answer (owner-approved 2026-12-20);
 * `doing`: what each AI teammate is doing right now, by name ("checking the schedule"; owner-approved 2026-12-23). */
export type TypingNow = { names: readonly string[]; agents: readonly string[]; doing?: Readonly<Record<string, string>>;
  /** A teammate's call ringing or under way here (owner-approved 2026-12-30, @/baseboard/LiveCallCard). */
  calls?: readonly LiveCall[] };
const NO_TYPERS: readonly string[] = [];
const NO_CALLS: readonly LiveCall[] = [];
const NO_DOING: Readonly<Record<string, string>> = {};

/** Who else is typing here; checked every 3 seconds while the page is visible (and right away when a message arrives). */
export function useTypers(channelKey: string, enabled = true): TypingNow {
  const visible = usePageVisible();
  const { data } = trpc.opsChat.getTyping.useQuery({ channelKey }, {
    enabled: enabled && Boolean(channelKey),
    refetchInterval: visible ? 3_000 : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
    trpc: { context: { batch: "background" } },
  });
  return useMemo(() => ({ names: data?.typers ?? NO_TYPERS, agents: data && "agents" in data ? data.agents : NO_TYPERS,
    doing: data && "doing" in data && data.doing ? data.doing : NO_DOING,
    calls: data && "calls" in data && Array.isArray(data.calls) ? data.calls as readonly LiveCall[] : NO_CALLS }), [data]);
}

/** "Grant is checking the schedule…" when the one typing is an AI teammate who said what they're doing; otherwise the usual label. */
export function typingLabelDoing(typers: readonly string[], doing: Readonly<Record<string, string>> = NO_DOING) {
  const names = Array.from(new Set(typers.map((name) => name.trim()).filter(Boolean)));
  const label = names.length === 1 ? doing[names[0]!]?.trim() : "";
  return label ? `${names[0]!.split(" ")[0]} is ${label}…` : typingLabel(typers);
}

export function typingLabel(typers: readonly string[]) {
  const names = Array.from(new Set(typers.map((name) => name.trim()).filter(Boolean))).map((name) => name.split(" ")[0]);
  if (!names.length) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return "Several people are typing…";
}

function typingInitials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";
}

/**
 * "Maya is typing" (owner-approved 2026-12-20 design): the faces of who is typing (AI teammates keep their rounded square,
 * people the circle) beside a soft green bubble with moving dots, in place of the old dark pill.
 */
export function TypingLine({ typers, agents = NO_TYPERS, doing = NO_DOING, photoFor }: { typers: readonly string[]; agents?: readonly string[];
  doing?: Readonly<Record<string, string>>; photoFor?: (name: string) => string | null | undefined }) {
  const label = typingLabelDoing(typers, doing);
  const faces = Array.from(new Set(typers.map((name) => name.trim()).filter(Boolean))).slice(0, 3);
  return <div className="ccc-live-typing-line" aria-live="polite">{label && <span>
    <span className="ccc-live-typing-faces" aria-hidden="true">{faces.map((name) => {
      const photo = photoFor?.(name) ?? null;
      return <span key={name} className={`ccc-live-typing-face${agents.includes(name) ? " is-agent" : ""}`}>{typingInitials(name)}{photo ? <img src={photo} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} /> : null}</span>;
    })}</span>
    <span className="ccc-live-typing-text"><em>{label.replace(/…$/, "")}</em><b aria-hidden="true"><i /><i /><i /></b></span>
  </span>}</div>;
}

export function seenByLabel(names: readonly string[]) {
  const unique = Array.from(new Set(names.map((name) => name.trim()).filter(Boolean)));
  if (!unique.length) return "";
  if (unique.length <= 3) return `Seen by ${unique.length === 1 ? unique[0] : `${unique.slice(0, -1).join(", ")} and ${unique.at(-1)}`}`;
  return `Seen by ${unique.slice(0, 2).join(", ")} and ${unique.length - 2} others`;
}

export function SeenByLine({ names }: { names: readonly string[] }) {
  const label = seenByLabel(names);
  return label ? <p className="ccc-live-seen-by" title={Array.from(new Set(names)).join(", ")}>{label}</p> : null;
}

// ── "New messages" ─────────────────────────────────────────────────────────────────────────────────────────

/** The first message newer than where you stopped reading that someone else wrote; none on first use. */
export function firstUnreadMessageId(messages: ReadonlyArray<{ id: number; mine: boolean }>, lastReadMessageId: number | null) {
  if (lastReadMessageId === null) return null;
  return messages.find((message) => message.id > lastReadMessageId && !message.mine)?.id ?? null;
}

export function UnreadDivider() {
  return <div className="ccc-live-unread-divider" id="ccc-live-unread-divider" role="separator" aria-label="New messages"><span>New messages</span></div>;
}

export function JumpToUnread({ count, onJump, onDismiss, label }: { count: number; onJump: () => void; onDismiss: () => void; label?: string }) {
  return <div className="ccc-live-jump-unread" role="status">
    <button type="button" onClick={onJump}><ArrowUp />{label ?? (count === 1 ? "1 new message" : `${count} new messages`)} · {label ? "Show" : "Jump to unread"}</button>
    <button type="button" aria-label="Dismiss new messages notice" onClick={onDismiss}><X /></button>
  </div>;
}

// ── Pins ───────────────────────────────────────────────────────────────────────────────────────────────────

export type ChatPin = { id: number; body: string; messageId: number | null; authorName: string; createdAt: number };

export function PinsBar({ pins, removingId, onJump, onRemove }: { pins: readonly ChatPin[]; removingId: number | null; onJump: (messageId: number) => void; onRemove: (pinId: number) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (pins.length < 2) setOpen(false); }, [pins.length]);
  if (!pins.length) return null;
  const shown = open ? pins : pins.slice(0, 1);
  return <div className={`ccc-pin ccc-live-pins ${open ? "is-open" : ""}`}>
    <Pin />
    <ul aria-label="Pinned in this channel">{shown.map((pin) => <li key={pin.id}>
      <div><strong>Pinned by {pin.authorName}</strong>{pin.messageId ? <button type="button" className="ccc-live-pin-jump" onClick={() => onJump(pin.messageId!)} title="Show this message">{pin.body}</button> : <span>{pin.body}</span>}</div>
      <button type="button" aria-label="Remove pin" title="Remove pin" disabled={removingId === pin.id} onClick={() => onRemove(pin.id)}>{removingId === pin.id ? <Loader2 className="animate-spin" /> : <PinOff />}</button>
    </li>)}</ul>
    {pins.length > 1 && <button type="button" className="ccc-live-pins-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "Show less" : `${pins.length} pinned`}</button>}
  </div>;
}

// ── What the page shares with every message and the thread panel ───────────────────────────────────────────

export type CommandChatExtras = {
  mentionPattern: RegExp | null;
  mentionNames: string[];
  reactionsByMessage: Record<number, ReactionSummary>;
  onReaction: (messageId: number, emoji: string) => void;
  pinnedMessageIds: ReadonlyMap<number, number>;
  onPinMessage: (messageId: number) => void;
  onUnpin: (pinId: number) => void;
  /** `group`: the other photos of the same message, so the viewer can step through them. */
  onOpenPhoto: (url: string, group?: string[]) => void;
  onNotice: (message: string) => void;
  threadMedia: string[];
  setThreadMedia: (update: (current: string[]) => string[]) => void;
  threadSeenBy: { messageId: number; names: string[] } | null;
  /** Posts a tapped answer from an AI teammate's "Needs you" box as a reply in that thread (owner-approved 2026-12-27). */
  onQuickReply?: (threadParentId: number, text: string) => Promise<void>;
};

const noop = () => {};
const CommandChatExtrasContext = createContext<CommandChatExtras>({
  mentionPattern: null,
  mentionNames: [],
  reactionsByMessage: {},
  onReaction: noop,
  pinnedMessageIds: new Map(),
  onPinMessage: noop,
  onUnpin: noop,
  onOpenPhoto: noop,
  onNotice: noop,
  threadMedia: [],
  setThreadMedia: noop,
  threadSeenBy: null,
});

export const CommandChatExtrasProvider = CommandChatExtrasContext.Provider;
export function useCommandChatExtras() {
  return useContext(CommandChatExtrasContext);
}

/** Pin / Unpin in a message's tools. */
export function PinMessageButton({ messageId }: { messageId: number }) {
  const { pinnedMessageIds, onPinMessage, onUnpin } = useCommandChatExtras();
  if (messageId <= 0) return null;
  const pinId = pinnedMessageIds.get(messageId);
  return pinId ? <button type="button" className="ccc-live-pin-action is-pinned" aria-label="Unpin" title="Unpin from the top of the channel" onClick={() => onUnpin(pinId)}><PinOff /></button>
    : <button type="button" className="ccc-live-pin-action" aria-label="Pin" title="Pin to the top of the channel" onClick={() => onPinMessage(messageId)}><Pin /></button>;
}

/** Suggests names after "@" in a text box: returns the list to show and how to pick one. */
export function useMentionSuggestions(names: readonly string[], draft: string, caret: number) {
  const match = draft.slice(0, caret).match(/(^|\s)@([\w ]{0,30})$/);
  const query = match ? match[2] : null;
  const suggestions = query === null ? [] : names.filter((name) => name.toLowerCase().startsWith(query.toLowerCase())).slice(0, 6);
  const pick = (name: string) => {
    if (!match) return { draft, caret };
    const start = caret - match[2].length - 1;
    const next = `${draft.slice(0, start)}@${name} ${draft.slice(caret)}`;
    return { draft: next, caret: start + name.length + 2 };
  };
  return { suggestions, pick };
}

// ── Command Chat polish (owner-approved 2026-12-12): grouping, alert cards, thread summaries ───────────────

/** Messages from the same person within this many minutes are shown as one group (one name, one photo). */
export const CHAT_GROUP_WINDOW_MS = 5 * 60 * 1000;

/** True when `current` continues `previous`'s group: same person, same kind of author, same day, within 5 minutes. */
export function groupsWithPrevious(previous: { from: string; role: string; ts: number } | null | undefined, current: { from: string; role: string; ts: number }): boolean {
  if (!previous) return false;
  if (previous.from !== current.from || previous.role !== current.role) return false;
  const gap = current.ts - previous.ts;
  if (!(gap >= 0 && gap <= CHAT_GROUP_WINDOW_MS)) return false;
  return new Date(previous.ts).toDateString() === new Date(current.ts).toDateString();
}

/** "3 replies" and "Last reply 9:31 AM" (or "Last reply Dec 11" on an earlier day). */
export function threadSummaryText(count: number, lastReplyAt: number | null | undefined, now = Date.now()): { count: string; last: string | null } {
  const countText = `${count} ${count === 1 ? "reply" : "replies"}`;
  if (!lastReplyAt) return { count: countText, last: null };
  const at = new Date(lastReplyAt);
  const sameDay = at.toDateString() === new Date(now).toDateString();
  const when = sameDay ? at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : at.toLocaleDateString([], { month: "short", day: "numeric" });
  return { count: countText, last: `Last reply ${when}` };
}

export type SystemAlertView = { title: string; tone: "urgent" | "info"; lines: string[]; quote: string | null };

// Emoji (surrogate pairs), symbol blocks, variation selectors and spaces at the start of a line.
const LEADING_SYMBOLS = /^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2000-\u2BFF\uFE0F\u200D\u20E3\s])+/;
const ALARM_TITLE = /^(UNANSWERED|OVERDUE)\s*[—–-]\s*(.+)$/i;

function sentenceCase(text: string) {
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters.length < 4 || letters !== letters.toUpperCase()) return text;
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * How a channel notice (unanswered-text alarm, no-show alert, …) is laid out as a card.
 * Display only — the saved message is unchanged. Short one-line notices return null and keep the small pill.
 */
export function systemAlertView(body: string): SystemAlertView | null {
  const rawLines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!rawLines.length) return null;
  const first = rawLines[0];
  const urgentMark = /^(🚨|🔴|‼️|⚠️|❗)/.test(first);
  let title = first.replace(LEADING_SYMBOLS, "").trim() || first;
  const alarm = title.match(ALARM_TITLE);
  if (alarm) title = `${alarm[1].toLowerCase() === "overdue" ? "Overdue" : "Unanswered"} text · ${alarm[2].trim().toLowerCase()}`;
  else title = sentenceCase(title);
  const urgent = urgentMark || Boolean(alarm) || /\b(no-show|urgent|overdue|unanswered)\b/i.test(title);
  if (rawLines.length === 1 && !urgent && title.length <= 90) return null;
  let quote: string | null = null;
  const lines: string[] = [];
  for (const line of rawLines.slice(1)) {
    const quoted = line.match(/^["“]([\s\S]*)["”]$/);
    if (quoted && quote === null) { quote = quoted[1].replace(LEADING_SYMBOLS, "").trim(); continue; }
    lines.push(alarm && line === "Unknown" ? "Unknown sender" : line);
  }
  return { title, tone: urgent ? "urgent" : "info", lines, quote };
}
