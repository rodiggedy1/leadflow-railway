/**
 * The proposal PDF, in the design the owner approved from the demo (2026-12-25: "i love the demo ... the design is good.
 * don't change anything"): a charcoal band with the terracotta bar and logo, the price, a strip of key facts, the home
 * picture beside who it's for and by, the client's own checklist, then on page 2 the year of cleanings, the itemized price,
 * "Add when you like" and the Acceptance box with the "Accept and book" link. Links to maidsinblack.com are clickable.
 * Drawn with pdf-lib's standard fonts (no new package): Helvetica for the sans text, Times for the serif headings.
 */
import fs from "node:fs";
import path from "node:path";
import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { BOOKING_EMAIL, money, type ProposalPlan } from "./proposalPlan";

export const WEBSITE_URL = "https://maidsinblack.com";
const W = 612, H = 792, M = 36, INNER = W - 2 * M;
const hex = (value: string): RGB => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const C = {
  charcoal: hex("#2B2826"), terracotta: hex("#BB6241"), terraLight: hex("#D9957A"), peach: hex("#F1D3C6"), grey: hex("#8B837D"),
  text2: hex("#5C5550"), text3: hex("#4D4743"), muted: hex("#7A726C"), line: hex("#E7E1DC"), line2: hex("#EEE8E3"), bandText: hex("#D8D1CB"),
  bandMeta: hex("#BFB8B2"), bandRule: hex("#5A5450"), noteBg: hex("#FBF4F0"), photoBg: hex("#F7EFEA"), empty: hex("#F5F1EE"), green: hex("#2E7D4F"),
  white: rgb(1, 1, 1), bookText: hex("#F6E1D8"), cellText: hex("#5A2B1A"), dash: hex("#DDD5CF"),
};
const SHADES = ["", "#E9C2B2", "#D9957A", "#C26A4A", "#9E4A2C"].map((value) => value ? hex(value) : C.empty);

type Fonts = { sans: PDFFont; bold: PDFFont; serif: PDFFont; serifItalic: PDFFont };

/** The app's own images (the built site in production, the source folder in development and tests), shrunk once. */
const imageCache = new Map<string, Promise<Buffer | null>>();
function publicImage(file: string, width: number): Promise<Buffer | null> {
  const key = `${file}@${width}`;
  if (!imageCache.has(key)) imageCache.set(key, (async () => {
    const candidates = [path.resolve(import.meta.dirname ?? ".", "public", file), path.resolve(process.cwd(), "dist", "public", file), path.resolve(process.cwd(), "client", "public", file)];
    const found = candidates.find((candidate) => fs.existsSync(candidate));
    if (!found) return null;
    try {
      const sharp = (await import("sharp")).default;
      return await sharp(found).resize({ width, withoutEnlargement: true }).png({ compressionLevel: 9, palette: true }).toBuffer();
    } catch { return null; }
  })());
  return imageCache.get(key)!;
}

