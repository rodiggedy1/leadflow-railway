import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Owner, 2026-12-17:
 *  1. Command Chat: the mention bell (and "Jump to unread", search/pin jumps) scrolled the whole page, cutting off the
 *     top of the header. They must scroll only the message list.
 *  2. Booking CRM: the browser's date box (only a tiny icon opened it) is replaced by a month calendar that the whole box
 *     opens, in the Reschedule window's style.
 */
const root = resolve(__dirname, "..");
const chatPage = readFileSync(resolve(root, "client/src/pages/CommandChatExactLive.tsx"), "utf8");
const crmPage = readFileSync(resolve(root, "client/src/pages/BookingsCRMExactLive.tsx"), "utf8");
const pickerSource = readFileSync(resolve(root, "client/src/components/BookingDatePicker.tsx"), "utf8");
const calendarSource = readFileSync(resolve(root, "client/src/components/RescheduleCalendar.tsx"), "utf8");
const css = readFileSync(resolve(root, "client/src/pages/bookings-crm-exact-live.css"), "utf8");

const compile = (source: string) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function loadScrollHelper() {
  const start = chatPage.indexOf("function scrollWithinList(");
  const end = chatPage.indexOf("\n}\n", start) + 2;
  expect(start).toBeGreaterThan(0);
  const context: Record<string, unknown> = { Math };
  vm.runInNewContext(`${compile(chatPage.slice(start, end))}\nthis.scrollWithinList = scrollWithinList;`, context);
  return context.scrollWithinList as (list: unknown, element: unknown, block: "center" | "start") => void;
}

function fakeList(scrollTop: number, top: number, clientHeight: number) {
  const calls: Array<{ top: number; behavior: string }> = [];
  const children = new Set<unknown>();
  return {
    calls, children, scrollTop, clientHeight,
    getBoundingClientRect: () => ({ top }),
    contains: (node: unknown) => children.has(node),
    scrollTo: (options: { top: number; behavior: string }) => calls.push(options),
  };
}
function fakeElement(top: number, offsetHeight: number) {
  return { offsetHeight, scrolledIntoView: false, getBoundingClientRect: () => ({ top }), scrollIntoView() { this.scrolledIntoView = true; } };
}

describe("Command Chat jumps scroll only the message list", () => {
  const scrollWithinList = loadScrollHelper();

  it("centres the message inside the list and never scrolls the page around it", () => {
    const list = fakeList(1000, 100, 600);
    const message = fakeElement(1500, 80); // 1400px below the list's visible top
    list.children.add(message);
    scrollWithinList(list, message, "center");
    // offset in the list = 1500 - 100 + 1000 = 2400; centred = 2400 - (600 - 80) / 2 = 2140
    expect(list.calls).toEqual([{ top: 2140, behavior: "smooth" }]);
    expect(message.scrolledIntoView).toBe(false);
  });

  it("puts the unread line at the top of the list", () => {
    const list = fakeList(0, 100, 600);
    const divider = fakeElement(900, 20);
    list.children.add(divider);
    scrollWithinList(list, divider, "start");
    expect(list.calls).toEqual([{ top: 800, behavior: "smooth" }]);
  });

  it("never scrolls above the top, and does nothing for a missing message or one outside the list", () => {
    const list = fakeList(0, 100, 600);
    const first = fakeElement(110, 80);
    list.children.add(first);
    scrollWithinList(list, first, "center");
    expect(list.calls).toEqual([{ top: 0, behavior: "smooth" }]);
    const outside = fakeElement(500, 80);
    scrollWithinList(list, outside, "center");
    scrollWithinList(list, null, "center");
    scrollWithinList(null, first, "center");
    expect(list.calls).toHaveLength(1);
    expect(outside.scrolledIntoView).toBe(false);
  });

  it("the mention bell, Jump to unread and search/pin jumps all use it", () => {
    expect(chatPage).toContain('scrollWithinList(messageStreamRef.current, document.getElementById(`ccc-command-message-${nextId}`), "center");');
    expect(chatPage).toContain('scrollWithinList(messageStreamRef.current, document.getElementById("ccc-live-unread-divider"), "start");');
    expect(chatPage).toContain('scrollWithinList(messageStreamRef.current, element, "center");');
    expect(chatPage).not.toContain('document.getElementById(`ccc-command-message-${nextId}`)?.scrollIntoView');
    expect(chatPage).not.toContain('document.getElementById("ccc-live-unread-divider")?.scrollIntoView');
    // The bell button itself is unchanged.
    expect(chatPage).toContain('aria-label="Open next unread mention" onClick={focusNextMention}');
    expect(chatPage).toContain('<div className="ccc-message-stream" ref={messageStreamRef}');
  });
});

