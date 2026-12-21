import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import ts from "typescript";

const baseline = "a9e5139bad72d51e2a2ff7dfb9cce8c85255335a";
const root = new URL("../", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, root), "utf8");
const show = (ref: string, file: string) => execFileSync("git", ["show", `${ref}:${file}`], { cwd: root, encoding: "utf8", maxBuffer: 5_000_000 });
// Phase 1 (owner-approved 2026-12-06): every appointment is paid from its own buttons; the booking buttons only finish
// or cancel an existing hold. These files are pinned to that approved version instead of the older baseline.
const phase1 = "4d3f429b";
const phase1Files = new Set(["server/bookingPaymentAdminRouter.ts", "server/bookingPaymentAdminActions.test.ts", "client/src/components/BookingPaymentActions.tsx"]);
// Team rules (owner-approved 2026-12-10): nothing blocks a customer's payment (not a team, a set-up schedule or a closed
// booking; a closed booking keeps its status). These two files are pinned to that approved version.
const teamRules = "90c03efc";
const teamRulesFiles = new Set(["server/bookingCashAppEngine.ts", "server/internalExactBookingMarker.ts"]);
const original = (file: string) => phase1Files.has(file) ? show(phase1, file) : teamRulesFiles.has(file) ? show(teamRules, file) : show(baseline, file);

// Launch27 cards (owner-approved 2026-12-02): the only router changes are the "still billed through Launch27" refusal
// before a new hold or charge, and the nested per-appointment payment router. Reversing exactly those gives the original.
const launch27CardsRouterChange = (source: string) => source
  .replace('import { billedThroughLaunch27, LAUNCH27_BILLED_MESSAGE } from "./launch27CardMigration";\nimport { visitPaymentRouter } from "./visitPaymentRouter";\n', "")
  .replace("async function paymentTargetOrThrow(bookingId: number, collecting = false) {", "async function paymentTargetOrThrow(bookingId: number) {")
  .replace('  // Owner rule (2026-12-02): no new hold or charge for a migrated Launch27 customer until billing is switched to LeadFlow.\n  if (collecting && await billedThroughLaunch27(db, booking))\n    throw new TRPCError({ code: "PRECONDITION_FAILED", message: LAUNCH27_BILLED_MESSAGE });\n', "")
  .replaceAll("await paymentTargetOrThrow(input.bookingId, true);", "await paymentTargetOrThrow(input.bookingId);")
  .replace("  // Per-appointment Pre-authorize → Charge / Release (owner-approved 2026-12-02).\n  visits: visitPaymentRouter,\n", "");

