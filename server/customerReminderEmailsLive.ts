/**
 * The live pieces for ./customerReminderEmails (owner-approved 2026-12-26): the database, the customer's existing My Home
 * sign-in link (the same one-year link the texts use) and the existing Gmail send. Nothing here runs on its own.
 */
import { getDb, getPool } from "./db";
import type { ReminderDeps } from "./customerReminderEmails";

const pool = async () => {
  await getDb();
  const value = getPool();
  if (!value) throw new Error("Database unavailable.");
  return value;
};

export function liveReminderDeps(): ReminderDeps {
  return {
    pool,
    signInLink: async visit => {
      if (!visit.customerPhone) return null;
      const db = await getDb();
      if (!db) return null;
      const { getOrCreateCustomerPortalMagicLink } = await import("./customerPortalService");
      return getOrCreateCustomerPortalMagicLink(db, { customerName: visit.customerName ?? "Customer", customerPhone: visit.customerPhone, customerEmail: visit.email });
    },
    sendEmail: async message => (await import("./gmailService")).sendNewGmailEmail(message),
    now: () => Date.now(),
  };
}