/** "Standard Cleaning" → "Standard" (the PDF adds "cleaning" itself). */
const kind = (serviceName: string) => serviceName.replace(/\s*cleaning\s*$/i, "").trim() || serviceName;
const longDate = (iso: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
const plainDate = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
const shortDate = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
const clock = (time: string) => { const [h, m] = time.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };

/** "The Ellis Home" (or "Jordan's Home" for a single name). */
export function homeTitle(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? `The ${parts[parts.length - 1]} Home` : `${parts[0]}'s Home`;
}

/** bookUrl null: no phone or date yet, so the box says to email us and we book everything (owner, 2026-12-30). */
export async function proposalPdf(plan: ProposalPlan, bookUrl: string | null): Promise<Uint8Array> {
  const { printable } = await import("../payableInvoiceDelivery");
  const doc = await PDFDocument.create();
  doc.setTitle(`Maids in Black proposal for ${plan.customer.name}`.slice(0, 200));
  doc.setAuthor("Maids in Black");
  const f: Fonts = {
    sans: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold),
    serif: await doc.embedFont(StandardFonts.TimesRomanBold), serifItalic: await doc.embedFont(StandardFonts.TimesRomanItalic),
  };
  const [logoPng, housePng] = await Promise.all([publicImage("MIB_logo_final.png", 160), publicImage("house-navy.png", 640)]);
  const logo = logoPng ? await doc.embedPng(logoPng) : null;
  const house = housePng ? await doc.embedPng(housePng) : null;
  const safe = (text: string, font: PDFFont) => printable(text, font);

  // ── Drawing helpers (y measured from the top of the page) ──
  const text = (page: PDFPage, value: string, x: number, top: number, size: number, font: PDFFont, color: RGB, align: "left" | "right" = "left") => {
    const shown = safe(value, font);
    const width = font.widthOfTextAtSize(shown, size);
    page.drawText(shown, { x: align === "right" ? x - width : x, y: H - top - size * 0.8, size, font, color });
    return width;
  };
  /** Letter-spaced small capitals, as in the demo's labels. */
  const spaced = (page: PDFPage, value: string, x: number, top: number, size: number, color: RGB, spacing = 1.3, align: "left" | "right" = "left") => {
    const shown = safe(value, f.sans);
    const width = Array.from(shown).reduce((sum, ch) => sum + f.sans.widthOfTextAtSize(ch, size) + spacing, -spacing);
    let cursor = align === "right" ? x - width : x;
    for (const ch of Array.from(shown)) {
      page.drawText(ch, { x: cursor, y: H - top - size * 0.8, size, font: f.sans, color });
      cursor += f.sans.widthOfTextAtSize(ch, size) + spacing;
    }
    return width;
  };
  const fit = (value: string, font: PDFFont, size: number, width: number) => {
    let shown = safe(value, font);
    if (font.widthOfTextAtSize(shown, size) <= width) return shown;
    while (shown.length > 1 && font.widthOfTextAtSize(`${shown}…`, size) > width) shown = shown.slice(0, -1);
    return `${shown.trimEnd()}…`;
  };
  const wrap = (value: string, font: PDFFont, size: number, width: number, maxLines: number) => {
    const words = safe(value, font).split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width || !line) line = candidate;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = fit(`${lines[maxLines - 1]}…`, font, size, width); }
    return lines.map((item) => fit(item, font, size, width));
  };
  const rect = (page: PDFPage, x: number, top: number, width: number, height: number, color: RGB) =>
    page.drawRectangle({ x, y: H - top - height, width, height, color });
  const hline = (page: PDFPage, x1: number, x2: number, top: number, color: RGB, thickness = 0.75, dashArray?: number[]) =>
    page.drawLine({ start: { x: x1, y: H - top }, end: { x: x2, y: H - top }, thickness, color, ...(dashArray ? { dashArray } : {}) });
  const vline = (page: PDFPage, x: number, top: number, bottom: number, color: RGB, thickness = 0.75) =>
    page.drawLine({ start: { x, y: H - top }, end: { x, y: H - bottom }, thickness, color });
  const check = (page: PDFPage, x: number, top: number, size: number, color: RGB) =>
    // Drawn as two strokes: the standard symbol font shows as a bar in some PDF viewers.
    page.drawSvgPath("M0.5 3.9 L2.7 6.1 L6.6 1", { x, y: H - top, scale: size / 7, borderColor: color, borderWidth: Math.max(1, size / 5.5), borderLineCap: 1 });
  const link = (page: PDFPage, url: string, x: number, top: number, width: number, height: number) => {
    const annotation = doc.context.register(doc.context.obj({
      Type: "Annot", Subtype: "Link", Rect: [x, H - top - height, x + width, H - top], Border: [0, 0, 0],
      A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
    }));
    page.node.addAnnot(annotation);
  };
  const drawLogo = (page: PDFPage, x: number, top: number, size: number) => { if (logo) page.drawImage(logo, { x, y: H - top - size, width: size, height: size }); };
  const footer = (page: PDFPage, number: number) => {
    hline(page, M, W - M, 742, C.line);
    drawLogo(page, M, 751, 16);
    text(page, "Maids in Black", M + (logo ? 22 : 0), 755, 8.25, f.bold, C.charcoal);
    const right = `  ·  Proposal for ${plan.customer.name}  ·  Page ${number} of 2`;
    const rightWidth = text(page, right, W - M, 756, 7.5, f.sans, C.grey, "right");
    const siteWidth = text(page, "maidsinblack.com", W - M - rightWidth, 756, 7.5, f.sans, C.grey, "right");
    link(page, WEBSITE_URL, W - M - rightWidth - siteWidth, 752, siteWidth, 14);
  };

  const regular = plan.regular;
  const headlineCents = regular ? regular.eachCents : plan.firstCleaning.totalCents;
  const scheduled = plan.firstCleaning.scheduled !== false;
  const firstDate = longDate(plan.firstCleaning.date);

  // ═════════════ Page 1 ═════════════
  const p1 = doc.addPage([W, H]);
  rect(p1, 0, 0, W, 166, C.charcoal);
  rect(p1, 0, 162, W, 4, C.terracotta);
  drawLogo(p1, M, 26, 44);
  const brandX = M + (logo ? 54 : 0);
  text(p1, "Maids in Black", brandX, 33, 13, f.bold, C.white);
  spaced(p1, "HOME CLEANING", brandX, 51, 7, C.terraLight, 1.6);
  const metaX = brandX + Math.max(f.bold.widthOfTextAtSize("Maids in Black", 13), 80) + 12;
  vline(p1, metaX, 34, 60, C.bandRule);
  spaced(p1, `PROPOSAL · ${plainDate(plan.createdDate).toUpperCase()}`, metaX + 11, 43, 7.5, C.bandMeta, 1.3);
  text(p1, regular ? `Cleaning ${plan.frequencyLabel.toLowerCase()}` : `One-time ${kind(plan.serviceName).toLowerCase()} cleaning`, W - M, 30, 10, f.bold, C.peach, "right");
  const unit = regular ? " a cleaning" : " total";
  const unitWidth = text(p1, unit, W - M, 63, 10.5, f.sans, hex("#E0D9D3"), "right");
  text(p1, money(headlineCents), W - M - unitWidth - 2, 46, 33, f.serif, C.white, "right");
  text(p1, fit(homeTitle(plan.customer.name), f.serif, 27, INNER), M, 96, 27, f.serif, C.white);
  const subParts = [plan.customer.address, plan.homeLabel, `Prepared for ${plan.customer.name}`].filter((part): part is string => Boolean(part));
  text(p1, fit(subParts.join("   ·   "), f.sans, 9.5, INNER), M, 133, 9.5, f.sans, C.bandText);

  // Strip of four key facts.
  const strip: Array<[string, string]> = regular
    ? [["Regular cleaning", `${money(regular.eachCents)} each`], ["How often", plan.frequencyLabel], ["First cleaning", `${money(plan.firstCleaning.totalCents)} once`],
      ["Your home", `${plan.bedrooms === 0 ? "Studio" : `${plan.bedrooms} bed`} / ${plan.bathrooms} bath`]]
    : [["Your cleaning", money(plan.firstCleaning.totalCents)], ["Service", kind(plan.serviceName)], ["Date", scheduled ? shortDate(plan.firstCleaning.date) : "To be scheduled"],
      ["Your home", `${plan.bedrooms === 0 ? "Studio" : `${plan.bedrooms} bed`} / ${plan.bathrooms} bath`]];
  const cell = INNER / 4;
  strip.forEach(([label, value], index) => {
    const x = M + index * cell + (index ? 11 : 0);
    text(p1, label, x, 178, 8, f.sans, C.grey);
    text(p1, fit(value, f.bold, 11.5, cell - 16), x, 191, 11.5, f.bold, C.charcoal);
    if (index < 3) vline(p1, M + (index + 1) * cell, 176, 208, C.line2);
  });
  hline(p1, M, W - M, 214, C.line);

  // Home picture beside the side blocks.
  const sideW = 158, photoW = INNER - sideW - 22, photoTop = 230, photoH = 188;
  rect(p1, M, photoTop, photoW, photoH, C.photoBg);
  if (house) {
    const height = 168, width = house.width * (height / house.height);
    p1.drawImage(house, { x: M + (photoW - width) / 2, y: H - photoTop - photoH + (photoH - height) / 2, width, height });
  }
  rect(p1, M + 9, photoTop + 9, 62, 15, hex("#3A3634"));
  spaced(p1, "YOUR HOME", M + 15, photoTop + 13.5, 7, C.white, 1.2);
  const sideX = M + photoW + 22;
  let sideTop = photoTop - 2;
  const block = (label: string, lines: Array<{ value: string; bold?: boolean; url?: string }>, last = false) => {
    spaced(p1, label, sideX, sideTop, 7, C.grey, 1.3);
    let top = sideTop + 13;
    for (const line of lines) {
      const font = line.bold ? f.bold : f.sans, size = line.bold ? 9.75 : 9;
      const width = text(p1, fit(line.value, font, size, sideW), sideX, top, size, font, line.url ? C.terracotta : line.bold ? C.charcoal : C.text2);
      if (line.url) link(p1, line.url, sideX, top - 2, width, 13);
      top += 13.5;
    }
    sideTop = top + 6;
    if (!last) { hline(p1, sideX, sideX + sideW, sideTop, C.line2); sideTop += 10; }
  };
  const addressLines = plan.customer.address ? wrapAddress(plan.customer.address) : ["Address to confirm when you book"];
  block("PREPARED FOR", [{ value: plan.customer.name, bold: true }, ...addressLines.map((value) => ({ value }))]);
  block("PREPARED BY", [{ value: plan.preparedBy, bold: true }, { value: "Maids in Black" }, { value: "maidsinblack.com", url: WEBSITE_URL }]);
  block(regular ? "FIRST CLEANING" : "YOUR CLEANING", scheduled
    ? [{ value: firstDate, bold: true }, { value: `Arrival at ${clock(plan.firstCleaning.time)}` }]
    : [{ value: "Date to be scheduled", bold: true }, { value: "We'll set it when you book" }]);
  block("VALID THROUGH", [{ value: plainDate(plan.validThrough), bold: true }], true);

  // What every cleaning includes: the client's own checklist.
  text(p1, regular ? "What every cleaning includes" : "What your cleaning includes", M, 436, 16.5, f.serif, C.charcoal);
  const extrasNote = plan.extras.length ? ` Your first visit adds ${plan.extras.map((extra) => extra.label.toLowerCase()).join(", ")}.` : "";
  const lead = `${kind(regular?.serviceName ?? plan.firstCleaning.serviceName)} cleaning for ${plan.homeLabel.toLowerCase()}.${regular && regular.serviceName !== plan.firstCleaning.serviceName ? ` Your first visit is a ${kind(plan.firstCleaning.serviceName).toLowerCase()} clean, then ${kind(regular.serviceName).toLowerCase()} cleanings.` : ""}${extrasNote}`;
  const leadLines = wrap(lead, f.sans, 9, INNER, 2);
  leadLines.forEach((line, index) => text(p1, line, M, 458 + index * 12, 9, f.sans, C.muted));
  const roomsTop = 462 + leadLines.length * 12;
  const colW = (INNER - 3 * 14) / 4;
  let roomsBottom = roomsTop;
  plan.checklist.forEach((area, index) => {
    const x = M + index * (colW + 14);
    text(p1, fit(area.area, f.bold, 9.5, colW), x, roomsTop, 9.5, f.bold, C.charcoal);
    hline(p1, x, x + colW, roomsTop + 15, C.terracotta, 1.5);
    let top = roomsTop + 22;
    for (const item of area.items) {
      check(p1, x, top + 1.5, 6.5, C.terracotta);
      for (const line of wrap(item, f.sans, 8.25, colW - 11, 2)) { text(p1, line, x + 11, top, 8.25, f.sans, C.text3); top += 12; }
      top += 1.5;
    }
    roomsBottom = Math.max(roomsBottom, top);
  });
  if (plan.notes) {
    const noteLines = wrap(`Notes: ${plan.notes}`, f.sans, 8.6, INNER - 24, 3);
    const noteTop = Math.min(roomsBottom + 12, 728 - (noteLines.length * 12 + 18));
    const noteH = noteLines.length * 12 + 16;
    rect(p1, M, noteTop, INNER, noteH, C.noteBg);
    rect(p1, M, noteTop, 2.25, noteH, C.terracotta);
    noteLines.forEach((line, index) => text(p1, line, M + 11, noteTop + 9 + index * 12, 8.6, f.sans, C.text2));
  }
  footer(p1, 1);

  // ═════════════ Page 2 ═════════════
  const p2 = doc.addPage([W, H]);
  const months = plan.year.months;
  spaced(p2, `YOUR YEAR WITH MAIDS IN BLACK · ${months[0].label} ${months[0].year} – ${months[11].label} ${months[11].year}`, M, 44, 8, C.grey, 1.4);
  const labelW = 112, yearW = 30, gap = 4;
  const cellW = (INNER - labelW - yearW - 13 * gap) / 12;
  const cellX = (index: number) => M + labelW + gap + index * (cellW + gap);
  months.forEach((month, index) => {
    const width = Array.from(month.label).reduce((sum, ch) => sum + f.sans.widthOfTextAtSize(ch, 7) + 0.8, -0.8);
    spaced(p2, month.label, cellX(index) + (cellW - width) / 2, 66, 7, C.grey, 0.8);
  });
  spaced(p2, "YEAR", W - M, 66, 7, C.grey, 0.8, "right");
  const firstIndex = 0;
  const rows: Array<{ label: string; cells: Array<string | null>; dark: boolean[]; total: string; color: (index: number) => RGB }> = [];
  rows.push({ label: regular ? "Regular cleaning" : "Your cleaning", cells: months.map((month) => month.count ? String(month.count) : null),
    dark: months.map((month) => month.count >= 2), total: String(plan.year.visits), color: (index) => SHADES[Math.min(4, months[index].count)] });
  if (regular && plan.firstCleaning.serviceName !== regular.serviceName) rows.push({ label: `First ${kind(plan.firstCleaning.serviceName).toLowerCase()} clean`,
    cells: months.map((_, index) => index === firstIndex ? "✓" : null), dark: months.map(() => true), total: "1", color: () => SHADES[4] });
  if (plan.extras.length) rows.push({ label: fit(plan.extras.length === 1 ? plan.extras[0].label : "Extras, first visit", f.sans, 9, labelW - 6),
    cells: months.map((_, index) => index === firstIndex ? "✓" : null), dark: months.map(() => true), total: "1", color: () => SHADES[3] });
  let rowTop = 80;
  for (const row of rows) {
    text(p2, row.label, M, rowTop + 7, 9, f.sans, C.charcoal);
    row.cells.forEach((value, index) => {
      rect(p2, cellX(index), rowTop, cellW, 22, value === null ? C.empty : row.color(index));
      if (value === "✓") check(p2, cellX(index) + cellW / 2 - 3.5, rowTop + 7.5, 7.5, C.white);
      else if (value !== null) {
        const width = f.bold.widthOfTextAtSize(value, 9);
        text(p2, value, cellX(index) + (cellW - width) / 2, rowTop + 7, 9, f.bold, row.dark[index] ? C.white : C.cellText);
      }
    });
    text(p2, row.total, W - M, rowTop + 6.5, 10, f.bold, C.charcoal, "right");
    rowTop += 27;
  }

  // Left: itemized price and "Add when you like". Right: Acceptance.
  const colTop = rowTop + 18, half = (INNER - 33) / 2, leftX = M, rightX = M + half + 33;
  text(p2, "Your price", leftX, colTop, 16.5, f.serif, C.charcoal);
  text(p2, regular ? `Per cleaning, ${plan.frequencyLabel.toLowerCase()}.` : "For your one-time cleaning.", leftX, colTop + 22, 9, f.sans, C.muted);
  let top = colTop + 38;
  const item = (label: string, amount: string, options: { small?: boolean; green?: boolean } = {}) => {
    const size = options.small ? 8.25 : 9.4;
    const amountWidth = text(p2, amount, leftX + half, top + (options.small ? 5 : 7.5), size, f.sans, options.green ? C.green : options.small ? C.muted : C.charcoal, "right");
    text(p2, fit(label, options.small ? f.sans : f.bold, size, half - amountWidth - 8), leftX, top + (options.small ? 5 : 7.5), size, options.small ? f.sans : f.bold, options.small ? C.muted : C.charcoal);
    top += options.small ? 20 : 26;
    hline(p2, leftX, leftX + half, top - 1, C.line2);
  };
  const total = (label: string, amount: string) => {
    text(p2, label, leftX, top + 12, 9.75, f.bold, C.charcoal);
    text(p2, amount, leftX + half, top + 5, 19.5, f.serif, C.charcoal, "right");
    top += 32;
  };
  if (regular) {
    const home = `${plan.bedrooms === 0 ? "studio" : `${plan.bedrooms} bed`} / ${plan.bathrooms} bath`;
    item(`${kind(regular.serviceName)} cleaning, ${home}`, money(regular.listCents));
    if (regular.listCents > regular.eachCents) item(regular.custom ? "Your discount" : `${plan.frequencyLabel} discount`, `–${money(regular.listCents - regular.eachCents)}`, { green: true });
    total("Each cleaning", money(regular.eachCents));
    item(`First cleaning${scheduled ? `, ${shortDate(plan.firstCleaning.date)}` : ""} (${kind(plan.firstCleaning.serviceName).toLowerCase()})`, money(plan.firstCleaning.totalCents), { small: true });
    if (!plan.firstCleaning.custom) for (const extra of plan.extras) item(`Includes ${extra.label.toLowerCase()}${extra.quantity > 1 ? ` ×${extra.quantity}` : ""}`, `+${money(extra.totalCents)}`, { small: true });
    hline(p2, leftX, leftX + half, top + 2, C.dash, 0.75, [3, 2]);
    text(p2, `${plan.year.visits} cleanings in your first year`, leftX, top + 9, 8.6, f.sans, C.text2);
    text(p2, money(plan.year.totalCents), leftX + half, top + 9, 8.6, f.bold, C.charcoal, "right");
    top += 26;
  } else {
    const home = `${plan.bedrooms === 0 ? "studio" : `${plan.bedrooms} bed`} / ${plan.bathrooms} bath`;
    if (plan.firstCleaning.custom) {
      item(`${kind(plan.serviceName)} cleaning, ${home}`, "");
      for (const extra of plan.extras) item(`Includes ${extra.label.toLowerCase()}`, "", { small: true });
    } else {
      item(`${kind(plan.serviceName)} cleaning, ${home}`, money(plan.serviceSubtotalCents));
      for (const extra of plan.extras) item(`${extra.label}${extra.quantity > 1 ? ` ×${extra.quantity}` : ""}`, `+${money(extra.totalCents)}`);
    }
    total("Your cleaning", money(plan.firstCleaning.totalCents));
  }
  if (plan.addLater.length) {
    top += 10;
    text(p2, "Add when you like", leftX, top, 12, f.serif, C.charcoal);
    text(p2, "Priced now, added to any cleaning.", leftX, top + 17, 9, f.sans, C.muted);
    top += 30;
    for (const extra of plan.addLater) item(extra.label, extra.price);
  }

  text(p2, "Acceptance", rightX, colTop, 16.5, f.serif, C.charcoal);
  text(p2, fit(scheduled ? `Book to start cleaning on ${firstDate}.` : "Book and we'll set your first cleaning date.", f.sans, 9, half), rightX, colTop + 22, 9, f.sans, C.muted);
  let signTop = colTop + 44;
  text(p2, fit(plan.preparedBy, f.serifItalic, 20, half), rightX, signTop + 16, 20, f.serifItalic, C.charcoal);
  hline(p2, rightX, rightX + half, signTop + 40, C.charcoal, 1.1);
  text(p2, plan.preparedBy, rightX, signTop + 46, 8.6, f.sans, C.charcoal);
  text(p2, "Maids in Black", rightX + half, signTop + 46, 8.6, f.sans, C.grey, "right");
  signTop += 80;
  hline(p2, rightX, rightX + half, signTop + 40, C.charcoal, 1.1);
  text(p2, fit(plan.customer.name, f.sans, 8.6, half / 2), rightX, signTop + 46, 8.6, f.sans, C.charcoal);
  if (plan.customer.address) text(p2, fit(wrapAddress(plan.customer.address)[0], f.sans, 8.6, half / 2), rightX + half, signTop + 46, 8.6, f.sans, C.grey, "right");
  const bookTop = signTop + 72;
  if (!bookUrl) {
    // No booking link yet (no phone or date): "send us an email and we'll book everything for you" (owner, 2026-12-30).
    const emailLines = wrap("Send us an email and we'll book everything for you.", f.sans, 8.25, half - 27, 3);
    const emailH = 44 + emailLines.length * 11.5;
    rect(p2, rightX, bookTop, half, emailH, C.terracotta);
    text(p2, "Accept and book", rightX + 13.5, bookTop + 12, 11.5, f.bold, C.white);
    emailLines.forEach((line, index) => text(p2, line, rightX + 13.5, bookTop + 29 + index * 11.5, 8.25, f.sans, C.bookText));
    const mailWidth = text(p2, fit(BOOKING_EMAIL, f.bold, 9, half - 27), rightX + 13.5, bookTop + 31 + emailLines.length * 11.5, 9, f.bold, C.white);
    hline(p2, rightX + 13.5, rightX + 13.5 + mailWidth, bookTop + 41 + emailLines.length * 11.5, C.white, 0.6);
    link(p2, `mailto:${BOOKING_EMAIL}`, rightX, bookTop, half, emailH);
    footer(p2, 2);
    return doc.save();
  }
  const bookLines = wrap(`Confirm your details, then save your card to hold ${shortDate(plan.firstCleaning.date)}. You're charged ${money(regular ? regular.eachCents : plan.firstCleaning.totalCents)} after ${regular ? "each cleaning" : "your cleaning"}.`, f.sans, 8.25, half - 27, 3);
  const bookH = 44 + bookLines.length * 11.5;
  rect(p2, rightX, bookTop, half, bookH, C.terracotta);
  text(p2, "Accept and book", rightX + 13.5, bookTop + 12, 11.5, f.bold, C.white);
  bookLines.forEach((line, index) => text(p2, line, rightX + 13.5, bookTop + 29 + index * 11.5, 8.25, f.sans, C.bookText));
  const shownUrl = bookUrl.replace(/^https?:\/\//, "");
  const urlWidth = text(p2, fit(shownUrl, f.bold, 9, half - 27), rightX + 13.5, bookTop + 31 + bookLines.length * 11.5, 9, f.bold, C.white);
  hline(p2, rightX + 13.5, rightX + 13.5 + urlWidth, bookTop + 41 + bookLines.length * 11.5, C.white, 0.6);
  link(p2, bookUrl, rightX, bookTop, half, bookH);
  footer(p2, 2);
  return doc.save();
}

/** "48 Maple Ridge Lane, Westport, CT" → ["48 Maple Ridge Lane", "Westport, CT"]. */
function wrapAddress(address: string): string[] {
  const comma = address.indexOf(",");
  return comma > 0 ? [address.slice(0, comma).trim(), address.slice(comma + 1).trim()].filter(Boolean) : [address];
}