// Booking holds (owner, 2026-12-11): Cancel hold / Capture also refresh the open appointment's payment box, and a hold that
// had already ended in Stripe is recorded as released instead of staying stuck. Reversing exactly those gives the Phase 1 files.
const holdRefreshAndEndedChanges = (file: string, source: string) => {
  if (file === "client/src/components/BookingPaymentActions.tsx") return source.replace("  // Also the open appointment's own payment box: it reads the booking hold too, and would otherwise keep saying\n  // \"has a hold from the booking's payment section\" after Cancel hold / Capture until the page is reloaded.\n  const refetch = () => { void detail.refetch(); void utils.bookingPaymentAdmin.visits.forBooking.invalidate({ bookingId }); void utils.bookings.get.invalidate({ id: bookingId }); void utils.bookings.list.invalidate(); };\n  // Refresh on a refusal too: a hold that had already ended in Stripe is recorded as released even though Capture fails.\n  const captureHold = trpc.bookingPaymentAdmin.captureHold.useMutation({ onSuccess: refetch, onError: refetch });\n  const cancelHold = trpc.bookingPaymentAdmin.cancelHold.useMutation({ onSuccess: refetch, onError: refetch });\n", "  const refetch = () => { void detail.refetch(); void utils.bookings.get.invalidate({ id: bookingId }); void utils.bookings.list.invalidate(); };\n  const captureHold = trpc.bookingPaymentAdmin.captureHold.useMutation({ onSuccess: refetch });\n  const cancelHold = trpc.bookingPaymentAdmin.cancelHold.useMutation({ onSuccess: refetch });\n");
  if (file === "server/bookingPaymentAdminRouter.ts") return source
    .replace("// Owner, 2026-12-11: a booking hold can end in Stripe on its own (an uncaptured hold expires after about 7 days) or be\n// cancelled there while LeadFlow still shows it active; Stripe then refuses Cancel hold and Capture. After such a refusal,\n// ask Stripe whether the hold has already ended, so LeadFlow records it as released instead of staying stuck on it.\nasync function holdAlreadyEndedInStripe(stripe: Stripe, paymentIntentId: string) {\n  try {\n    return (await stripe.paymentIntents.retrieve(paymentIntentId)).status === \"canceled\";\n  } catch {\n    return false;\n  }\n}\nconst HOLD_ALREADY_ENDED_MESSAGE = \"This hold had already ended in Stripe (an unused hold expires after about 7 days), so nothing was charged. LeadFlow now shows it as released: pre-authorize or charge this cleaning from its own appointment buttons.\";\n", "")
    .replace("        if (await holdAlreadyEndedInStripe(stripe, authorization.stripePaymentIntentId)) {\n          // Stripe confirms the hold had already ended: nothing can be captured from it. Record it as released.\n          await db.transaction(async tx => {\n            await tx.update(paymentAuthorizations).set({ status: \"cancelled\", cancelledAt: Date.now(), actionBy: agentName, errorMessage: \"Hold had already ended in Stripe\" }).where(eq(paymentAuthorizations.id, authorization.id));\n            await tx.update(bookingPaymentProfiles).set({ paymentStatus: \"card_on_file\", stripePaymentIntentId: null, authorizationExpiresAt: null, updatedAt: new Date() }).where(eq(bookingPaymentProfiles.id, profile.id));\n            await syncNativeBookingPaymentState(tx, { bookingId: booking.id, paymentStatus: \"card_on_file\" });\n          });\n          throw new TRPCError({ code: \"CONFLICT\", message: HOLD_ALREADY_ENDED_MESSAGE });\n        }\n", "")
    .replace("      let alreadyEndedInStripe = false;\n      try {\n        await cancelCanonicalPaymentIntent(stripe, authorization.stripePaymentIntentId);\n      } catch (error) {\n        // A hold that had already ended in Stripe is released all the same (owner, 2026-12-11).\n        alreadyEndedInStripe = await holdAlreadyEndedInStripe(stripe, authorization.stripePaymentIntentId);\n        if (!alreadyEndedInStripe)\n          throw new TRPCError({\n            code: \"INTERNAL_SERVER_ERROR\",\n            message: `Stripe cancellation failed: ${stripeFailureMessage(error, \"Unknown error\")}`,\n          });\n      }\n", "      try {\n        await cancelCanonicalPaymentIntent(stripe, authorization.stripePaymentIntentId);\n      } catch (error) {\n        throw new TRPCError({\n          code: \"INTERNAL_SERVER_ERROR\",\n          message: `Stripe cancellation failed: ${stripeFailureMessage(error, \"Unknown error\")}`,\n        });\n      }\n")
    .replace("          .set({ status: \"cancelled\", cancelledAt: now, actionBy: agentName, ...(alreadyEndedInStripe ? { errorMessage: \"Hold had already ended in Stripe\" } : {}) })\n", "          .set({ status: \"cancelled\", cancelledAt: now, actionBy: agentName })\n");
  return source;
};

