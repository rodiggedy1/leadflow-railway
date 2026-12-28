import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { bookings, cleanerJobs, cleanerPortalJobProgress, cleanerProfiles, customerPortalAccounts, customerPortalServiceRequests, leadflowBookingMessages, leadflowJobs, opsChatMessages, stripeCustomers } from "../drizzle/schema";
import { getDb, getOrCreateCleanerMagicLink } from "./db";
import { getCustomerPortalSessionFromRequest } from "./_core/customerPortalAuth";
import { CUSTOMER_PORTAL_SERVICES, getCustomerPortalService, validateCustomerPortalSelections } from "../shared/customerPortalServices";
import { calculateCustomerPortalEstimate } from "../shared/customerPortalPricing";
import { createCustomerPortalRequestNumber, ensureCustomerPortalAccountForLeadflowPhone, getOrCreateCustomerPortalMagicLink } from "./customerPortalService";
import { getCustomerPortalSavedCard } from "./customerPortalPaymentService";
import { getStripeClient } from "./stripeClient";
import { adminAgentProcedure, publicProcedure, router } from "./_core/trpc";
import { getSessionCookieOptions } from "./_core/cookies";
import { signCustomerPortalSession } from "./_core/customerPortalAuth";
import { CUSTOMER_PORTAL_COOKIE_NAME, ONE_YEAR_MS } from "../shared/const";
import { requestCustomerPortalLoginCode, verifyCustomerPortalLoginCode } from "./customerPortalLoginService";
import { sendSms } from "./openphone";
import { extractUSDigits } from "./utils/phone";
import { getCustomerPortalBusinessDate, isCustomerPortalLiveJob } from "../shared/customerPortalLiveStatus";
import { portalBookingsWithoutVisits } from "../shared/customerPortalBookings";
import { CUSTOMER_PORTAL_LATE_RESCHEDULE_FEE_CENTS, formatCustomerPortalLateRescheduleFee, isCustomerPortalRescheduleWithin24Hours } from "../shared/customerPortalScheduleRequest";
import { formatCustomerPortalExtrasEstimate, resolveCustomerPortalExtrasRequest } from "../shared/customerPortalExtrasRequest";
import { isPastVisitDate, PAST_VISIT_MESSAGE } from "./pastVisitLock";
import { broadcastOpsUpdate } from "./sseBroadcast";
import { postPortalMessageCard } from "./customerPortalCard";

const CS_OFFICE_SMS_NUMBER = "+12028885362";

const requestSchema = z.object({
  serviceId: z.string().trim().min(1).max(64),
  selections: z.record(z.string(), z.string().trim().max(1_000)),
  address: z.string().trim().min(5).max(500),
  requestedLocalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  requestedLocalTime: z.string().trim().min(2).max(80),
  notes: z.string().trim().max(2_000).optional(),
});

const scheduleRequestSchema = z.object({
  bookingSource: z.enum(["booking", "leadflow"]),
  bookingId: z.number().int().positive(),
  preferredLocalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  preferredLocalTime: z.string().trim().min(2).max(80),
  notes: z.string().trim().max(2_000).optional(),
});

const extrasRequestSchema = z.object({
  bookingSource: z.enum(["booking", "leadflow"]),
  bookingId: z.number().int().positive(),
  extras: z.array(z.object({ extraId: z.string().trim().min(1).max(80), quantity: z.number().int().min(1).max(100).optional() })).min(1).max(9),
  notes: z.string().trim().max(2_000).optional(),
});

/** The signed-in My Home account (the same check every My Home change makes). */
async function portalAccount(req: Parameters<typeof getCustomerPortalSessionFromRequest>[0]) {
  const session = await getCustomerPortalSessionFromRequest(req);
  if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
  const db = await getDb();
  if (!db) throw new Error("Customer portal is unavailable.");
  const [account] = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
  if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
  return { db, account };
}
/** My Home's visit changes: a refusal reaches the customer as a plain message (same day: "please text us"). */
async function portalCall<T>(run: () => Promise<T>): Promise<T> {
  const { PortalVisitChangeError } = await import("./customerPortalVisitChange");
  try { return await run(); } catch (error) {
    if (!(error instanceof PortalVisitChangeError)) throw error;
    const code = error.code === "SAME_DAY" ? "PRECONDITION_FAILED" : error.code === "REQUEST_ONLY" ? "CONFLICT" : error.code;
    throw new TRPCError({ code, message: error.message });
  }
}

function isActiveCustomerPortalBookingStatus(status: string) {
  return !["completed", "cancelled", "canceled", "rescheduled", "missing_from_launch27"].includes(status.toLowerCase());
}

