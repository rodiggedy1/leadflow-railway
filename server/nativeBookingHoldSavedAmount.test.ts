import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectiveNativeVisitAmount, nativeBookingManualAmountsSchema } from "../shared/nativeBookingManualAmounts";

// OFFLINE ONLY: extract and execute the actual placeHold mutation. Never import
// the payment router, its auth/configuration, DB, models, or provider clients.
const root = resolve(import.meta.dirname, "..");
const routerPath = "server/bookingPaymentAdminRouter.ts";
const current = () => readFileSync(resolve(root, routerPath), "utf8");
const original = () => execFileSync("git", ["show", `a9e5139bad72d51e2a2ff7dfb9cce8c85255335a:${routerPath}`], { cwd: root, encoding: "utf8" });
const BOOKING_DATE = "2030-01-02";
const NOW = "2030-01-01T00:00:00.000Z";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

class OfflineTRPCError extends Error {
  code: string;
  constructor(input: { code: string; message: string }) { super(input.message); this.code = input.code; }
}
function actionNode(source: string) {
  const file = ts.createSourceFile(routerPath, source, ts.ScriptTarget.Latest, true);
  const matches: ts.ArrowFunction[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === "placeHold" && ts.isCallExpression(node.initializer)) {
      const candidate = node.initializer.arguments[0];
      if (candidate && ts.isArrowFunction(candidate)) matches.push(candidate);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (matches.length !== 1) throw new Error("Expected exactly one actual placeHold mutation");
  return { file, node: matches[0] };
}
function loadAction(source: string, globals: Record<string, unknown>) {
  const { file, node } = actionNode(source);
  const module = { exports: {} as { run: (input: unknown) => Promise<unknown> } };
  const output = ts.transpileModule(`exports.run = ${node.getText(file)};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(output, { exports: module.exports, Date, ...globals }, { filename: routerPath, timeout: 1500 });
  return module.exports.run;
}
function savedAmount(amountCents: number) {
  const command = {
    bookingId: 7, expectedDate: BOOKING_DATE, expectedAmountCents: 12000,
    expectedRevision: 0, amountCents, scope: "visit", requestId: "00000000-0000-4000-8000-000000000001",
  };
  return nativeBookingManualAmountsSchema.parse({
    version: 1, revision: 1,
    visits: [{ jobId: null, date: BOOKING_DATE, firstVisit: true, amountCents, protected: false }], seriesRules: [],
    history: [{
      requestId: command.requestId, actor: { id: "8", name: "Synthetic staff" }, timestamp: NOW, command,
      priorEffective: [{ jobId: null, date: BOOKING_DATE, firstVisit: true, amountCents: 12000 }],
      afterEffective: [{ jobId: null, date: BOOKING_DATE, firstVisit: true, amountCents }],
      result: {
        bookingId: 7, selectedJobId: null, selectedDate: BOOKING_DATE, selectedChanged: true,
        selectedAmountCents: amountCents, manualAmountRevision: 1, changedVisitCount: 1, changedJobCount: 0,
        protectedVisitCount: 0, protectedVisits: [], futureRuleChanged: false, replayed: false,
      },
    }],
  });
}
type Options = {
  saved?: number; profileStatus?: string; existingHold?: boolean;
  expectedAmountCents?: number;
  providerFailure?: { statusCode?: number }; intentStatus?: string;
  editAfterCommit?: boolean;
};
async function execute(source: string, options: Options = {}) {
  const trace: any[] = [];
  const selections: any[] = [];
  const releaseCalls: unknown[] = [];
  const booking = {
    id: 7, publicBookingNumber: "B-SYNTHETIC-7", requestedLocalDate: BOOKING_DATE,
    recurrence: "weekly", customerPhone: "+12025550111", customerName: "Synthetic customer",
    firstCleaningTotalCents: 12000, futureVisitTotalCents: 10000,
    priceSnapshot: { immutable: true, originalTotalCents: 12000 },
    ...(options.saved === undefined ? {} : { manualAmountOverrides: savedAmount(options.saved) }),
  };
  const before = clone(booking);
  // A separate stale preflight result must never choose the authorization amount.
  const stalePreflightBooking = { ...before, requestedLocalDate: "2029-12-31", manualAmountOverrides: undefined };
  const profile = {
    id: 3, version: 2, paymentStatus: options.profileStatus ?? "card_on_file",
    stripeCustomerId: "cus_synthetic", stripePaymentMethodId: "pm_synthetic",
  };
  const authorizations = { id: "authorization.id", bookingPaymentProfileId: "authorization.profileId", status: "authorization.status" };
  const profiles = { id: "profile.id" };
  let locked = false;
  let committed = false;
  let durablePending: any;
  const update = (table: unknown) => {
    if (table !== authorizations && table !== profiles) throw new Error("Unexpected table update");
    return { set: (values: unknown) => ({ where: async (where: unknown) => { trace.push(["update", table === profiles ? "profile" : "authorization", clone(values), clone(where)]); } }) };
  };
  const tx = {
    select: () => ({ from: (table: unknown) => {
      expect(locked).toBe(true); expect(table).toBe(authorizations);
      return { where: (where: unknown) => ({ limit: (limit: number) => ({ for: async (mode: string) => {
        trace.push(["active-hold locking read", clone(where), limit, mode]);
        return options.existingHold ? [{ id: 66, status: "authorized" }] : [];
      } }) }) };
    } }),
    insert: (table: unknown) => {
      expect(locked).toBe(true); expect(table).toBe(authorizations);
      return { values: (values: unknown) => ({ $returningId: async () => {
        durablePending = clone(values); trace.push(["pending insert", durablePending]); return [{ id: 9 }];
      } }) };
    },
    update,
  };
  const db = {
    update,
    transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      trace.push("existing post-provider transaction begin");
      const result = await work(tx);
      trace.push("existing post-provider transaction commit"); return result;
    },
  };
  const stripe = Object.freeze({ synthetic: true });
  const run = loadAction(source, {
    TRPCError: OfflineTRPCError, paymentAuthorizations: authorizations, bookingPaymentProfiles: profiles,
    // The router's own refusal text (owner, 2026-12-07), read from the actual source.
    USE_APPOINTMENT_BUTTONS: /const USE_APPOINTMENT_BUTTONS = "([^"]+)";/.exec(source)?.[1],
    eq: (...args: unknown[]) => ["eq", ...args], and: (...args: unknown[]) => ["and", ...args], or: (...args: unknown[]) => ["or", ...args],
    paymentTargetOrThrow: async (id: number) => {
      trace.push(["preflight", id]); return { db, booking: stalePreflightBooking, profile: { ...profile } };
    },
    withUnclaimedNativeFirstVisit: async (targetDb: unknown, id: number, work: (tx: unknown, target: unknown) => Promise<unknown>) => {
      expect(targetDb).toBe(db); expect(id).toBe(7);
      trace.push("existing native first-visit lock acquired"); locked = true;
      try {
        const result = await work(tx, { booking, profile });
        expect(booking).toEqual(before);
        committed = true; trace.push("pending transaction committed");
        if (options.editAfterCommit) {
          booking.firstCleaningTotalCents = 22000;
          booking.manualAmountOverrides = savedAmount(24400);
        }
        return result;
      } finally { locked = false; }
    },
    effectiveNativeVisitAmount: (target: typeof booking, date: string, identity: { firstVisit: boolean }) => {
      expect(locked).toBe(true); expect(committed).toBe(false); expect(target).toBe(booking);
      expect(date).toBe(BOOKING_DATE); expect(identity).toEqual({ firstVisit: true });
      const amount = effectiveNativeVisitAmount(target, date, identity);
      selections.push({ date, identity: clone(identity), amountCents: amount }); return amount;
    },
    getStripeClient: () => { expect(committed).toBe(true); trace.push("existing Stripe client seam"); return stripe; },
    authorizeCanonicalBookingHold: async (client: unknown, input: any) => {
      expect(client).toBe(stripe); expect(locked).toBe(false); expect(committed).toBe(true);
      expect(durablePending).toBeDefined(); expect(durablePending.status).toBe("pending_card");
      trace.push(["canonical hold", clone(input)]);
      if (options.providerFailure) throw Object.assign(new Error("Synthetic provider failure"), options.providerFailure);
      return { id: "pi_synthetic", status: options.intentStatus ?? "requires_capture", payment_method_options: { card: { capture_before: 1893542400 } } };
    },
    stripeFailureMessage: (error: Error) => error.message,
    // Try again after a decline (owner, 2026-12-04): its own module (tested in bookingPaymentDeclineRetry tests); here it
    // finds nothing to release, so the hold flow below must be exactly the original.
    releaseDeclinedBookingPayment: async (targetDb: unknown, id: number, agentName: string) => {
      expect(targetDb).toBe(db); expect(locked).toBe(false); expect(committed).toBe(false);
      releaseCalls.push([id, agentName]); return "nothing";
    },
    syncNativeBookingPaymentState: async (targetTx: unknown, input: unknown) => {
      expect(targetTx).toBe(tx); trace.push(["existing native payment sync", clone(input)]);
    },
  });
  let result: unknown;
  let error: { code?: string; message: string } | undefined;
  try { result = await run({ input: { bookingId: 7, confirmed: true, ...(options.expectedAmountCents === undefined ? {} : { expectedAmountCents: options.expectedAmountCents }) }, ctx: { agent: { agentName: "Synthetic staff" } } }); }
  catch (cause) { const failure = cause as Error & { code?: string }; error = { code: failure.code, message: failure.message }; }
  if (!options.editAfterCommit) expect(booking).toEqual(before);
  expect(booking.priceSnapshot).toEqual(before.priceSnapshot);
  return { trace: clone(trace), selections, durablePending, result: result === undefined ? undefined : clone(result), error, releaseCalls };
}
const behavior = (outcome: Awaited<ReturnType<typeof execute>>) => ({ trace: outcome.trace, result: outcome.result, error: outcome.error });
function onlyReplaceOriginalHoldAmount(trace: any[], amountCents: number) {
  return trace.map(entry => Array.isArray(entry) && (entry[0] === "pending insert" || entry[0] === "canonical hold")
    ? [entry[0], { ...entry[1], amountCents }] : entry);
}
afterEach(() => vi.useRealTimers());

// Launch27 cards (owner-approved 2026-12-02): the only router changes are the "still billed through Launch27" refusal
// before a new hold or charge, and the nested per-appointment payment router. Reversing exactly those gives the original.
const launch27CardsRouterChange = (source: string) => source
  .replace('import { billedThroughLaunch27, LAUNCH27_BILLED_MESSAGE } from "./launch27CardMigration";\nimport { visitPaymentRouter } from "./visitPaymentRouter";\n', "")
  .replace("async function paymentTargetOrThrow(bookingId: number, collecting = false) {", "async function paymentTargetOrThrow(bookingId: number) {")
  .replace('  // Owner rule (2026-12-02): no new hold or charge for a migrated Launch27 customer until billing is switched to LeadFlow.\n  if (collecting && await billedThroughLaunch27(db, booking))\n    throw new TRPCError({ code: "PRECONDITION_FAILED", message: LAUNCH27_BILLED_MESSAGE });\n', "")
  .replaceAll("await paymentTargetOrThrow(input.bookingId, true);", "await paymentTargetOrThrow(input.bookingId);")
  .replace("  // Per-appointment Pre-authorize → Charge / Release (owner-approved 2026-12-02).\n  visits: visitPaymentRouter,\n", "");

// Try again after a decline (owner-approved 2026-12-04): the only router change is one call before Place hold and Charge.
const declineRetryRouterChange = (source: string) => source
  .replace('import { releaseDeclinedBookingPayment } from "./bookingPaymentDeclineRetry";\n', "")
  .replaceAll("      // Owner, 2026-12-04: after a decline, try again once Stripe confirms the earlier attempt was declined.\n      await releaseDeclinedBookingPayment(db, input.bookingId, agentName);\n", "");

// Owner (2026-12-07): every appointment, the first included, is pre-authorized from its own button at its own price. The
// booking's Place hold takes no new holds: executing the actual mutation refuses before any lock, reservation or Stripe call.
describe("the booking's Place hold takes no new holds", () => {
  it.each([{ saved: 13900, expectedAmountCents: 13900 }, {}, { profileStatus: "not_started" }, { existingHold: true }])("refuses %j before any lock, reservation or provider seam", async options => {
    const actual = await execute(current(), options);
    expect(actual.error).toEqual({ code: "BAD_REQUEST", message: "Pre-authorize and charge from the appointment itself: each appointment has its own Pre-authorize button." });
    expect(actual.trace).toEqual([]);
    expect(actual.durablePending).toBeUndefined();
    expect(actual.selections).toEqual([]);
    expect(actual.releaseCalls).toEqual([]);
    expect(actual.result).toBeUndefined();
  });
  it("the original flow existed before (kept only as history in git)", () => {
    expect(original()).toContain("authorizeCanonicalBookingHold");
    expect(current()).not.toContain("authorizeCanonicalBookingHold");
  });
});
