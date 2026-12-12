// Booking CRM notes: edit and delete (owner, 2026-12-12). Offline: pure rules plus the actual notes section rendered with
// invented data (no backend, nothing sent).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { currentLaunch27Note, currentNoteRecords, noteChanges, replaceInstructionText, type BookingNoteRecord } from "./bookingNotesService";

const by = { id: "7", name: "Jane Office (fictional)" };
const rec = (value: Partial<BookingNoteRecord> & Pick<BookingNoteRecord, "kind" | "at">): BookingNoteRecord =>
  ({ version: 1, bookingId: 501, jobId: null, jobDate: null, text: null, by, ...value }) as BookingNoteRecord;

describe("changing the text on an appointment", () => {
  it("replaces the last whole line only, never part of another line", () => {
    expect(replaceInstructionText("Gate code\nOven\nClean the oven door\nOven", "Oven", "Oven and fridge")).toBe("Gate code\nOven\nClean the oven door\nOven and fridge");
    expect(replaceInstructionText("Clean the oven door", "oven", "x")).toBeUndefined();
    expect(replaceInstructionText("Gate code\nTwo line\nnote here\nEnd", "Two line\nnote here", "One line")).toBe("Gate code\nOne line\nEnd");
  });
  it("deleting removes the line and its line break; the last line leaves nothing", () => {
    expect(replaceInstructionText("Gate code\nBring ladder\nEnd", "Bring ladder", null)).toBe("Gate code\nEnd");
    expect(replaceInstructionText("Gate code\nBring ladder", "Bring ladder", null)).toBe("Gate code");
    expect(replaceInstructionText("Bring ladder\nGate code", "Bring ladder", null)).toBe("Gate code");
    expect(replaceInstructionText("Bring ladder", "Bring ladder", null)).toBeNull();
    expect(replaceInstructionText(null, "Bring ladder", null)).toBeUndefined();
  });
});

describe("notes as they stand now", () => {
  const added = rec({ kind: "appointment_instructions", jobId: 11, jobDate: "2026-12-20", text: "Bring ladder", at: 100 });
  const office = rec({ kind: "office_note", text: "Prefers calls", at: 200 });
  it("edits show the newest text; a delete removes the note for good; history records are not notes", () => {
    const records = [added, office,
      rec({ kind: "note_edit", jobId: 11, text: "Bring the tall ladder", previousText: "Bring ladder", target: { type: "appointment", jobId: 11, source: "staff", at: 100 }, at: 300 }),
      rec({ kind: "note_edit", text: "Prefers calls after 5", previousText: "Prefers calls", target: { type: "staff", at: 200 }, at: 310 }),
      rec({ kind: "note_delete", previousText: "Prefers calls after 5", target: { type: "staff", at: 200 }, at: 320 }),
      rec({ kind: "note_edit", text: "Back again", target: { type: "staff", at: 200 }, at: 330 })];
    expect(currentNoteRecords(records)).toEqual([{ ...added, text: "Bring the tall ladder" }]);
    expect(noteChanges(records).get("s:200")).toEqual({ text: null, by: by.name, at: 320 });
  });
  it("a change to the AI's note never touches a staff note with the same time, and other appointments are untouched", () => {
    const records = [added, rec({ kind: "appointment_instructions", jobId: 12, text: "Bring ladder", at: 100 }),
      rec({ kind: "note_delete", jobId: 11, target: { type: "appointment", jobId: 11, source: "ai", at: 100 }, at: 300 })];
    expect(currentNoteRecords(records).map(note => [note.jobId, note.text])).toEqual([[11, "Bring ladder"], [12, "Bring ladder"]]);
  });
  it("the Launch27 note shows LeadFlow's edited copy, or nothing once deleted", () => {
    expect(currentLaunch27Note("Alarm left of door", [])).toBe("Alarm left of door");
    const edit = rec({ kind: "note_edit", text: "Alarm in garage", target: { type: "launch27" }, at: 10 });
    expect(currentLaunch27Note("Alarm left of door", [edit])).toBe("Alarm in garage");
    expect(currentLaunch27Note("Alarm left of door", [edit, rec({ kind: "note_delete", target: { type: "launch27" }, at: 20 })])).toBeNull();
  });
});