function withoutSavedHoldSupport(file: string, source: string): string {
  if (phase1Files.has(file)) return holdRefreshAndEndedChanges(file, source);
  // Portal visit times in Eastern Time (owner-approved 2026-12-20): the only change to the customer portal page.
  if (file === "client/src/pages/CustomerPortal.tsx") return source
    .replace('import { formatCustomerPortalServiceTime } from "@/lib/customerPortalTime";\n', "")
    .replace("formatCustomerPortalServiceTime(job.serviceDateTime)", 'new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(job.serviceDateTime))');
  // Card link keeps working after edits (owner-approved 2026-12-21): the only change is the added card-link checks block.
  if (file === "server/internalBookingHandoffContext.ts") {
    const start = source.indexOf("/** Customer-facing card link (/pay/hc1_");
    const end = source.indexOf("/** Only persisted exact-scope candidates", start);
    if (start >= 0 && end > start) return source.slice(0, start) + source.slice(end);
  }
  // Up to 7 bathrooms (owner, 2026-12-01): the only change to the Cash App quote check.
  if (file === "server/bookingCashAppRouter.ts") source = source.replace("    bathrooms: z.number().int().min(1).max(7),\n", "    bathrooms: z.number().int().min(1).max(5),\n");
  if (file === "server/bookingPaymentAdminRouter.ts") {
    // Try again after a decline (owner-approved 2026-12-04): the only change is one call before Place hold and Charge.
    source = source.replace('import { releaseDeclinedBookingPayment } from "./bookingPaymentDeclineRetry";\n', "")
      .replaceAll("      // Owner, 2026-12-04: after a decline, try again once Stripe confirms the earlier attempt was declined.\n      await releaseDeclinedBookingPayment(db, input.bookingId, agentName);\n", "");
    source = launch27CardsRouterChange(source);
    source = source.replace('import { effectiveNativeVisitAmount } from "../shared/nativeBookingManualAmounts";\n', "");
    const start = source.indexOf("  placeHold: agentProcedure");
    const end = source.indexOf("  captureHold: agentProcedure", start);
    let hold = source.slice(start, end);
    hold = hold.replace('.input(confirmedBookingInput.extend({ expectedAmountCents: z.number().int().nonnegative().safe().optional() }))', '.input(confirmedBookingInput)');
    hold = hold.replace("const { booking, profile, pending, amountCents }", "const { booking, profile, pending }");
    hold = hold.replace('        const amountCents = effectiveNativeVisitAmount(booking, booking.requestedLocalDate, { firstVisit: true });\n        if (input.expectedAmountCents !== undefined && input.expectedAmountCents !== amountCents)\n          throw new TRPCError({ code: "CONFLICT", message: "The booking amount changed. Refresh the booking and confirm the current hold amount." });\n', "");
    hold = hold.replaceAll("          amountCents,", "          amountCents: booking.firstCleaningTotalCents,");
    hold = hold.replace("return { booking, profile, pending, amountCents };", "return { booking, profile, pending };");
    return source.slice(0, start) + hold + source.slice(end);
  }
  if (file === "client/src/components/BookingPaymentActions.tsx") {
    source = source.replace("totalCents, holdTotalCents,", "totalCents,");
    source = source.replace(" holdTotalCents?: number;", "");
    source = source.replace('  const holdAmount = `$${((activeHold?.amountCents ?? holdTotalCents ?? totalCents) / 100).toFixed(2)}`;\n', "");
    source = source.replaceAll("${holdAmount}", "${amount}").replace("Capture {holdAmount}", "Capture {amount}");
    source = source.replace("placeHold.mutate({ bookingId, confirmed: true, ...(holdTotalCents !== undefined ? { expectedAmountCents: holdTotalCents } : {}) });", "placeHold.mutate({ bookingId, confirmed: true });");
  }
  if (file === "server/cleanerPortalOwnership.ts") {
    // Owner, 2026-12-12 (the appointment's team is the truth): the default team is a fallback only for visits before
    // NATIVE_VISIT_TEAM_ONLY_FROM (the payroll date). The only change: the date constant, its condition and comments.
    source = source.replace(
      '/** The same date as PER_VISIT_TEAM_PAYROLL_FROM (leadflowJobsRouter; a test keeps them equal): from then on each native\n * visit belongs to, and is paid to, the team on the visit itself. */\nexport const NATIVE_VISIT_TEAM_ONLY_FROM = "2026-11-29";\n\n', "");
    source = source.replace(
      " * - only a native visit without a known team dated before NATIVE_VISIT_TEAM_ONLY_FROM falls back to the booking's active\n *   assignment (the default team); from that date a visit without a team of its own is nobody's (owner, 2026-12-12);\n",
      " * - only a native visit without a known team falls back to the booking's active assignment (the default team);\n");
    source = source.replace(
      "      // The booking's default team is only a fallback for older visits (before per-visit teams, as in payroll): from\n      // NATIVE_VISIT_TEAM_ONLY_FROM a visit without a team of its own is nobody's (owner, 2026-12-12).\n      sql`(${leadflowJobs.jobDate} < ${NATIVE_VISIT_TEAM_ONLY_FROM} AND LOWER(",
      "      sql`(LOWER(");
    // Owner, 2026-12-03 (assignment is per job): a visit with the team on it is that team's even if marked Unassigned.
    source = source.replace(
      " * - a native visit marked unassigned without a team of its own is shown to no team, not even the booking's default team;\n *   one with a team on it is that team's (owner, 2026-12-03).\n",
      " * - a native visit marked unassigned is shown to no team, not even the booking's default team.\n");
    source = source.replace(
      "  // A visit with this team on it is this team's even if an older save left it marked Unassigned (owner, 2026-12-03:\n  // assignment is per visit). \"Unassigned\" still keeps a visit WITHOUT a team from falling back to the booking's team.\n  const nativeOwnership = and(\n    isNotNull(leadflowJobs.bookingId),\n    or(\n      eq(leadflowJobs.teamId, team.schedulingTeamId),\n      sql`(LOWER(TRIM(${leadflowJobs.bookingStatus})) <> 'unassigned' AND NOT EXISTS (",
      "  const nativeOwnership = and(\n    isNotNull(leadflowJobs.bookingId),\n    sql`LOWER(TRIM(${leadflowJobs.bookingStatus})) <> 'unassigned'`,\n    or(\n      eq(leadflowJobs.teamId, team.schedulingTeamId),\n      sql`(NOT EXISTS (");
    // Owner-approved 2026-11-30: native visits are shown to the team on the visit; the booking's team only for a visit without one.
    source = source.replace(
      " * - native visits belong to the team on the visit itself (its scheduling team ID), as on the Day Board and in\n *   operations, so a visit kept on a different team than the booking's is that team's (owner, 2026-11-30);\n * - only a native visit without a known team falls back to the booking's active assignment (the default team);\n * - a native visit marked unassigned is shown to no team, not even the booking's default team.\n",
      " * - native jobs require an active booking assignment to this scheduling team.\n");
    source = source.replace(
      "    sql`LOWER(TRIM(${leadflowJobs.bookingStatus})) <> 'unassigned'`,\n    or(\n      eq(leadflowJobs.teamId, team.schedulingTeamId),\n      sql`(NOT EXISTS (\n        SELECT 1\n        FROM ${schedulingTeams} AS visit_team\n        WHERE visit_team.id = ${leadflowJobs.teamId}\n      ) AND EXISTS (\n        SELECT 1\n        FROM ${bookingAssignments} AS active_assignment\n        WHERE active_assignment.bookingId = ${leadflowJobs.bookingId}\n          AND active_assignment.teamId = ${team.schedulingTeamId}\n          AND active_assignment.status = 'assigned'\n      ))`,\n    ),\n",
      "    sql`EXISTS (\n      SELECT 1\n      FROM ${bookingAssignments} AS active_assignment\n      WHERE active_assignment.bookingId = ${leadflowJobs.bookingId}\n        AND active_assignment.teamId = ${team.schedulingTeamId}\n        AND active_assignment.status = 'assigned'\n    )`,\n");
  }
  return source;
}

