/**
 * The real proposal, always (owner, 2026-12-30: "the ai should 100% always make the proposal, ZERO BLOCKERS").
 * No phone: no booking button, the proposal says to email us and we'll book everything. Offline, invented data only.
 */
import { describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString } from "pdf-lib";
import { planProposal, BOOKING_EMAIL, type ProposalRequest } from "./proposals/proposalPlan";
import { proposalPdf } from "./proposals/proposalPdf";
import { makeProposal } from "./proposals/makeProposal";

const TODAY = "2026-12-25";
const store = async (key: string) => ({ url: `https://files.example.test/${key}` });
const linksOf = async (bytes: Uint8Array) => {
  const doc = await PDFDocument.load(bytes);
  const urls: string[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"), PDFArray);
    for (let i = 0; annots && i < annots.size(); i++) {
      const action = annots.lookup(i, PDFDict).lookup(PDFName.of("A"), PDFDict);
      urls.push(action.lookup(PDFName.of("URI"), PDFString).decodeText());
    }
  }
  return { pages: doc.getPageCount(), urls };
};
const bare = { service: "moveout", bedrooms: 2, bathrooms: 1 } as ProposalRequest;

describe("the real proposal with only service, bedrooms and bathrooms", () => {
  it("is made: usual checklist, one-time, date to be scheduled, not bookable", () => {
    const result = planProposal(bare, TODAY);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const plan = result.plan;
    expect(plan.bookable).toBe(false);
    expect(plan.firstCleaning.scheduled).toBe(false);
    expect(plan.regular).toBeNull();
    expect(plan.checklist.length).toBeGreaterThan(0);
    expect(plan.firstCleaning.totalCents).toBeGreaterThan(0);
    expect(plan.adjustments.join(" ")).toContain(BOOKING_EMAIL);
  });
  it("the usual checklist never lists a priced extra", () => {
    for (const service of ["standard", "deep", "moveout"]) {
      const result = planProposal({ ...bare, service }, TODAY);
      if (!result.ok) throw new Error(result.problem);
      expect(JSON.stringify(result.plan.checklist)).not.toMatch(/inside (the )?(fridge|oven|cabinets)/i);
    }
  });
  it("no phone: no booking link is made; the PDF has an email-us box instead of a booking button", async () => {
    const createLink = vi.fn();
    const made = await makeProposal({} as never, { ...bare, name: "Casey Lark", date: "2027-01-07", time: "10:00" }, { today: TODAY, origin: "https://x.test", createLink, store });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(createLink).not.toHaveBeenCalled();
    expect(made.bookUrl).toBeNull();
    expect(made.token).toBeNull();
    const pdf = await linksOf(await proposalPdf(made.plan, null));
    expect(pdf.pages).toBe(2);
    expect(pdf.urls).toContain(`mailto:${BOOKING_EMAIL}`);
    expect(pdf.urls.some((url) => url.includes("/book/"))).toBe(false);
  });
  it("a phone but no date: still no booking link (it needs a date)", async () => {
    const createLink = vi.fn();
    const made = await makeProposal({} as never, { ...bare, name: "Casey Lark", phone: "2035550142" }, { today: TODAY, origin: "https://x.test", createLink, store });
    expect(made.ok).toBe(true);
    expect(createLink).not.toHaveBeenCalled();
  });
  it("a short phone counts as no phone", () => {
    const result = planProposal({ ...bare, phone: "555-01", date: "2027-01-07", time: "10:00" }, TODAY);
    expect(result.ok && result.plan.bookable).toBe(false);
  });
  it("phone, date and time: the booking button as before, no email box", async () => {
    const createLink = vi.fn(async () => ({ token: "mib-casey-lark-abc", urlPath: "/book/mib-casey-lark-abc" }));
    const made = await makeProposal({} as never, { ...bare, name: "Casey Lark", phone: "2035550142", date: "2027-01-07", time: "10:00" },
      { today: TODAY, origin: "https://x.test", createLink, store });
    expect(made.ok && made.bookUrl).toBe("https://x.test/book/mib-casey-lark-abc");
    if (!made.ok) return;
    expect(made.plan.firstCleaning.scheduled).toBe(true);
    const pdf = await linksOf(await proposalPdf(made.plan, made.bookUrl));
    expect(pdf.urls).toContain("https://x.test/book/mib-casey-lark-abc");
    expect(pdf.urls).not.toContain(`mailto:${BOOKING_EMAIL}`);
  });
  it("every kind renders without a phone or date", async () => {
    for (const over of [{ service: "standard", frequency: "biweekly" }, { service: "deep", frequency: "weekly", regularPrice: 150 }, { service: "moveout" },
      { name: "Zoë Łukasz-Nguyễn 🙂", address: "12 Elm St, Springfield" }] as Partial<ProposalRequest>[]) {
      const result = planProposal({ ...bare, ...over }, TODAY);
      if (!result.ok) throw new Error(result.problem);
      expect((await linksOf(await proposalPdf(result.plan, null))).pages).toBe(2);
    }
  });
});
