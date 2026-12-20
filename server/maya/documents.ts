/**
 * Long write-ups as PDFs (owner-approved 2026-12-20: "we need to kill these long messages. they can intro and give the
 * summary but when it comes to these long details they should probably create a pdf"). The AI teammates keep their chat
 * posts short and put the full detail (lists of customers, phones, times) in a PDF attached to the post, the same way a
 * person attaches a file in the chat: stored like uploaded chat files (chatFileStoragePlan + storagePut) and listed in the
 * message's file list (mediaUrl). No database change.
 */
import { randomBytes } from "node:crypto";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

export type StoredDocument = { url: string; name: string };
/** Makes the PDF and stores it; throws when it can't. */
export type DocumentStore = (title: string, text: string, byline: string) => Promise<StoredDocument>;

/** The longest write-up kept in one PDF. */
export const DOCUMENT_MAX_CHARS = 60_000;
/** PDFs a teammate can attach to one reply (the message's file list holds 512 characters of links). */
export const MAX_DOCUMENTS_PER_MESSAGE = 2;

const PAGE = { width: 612, height: 792, margin: 54 } as const;
const BODY_SIZE = 10.5;
const LINE = 14.5;

/** A short line on its own that reads as a heading ("CALLS DUE:", "Payments"). */
function isHeading(line: string): boolean {
  const text = line.trim();
  if (!text || text.length > 70 || /^[-•*]/.test(text)) return false;
  return text.endsWith(":") || (/[A-Z]/.test(text) && text === text.toUpperCase());
}

/** Word wrap; a word too long for the line is broken where it has to be. */
function wrapWords(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/ +/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) { line = candidate; continue; }
    if (line) lines.push(line);
    line = "";
    let rest = word;
    while (font.widthOfTextAtSize(rest, size) > width) {
      let cut = rest.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  lines.push(line);
  return lines;
}

/** The write-up as a plain, readable PDF: title, who wrote it, then the text with its headings and bullet lines. */
export async function documentPdf(title: string, text: string, byline: string): Promise<Uint8Array> {
  // The invoice PDF's character handling (the standard fonts don't have every character, for example emoji).
  const { printable } = await import("../payableInvoiceDelivery");
  const doc = await PDFDocument.create();
  doc.setTitle(title.slice(0, 200));
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = PAGE.width - PAGE.margin * 2;
  let page = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;
  const room = (height: number) => {
    if (y - height >= PAGE.margin) return;
    page = doc.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.margin;
  };
  const draw = (line: string, font: PDFFont, size: number, x: number, color = rgb(0.1, 0.1, 0.12)) => {
    room(size + 4);
    y -= size + 4;
    page.drawText(line, { x, y, size, font, color });
  };

  for (const line of wrapWords(printable(title.trim() || "Write-up", bold), bold, 16, width)) draw(line, bold, 16, PAGE.margin);
  if (byline.trim()) for (const line of wrapWords(printable(byline.trim(), regular), regular, 10, width)) draw(line, regular, 10, PAGE.margin, rgb(0.42, 0.42, 0.46));
  y -= 10;

  for (const raw of text.slice(0, DOCUMENT_MAX_CHARS).replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed) { y -= LINE / 2; continue; }
    if (isHeading(trimmed)) {
      y -= 4;
      for (const line of wrapWords(printable(trimmed, bold), bold, 11.5, width)) draw(line, bold, 11.5, PAGE.margin);
      continue;
    }
    const bullet = /^[-•*]\s+/.exec(trimmed);
    const indent = bullet ? 14 : 0;
    const lines = wrapWords(printable(bullet ? trimmed.slice(bullet[0].length) : trimmed, regular), regular, BODY_SIZE, width - indent);
    lines.forEach((line, index) => {
      room(LINE);
      y -= LINE;
      if (bullet && index === 0) page.drawText("•", { x: PAGE.margin + 3, y, size: BODY_SIZE, font: regular, color: rgb(0.1, 0.1, 0.12) });
      page.drawText(line, { x: PAGE.margin + indent, y, size: BODY_SIZE, font: regular, color: rgb(0.1, 0.1, 0.12) });
    });
  }

  const pages = doc.getPages();
  pages.forEach((current, index) => {
    if (pages.length < 2) return;
    current.drawText(`${index + 1} / ${pages.length}`, { x: PAGE.width - PAGE.margin - 30, y: PAGE.margin / 2, size: 8.5, font: regular, color: rgb(0.5, 0.5, 0.55) });
  });
  return doc.save();
}

/** The live store: the PDF goes where people's chat files go (the same names and size limit). */
export const storeDocument: DocumentStore = async (title, text, byline) => {
  const bytes = await documentPdf(title, text, byline);
  const [{ chatFileStoragePlan }, { storagePut }] = await Promise.all([import("../commandChatSlack"), import("../storage")]);
  const plan = chatFileStoragePlan({ filename: `${title.trim() || "Write-up"}.pdf`, byteLength: bytes.byteLength }, Date.now(), randomBytes(6).toString("hex"));
  const { url } = await storagePut(plan.key, Buffer.from(bytes), plan.contentType);
  return { url, name: plan.name };
};

/** The message's file list (the chat's own format: a JSON list of links, 512 characters at most). */
export function documentsMedia(documents: readonly StoredDocument[]): string | null {
  const urls: string[] = [];
  for (const document of documents.slice(0, MAX_DOCUMENTS_PER_MESSAGE)) {
    if (JSON.stringify([...urls, document.url]).length > 512) break;
    urls.push(document.url);
  }
  return urls.length ? JSON.stringify(urls) : null;
}