function totals(file: string, tag: string) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const expressions: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === tag) {
      const attribute = node.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.getText(source) === "totalCents");
      if (!attribute || !ts.isJsxAttribute(attribute) || !attribute.initializer || !ts.isJsxExpression(attribute.initializer) || !attribute.initializer.expression) throw new Error("Missing actual total expression");
      expressions.push(attribute.initializer.expression.getText(source));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return expressions;
}

describe("requested Bookings-only additions preserve working owners", () => {
  it.each([
    "server/bookingPaymentAdminRouter.ts",
    "server/bookingPaymentAdminActions.test.ts",
    "server/payableInvoiceRepository.ts",
    "server/bookingCashAppRouter.ts",
    "server/bookingCashAppEngine.ts",
    "server/internalExactBookingMarker.ts",
    "server/internalBookingHandoffContext.ts",
    "server/payableInvoiceBookingGuard.ts",
    "server/cleanerRouter.ts",
    "server/cleanerPortalReadOnlyRouter.ts",
    "server/cleanerPortalOwnership.ts",
    "server/webhooks.ts",
    "client/src/components/BookingPaymentActions.tsx",
    "client/src/components/ControlTowerTab.tsx",
    "client/src/components/CsInbox.tsx",
    "client/src/pages/CustomerPortal.tsx",
  ])("keeps %s unchanged outside the exact approved hold amount support", file => {
    expect(withoutSavedHoldSupport(file, read(file))).toBe(original(file));
  });

  it.each([
    "client/src/pages/BookingsCRMExactLive.tsx",
    "client/src/components/NativeBookingsWorkspace.tsx",
  ])("keeps original payment-control totals separate from edited Bookings totals in %s", file => {
    const expressions = totals(file, "BookingPaymentActions");
    // Phase 1 (owner, 2026-12-06): the drawer adds a third, finish-only BookingPaymentActions beside an opened appointment.
    expect(expressions).toHaveLength(file === "client/src/pages/BookingsCRMExactLive.tsx" ? 3 : 2);
    for (const expression of expressions) {
      const evaluate = new Function("active", `return (${expression});`);
      expect(evaluate({ originalFirstCleaningTotalCents: 12000, firstCleaningTotalCents: 15500 })).toBe(12000);
      expect(evaluate({ firstCleaningTotalCents: 12000 })).toBe(12000);
      expect(evaluate({ originalFirstCleaningTotalCents: 0, firstCleaningTotalCents: 15500 })).toBe(0);
    }
    expect(totals(file, "PortalRequestPaymentActions")).toEqual(["active.firstCleaningTotalCents"]);
  });

  it("copies the established Control Tower link invocation without a second link mutation", () => {
    const component = read("client/src/components/BookingTeamMagicLink.tsx");
    expect(component).toContain("trpc.cleaner.getMagicLink.useMutation()");
    expect(component).toContain('origin: "https://quote.maidinblack.com"');
    expect(component).toContain("navigator.clipboard.writeText(result.url)");
    expect(component).not.toContain("teamMagicLink.useMutation");
    expect(component).not.toContain("sendMagicLink");
    expect(read("server/bookingsRouter.ts")).not.toContain("cleanerRouter.createCaller(ctx).getMagicLink");
  });
});
