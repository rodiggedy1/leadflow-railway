// Did the customer ask for this change in their own words? (owner, 2026-12-30: the standard confirmation goes out by itself
// only then.) Invented data.
import { describe, expect, it } from "vitest";
import { cardSendBlocked, type CardSend } from "../shared/cardSends";
import { findAsk, namesDay, type Written } from "./instinct/customerAsked";
import { customerWords } from "./instinct/customerWords";
import { askFirstDefinitions } from "./maya/followThrough";
import { mayaToolDefinitions } from "./maya/tools";

const DAY = 86_400_000, NOW = Date.parse("2026-12-30T15:00:00-05:00"); // a Wednesday
const wrote = (text: string, minutesAgo = 60, from: Written["from"] = "customer"): Written => ({ from, text, atMs: NOW - minutesAgo * 60_000 });
const move = { type: "reschedule_visit", newDate: "2027-01-08" }; // a Friday
const ask = (said: string, messages: Written[], change: Record<string, unknown> = move) => findAsk(said, change, [{ by: "text", messages }], NOW);

describe("the customer's own words", () => {
  it("a new date has to be in them", () => {
    for (const words of ["Can we do Jan 8 instead?", "can we move to 1/8", "Could you come Friday the 8th", "next Friday works better", "move it to the 8th please"])
      expect(ask(words, [wrote(`Hi! ${words} Thanks, Dana`)])).toEqual({ by: "text", pickedDate: true });
    for (const words of ["Can we move it?", "as soon as possible please", "January 9 please", "Thursday would be better"]) expect(ask(words, [wrote(words)])).toBeNull();
  });
  it("what they never wrote doesn't count, nor what we wrote, nor a request from weeks ago", () => {
    expect(ask("Can we do Jan 8?", [wrote("Can we move my cleaning?")])).toBeNull();
    expect(ask("We can do January 8", [wrote("We can do January 8", 60, "us")])).toBeNull();
    expect(ask("Can we do Jan 8?", [wrote("Can we do Jan 8?", 15 * 24 * 60)])).toBeNull();
    expect(ask("ok", [wrote("We can do January 8", 90, "us"), wrote("I'm looking at my calendar")])).toBeNull();
    expect(ask("", [wrote("Can we do Jan 8?")])).toBeNull();
  });
  it("a yes counts for the date we had just offered", () => {
    const offer = wrote("We could do Friday, January 8 at 10. Would that work?", 90, "us");
    expect(ask("Yes that works!", [offer, wrote("Yes that works!")])).toEqual({ by: "text", pickedDate: true });
    expect(ask("That doesn't work", [offer, wrote("That doesn't work")])).toBeNull();
    expect(ask("Yes that works!", [offer, wrote("What about parking?", 80), wrote("Parking is free", 70, "us"), wrote("Yes that works!")])).toBeNull();
    expect(ask("yes", [wrote("We could do January 9", 90, "us"), wrote("yes")])).toBeNull();
  });
  it("skipping, cancelling and instructions", () => {
    const skip = { type: "skip_visit" }, notes = { type: "update_instructions" };
    expect(ask("please skip this week", [wrote("Hi, please skip this week.")], skip)).toEqual({ by: "text", pickedDate: false });
    expect(ask("we'll be out of town", [wrote("We’ll be out of town!")], skip)).not.toBeNull();
    expect(ask("Thanks so much", [wrote("Thanks so much")], skip)).toBeNull();
    expect(ask("add the inside of the fridge", [wrote("Can you add the inside of the fridge?")], notes)).not.toBeNull();
    expect(ask("thanks", [wrote("thanks")], notes)).toBeNull();
    expect(ask("send the other team", [wrote("send the other team")], { type: "reassign_team" })).toBeNull();
  });
  it("an email with formatting, and the card's own source first", () => {
    const email = { by: "email" as const, messages: [wrote("<p>Hello,</p><p>Could we move to <b>January 8</b>&nbsp;instead?</p>")] };
    expect(findAsk("Could we move to January 8 instead?", move, [email, { by: "text", messages: [] }], NOW)).toEqual({ by: "email", pickedDate: true });
    expect(customerWords("It’s <b>fine</b>,\n OK!")).toBe("it's fine ok");
  });
  it("weekdays are counted from the day they wrote", () => {
    expect(namesDay("tomorrow please", "2026-12-31", NOW)).toBe(true);
    expect(namesDay("Friday", "2027-01-15", NOW)).toBe(false);
    expect(namesDay("Friday", "2027-01-15", NOW + 5 * DAY)).toBe(true);
    expect(namesDay("Friday", "2026-12-25", NOW)).toBe(false);
  });
});

describe("on the card", () => {
  it("only a card's booking change takes the customer's words; everywhere else the tool is as it was", () => {
    const empty = { type: "object" as const, properties: {} }, tools = mayaToolDefinitions(empty, empty), change = tools.find((tool) => tool.name === "change_booking")!;
    const props = (list: typeof tools) => Object.keys(list.find((tool) => tool.name === "change_booking")!.input_schema.properties as object);
    expect(props(tools)).not.toContain("customerSaid");
    expect(props(askFirstDefinitions(tools))).not.toContain("customerSaid");
    expect(props(askFirstDefinitions(tools, null, true))).toEqual(expect.arrayContaining(["customerSaid"]));
    expect(props(askFirstDefinitions(tools, null, true))).not.toContain("textCustomer");
    expect(change.description).toContain("only with textCustomer true");
    const shown = askFirstDefinitions(tools, null, true).find((tool) => tool.name === "change_booking")!.description!;
    expect(shown).toContain("sends them its standard confirmation by itself"); expect(shown).not.toContain("textCustomer");
  });
  it("the click settles \"customer not told\"; the other warnings are answered first", () => {
    const send = { only: true, closes: true, items: [{ tool: "text_customer", input: {}, to: "Dana", text: "You're all set for January 8.", contact: "3025550148" }] } as unknown as CardSend;
    const step = (kind: string, title: string) => ({ id: `flag-${kind}-7`, title, done: false });
    expect(cardSendBlocked(send, [step("untold", "Tell the customer about this change")])).toBeNull();
    expect(cardSendBlocked({ ...send, only: false }, [step("untold", "Tell the customer about this change")])).toBeNull();
    expect(cardSendBlocked(send, [step("gap", "Short gap: 3 days. Keep both, or adjust the schedule?")])).toBe("First answer: Short gap: 3 days. Keep both, or adjust the schedule?");
    expect(cardSendBlocked(send, [step("conflict", "Fix the schedule conflict")])).toMatch(/^First answer/);
    expect(cardSendBlocked(send, [step("fee", "Late fee? Nothing was charged.")])).toMatch(/^First decide: Late fee/);
  });
});
