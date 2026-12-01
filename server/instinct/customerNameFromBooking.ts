/**
 * The customer's name from their LeadFlow booking (owner-approved 2026-12-01). A text conversation that has no saved name
 * shows "Customer" on its task cards, and Instinct's confirmation starts "Hi there,". When the conversation has no name,
 * the name on that phone number's most recent LeadFlow booking is used instead. Read-only; nothing is saved anywhere.
 * A failed lookup never blocks anything: the task simply keeps no name, exactly as before.
 */
import { desc, inArray } from "drizzle-orm";
import { bookings } from "../../drizzle/schema";
import type { CustomerTask } from "../../shared/claudeCustomerTasks";
import { normalizePhone } from "../utils/phone";

type Reader = { select: (...args: any[]) => any };
const named = (value: string | null | undefined) => typeof value === "string" && value.trim() ? value.trim() : null;
const needsName = (task: CustomerTask) => !("email" in task) && !("call" in task) && !named(task.customerName) && Boolean(normalizePhone(task.customerPhone));

/** Name on the most recent LeadFlow booking for each phone (normalized). One query for every phone. */
export async function bookingNamesByPhone(db: Reader, phones: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = Array.from(new Set(phones.map(phone => normalizePhone(phone)).filter((phone): phone is string => Boolean(phone))));
  const names = new Map<string, string>();
  if (!wanted.length) return names;
  const rows: Array<{ phone: string; name: string | null }> = await db.select({ phone: bookings.customerPhone, name: bookings.customerName })
    .from(bookings).where(inArray(bookings.customerPhone, wanted)).orderBy(desc(bookings.id));
  for (const row of rows) { const name = named(row.name); if (name && !names.has(row.phone)) names.set(row.phone, name); }
  return names;
}

/** Text tasks without a name get the name from the customer's LeadFlow booking. Other tasks are returned unchanged. */
export async function withBookingNames<T extends CustomerTask>(db: Reader, tasks: T[]): Promise<T[]> {
  const missing = tasks.filter(needsName);
  if (!missing.length) return tasks;
  try {
    const names = await bookingNamesByPhone(db, missing.map(task => task.customerPhone));
    return tasks.map(task => {
      const name = needsName(task) ? names.get(normalizePhone(task.customerPhone)!) : undefined;
      return name ? { ...task, customerName: name } : task;
    });
  } catch (error) {
    console.warn("[CustomerNameFromBooking] lookup failed:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return tasks;
  }
}
export const withBookingName = async <T extends CustomerTask>(db: Reader, task: T): Promise<T> => (await withBookingNames(db, [task]))[0];
