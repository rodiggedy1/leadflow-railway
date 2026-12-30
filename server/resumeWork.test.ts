// Interrupted work (owner-approved 2026-12-30, fix 4), offline: what a second try may and may not do. Invented data.
import { describe, expect, it, vi } from "vitest";
const saves = vi.hoisted(() => ({ done: 0, broken: false }));
vi.mock("./maya/timers", async (original) => ({ ...await original<typeof import("./maya/timers")>(), changeMetadata: async () => { if (saves.broken) throw new Error("down"); saves.done += 1; return true; } }));
import { createWorkNotes, earlierWork, plainReason, readWork, resumeNote, workTarget, type EarlierWork } from "./maya/resumeWork";
import { READ_ONLY } from "./maya/tools";
import { leftForPerson } from "./maya/followThrough";
import { followThroughSteps } from "../client/src/baseboard/doneReceiptModel";

const lookup = (name: string) => READ_ONLY.includes(name);
const db = () => ({});
const sent = (tool: string, summary: string) => async () => ({ output: { sent: true }, action: { tool, ok: true, summary } });
const again = (entries: EarlierWork["entries"], known = true) => createWorkNotes(db(), 5, { entries, known, actions: [] }, lookup);

describe("what is noted while a teammate works a card", () => {
  it("a text is noted before it goes out and again when it worked; lookups and paperwork aren't", async () => {
    saves.done = 0;
    const notes = createWorkNotes(db(), 5, null, lookup);
    let during = "";
    await notes.run("text_customer", { phone: "+13025550199", text: "Hi" }, async () => { during = notes.entries[0]!.state; return sent("text_customer", "Texted Dana")(); });
    expect(during).toBe("started");
    expect(notes.entries).toMatchObject([{ key: "text_customer:3025550199", state: "done", summary: "Texted Dana" }]);
    expect(saves.done).toBe(2);
    await notes.run("read_customer", { phone: "1" }, async () => ({ output: {} }));
    await notes.run("complete_task_item", { taskId: 1 }, async () => ({ output: {} }));
    expect(notes.entries).toHaveLength(1);
  });
  it("refused is failed; a text that timed out may have gone out; a crash in the middle stays unknown", async () => {
    const notes = createWorkNotes(db(), 5, null, lookup);
    await notes.run("text_customer", { phone: "+13025550101" }, async () => ({ output: { error: "That number can't get texts." } }));
    await notes.run("text_customer", { phone: "+13025550102" }, async () => ({ output: { error: "The request timed out" } }));
    await notes.run("text_customer", { phone: "+13025550103" }, async () => { throw new Error("gone"); }).catch(() => undefined);
    expect(notes.entries.map((entry) => entry.state)).toEqual(["failed", "started", "started"]);
  });
  it("a note that can't be saved never stops the work", async () => {
    saves.broken = true;
    const notes = createWorkNotes(db(), 5, null, lookup);
    expect((await notes.run("add_note", { bookingId: 1, note: "x" }, sent("add_note", "Note added"))).action?.ok).toBe(true);
    saves.broken = false;
  });
});

describe("a second try", () => {
  const at = Date.UTC(2027, 0, 5, 15);
  const text = (state: "started" | "done" | "failed") => ({ key: "text_customer:3025550199", target: "text_customer:3025550199", tool: "text_customer", at, state, summary: "Texted Dana" });
  it("a first try is never stopped", () => {
    expect(createWorkNotes(db(), 5, null, lookup).refuse("text_customer", { phone: "+13025550199" })).toBeNull();
  });
  it("never texts the same person again, whatever the words or how the number is written, sent or not known", () => {
    expect(again([text("done")]).refuse("text_customer", { phone: "(302) 555-0199", text: "Other words" })).toContain("already did this");
    expect(again([text("started")]).refuse("text_customer", { phone: "3025550199" })).toContain("may have gone out");
    expect(again([text("failed")]).refuse("text_customer", { phone: "3025550199" })).toBeNull();
    expect(again([text("done")]).refuse("text_customer", { phone: "3025550100" })).toBeNull();
    expect(again([text("done")]).refuse("read_customer", { phone: "3025550199" })).toBeNull();
  });
  it("when it isn't known what the first try did, nothing is sent, but everything else can be done", () => {
    const notes = again([], false);
    for (const tool of ["text_customer", "email_customer", "text_team", "call_person", "send_payment_link", "book_cleaning"]) expect(notes.refuse(tool, {})).toContain("isn't known what went out");
    expect(notes.refuse("add_note", { bookingId: 1 })).toBeNull();
  });
  it("the same note isn't written twice; another one is", async () => {
    const first = createWorkNotes(db(), 5, null, lookup);
    await first.run("add_note", { bookingId: 1, note: "Key under mat" }, sent("add_note", "Note added"));
    expect(again(first.entries).refuse("add_note", { note: "Key under mat", bookingId: 1 })).toContain("already did this");
    expect(again(first.entries).refuse("add_note", { bookingId: 1, note: "Dog inside" })).toBeNull();
  });
  it("is told what is done, what is unknown, and what is waiting", () => {
    const metadata = JSON.stringify({ agentWork: [text("done"), { ...text("started"), tool: "text_team", target: "text_team:team one", summary: "text_team" }] });
    const note = resumeNote(earlierWork(metadata), metadata);
    expect(note).toContain("WHAT YOU ALREADY DID (never do it again):");
    expect(note).toContain("Texted Dana");
    expect(note).toContain("text_team (team one)");
    expect(resumeNote(earlierWork("{}"))).toContain("IT ISN'T KNOWN WHAT YOU DID");
    expect(readWork("{}")).toBeNull();
    expect(readWork('{"agentWork":[]}')).toEqual([]);
  });
  it("reasons a person understands", () => {
    expect(plainReason("AI call failed: 529 overloaded")).toBe("the AI service wasn't answering");
    expect(plainReason("Stopped partway (the app restarted)")).toContain("restarted");
  });
  it("the target is the person or booking, not the words", () => {
    expect(workTarget("email_customer", { email: "Dana@Example.invalid ", subject: "a" })).toBe(workTarget("email_customer", { email: "dana@example.invalid", subject: "b" }));
    expect(workTarget("send_payment_link", { bookingId: 7 })).toBe("send_payment_link:bookingId=7");
  });
});

describe("something that didn't work and was then done", () => {
  it("isn't left for a person, on the server and on the card", async () => {
    const notes = createWorkNotes(db(), 5, null, lookup);
    await notes.run("text_team", { team: "Team One" }, async () => ({ output: { error: "No answer" }, action: { tool: "text_team", ok: false, summary: "Text not sent" } }));
    const failed = { tool: "text_team", ok: false, summary: "Text not sent" };
    expect(leftForPerson(notes.settle([failed]))).toBe(true);
    await notes.run("text_team", { team: "Team Two" }, sent("text_team", "Texted Team Two"));
    expect(leftForPerson(notes.settle([failed]))).toBe(true);
    await notes.run("text_team", { team: "team one" }, sent("text_team", "Texted Team One"));
    const settled = notes.settle([failed, { tool: "text_team", ok: true, summary: "Texted Team One" }]);
    expect(leftForPerson(settled)).toBe(false);
    expect(JSON.stringify(followThroughSteps(settled, null, "Done"))).not.toContain("Didn't work");
  });
});
