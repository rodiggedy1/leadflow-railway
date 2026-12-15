// Owner-approved 2026-12-15: the Quo contact-list search for an incoming text's name is remembered per phone number for
// 6 hours (found name, or "not in Quo"), so it isn't repeated on every text. The database checks still run every time.
// Offline: the actual handleCsInboundMessage is compiled from webhooks.ts and run against a fake database and fake Quo.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { normalizePhoneLegacy } from "./utils/phone";

const source = readFileSync(new URL("./webhooks.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("webhooks.ts", source, ts.ScriptTarget.Latest, true);
const actualFunction = (name: string) => {
  const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (!node) throw new Error(`Missing actual function ${name}`);
  return node.getText(ast);
};
const actualVariable = (name: string) => {
  const node = ast.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(ast) === name));
  if (!node) throw new Error(`Missing actual variable ${name}`);
  return node.getText(ast);
};
const executable = ts.transpileModule([
  actualVariable("csMessageDedup"), actualVariable("QUO_CONTACT_LOOKUP_MS"), actualVariable("quoContactLookups"),
  actualFunction("handleCsInboundMessage"), "globalThis.runCs = handleCsInboundMessage;",
].join("\n").replaceAll("import(", "testImport("), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;

const PHONE = "+12025550177";
const HOURS_6 = 6 * 60 * 60_000;
type Page = { data: any[]; nextPageToken?: string };
const contact = (phone: string, firstName: string, lastName: string) => ({ defaultFields: { firstName, lastName, phoneNumbers: [{ value: phone }] } });
const notInQuo: Page[] = [
  { data: [contact("+12025550001", "Ann", "One")], nextPageToken: "p2" },
  { data: [contact("+12025550002", "Bob", "Two")], nextPageToken: "p3" },
  { data: [contact("+12025550003", "Cy", "Three")] },
];

function fixture(options: { pages?: Page[]; quoOk?: () => boolean } = {}) {
  const clock = { now: Date.parse("2026-12-15T15:00:00.000Z") };
  const pages = options.pages ?? notInQuo;
  let databaseName: string | null = null;
  let history: any[] = [];
  const reads: string[] = [];
  const updates: any[] = [];
  const quoFetch = vi.fn(async (url: string) => {
    if (options.quoOk && !options.quoOk()) return { ok: false, json: async () => ({}) };
    const token = new URL(url).searchParams.get("pageToken");
    const page = token ? pages[Number(token.slice(1)) - 1] : pages[0];
    return { ok: true, json: async () => page };
  });
  const db = {
    select: vi.fn((fields?: Record<string, unknown>) => {
      const chain: any = {
        from: (table: any) => { chain.table = table.__name; reads.push(fields && "leadName" in fields ? `${table.__name}.leadName` : table.__name); return chain; },
        where: () => chain, orderBy: () => chain,
        limit: async () => {
          if (chain.table === "completedJobs") return databaseName ? [{ name: databaseName }] : [];
          if (chain.table !== "conversationSessions") return [];
          if (fields && "leadName" in fields) return [];
          if (fields && "messageHistory" in fields) return [{ messageHistory: JSON.stringify(history) }];
          return [{ id: 42, leadSource: "cs-inbound", leadName: null, stage: "OPEN", messageHistory: JSON.stringify(history) }];
        },
      };
      return chain;
    }),
    update: vi.fn(() => ({ set: (payload: any) => ({ where: async () => {
      updates.push(payload);
      if (payload.messageHistory) history = JSON.parse(payload.messageHistory);
      return [{ affectedRows: 1 }];
    } }) })),
    insert: vi.fn(() => ({ values: async () => [{ insertId: 99 }] })),
    execute: vi.fn(async () => []),
  };
  // Any later module the handler loads: inert functions (not a promise-like object).
  const stub = new Proxy({}, { get: (_, field) => field === "then" ? undefined : vi.fn(async () => undefined) });
  const sandbox: Record<string, any> = {
    process: { env: { OPENPHONE_API_KEY: "test-key-not-real" } },
    Date: class extends Date { static now() { return clock.now; } },
    URL, JSON, console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() }, setTimeout: vi.fn(), setImmediate: vi.fn(),
    getDb: async () => db, testImport: vi.fn(async () => stub), quoFetch,
    getInboundPhoneNumberId: (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null,
    normalizePhone: normalizePhoneLegacy,
    eq: (column: any, value: any) => ({ column, value }), and: (...args: unknown[]) => args, or: (...args: unknown[]) => args,
    sql: (...args: unknown[]) => args, desc: (x: unknown) => x, inArray: (...args: unknown[]) => args,
    isNull: (...args: unknown[]) => args, ne: (...args: unknown[]) => args,
    computeSessionSummary: () => ({}), enqueueScoring: vi.fn(), syncAllOutboundMessages: vi.fn(async () => ({})),
    isClaudeCustomerSmsPhoneEligible: () => false, dispatchPersistedClaudeCustomerSms: vi.fn(async () => false), isClaudeCustomerSmsPilotEvent: () => false,
    tryDetectCleanerRunningLate: vi.fn(async () => undefined), tryAdvanceGetEtaMission: vi.fn(async () => undefined),
    tryStoreJobSmsReply: vi.fn(async () => undefined), tryHandleCleanerRatingReply: vi.fn(async () => undefined),
    tryHandleConfirmationSmsReply: vi.fn(async () => undefined), markReactivationContactReplied: vi.fn(async () => undefined),
    markAlwaysOnContactReplied: vi.fn(async () => null), sendPushToAll: vi.fn(async () => undefined), logActivity: vi.fn(async () => undefined),
    recordInboundOptOutSafely: vi.fn(),
    ENV: { openPhoneCsNumberId: "PN-cs", openPhoneNumberId: "PN-leads", openPhoneBarkNumberId: "PN-bark" },
  };
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) || node.moduleSpecifier.getText(ast) !== '"../drizzle/schema"') continue;
    const bindings = node.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
      const name = item.name.text;
      sandbox[name] = new Proxy({ __name: name }, { get: (object, field) => field === "__name" ? object.__name : `${name}.${String(field)}` });
    }
  }
  vm.createContext(sandbox); vm.runInContext(executable, sandbox);
  let n = 0;
  return {
    clock, quoFetch, reads, updates,
    setDatabaseName: (name: string | null) => { databaseName = name; },
    text: async () => {
      n += 1;
      reads.length = 0; updates.length = 0; quoFetch.mockClear();
      await sandbox.runCs({ id: `msg-${n}`, from: PHONE, to: ["+12025550999"], text: `Hello ${n}`, direction: "incoming", phoneNumberId: "PN-cs", createdAt: new Date(clock.now).toISOString() });
      return { quoCalls: quoFetch.mock.calls.length, saved: updates.find(u => u.messageHistory), reads: [...reads] };
    },
  };
}