export const customerPortalRouter = router({
  services: publicProcedure.query(() => CUSTOMER_PORTAL_SERVICES),
  requestLoginCode: publicProcedure.input(z.object({ phone: z.string().trim().min(1).max(40) })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    ctx.res.set("Cache-Control", "no-store");
    ctx.res.set("Referrer-Policy", "no-referrer");
    await ensureCustomerPortalAccountForLeadflowPhone(db, input.phone);
    const result = await requestCustomerPortalLoginCode(db, {
      phone: input.phone,
    }, {
      sendCode: (phone, code) => sendSms({ to: phone, content: `Your Maids in Black sign-in code is ${code}. It expires in 10 minutes.` }),
    });
    return { ok: result.sent };
  }),
  verifyLoginCode: publicProcedure.input(z.object({ phone: z.string().trim().min(1).max(40), code: z.string().trim().regex(/^\d{6}$/) })).mutation(async ({ ctx, input }) => {
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    ctx.res.set("Cache-Control", "no-store");
    ctx.res.set("Referrer-Policy", "no-referrer");
    const account = await verifyCustomerPortalLoginCode(db, input);
    if (!account) return { ok: false };
    const token = await signCustomerPortalSession({ accountId: account.id, customerName: account.customerName, customerPhone: account.customerPhone });
    ctx.res.cookie(CUSTOMER_PORTAL_COOKIE_NAME, token, { ...getSessionCookieOptions(ctx.req), sameSite: "lax", maxAge: ONE_YEAR_MS });
    return { ok: true };
  }),
  staffRequests: adminAgentProcedure.input(z.object({ limit: z.number().int().min(1).max(200).default(200) })).query(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    return db.select().from(customerPortalServiceRequests).orderBy(desc(customerPortalServiceRequests.createdAt)).limit(input.limit);
  }),
  cancelStaffRequest: adminAgentProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const rows = await db.select({ id: customerPortalServiceRequests.id }).from(customerPortalServiceRequests).where(eq(customerPortalServiceRequests.id, input.id)).limit(1);
    if (!rows[0]) throw new Error("Service request not found.");
    await db.update(customerPortalServiceRequests).set({ status: "cancelled", updatedAt: new Date() }).where(eq(customerPortalServiceRequests.id, input.id));
    return { id: input.id, status: "cancelled" as const };
  }),
  staffMagicLink: adminAgentProcedure.input(z.object({
    customerName: z.string().trim().min(1).max(250),
    customerPhone: z.string().trim().min(1).max(40),
    customerEmail: z.string().trim().max(320).nullable().optional(),
  })).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const url = await getOrCreateCustomerPortalMagicLink(db, input);
    return { url };
  }),
  messages: publicProcedure.query(async ({ ctx }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) return [];
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) return [];
    const phoneDigits = extractUSDigits(account.customerPhone);
    if (!phoneDigits) return [];
    return db.select({
      id: leadflowBookingMessages.id,
      leadflowJobId: leadflowBookingMessages.leadflowJobId,
      senderRole: leadflowBookingMessages.senderRole,
      body: leadflowBookingMessages.body,
      notificationStatus: leadflowBookingMessages.notificationStatus,
      createdAt: leadflowBookingMessages.createdAt,
      jobDate: leadflowJobs.jobDate,
      serviceName: leadflowJobs.serviceName,
      jobAddress: leadflowJobs.jobAddress,
    }).from(leadflowBookingMessages).innerJoin(leadflowJobs, eq(leadflowBookingMessages.leadflowJobId, leadflowJobs.id)).where(and(
      ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`,
    )).orderBy(asc(leadflowJobs.jobDate), asc(leadflowBookingMessages.createdAt), asc(leadflowBookingMessages.id));
  }),
  replyToMessageThread: publicProcedure.input(z.object({
    leadflowJobId: z.number().int().positive(),
    body: z.string().trim().min(1).max(1_000),
  })).mutation(async ({ ctx, input }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const phoneDigits = extractUSDigits(account.customerPhone);
    if (!phoneDigits) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const jobs = await db.select({ id: leadflowJobs.id, customerName: leadflowJobs.customerName, teamId: leadflowJobs.teamId, jobDate: leadflowJobs.jobDate, serviceName: leadflowJobs.serviceName, jobAddress: leadflowJobs.jobAddress }).from(leadflowJobs).where(and(
      eq(leadflowJobs.id, input.leadflowJobId),
      ne(leadflowJobs.bookingStatus, "cancelled"), ne(leadflowJobs.bookingStatus, "rescheduled"), ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`,
    )).limit(1);
    const job = jobs[0];
    if (!job) throw new Error("BOOKING_NOT_FOUND");
    const now = new Date();
    const cleanerRows = job.teamId === null ? [] : await db.select({ id: cleanerProfiles.id, name: cleanerProfiles.name, phone: cleanerProfiles.phone }).from(cleanerProfiles).where(and(eq(cleanerProfiles.launch27TeamId, job.teamId), eq(cleanerProfiles.isActive, 1))).limit(1);
    const cleaner = cleanerRows[0] ?? null;
    const result = await db.insert(leadflowBookingMessages).values({ leadflowJobId: job.id, senderRole: "customer", body: input.body, customerPortalAccountId: account.id, cleanerProfileId: cleaner?.id ?? null, notificationStatus: "pending", createdAt: now });
    const messageId = Number(result[0].insertId);
    const officeMessage = [
      "Customer portal message",
      `${job.customerName} · ${account.customerPhone}`,
      `Booking: ${job.serviceName || "Home cleaning"} · ${job.jobDate}`,
      job.jobAddress ? `Address: ${job.jobAddress}` : null,
      `Message: ${input.body}`,
    ].filter((line): line is string => Boolean(line)).join("\n");
    try {
      // One card per booking (owner-approved 2026-12-22, ./customerPortalCard): a further message within 24 hours goes under
      // the booking's open card; an exact repeat adds nothing. The texts below are unchanged.
      const posted = await postPortalMessageCard(db, { leadflowJobId: job.id, customerName: job.customerName, customerPhone: account.customerPhone, jobDate: job.jobDate, officeMessage, body: input.body });
      broadcastOpsUpdate("new_message", posted.kind === "card" ? { channel: "command" } : { channel: "command", threadParentId: posted.cardId });
    } catch (error) {
      console.error("[CustomerPortalMessages] Command Chat office notice failed:", error);
    }
    try {
      const officeSms = await sendSms({ to: CS_OFFICE_SMS_NUMBER, content: officeMessage });
      if (!officeSms.success) console.error("[CustomerPortalMessages] Customer Service office SMS failed:", officeSms.error);
    } catch (error) {
      console.error("[CustomerPortalMessages] Customer Service office SMS failed:", error);
    }
    let cleanerPortalLink: string | null = null;
    let notificationError: string | null = null;
    if (!cleaner?.phone) {
      notificationError = "The assigned cleaner has no cellphone number.";
    } else {
      try {
        const cleanerMagicLink = await getOrCreateCleanerMagicLink(cleaner.id);
        cleanerPortalLink = `${cleanerMagicLink}&job=${encodeURIComponent(`leadflow:${job.id}`)}`;
      } catch (error) {
        console.error("[CustomerPortalMessages] Cleaner portal link generation failed; sending the response without a link.", error);
      }
      const content = cleanerPortalLink
        ? `${job.customerName} sent you a response: ${input.body}\n\nReply in your portal: ${cleanerPortalLink}`
        : `${job.customerName} sent you a response: ${input.body}`;
      const sms = await sendSms({ to: cleaner.phone, content });
      if (sms.success) {
        await db.update(leadflowBookingMessages).set({ notificationStatus: "sent", notificationMessageId: sms.messageId ?? null, notificationError: null, notificationSentAt: new Date() }).where(eq(leadflowBookingMessages.id, messageId));
        return { id: messageId, leadflowJobId: job.id, senderRole: "customer" as const, body: input.body, createdAt: now, notificationSent: true };
      }
      notificationError = sms.error ?? "The cleaner notification could not be sent.";
    }
    await db.update(leadflowBookingMessages).set({ notificationStatus: "failed", notificationError }).where(eq(leadflowBookingMessages.id, messageId));
    return { id: messageId, leadflowJobId: job.id, senderRole: "customer" as const, body: input.body, createdAt: now, notificationSent: false, notificationError };
  }),
  me: publicProcedure.query(async ({ ctx }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) return { account: null, cleanings: [], leadflowJobs: [], requests: [] };
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) return { account: null, cleanings: [], leadflowJobs: [], requests: [] };
    const phoneDigits = extractUSDigits(account.customerPhone);
    const [cleanings, portalLeadflowJobs, requests, savedCard] = await Promise.all([
      db.select().from(bookings).where(eq(bookings.customerPhone, account.customerPhone)).orderBy(desc(bookings.createdAt)).limit(100),
      phoneDigits ? db.select({
        id: leadflowJobs.id,
        bookingId: leadflowJobs.bookingId,
        launch27BookingId: leadflowJobs.launch27BookingId,
        jobDate: leadflowJobs.jobDate,
        serviceDateTime: leadflowJobs.serviceDateTime,
        serviceName: leadflowJobs.serviceName,
        bedrooms: leadflowJobs.bedrooms,
        bathrooms: leadflowJobs.bathrooms,
        extras: leadflowJobs.extras,
        frequency: leadflowJobs.frequency,
        bookingStatus: leadflowJobs.bookingStatus,
        teamName: leadflowJobs.teamName,
        jobAddress: leadflowJobs.jobAddress,
        customerNotes: leadflowJobs.customerNotes,
        jobTotalCents: leadflowJobs.jobTotalCents,
        hasStripeCard: leadflowJobs.hasStripeCard,
      }).from(leadflowJobs).where(and(sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`, ne(leadflowJobs.bookingStatus, "missing_from_launch27"))).orderBy(desc(leadflowJobs.jobDate), desc(leadflowJobs.serviceDateTime), desc(leadflowJobs.id)).limit(100) : Promise.resolve([]),
      db.select().from(customerPortalServiceRequests).where(eq(customerPortalServiceRequests.accountId, account.id)).orderBy(desc(customerPortalServiceRequests.createdAt)).limit(100),
      getCustomerPortalSavedCard(db, account.customerPhone),
    ]);
    // The newest 100 visits (a long-time regular's upcoming visits are never cut off by old ones; owner, 2026-12-20).
    // A LeadFlow booking is shown through its visits (real date, time and team); its "preferred appointment" card only
    // until it has one.
    return { account: { name: account.customerName, phone: account.customerPhone, email: account.customerEmail }, cleanings: portalBookingsWithoutVisits(cleanings, portalLeadflowJobs), leadflowJobs: portalLeadflowJobs, requests, savedCard: savedCard ? { brand: savedCard.brand, last4: savedCard.last4 } : null };
  }),
  todayJobStatus: publicProcedure.query(async ({ ctx }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) return { job: null };
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) return { job: null };
    const phoneDigits = extractUSDigits(account.customerPhone);
    if (!phoneDigits) return { job: null };
    ctx.res.set("Cache-Control", "no-store");
    const rows = await db.select({
      bookingId: cleanerJobs.bookingId,
      jobDate: cleanerJobs.jobDate,
      serviceDateTime: cleanerJobs.serviceDateTime,
      serviceType: cleanerJobs.serviceType,
      teamName: cleanerJobs.teamName,
      jobStatus: cleanerJobs.jobStatus,
      bookingStatus: cleanerJobs.bookingStatus,
      delayMinutes: cleanerJobs.delayMinutes,
      etaTimestamp: cleanerJobs.etaTimestamp,
      etaTimeStr: cleanerJobs.etaTimeStr,
    }).from(cleanerJobs).where(and(
      eq(cleanerJobs.jobDate, getCustomerPortalBusinessDate()),
      sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') = ${phoneDigits}`,
    )).orderBy(asc(cleanerJobs.serviceDateTime), desc(cleanerJobs.updatedAt)).limit(20);
    return { job: rows.find(isCustomerPortalLiveJob) ?? null };
  }),
  todayIsolatedProgress: publicProcedure.input(z.object({ leadflowJobId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) return { progress: null };
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) return { progress: null };
    const phoneDigits = extractUSDigits(account.customerPhone);
    if (!phoneDigits) return { progress: null };
    const jobRows = await db.select({ id: leadflowJobs.id }).from(leadflowJobs).where(and(
      eq(leadflowJobs.id, input.leadflowJobId),
      eq(leadflowJobs.jobDate, getCustomerPortalBusinessDate()),
      ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`,
    )).limit(1);
    const job = jobRows[0];
    if (!job) return { progress: null };
    try {
      const rows = await db.select({ jobStatus: cleanerPortalJobProgress.jobStatus, etaTimestamp: cleanerPortalJobProgress.etaTimestamp, etaTimeStr: cleanerPortalJobProgress.etaTimeStr }).from(cleanerPortalJobProgress).where(eq(cleanerPortalJobProgress.leadflowJobId, job.id)).limit(1);
      return { progress: rows[0] ?? null };
    } catch (error) {
      console.error("[CustomerPortal] isolated same-day progress is unavailable", error);
      return { progress: null };
    }
  }),
  updateLeadflowJobCustomerNote: publicProcedure.input(z.object({
    id: z.number().int().positive(),
    note: z.string().trim().max(2_000),
  })).mutation(async ({ ctx, input }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const phoneDigits = extractUSDigits(account.customerPhone);
    if (!phoneDigits) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const rows = await db.select({ id: leadflowJobs.id, bookingId: leadflowJobs.bookingId, jobDate: leadflowJobs.jobDate }).from(leadflowJobs).where(and(
      eq(leadflowJobs.id, input.id),
      ne(leadflowJobs.bookingStatus, "missing_from_launch27"),
      sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`,
    )).limit(1);
    if (!rows[0]) throw new Error("BOOKING_NOT_FOUND");
    // Past visits are locked (owner, 2026-12-10), completed or not.
    if (isPastVisitDate(rows[0].jobDate)) throw new Error(PAST_VISIT_MESSAGE);
    const bookingId = rows[0].bookingId;
    const activity = bookingId ? await import("./bookingActivityService") : null;
    const before = activity && bookingId ? await activity.snapshotBooking(db, bookingId) : null;
    await db.update(leadflowJobs).set({ customerNotes: input.note || null }).where(eq(leadflowJobs.id, input.id));
    // Activity history (owner, 2026-11-30): the signed-in customer changed a LeadFlow booking's appointment notes. Record only.
    if (activity && bookingId) await activity.recordBookingChangeSafely(db, { bookingId, source: "customer_portal_note", scope: "visit", jobId: input.id,
      actor: { type: "customer", id: `portal:${account.id}`, name: account.customerName || "Customer" }, before, after: await activity.snapshotBooking(db, bookingId) });
    return { id: input.id, customerNotes: input.note || null };
  }),
  startNewCardSetup: publicProcedure.mutation(async ({ ctx }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const stripe = getStripeClient();
    const savedCard = await getCustomerPortalSavedCard(db, account.customerPhone);
    const customer = savedCard?.stripeCustomerId ? await stripe.customers.retrieve(savedCard.stripeCustomerId) : await stripe.customers.create({ name: account.customerName, phone: account.customerPhone, email: account.customerEmail ?? undefined, metadata: { source: "customer_portal" } });
    if ("deleted" in customer && customer.deleted) throw new Error("Saved payment profile is unavailable.");
    await db.insert(stripeCustomers).values({ phone: account.customerPhone, name: account.customerName, stripeCustomerId: customer.id, stripePaymentMethodId: savedCard?.stripePaymentMethodId ?? null, cardBrand: savedCard?.brand ?? null, cardLast4: savedCard?.last4 ?? null, cardExpMonth: savedCard?.expMonth ?? null, cardExpYear: savedCard?.expYear ?? null, cardSavedAt: savedCard ? Date.now() : null }).onDuplicateKeyUpdate({ set: { name: account.customerName, stripeCustomerId: customer.id } });
    const setupIntent = await stripe.setupIntents.create({ customer: customer.id, usage: "off_session", payment_method_types: ["card"], metadata: { customerPortalAccountId: String(account.id) } });
    if (!setupIntent.client_secret) throw new Error("Stripe could not prepare secure card entry.");
    return { clientSecret: setupIntent.client_secret, setupIntentId: setupIntent.id };
  }),
  confirmNewCardSetup: publicProcedure.input(z.object({ setupIntentId: z.string().trim().min(1).max(255), paymentMethodId: z.string().trim().min(1).max(255) })).mutation(async ({ ctx, input }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const [customer] = await db.select().from(stripeCustomers).where(eq(stripeCustomers.phone, account.customerPhone)).limit(1);
    if (!customer) throw new Error("Start secure card entry before confirming it.");
    const stripe = getStripeClient();
    const setupIntent = await stripe.setupIntents.retrieve(input.setupIntentId);
    if (setupIntent.status !== "succeeded" || setupIntent.payment_method !== input.paymentMethodId || setupIntent.customer !== customer.stripeCustomerId || setupIntent.metadata.customerPortalAccountId !== String(account.id)) throw new Error("Stripe did not verify this card for your portal.");
    const paymentMethod = await stripe.paymentMethods.retrieve(input.paymentMethodId);
    if (paymentMethod.type !== "card" || !paymentMethod.card || paymentMethod.customer !== customer.stripeCustomerId) throw new Error("Stripe card does not belong to your portal.");
    await db.update(stripeCustomers).set({ stripePaymentMethodId: paymentMethod.id, cardBrand: paymentMethod.card.brand, cardLast4: paymentMethod.card.last4, cardExpMonth: paymentMethod.card.exp_month, cardExpYear: paymentMethod.card.exp_year, cardSavedAt: Date.now() }).where(eq(stripeCustomers.id, customer.id));
    // A Payment declined card for this customer turns "Ready to retry" now (Command Chat only; never throws).
    try { await (await import("./paymentRecovery")).notePaymentRecoveryCardSaved(db, { customerPhone: account.customerPhone }); } catch { /* the card is saved */ }
    return { brand: paymentMethod.card.brand, last4: paymentMethod.card.last4 };
  }),
  requestScheduleChange: publicProcedure.input(scheduleRequestSchema).mutation(async ({ ctx, input }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const phoneDigits = extractUSDigits(account.customerPhone);
    if (!phoneDigits) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const booking = input.bookingSource === "booking"
      ? (await db.select({ id: bookings.id, status: bookings.status, serviceName: bookings.serviceName, jobDate: bookings.requestedLocalDate, serviceTime: bookings.requestedLocalTime, scheduledAt: bookings.requestedStartAt, address: bookings.address, publicNumber: bookings.publicBookingNumber }).from(bookings).where(and(eq(bookings.id, input.bookingId), sql`RIGHT(REGEXP_REPLACE(${bookings.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`)).limit(1))[0]
      : (await db.select({ id: leadflowJobs.id, status: leadflowJobs.bookingStatus, serviceName: leadflowJobs.serviceName, jobDate: leadflowJobs.jobDate, serviceTime: leadflowJobs.serviceDateTime, scheduledAt: leadflowJobs.serviceDateTime, address: leadflowJobs.jobAddress, publicNumber: leadflowJobs.launch27BookingId }).from(leadflowJobs).where(and(eq(leadflowJobs.id, input.bookingId), sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`)).limit(1))[0];
    if (!booking || !isActiveCustomerPortalBookingStatus(booking.status)) throw new Error("BOOKING_NOT_FOUND");
    const lateReschedule = isCustomerPortalRescheduleWithin24Hours({ scheduledAt: booking.scheduledAt, scheduledDate: booking.jobDate });
    const publicRequestNumber = createCustomerPortalRequestNumber();
    const requestLabel = "Reschedule request";
    const preferredSchedule = `${input.preferredLocalDate} · ${input.preferredLocalTime}`;
    const originalSchedule = `${booking.jobDate}${booking.serviceTime ? ` · ${booking.serviceTime}` : ""}`;
    const customerRequest = [
      requestLabel,
      `Current appointment: ${booking.serviceName || "Home cleaning"} · ${originalSchedule}`,
      preferredSchedule ? `Requested appointment: ${preferredSchedule}` : null,
      input.notes ? `Customer note: ${input.notes}` : null,
      lateReschedule ? `${formatCustomerPortalLateRescheduleFee()} late reschedule warning shown to customer; not charged.` : null,
    ].filter((line): line is string => Boolean(line)).join("\n");
    const now = new Date();
    await db.insert(customerPortalServiceRequests).values({
      publicRequestNumber,
      accountId: account.id,
      serviceId: "customer-portal-reschedule",
      serviceName: requestLabel,
      status: "requested",
      customerName: account.customerName,
      customerPhone: account.customerPhone,
      customerEmail: account.customerEmail,
      customerRequest,
      scopeSelections: { bookingSource: input.bookingSource, bookingId: booking.id, bookingReference: booking.publicNumber, requestType: "reschedule", originalSchedule, preferredSchedule, lateReschedule, lateRescheduleFeeCents: lateReschedule ? CUSTOMER_PORTAL_LATE_RESCHEDULE_FEE_CENTS : 0 },
      address: booking.address || "Address not available",
      requestedLocalDate: input.preferredLocalDate,
      requestedLocalTime: input.preferredLocalTime,
      estimatedTotalCents: 0,
      estimateRequiresReview: 1,
      paymentBrand: null,
      paymentLast4: null,
      stripePaymentMethodId: null,
      createdAt: now,
      updatedAt: now,
    });
    const officeMessage = [
      "Customer portal reschedule request",
      `${account.customerName} · ${account.customerPhone}`,
      `Booking: ${booking.serviceName || "Home cleaning"} · ${originalSchedule}`,
      preferredSchedule ? `Requested change: ${preferredSchedule}` : null,
      booking.address ? `Address: ${booking.address}` : null,
      input.notes ? `Note: ${input.notes}` : null,
      lateReschedule ? `Fee warning: ${formatCustomerPortalLateRescheduleFee()} late reschedule fee may apply. Not charged.` : null,
      `Portal request: ${publicRequestNumber}`,
    ].filter((line): line is string => Boolean(line)).join("\n");
    try {
      await db.insert(opsChatMessages).values({
        channel: "command",
        cleanerJobId: null,
        authorName: "Customer Portal",
        authorRole: "system",
        body: officeMessage,
        quickAction: "customer_portal_reschedule_request",
        metadata: JSON.stringify({ publicRequestNumber, bookingSource: input.bookingSource, bookingId: booking.id, requestType: "reschedule", lateReschedule }),
      });
      broadcastOpsUpdate("new_message", { channel: "command" });
    } catch (error) {
      console.error("[CustomerPortalScheduleRequest] Command Chat office notice failed:", error);
    }
    try {
      const officeSms = await sendSms({ to: CS_OFFICE_SMS_NUMBER, content: officeMessage });
      if (!officeSms.success) console.error("[CustomerPortalScheduleRequest] Customer Service office SMS failed:", officeSms.error);
    } catch (error) {
      console.error("[CustomerPortalScheduleRequest] Customer Service office SMS failed:", error);
    }
    return { ok: true, publicRequestNumber, lateReschedule };
  }),
  /** Reminder emails and My Home (owner-approved 2026-12-26): what the customer may do with one cleaning (change it now,
   * ask the office, or text us on the day), and its arrival for Add to calendar. */
  visitDetails: publicProcedure.input(z.object({ jobId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const { db, account } = await portalAccount(ctx.req);
    return portalCall(async () => {
      const { portalVisit } = await import("./customerPortalVisitChange");
      const { arrivalFor } = await import("./customerReminderEmails");
      const visit = await portalVisit(db, account, input.jobId);
      return { jobId: visit.job.id, jobDate: visit.job.jobDate, mode: visit.mode, recurring: visit.recurring, address: visit.job.jobAddress ?? visit.booking?.address ?? null,
        serviceName: visit.job.serviceName, teamName: visit.job.teamName, arrival: arrivalFor(visit.time, visit.booking?.priceSnapshot ?? null),
        lateReschedule: isCustomerPortalRescheduleWithin24Hours({ scheduledAt: visit.job.serviceDateTime, scheduledDate: visit.job.jobDate }) };
    });
  }),
  /** Move ONE cleaning straight away (not on the day itself; owner, 2026-12-26). */
  moveVisit: publicProcedure.input(z.object({ jobId: z.number().int().positive(), newDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    window: z.enum(["morning", "midday", "afternoon", "evening"]) })).mutation(async ({ ctx, input }) => {
    const { db, account } = await portalAccount(ctx.req);
    return portalCall(async () => (await import("./customerPortalVisitChange")).moveVisitFromPortal(db, account, input));
  }),
  /** Skip ONE cleaning of a recurring schedule, or cancel a one-time cleaning (not on the day itself). */
  skipOrCancelVisit: publicProcedure.input(z.object({ jobId: z.number().int().positive(), reason: z.string().trim().max(200).nullable() })).mutation(async ({ ctx, input }) => {
    const { db, account } = await portalAccount(ctx.req);
    return portalCall(async () => (await import("./customerPortalVisitChange")).skipOrCancelVisitFromPortal(db, account, input));
  }),
  /** "Stop email reminders": the customer's email addresses get no more 3-day and 1-day reminder emails. Texts unchanged. */
  stopReminderEmails: publicProcedure.mutation(async ({ ctx }) => {
    const { db, account } = await portalAccount(ctx.req);
    const digits = extractUSDigits(account.customerPhone);
    const jobEmails = digits ? await db.selectDistinct({ email: leadflowJobs.customerEmail }).from(leadflowJobs)
      .where(sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${digits}`).limit(20) : [];
    const bookingEmails = await db.selectDistinct({ email: bookings.customerEmail }).from(bookings).where(eq(bookings.customerPhone, account.customerPhone)).limit(20);
    const emails = [account.customerEmail, ...jobEmails.map(row => row.email), ...bookingEmails.map(row => row.email)].filter((email): email is string => Boolean(email));
    const { getPool } = await import("./db");
    const pool = getPool();
    if (!pool) throw new Error("Customer portal is unavailable.");
    const { optOut } = await import("./customerReminderEmails");
    await optOut(pool, emails, { source: "my_home", accountId: account.id, now: Date.now() });
    return { stopped: true, hadEmail: emails.length > 0 };
  }),
  requestBookingExtras: publicProcedure.input(extrasRequestSchema).mutation(async ({ ctx, input }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const phoneDigits = extractUSDigits(account.customerPhone);
    if (!phoneDigits) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const booking = input.bookingSource === "booking"
      ? (await db.select({ id: bookings.id, status: bookings.status, serviceName: bookings.serviceName, jobDate: bookings.requestedLocalDate, serviceTime: bookings.requestedLocalTime, address: bookings.address, publicNumber: bookings.publicBookingNumber }).from(bookings).where(and(eq(bookings.id, input.bookingId), sql`RIGHT(REGEXP_REPLACE(${bookings.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`)).limit(1))[0]
      : (await db.select({ id: leadflowJobs.id, status: leadflowJobs.bookingStatus, serviceName: leadflowJobs.serviceName, jobDate: leadflowJobs.jobDate, serviceTime: leadflowJobs.serviceDateTime, address: leadflowJobs.jobAddress, publicNumber: leadflowJobs.launch27BookingId }).from(leadflowJobs).where(and(eq(leadflowJobs.id, input.bookingId), sql`RIGHT(REGEXP_REPLACE(${leadflowJobs.customerPhone}, '[^0-9]', ''), 10) = ${phoneDigits}`)).limit(1))[0];
    if (!booking || !isActiveCustomerPortalBookingStatus(booking.status)) throw new Error("BOOKING_NOT_FOUND");
    const extras = resolveCustomerPortalExtrasRequest(input.extras);
    const publicRequestNumber = createCustomerPortalRequestNumber();
    const requestLabel = "Add extras request";
    const originalSchedule = `${booking.jobDate}${booking.serviceTime ? ` · ${booking.serviceTime}` : ""}`;
    const extrasSummary = extras.extras.map((extra) => `${extra.label}${extra.quantityUnit ? ` × ${extra.quantity}` : ""} (+${formatCustomerPortalExtrasEstimate(extra.lineTotalCents)})`).join(", ");
    const customerRequest = [
      requestLabel,
      `Current appointment: ${booking.serviceName || "Home cleaning"} · ${originalSchedule}`,
      `Requested extras: ${extrasSummary}`,
      `Request estimate: ${formatCustomerPortalExtrasEstimate(extras.totalCents)}. No charge was made through this request.`,
      input.notes ? `Customer note: ${input.notes}` : null,
    ].filter((line): line is string => Boolean(line)).join("\n");
    const now = new Date();
    await db.insert(customerPortalServiceRequests).values({
      publicRequestNumber,
      accountId: account.id,
      serviceId: "customer-portal-add-extras",
      serviceName: requestLabel,
      status: "requested",
      customerName: account.customerName,
      customerPhone: account.customerPhone,
      customerEmail: account.customerEmail,
      customerRequest,
      scopeSelections: { bookingSource: input.bookingSource, bookingId: booking.id, bookingReference: booking.publicNumber, requestType: "add_extras", originalSchedule, extras: extras.extras, requestEstimateCents: extras.totalCents },
      address: booking.address || "Address not available",
      requestedLocalDate: booking.jobDate,
      requestedLocalTime: booking.serviceTime || "Time to be confirmed",
      estimatedTotalCents: extras.totalCents,
      estimateRequiresReview: 1,
      paymentBrand: null,
      paymentLast4: null,
      stripePaymentMethodId: null,
      createdAt: now,
      updatedAt: now,
    });
    const officeMessage = [
      "Customer portal add extras request",
      `${account.customerName} · ${account.customerPhone}`,
      `Booking: ${booking.serviceName || "Home cleaning"} · ${originalSchedule}`,
      `Requested extras: ${extrasSummary}`,
      `Request estimate: ${formatCustomerPortalExtrasEstimate(extras.totalCents)} — not charged.`,
      booking.address ? `Address: ${booking.address}` : null,
      input.notes ? `Note: ${input.notes}` : null,
      `Portal request: ${publicRequestNumber}`,
    ].filter((line): line is string => Boolean(line)).join("\n");
    try {
      await db.insert(opsChatMessages).values({
        channel: "command",
        cleanerJobId: null,
        authorName: "Customer Portal",
        authorRole: "system",
        body: officeMessage,
        quickAction: "customer_portal_add_extras_request",
        metadata: JSON.stringify({ publicRequestNumber, bookingSource: input.bookingSource, bookingId: booking.id, requestType: "add_extras", extras: extras.extras, requestEstimateCents: extras.totalCents }),
      });
      broadcastOpsUpdate("new_message", { channel: "command" });
    } catch (error) {
      console.error("[CustomerPortalExtrasRequest] Command Chat office notice failed:", error);
    }
    try {
      const officeSms = await sendSms({ to: CS_OFFICE_SMS_NUMBER, content: officeMessage });
      if (!officeSms.success) console.error("[CustomerPortalExtrasRequest] Customer Service office SMS failed:", officeSms.error);
    } catch (error) {
      console.error("[CustomerPortalExtrasRequest] Customer Service office SMS failed:", error);
    }
    return { ok: true, publicRequestNumber, requestEstimateCents: extras.totalCents };
  }),
  createRequest: publicProcedure.input(requestSchema).mutation(async ({ ctx, input }) => {
    const session = await getCustomerPortalSessionFromRequest(ctx.req);
    if (!session) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const db = await getDb();
    if (!db) throw new Error("Customer portal is unavailable.");
    const accounts = await db.select().from(customerPortalAccounts).where(eq(customerPortalAccounts.id, session.accountId)).limit(1);
    const account = accounts[0];
    if (!account || account.customerPhone !== session.customerPhone) throw new Error("CUSTOMER_PORTAL_UNAUTHENTICATED");
    const service = getCustomerPortalService(input.serviceId);
    if (!service) throw new Error("Choose a supported service.");
    const isLawnCareBooking = service.id === "lawn-yard-care";
    const isTvMountingBooking = service.id === "tv-mounting";
    const isFurnitureAssemblyBooking = service.id === "furniture-assembly";
    const isPictureHangingBooking = service.id === "picture-hanging";
    const isMinorHomeRepairsBooking = service.id === "minor-home-repairs";
    const isHandymanBooking = service.id === "handyman";
    const isPlumbingBooking = service.id === "plumbing";
    const isElectricalLightingBooking = service.id === "electrical-lighting";
    const isInteriorPaintingBooking = service.id === "interior-painting";
    const isMovingHelpBooking = service.id === "moving-help";
    const isJunkRemovalBooking = service.id === "junk-removal";
    const isPressureWashingBooking = service.id === "pressure-washing";
    const isCompletedPortalServiceBooking = isLawnCareBooking || isTvMountingBooking || isFurnitureAssemblyBooking || isPictureHangingBooking || isMinorHomeRepairsBooking || isHandymanBooking || isPlumbingBooking || isElectricalLightingBooking || isInteriorPaintingBooking || isMovingHelpBooking || isJunkRemovalBooking || isPressureWashingBooking;
    const validationError = validateCustomerPortalSelections(service, input.selections);
    if (validationError) throw new Error(validationError);
    const estimate = calculateCustomerPortalEstimate(service.id, input.selections);
    const savedCard = await getCustomerPortalSavedCard(db, account.customerPhone);
    if (!savedCard) throw new Error("Choose a saved card or add a new card before sending this request.");
    const now = new Date();
    const publicRequestNumber = createCustomerPortalRequestNumber();
    const customerRequest = input.notes?.trim() || service.fields.map(field => `${field.label}: ${input.selections[field.label]}`).join(" · ");
    const amount = `$${(estimate.estimatedCents / 100).toFixed(0)}`;
    await db.insert(customerPortalServiceRequests).values({
      publicRequestNumber, accountId: account.id, serviceId: service.id, serviceName: service.name, status: "requested",
      customerName: account.customerName, customerPhone: account.customerPhone, customerEmail: account.customerEmail,
      customerRequest,
      scopeSelections: input.selections, address: input.address, requestedLocalDate: input.requestedLocalDate, requestedLocalTime: input.requestedLocalTime,
      estimatedTotalCents: estimate.estimatedCents, estimateRequiresReview: estimate.requiresReview ? 1 : 0, paymentBrand: savedCard.brand, paymentLast4: savedCard.last4, stripePaymentMethodId: savedCard.stripePaymentMethodId, createdAt: now, updatedAt: now,
    });
    if (isCompletedPortalServiceBooking) broadcastOpsUpdate("booking_funnel_update");
    const officeMessage = [
      isCompletedPortalServiceBooking ? `New ${service.name} booking` : "Customer portal service request",
      `${account.customerName} · ${account.customerPhone}`,
      `Service: ${service.name}`,
      `Preferred appointment: ${input.requestedLocalDate} · ${input.requestedLocalTime}`,
      `Address: ${input.address}`,
      `Request: ${customerRequest}`,
      `Portal request: ${publicRequestNumber}`,
    ].join("\n");
    try {
      await db.insert(opsChatMessages).values({
        channel: "command",
        cleanerJobId: null,
        authorName: isCompletedPortalServiceBooking ? "🎉 New Booking" : "Customer Portal",
        authorRole: "system",
        body: isCompletedPortalServiceBooking ? `🎉 New booking! ${account.customerName} — ${amount} · ${service.name} · ${input.requestedLocalDate} ${input.requestedLocalTime}` : officeMessage,
        quickAction: isCompletedPortalServiceBooking ? "announce_booking" : "customer_portal_service_request",
        metadata: JSON.stringify(isCompletedPortalServiceBooking ? { personName: account.customerName, amount, note: `${service.name} · ${input.requestedLocalDate} ${input.requestedLocalTime}`, publicRequestNumber, serviceId: service.id } : { publicRequestNumber, serviceId: service.id, customerName: account.customerName, customerPhone: account.customerPhone, requestedLocalDate: input.requestedLocalDate }),
      });
      broadcastOpsUpdate("new_message", { channel: "command" });
    } catch (error) {
      console.error("[CustomerPortalRequests] Command Chat office notice failed:", error);
    }
    if (isCompletedPortalServiceBooking) {
      try {
        const firstName = account.customerName.trim().split(/\s+/)[0] || "there";
        const customerSms = await sendSms({ to: account.customerPhone, content: `Hi ${firstName} — your ${service.name} is booked with Maids in Black!\n\nPreferred appointment: ${input.requestedLocalDate} · ${input.requestedLocalTime}\nEstimated total: ${amount}\n\nYour card is securely on file and will not be charged today. We’ll confirm your appointment details shortly.\n\n— Maids in Black` });
        if (!customerSms.success) console.error("[CustomerPortalRequests] Service booking customer SMS failed:", customerSms.error);
      } catch (error) {
        console.error("[CustomerPortalRequests] Service booking customer SMS failed:", error);
      }
    }
    try {
      const officeSms = await sendSms({ to: CS_OFFICE_SMS_NUMBER, content: officeMessage });
      if (!officeSms.success) console.error("[CustomerPortalRequests] Customer Service office SMS failed:", officeSms.error);
    } catch (error) {
      console.error("[CustomerPortalRequests] Customer Service office SMS failed:", error);
    }
    return { ok: true, publicRequestNumber };
  }),
});