/** Runs the real BookingDatePicker with a tiny hook runtime so its buttons can be clicked. */
function mountPicker(initial: string, today: string) {
  type Node = { type: unknown; props: Record<string, any> };
  const listeners: Record<string, Array<(event: any) => void>> = {};
  const fakeDocument = {
    addEventListener: (name: string, fn: (event: any) => void) => { (listeners[name] ??= []).push(fn); },
    removeEventListener: (name: string, fn: (event: any) => void) => { listeners[name] = (listeners[name] ?? []).filter(item => item !== fn); },
  };
  const insideTarget = { inside: true };
  const states: unknown[] = [];
  const effects: Array<{ deps?: unknown[]; cleanup?: () => void }> = [];
  const refs: Array<{ current: unknown }> = [];
  let hook = 0;
  let pendingEffects: Array<() => void> = [];
  const React = {
    useState(init: unknown) {
      const index = hook++;
      if (!(index in states)) states[index] = typeof init === "function" ? (init as () => unknown)() : init;
      return [states[index], (next: unknown) => { states[index] = typeof next === "function" ? (next as (v: unknown) => unknown)(states[index]) : next; dirty = true; }];
    },
    // The picker's outer box: a click inside it is any target it "contains"; the test's outside click is a fresh {}.
    useRef(init: unknown) { const index = hook++; refs[index] ??= { current: init ?? { contains: (node: unknown) => node === insideTarget } }; return refs[index]; },
    useEffect(fn: () => void | (() => void), deps?: unknown[]) {
      const index = hook++;
      const previous = effects[index];
      if (previous && deps && previous.deps && deps.every((dep, i) => Object.is(dep, previous.deps![i]))) return;
      pendingEffects.push(() => { previous?.cleanup?.(); const cleanup = fn(); effects[index] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined }; });
    },
  };
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
  const icon = (name: string) => () => ({ type: "svg", props: { "data-icon": name } });
  const calendar = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(compile(calendarSource), { module: calendar, exports: calendar.exports, Intl, Date, require: (id: string) => id === "react" ? React : id === "react/jsx-runtime" ? { jsx, jsxs: jsx, Fragment: "fragment" } : { ChevronLeft: icon("left"), ChevronRight: icon("right") } });
  const picker = { exports: {} as Record<string, any> };
  vm.runInNewContext(compile(pickerSource), {
    module: picker, exports: picker.exports, Date, document: fakeDocument,
    require: (id: string) => id === "react" ? React : id === "react/jsx-runtime" ? { jsx, jsxs: jsx, Fragment: "fragment" }
      : id === "./RescheduleCalendar" ? calendar.exports
      : { CalendarDays: icon("calendar"), ChevronDown: icon("down"), ChevronLeft: icon("left"), ChevronRight: icon("right") },
  });
  let value = initial;
  let dirty = false;
  let tree: Node | null = null;
  const expand = (node: any): any => {
    if (node == null || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === "function") return expand(node.type(node.props));
    return { type: node.type, props: { ...node.props, children: expand(node.props.children) } };
  };
  const render = () => {
    for (let pass = 0; pass < 5; pass++) {
      hook = 0; dirty = false; pendingEffects = [];
      tree = expand({ type: picker.exports.BookingDatePicker, props: { value, onChange: (next: string) => { value = next; dirty = true; }, today } });
      pendingEffects.forEach(run => run());
      if (!dirty) return;
    }
  };
  const all = (node: any, out: Node[] = []): Node[] => {
    if (Array.isArray(node)) node.forEach(child => all(child, out));
    else if (node && typeof node === "object") { out.push(node); all(node.props.children, out); }
    return out;
  };
  const text = (node: any): string => Array.isArray(node) ? node.map(text).join("") : node && typeof node === "object" ? text(node.props.children) : node == null || node === false ? "" : String(node);
  const find = (match: (node: Node) => boolean) => all(tree).find(match);
  const button = (label: string) => find(node => node.type === "button" && (node.props["aria-label"] === label || text(node.props.children) === label));
  render();
  return {
    get value() { return value; },
    text: () => text(tree),
    open: () => Boolean(find(node => node.props.role === "dialog")),
    trigger: () => find(node => node.props.className?.startsWith?.("bcr-dp-trigger"))!,
    click(label: string) { const target = button(label); if (!target) throw new Error(`no button ${label}`); target.props.onClick(); render(); },
    clickTrigger() { this.trigger().props.onClick(); render(); },
    press(key: string) { (listeners.keydown ?? []).forEach(fn => fn({ key })); render(); },
    clickOutside() { (listeners.mousedown ?? []).forEach(fn => fn({ target: {} })); render(); },
    clickInside() { (listeners.mousedown ?? []).forEach(fn => fn({ target: insideTarget })); render(); },
    listenerCount: () => (listeners.keydown?.length ?? 0) + (listeners.mousedown?.length ?? 0),
    find,
  };
}

