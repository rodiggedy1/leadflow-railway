/** Cleaning proposals (owner-approved 2026-12-25). Offline, invented data, fakes only: no database, no storage, nothing sent. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString } from "pdf-lib";
import { planProposal, type ProposalRequest } from "./proposals/proposalPlan";
import { proposalPdf, homeTitle } from "./proposals/proposalPdf";
import { makeProposal, proposalKey, proposalRedirect } from "./proposals/makeProposal";
import { calculatePublicBookingPrice, createPublicBookingPriceSnapshot } from "../shared/publicBookingPricing";
import { createCustomerBookingLinkInputSchema } from "../shared/bookingFunnel";

const read = (file: string) => readFileSync(resolve(__dirname, "..", file), "utf8");
const TODAY = "2026-12-25";
const base: ProposalRequest = {
  name: "Jordan Ellis", phone: "2035550142", email: null, address: "48 Maple Ridge Lane, Westport, CT",
  service: "standard", bedrooms: 3, bathrooms: 2, frequency: "biweekly", extras: [{ id: "inside-fridge", quantity: 1 }],
  date: "2027-01-07", time: "10:30",
  checklist: [{ area: "Kitchen", items: ["Counters", "Inside the fridge"] }, { area: "Bathrooms", items: ["Tub and tile"] }],
  notes: "Two friendly dogs.", preparedBy: "Jo",
};
const plan = (over: Partial<ProposalRequest> = {}) => {
  const result = planProposal({ ...base, ...over }, TODAY);
  if (!result.ok) throw new Error(result.problem);
  return result.plan;
};
const problem = (over: Partial<ProposalRequest>) => {
  const result = planProposal({ ...base, ...over } as ProposalRequest, TODAY);
  return result.ok ? null : result.problem;
};

describe("the agreed regular price in the pricing record", () => {
  const input = { pricingMode: "home", serviceId: "standard", bedrooms: 3, bathrooms: 2, homeType: "House", condition: 5, maidCount: 1, hourCount: 1, extras: [], recurrence: "biweekly" } as const;
  it("without it, prices are exactly as before", () => {
    const before = calculatePublicBookingPrice(input as never);
    expect(before.futureVisitTotalCents).toBeGreaterThan(0);
    expect(calculatePublicBookingPrice({ ...input, customFutureVisitPriceCents: undefined } as never)).toEqual(before);
  });
  it("applies to every regular cleaning for the frequency it was agreed for, and only that one", () => {
    const agreed = { ...input, customFutureVisitPriceCents: 15000, customFutureVisitRecurrence: "biweekly" };
    expect(calculatePublicBookingPrice(agreed as never).futureVisitTotalCents).toBe(15000);
    // The first cleaning is untouched by it.
    expect(calculatePublicBookingPrice(agreed as never).firstCleaningTotalCents).toBe(calculatePublicBookingPrice(input as never).firstCleaningTotalCents);
    // The customer picks another frequency on the booking page: the calculated price again.
    const weekly = { ...agreed, recurrence: "weekly" };
    expect(calculatePublicBookingPrice(weekly as never).futureVisitTotalCents).toBe(calculatePublicBookingPrice({ ...input, recurrence: "weekly" } as never).futureVisitTotalCents);
    expect(calculatePublicBookingPrice({ ...agreed, recurrence: "one-time" } as never).futureVisitTotalCents).toBeNull();
  });
  it("is kept in the saved price record and allowed by the booking link", () => {
    const snapshot = createPublicBookingPriceSnapshot({ ...input, customFutureVisitPriceCents: 15000, customFutureVisitRecurrence: "biweekly" } as never);
    expect(snapshot.breakdown.futureVisitTotalCents).toBe(15000);
    expect((snapshot.input as Record<string, unknown>).customFutureVisitPriceCents).toBe(15000);
    const link = createCustomerBookingLinkInputSchema.safeParse({ customerName: "Jordan Ellis", customerPhone: "2035550142", requestedLocalDate: "2027-01-07",
      requestedLocalTime: "10:30", pricing: { ...input, customFutureVisitPriceCents: 15000, customFutureVisitRecurrence: "biweekly" } });
    expect(link.success).toBe(true);
    expect(() => calculatePublicBookingPrice({ ...input, customFutureVisitPriceCents: 0 } as never)).toThrow();
  });
});

describe("planning a proposal", () => {
  it("uses the price engine's prices when no final price is given", () => {
    const p = plan();
    const engine = calculatePublicBookingPrice(p.bookingLink.pricing as never);
    expect(p.firstCleaning).toMatchObject({ totalCents: engine.firstCleaningTotalCents, custom: false, date: "2027-01-07", time: "10:30" });
    expect(p.regular).toMatchObject({ eachCents: engine.futureVisitTotalCents, custom: false });
    expect(p.bookingLink.pricing.customPriceCents).toBeUndefined();
    expect(p.bookingLink.pricing.customFutureVisitPriceCents).toBeUndefined();
    expect(p.year.visits).toBe(26);
    expect(p.year.totalCents).toBe(p.firstCleaning.totalCents + 25 * p.regular!.eachCents);
    expect(p.validThrough).toBe("2027-01-24");
  });
  it("the final prices someone gives become the first cleaning's and every regular cleaning's price", () => {
    const p = plan({ firstCleaningPrice: 260, regularPrice: 150 });
    expect(p.firstCleaning).toMatchObject({ totalCents: 26000, custom: true });
    expect(p.regular).toMatchObject({ eachCents: 15000, custom: true });
    expect(p.bookingLink.pricing).toMatchObject({ customPriceCents: 26000, customFutureVisitPriceCents: 15000, customFutureVisitRecurrence: "biweekly" });
    // What the booking would save: the agreed prices.
    const booked = calculatePublicBookingPrice(p.bookingLink.pricing as never);
    expect(booked.firstCleaningTotalCents).toBe(26000);
    expect(booked.futureVisitTotalCents).toBe(15000);
    expect(p.year.totalCents).toBe(26000 + 25 * 15000);
  });
  it("no address and no email is fine: the booking page asks for them", () => {
    const p = plan({ address: null, email: null });
    expect(p.customer.address).toBeNull();
    expect(p.bookingLink.address).toBeUndefined();
    expect(createCustomerBookingLinkInputSchema.safeParse(p.bookingLink).success).toBe(true);
    expect(plan({ email: "jordan@example.com" }).bookingLink.customerEmail).toBe("jordan@example.com");
  });
  it("a deep first cleaning before regular cleanings: booked one-time, the regular cleanings noted for the office", () => {
    const p = plan({ service: "deep", frequency: "weekly", regularPrice: 140 });
    expect(p.bookingLink.pricing.recurrence).toBe("one-time");
    expect(p.regular).toMatchObject({ eachCents: 14000, serviceName: expect.stringMatching(/standard/i) });
    expect(p.bookingLink.notes.join(" ")).toMatch(/regular Standard cleanings every week/);
    expect(p.bookingLink.notes.join(" ")).toContain("Agreed price for each regular cleaning: $140");
    expect(p.year.visits).toBe(52);
  });
  it("one-time: one cleaning, no regular price", () => {
    const p = plan({ frequency: "one-time", service: "moveout" });
    expect(p.regular).toBeNull();
    expect(p.year.visits).toBe(1);
    // Zero blockers (owner, 2026-12-30): a regular price on a one-time cleaning is left out, not a stop.
    const odd = plan({ frequency: "one-time", regularPrice: 100 });
    expect(odd.regular).toBeNull();
    expect(odd.adjustments.join(" ")).toMatch(/one-time/i);
  });
  it("never stops for a missing or odd detail: fills in or leaves out, and says what it did (owner, 2026-12-30)", () => {
    for (const over of [{ name: "" }, { date: "2026-12-01" }, { time: "25:00" }, { frequency: "daily" }, { checklist: [] },
      { checklist: [1, 2, 3, 4, 5].map((n) => ({ area: `Room ${n}`, items: ["Dust"] })) }, { firstCleaningPrice: 0 }, { regularPrice: 20000 },
      { email: "not an email" }, { phone: null }] as Partial<ProposalRequest>[]) {
      expect(problem(over)).toBeNull();
      expect(plan(over).adjustments.length).toBeGreaterThan(0);
    }
    expect(plan({ checklist: [1, 2, 3, 4, 5].map((n) => ({ area: `Room ${n}`, items: ["Dust"] })) }).checklist).toHaveLength(4);
    expect(plan({ name: "" }).customer.name).toBe("Valued Customer");
    // What can't be priced still says so.
    expect(problem({ service: "bogus" as never })).toBeTruthy();
  });
  it("the notes and the checklist come from the request", () => {
    const p = plan();
    expect(p.checklist).toEqual(base.checklist);
    expect(p.bookingLink.notes).toContain("From the proposal: Two friendly dogs.");
  });
});

describe("the PDF", () => {
  const linksOf = async (bytes: Uint8Array) => {
    const doc = await PDFDocument.load(bytes);
    const urls: string[] = [];
    for (const page of doc.getPages()) {
      const annots = page.node.lookup(PDFName.of("Annots"), PDFArray);
      for (let i = 0; annots && i < annots.size(); i++) {
        const action = (annots.lookup(i, PDFDict)).lookup(PDFName.of("A"), PDFDict);
        urls.push((action.lookup(PDFName.of("URI"), PDFString)).decodeText());
      }
    }
    return { pages: doc.getPageCount(), urls, title: doc.getTitle() };
  };
  it("two pages, with clickable maidsinblack.com and Accept and book links", async () => {
    const book = "https://quote.maidinblack.com/book/mib-jordan-ellis-0a1b2c3d4e";
    const result = await linksOf(await proposalPdf(plan(), book));
    expect(result.pages).toBe(2);
    expect(result.urls).toContain("https://maidsinblack.com");
    expect(result.urls).toContain(book);
    expect(result.urls.filter((url) => url === "https://maidsinblack.com").length).toBeGreaterThanOrEqual(3);
    expect(result.title).toBe("Maids in Black proposal for Jordan Ellis");
  });
  it("renders every kind: custom prices, no address, deep first, one-time, odd characters", async () => {
    for (const over of [{ firstCleaningPrice: 260, regularPrice: 150 }, { address: null }, { service: "deep", frequency: "weekly" },
      { frequency: "one-time" }, { name: "Zoë Łukasz-Nguyễn 🙂", notes: "Café ☕ door code 4–5" }] as Partial<ProposalRequest>[]) {
      expect((await linksOf(await proposalPdf(plan(over), "https://example.test/book/x"))).pages).toBe(2);
    }
  });
  it("names the home after the family", () => {
    expect(homeTitle("Jordan Ellis")).toBe("The Ellis Home");
    expect(homeTitle("Cher")).toBe("Cher's Home");
  });
});

describe("making a proposal", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("makes the booking link, stores the PDF under a random code and returns both links; texts no one", async () => {
    const stored: Array<{ key: string; size: number }> = [];
    const createLink = vi.fn(async () => ({ token: "mib-jordan-ellis-abc", urlPath: "/book/mib-jordan-ellis-abc" }));
    const made = await makeProposal({} as never, { ...base, address: null, regularPrice: 150 }, { today: TODAY, origin: "https://staging.example.test",
      createLink, store: async (key, bytes) => { stored.push({ key, size: bytes.length }); return { url: `https://files.example.test/${key}` }; } });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.code).toMatch(/^[a-f0-9]{20}$/);
    expect(made.proposalUrl).toBe(`https://staging.example.test/proposal/${made.code}`);
    expect(made.bookUrl).toBe("https://staging.example.test/book/mib-jordan-ellis-abc");
    expect(stored).toEqual([{ key: proposalKey(made.code), size: expect.any(Number) }]);
    expect(made.document).toEqual({ url: `https://files.example.test/proposals/${made.code}/Maids-in-Black-proposal.pdf`, name: "Maids-in-Black-proposal.pdf" });
    const [, input, agent] = createLink.mock.calls[0] as unknown as [unknown, Record<string, unknown>, string];
    expect(input.address).toBeUndefined();
    expect((input.pricing as Record<string, unknown>).customFutureVisitPriceCents).toBe(15000);
    expect(agent).toBe("Jo (proposal)");
  });
  it("a request that can't be priced makes nothing", async () => {
    const createLink = vi.fn();
    const made = await makeProposal({} as never, { ...base, service: "bogus" as never }, { today: TODAY, origin: "https://x.test", createLink, store: vi.fn() });
    expect(made.ok).toBe(false);
    expect(createLink).not.toHaveBeenCalled();
  });
  it("a booking link that can't be made still makes the proposal, saying to email us (owner, 2026-12-30)", async () => {
    const made = await makeProposal({} as never, base, { today: TODAY, origin: "https://x.test", createLink: async () => { throw new Error("BOOKING_LINK_FAILED"); },
      store: async (key) => ({ url: `https://files.example.test/${key}` }) });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.bookUrl).toBeNull();
    expect(made.plan.adjustments.join(" ")).toContain("booking link could not be made");
  });
  it("the short link opens the stored PDF through the app's file proxy; anything else is refused", () => {
    vi.stubEnv("R2_PUBLIC_URL", "https://pub.example.r2.dev/");
    const code = "0123456789abcdef0123";
    expect(proposalRedirect(code)).toBe(`/api/media-proxy?url=${encodeURIComponent(`https://pub.example.r2.dev/proposals/${code}/Maids-in-Black-proposal.pdf`)}`);
    for (const bad of ["", "../x", "0123456789ABCDEF0123", "0123", `${code}0`, "0123456789abcdef012/"]) expect(proposalRedirect(bad)).toBeNull();
  });
});

describe("wiring", () => {
  it("the /proposal/<code> page is a plain redirect next to the file proxy", () => {
    const index = read("server/_core/index.ts");
    expect(index).toMatch(/app\.get\("\/proposal\/:code", async \(req, res\) => \{[\s\S]{0,400}proposalRedirect[\s\S]{0,300}res\.redirect\(302, target\)/);
  });
  it("make_proposal is an action (not in the read-only list) and texts no one itself", () => {
    const tools = read("server/maya/tools.ts");
    const readOnly = tools.match(/const READ_ONLY = \[([^\]]*)\]/)![1];
    expect(readOnly).not.toContain('"make_proposal"');
    const handler = tools.slice(tools.indexOf('case "make_proposal"'), tools.indexOf("default:", tools.indexOf('case "make_proposal"')));
    expect(handler).not.toMatch(/sendSms|sendText|text_customer\(/);
    expect(handler).toContain("attached.push(made.document)");
  });
  it("the chat shows Expand on proposal PDFs only; expanding opens the whole proposal full width (owner, 2026-12-26)", async () => {
    const source = read("client/src/components/CommandChatSlackExtras.tsx");
    expect(source).toContain("Expand proposal");
    expect(source).toContain("<ProposalFullView href={href}");
    expect(source).not.toContain("<iframe");
  });
});
