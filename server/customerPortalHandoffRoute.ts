import type { Express, Request, Response } from "express";
import { getDb } from "./db";
import { signCustomerPortalSession } from "./_core/customerPortalAuth";
import { CUSTOMER_PORTAL_COOKIE_NAME, ONE_YEAR_MS } from "../shared/const";
import { redeemCustomerPortalHandoff } from "./customerPortalService";

const HANDOFF_CODE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

type PortalHandoffDependencies = {
  getDb: typeof getDb;
  redeem: typeof redeemCustomerPortalHandoff;
  sign: typeof signCustomerPortalSession;
};

const defaultDependencies: PortalHandoffDependencies = {
  getDb,
  redeem: redeemCustomerPortalHandoff,
  sign: signCustomerPortalSession,
};

export function createCustomerPortalHandoffHandler(dependencies: PortalHandoffDependencies = defaultDependencies) {
  return async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    const code = typeof req.query.access === "string" ? req.query.access : "";
    const requestedView = typeof req.query.view === "string" ? req.query.view : "";
    const requestedMessageId = typeof req.query.message === "string" ? req.query.message : "";
    const isMessageDeepLink = requestedView === "messages" && /^\d+$/.test(requestedMessageId);
    // Reminder emails (owner-approved 2026-12-26): the email's buttons open one cleaning's Reschedule, Skip/Cancel or Add to
    // calendar, or Stop email reminders.
    const requestedVisit = typeof req.query.visit === "string" && /^\d{1,10}$/.test(req.query.visit) ? req.query.visit : "";
    const visitAction = ["reschedule", "cancel", "calendar"].includes(requestedView) && requestedVisit ? `/my-home?view=${requestedView}&visit=${requestedVisit}`
      : requestedView === "reminders" ? "/my-home?view=reminders"
      // The photo page's Book again (owner-approved 2026-12-31).
      : requestedView === "book" ? "/my-home?view=book" : null;
    const destination = isMessageDeepLink ? `/my-home?view=messages&message=${requestedMessageId}` : requestedView === "review" ? "/my-home?view=review" : visitAction ?? "/my-home";
    if (!HANDOFF_CODE_PATTERN.test(code)) return res.redirect(303, destination);

    try {
      const db = await dependencies.getDb();
      if (!db) return res.redirect(303, destination);
      const account = await dependencies.redeem(db, code);
      if (!account) return res.redirect(303, destination);

      const token = await dependencies.sign({
        accountId: account.id,
        customerName: account.customerName,
        customerPhone: account.customerPhone,
      });
      res.cookie(CUSTOMER_PORTAL_COOKIE_NAME, token, {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: ONE_YEAR_MS,
      });
      return res.redirect(303, destination);
    } catch (error) {
      console.error("[CustomerPortalHandoff] Redemption failed:", error);
      return res.redirect(303, destination);
    }
  };
}

export function registerCustomerPortalHandoffRoute(app: Express) {
  app.get("/customer-portal/handoff", createCustomerPortalHandoffHandler());
}