describe("Booking CRM day picker", () => {
  it("the whole box is one button showing the chosen day; the browser date box is gone", () => {
    const picker = mountPicker("2026-12-16", "2026-12-16");
    const trigger = picker.trigger();
    expect(trigger.type).toBe("button");
    expect(trigger.props["aria-label"]).toBe("Choose booking date");
    expect(picker.text()).toContain("Wed, Dec 16");
    expect(picker.open()).toBe(false);
    expect(crmPage).toContain("<BookingDatePicker value={date} onChange={setDate} />");
    expect(crmPage).toContain('import { BookingDatePicker } from "@/components/BookingDatePicker";');
    const rail = crmPage.slice(crmPage.indexOf('<section className="bcr-date-rail"'), crmPage.indexOf("</section>", crmPage.indexOf('<section className="bcr-date-rail"')));
    expect(rail).not.toContain('type="date"');
  });

  it("opens on the chosen month, picking a day sets it and closes", () => {
    const picker = mountPicker("2026-12-16", "2026-12-16");
    picker.clickTrigger();
    expect(picker.open()).toBe(true);
    expect(picker.text()).toContain("December 2026");
    const picked = picker.find(node => node.props["aria-label"] === "Wednesday, December 16, 2026")!;
    expect(picked.props.className).toContain("bcr-dp-picked");
    expect(picked.props.className).toContain("bcr-dp-today");
    picker.click("Tuesday, December 22, 2026");
    expect(picker.value).toBe("2026-12-22");
    expect(picker.open()).toBe(false);
    expect(picker.text()).toContain("Tue, Dec 22");
  });

  it("Today, Tomorrow and month arrows work, including across the year end", () => {
    const picker = mountPicker("2026-12-20", "2026-12-31");
    picker.clickTrigger();
    picker.click("Tomorrow");
    expect(picker.value).toBe("2027-01-01");
    picker.clickTrigger();
    expect(picker.text()).toContain("January 2027");
    picker.click("Previous month");
    expect(picker.text()).toContain("December 2026");
    picker.click("Today");
    expect(picker.value).toBe("2026-12-31");
    expect(picker.open()).toBe(false);
  });

  it("Esc or a click outside closes it without changing the day, and leaves no listeners behind", () => {
    const picker = mountPicker("2026-12-16", "2026-12-16");
    picker.clickTrigger();
    expect(picker.listenerCount()).toBe(2);
    picker.press("Escape");
    expect(picker.open()).toBe(false);
    picker.clickTrigger();
    picker.clickInside();
    expect(picker.open()).toBe(true);
    picker.clickOutside();
    expect(picker.open()).toBe(false);
    expect(picker.value).toBe("2026-12-16");
    expect(picker.listenerCount()).toBe(0);
  });

  it("styles live outside the drawer file and match the Reschedule window colours", () => {
    expect(css).toContain(".bcr-dp-day.bcr-dp-picked { background: #1f8a64;");
    expect(css).toContain(".bcr-dp-day.bcr-dp-today { box-shadow: inset 0 0 0 1px #8b97b3; }");
    expect(css).toContain(".bcr-dp-trigger {");
  });
});