// Our own identification checks, in their existing order (team, past jobs, cleaner jobs, quote forms, other conversations).
const DATABASE_CHECKS = ["cleanerProfiles", "completedJobs", "cleanerJobs", "quoteLeads", "conversationSessions.leadName"];

describe("Quo contact-list search is remembered per number (6 hours)", () => {
  it("1. searches Quo once for an unknown number; the next text asks Quo nothing, and the database checks still run", async () => {
    const h = fixture();
    const first = await h.text();
    expect(first.quoCalls).toBe(3); // the whole list, as today
    expect(first.reads.slice(0, 5)).toEqual(DATABASE_CHECKS);
    expect(first.saved).toBeTruthy();
    const second = await h.text();
    expect(second.quoCalls).toBe(0);
    expect(second.reads.slice(0, 5)).toEqual(DATABASE_CHECKS);
    expect(JSON.parse(second.saved.messageHistory).map((m: any) => m.content)).toEqual(["Hello 1", "Hello 2"]);
    expect(second.saved.leadName).toBeUndefined();
  });

  it("2. a name found in Quo is reused on the next text without searching again", async () => {
    const h = fixture({ pages: [notInQuo[0], { data: [contact(PHONE, "Dana", "Lee")], nextPageToken: "p3" }, notInQuo[2]] });
    const first = await h.text();
    expect(first.quoCalls).toBe(2); // stops at the page with the number, as today
    expect(first.saved.leadName).toBe("Dana Lee");
    const second = await h.text();
    expect(second.quoCalls).toBe(0);
    expect(second.saved.leadName).toBe("Dana Lee");
  });

  it("3. a Quo error is not remembered: the next text searches again", async () => {
    let ok = false;
    const h = fixture({ quoOk: () => ok });
    const first = await h.text();
    expect(first.quoCalls).toBe(1);
    expect(first.saved).toBeTruthy();
    ok = true;
    const second = await h.text();
    expect(second.quoCalls).toBe(3);
  });

  it("4. after 6 hours the number is searched again", async () => {
    const h = fixture();
    expect((await h.text()).quoCalls).toBe(3);
    h.clock.now += HOURS_6 - 1;
    expect((await h.text()).quoCalls).toBe(0);
    h.clock.now += 1;
    expect((await h.text()).quoCalls).toBe(3);
  });

  it("5. a name in our own records is used even when Quo's 'not found' is remembered", async () => {
    const h = fixture();
    expect((await h.text()).quoCalls).toBe(3);
    h.setDatabaseName("Rita Gomez");
    const second = await h.text();
    expect(second.quoCalls).toBe(0);
    expect(second.reads.slice(0, 2)).toEqual(["cleanerProfiles", "completedJobs"]);
    expect(second.saved.leadName).toBe("Rita Gomez");
  });
});
