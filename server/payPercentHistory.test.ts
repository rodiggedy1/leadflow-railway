// A team's pay % applies from the day it is changed (owner, 2026-12-13): the rule that picks the % for a job's date.
import { describe, expect, it } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { PAY_PERCENT_FROM_TODAY_NOTE, PAY_PERCENT_HISTORY_SETTING, parsePayPercentHistory, payPercentOn, recordPayPercentChange, type PayPercentChange } from "./payPercentHistory";

const change = (profileId: number, from: string | null, to: string | null, effectiveDate: string, at = 1): PayPercentChange => ({ profileId, from, to, effectiveDate, at, by: "Jane Office (fictional)" });
const history = (...changes: PayPercentChange[]) => {
  const map = new Map<number, PayPercentChange[]>();
  for (const c of changes) map.set(c.profileId, [...(map.get(c.profileId) ?? []), c]);
  for (const list of Array.from(map.values())) list.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.at - b.at);
  return map;
};

describe("payPercentOn: the % that applied on the job's date", () => {
  it("jobs before the change keep the old %, jobs on or after it use the new one", () => {
    const h = history(change(5, "50", "40", "2026-12-13"));
    expect(payPercentOn(h, 5, "40", "2026-12-06")).toBe("50");
    expect(payPercentOn(h, 5, "40", "2026-12-12")).toBe("50");
    expect(payPercentOn(h, 5, "40", "2026-12-13")).toBe("40");
    expect(payPercentOn(h, 5, "40", "2026-12-20")).toBe("40");
  });

  it("several changes: each period keeps its own %, two changes on one day count as one (the earlier value before it)", () => {
    const h = history(change(5, "50", "45", "2026-12-01"), change(5, "45", "42", "2026-12-10", 1), change(5, "42", "40", "2026-12-10", 2));
    expect(payPercentOn(h, 5, "40", "2026-11-30")).toBe("50");
    expect(payPercentOn(h, 5, "40", "2026-12-05")).toBe("45");
    expect(payPercentOn(h, 5, "40", "2026-12-10")).toBe("40");
  });

  it("no change recorded, another team's change, or no profile: today's % as before", () => {
    const h = history(change(9, "50", "40", "2026-12-13"));
    expect(payPercentOn(h, 5, "55", "2026-12-01")).toBe("55");
    expect(payPercentOn(new Map(), 5, "55", "2026-12-01")).toBe("55");
    expect(payPercentOn(h, null, "55", "2026-12-01")).toBe("55");
    expect(payPercentOn(h, undefined, null, "2026-12-01")).toBeNull();
  });

  it("a % that was empty before the change stays empty for older jobs, so each screen keeps its own fallback", () => {
    expect(payPercentOn(history(change(5, null, "45", "2026-12-13")), 5, "45", "2026-12-01")).toBeNull();
  });
});

describe("the stored history", () => {
  it("reads only well-formed entries; anything unreadable counts as no history", () => {
    expect(parsePayPercentHistory(null)).toEqual([]);
    expect(parsePayPercentHistory("not json")).toEqual([]);
    expect(parsePayPercentHistory(JSON.stringify([{ profileId: 1 }]))).toEqual([]);
    const ok = [change(1, "50", "40", "2026-12-13")];
    expect(parsePayPercentHistory(JSON.stringify(ok))).toEqual(ok);
  });

  it("records a change in the transaction (old %, new %, New York date, who) and nothing when the % is unchanged", async () => {
    const dialect = new MySqlDialect();
    const writes: Array<{ kind: string; sql?: string; values?: unknown }> = [];
    let stored = "[]";
    const tx: any = {
      insert: () => ({ values: (values: unknown) => ({ onDuplicateKeyUpdate: async () => { writes.push({ kind: "insert", values }); } }) }),
      select: () => ({ from: () => ({ where: () => ({ limit: () => ({ for: async (mode: string) => { writes.push({ kind: `select for ${mode}` }); return [{ value: stored }]; } }) }) }) }),
      update: () => ({ set: (values: { value: string }) => ({ where: async (condition: any) => { stored = values.value; writes.push({ kind: "update", sql: dialect.sqlToQuery(condition).sql }); } }) }),
    };
    expect(await recordPayPercentChange(tx, { profileId: 5, from: "50", to: " 50 ", by: "Jane" })).toBe(false);
    // First set-up of an empty % (as the Launch27 sync does) applies to every week, as before: nothing recorded.
    expect(await recordPayPercentChange(tx, { profileId: 5, from: null, to: "50", by: "Jane" })).toBe(false);
    expect(await recordPayPercentChange(tx, { profileId: 5, from: "0", to: "50", by: "Jane" })).toBe(false);
    expect(writes).toEqual([]);
    // 2026-12-14 03:00 UTC is still 2026-12-13 in New York.
    expect(await recordPayPercentChange(tx, { profileId: 5, from: "50", to: "40", by: "Jane", now: new Date("2026-12-14T03:00:00Z") })).toBe(true);
    expect(writes.map(w => w.kind)).toEqual(["insert", "select for update", "update"]);
    expect((writes[0].values as any).key).toBe(PAY_PERCENT_HISTORY_SETTING);
    expect(JSON.parse(stored)).toEqual([{ profileId: 5, from: "50", to: "40", effectiveDate: "2026-12-13", at: Date.parse("2026-12-14T03:00:00Z"), by: "Jane" }]);
  });

  it("the note shown under the Pay % field", () => {
    expect(PAY_PERCENT_FROM_TODAY_NOTE).toBe("Applies from today. Past weeks keep the % they had.");
  });
});