// ───────────── The actual notes section, offline ─────────────
const root = resolve(import.meta.dirname, "..");
const page = readFileSync(resolve(root, "client/src/pages/BookingsCRMExactLive.tsx"), "utf8");
const router = readFileSync(resolve(root, "server/bookingsRouter.ts"), "utf8");
const noop = () => null;
function notesSection(data: unknown) {
  const module = { exports: {} as any };
  const runtime = { ...jsxRuntime };
  const query = { data, isLoading: false, isError: false, refetch: async () => undefined };
  const mutation = { isPending: false, mutateAsync: async () => ({ changed: true }) };
  const trpc = { bookings: new Proxy({}, { get: (_target, name) => name === "notes" ? { useQuery: () => query } : { useMutation: () => mutation } }) };
  const code = ts.transpileModule(page + "\nexport { BookingNotesSection };\n", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(code, { module, exports: module.exports, Date, Intl, console,
    require(id: string) {
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return runtime;
      if (id === "lucide-react") return new Proxy({}, { get: (_target, name) => () => React.createElement("i", { "data-icon": String(name) }) });
      if (id === "@/lib/trpc") return { trpc };
      if (id.endsWith(".css")) return {};
      if (id.startsWith("@/") || id.startsWith("@shared/")) return new Proxy({}, { get: () => noop });
      throw new Error(`Offline notes section rejected import ${id}`);
    },
  });
  return renderToStaticMarkup(React.createElement(module.exports.BookingNotesSection, { bookingId: 501, model: {} }));
}
const data = (overrides: Record<string, unknown> = {}) => ({
  general: { text: "Use the side door", updatedBy: "Jane Office (fictional)", updatedAt: 1_000 },
  customerNotes: ["Please bring your own vacuum", "Dog is friendly"], customerNotesDeletable: true,
  launch27StaffNotes: "Alarm in garage", launch27Edited: { by: "Sam Office (fictional)", at: 2_000 },
  appointments: [
    { jobId: 11, jobDate: "2099-12-20", jobTime: "10:00", text: "Bring ladder", by: "Jane Office (fictional)", at: 3_000, source: "staff", edited: null, changeable: true },
    { jobId: 12, jobDate: "2020-01-02", jobTime: "10:00", text: "Old visit note", by: "Instinct", at: 2_500, source: "ai", edited: null, changeable: false },
  ],
  upcoming: [{ jobId: 11, date: "2099-12-20", time: "10:00", teamName: "Team A" }],
  office: [{ text: "Prefers calls", by: "Jane Office (fictional)", at: 2_800, edited: { by: "Sam Office (fictional)", at: 2_900 } }],
  ...overrides,
});
const items = (html: string) => html.split('<li class="bcr-note ').slice(1);
const itemWith = (html: string, text: string) => items(html).find(item => item.includes(text)) ?? "";

describe("Booking CRM notes section: Edit and Delete on each note", () => {
  // The list shows the newest 5 notes until "Show all" is pressed: each check keeps to 5 notes.
  const upcomingOnly = (overrides: Record<string, unknown> = {}) => data({ customerNotes: ["Please bring your own vacuum"], appointments: data().appointments.slice(0, 1), ...overrides });
  it("general, appointment (today or later), staff and Launch27 notes have Edit and Delete; customer notes only Delete, one row each", () => {
    const html = notesSection(upcomingOnly());
    for (const [text, name] of [["Use the side door", "general note"], ["Bring ladder", "appointment note"], ["Prefers calls", "staff note"], ["Alarm in garage", "launch27 note"]]) {
      const item = itemWith(html, text);
      expect(item, text).toContain(`aria-label="Edit ${name}"`);
      expect(item, text).toContain(`aria-label="Delete ${name}"`);
    }
    const customers = notesSection(data({ appointments: [], office: [] }));
    for (const text of ["Please bring your own vacuum", "Dog is friendly"]) {
      const item = itemWith(customers, text);
      expect(item, text).toContain('aria-label="Delete customer note"');
      expect(item, text).not.toContain("Edit customer note");
    }
    expect(items(customers).filter(item => item.startsWith("customer"))).toHaveLength(2);
  });
  it("a past appointment's note is shown but locked; edited notes say who edited them", () => {
    const html = notesSection(data({ customerNotes: [], appointments: data().appointments.slice(1) }));
    const past = itemWith(html, "Old visit note");
    expect(past).toContain("Past appointment · locked");
    expect(past).not.toContain("aria-label=\"Edit");
    expect(past).not.toContain("aria-label=\"Delete");
    expect(itemWith(html, "Prefers calls")).toContain("Edited by Sam Office (fictional)");
    expect(itemWith(html, "Alarm in garage")).toContain("Edited by Sam Office (fictional)");
  });
  it("customer notes of a booking made in the office booking form cannot be deleted here (its payment record checks them)", () => {
    const item = itemWith(notesSection(data({ customerNotesDeletable: false, appointments: [], office: [] })), "Dog is friendly");
    expect(item).not.toContain("Delete customer note");
    expect(item).toContain("Made in the office booking form");
  });
  it("saves through the server with the text staff saw; a private staff note change does not refresh cleaner-facing lists", () => {
    expect(page).toContain("trpc.bookings.changeNote.useMutation({ retry: false })");
    expect(page).toContain("expectedText: row.text, text: nextText");
    expect(page).toContain("target.type !== \"staff\");");
    expect(page).toContain("window.confirm(");
    expect(router).toContain("if (result.changed && input.type !== \"staff\") await notesChanged(input.bookingId);");
    // The customer's note has no text field at all: it can only be deleted.
    expect(router).toContain("z.object({ type: z.literal(\"customer\"), bookingId: z.number().int().positive(), expectedText: z.string().min(1).max(1_000) }).strict(),");
  });
});
