/**
 * Tests only (owner-approved 2027-01-01, ./recipientCheck): the older tool tests use a pretend database with no chat
 * messages, so here a person on the team has written the invented numbers they use in the chat (the "staff gave it" way a
 * number is allowed). Used as: vi.mock("./maya/recipientCheck", () => staffGaveNumbers(["2025550101"])).
 */
import type * as Check from "./recipientCheck";

export async function staffGaveNumbers(numbers: string[]): Promise<typeof Check> {
  const real = await import("./recipientCheck");
  const staff: Partial<Check.RecipientDeps> = {
    thread: async () => [{ id: 1, authorName: "Jo Park", authorRole: "office", quickAction: null, body: `Numbers: ${numbers.join(", ")}`, metadata: null }],
    phoneRecords: async () => [],
    emailRecords: async () => [],
    recordByKey: async () => null,
    customerWrote: async () => false,
  };
  const withStaff = (ctx: Check.RecipientContext): Check.RecipientContext => ({ ...ctx, deps: { ...staff, ...(ctx.deps ?? {}) } });
  return {
    ...real,
    createRecipientCheck: (ctx) => real.createRecipientCheck(withStaff(ctx)),
    stillVerified: (ctx, input) => real.stillVerified(withStaff(ctx), input),
    groupRecipientStillVerified: (ctx, input) => real.groupRecipientStillVerified(withStaff(ctx), input),
  };
}
