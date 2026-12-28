import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { projectAcceptedCustomerSmsSenders } from "./instinct/customerSmsAttribution";
import { actualSmsMedia, compileSmsMedia } from "./smsMediaUiHarness";

// Photos in texts (owner-approved 2026-12-12): Command Chat's text window shows the photos customers and team send.
// Offline only: invented links, no network, no database, nothing sent.
type Element = React.ReactElement<Record<string, any>>;
const elements = (tree: unknown): Element[] => Array.isArray(tree) ? tree.flatMap(elements) : React.isValidElement<Record<string, any>>(tree)
  ? [tree, ...elements(tree.props.children)] : [];
const text = (tree: unknown): string => typeof tree === "string" || typeof tree === "number" ? String(tree) : Array.isArray(tree)
  ? tree.map(text).join("") : React.isValidElement<Record<string, any>>(tree) ? text(tree.props.children) : "";
const PHOTO_A = "https://media.synthetic.invalid/kitchen.jpg";
const PHOTO_B = "https://media.synthetic.invalid/oven.png?size=large";
const PHOTO_C = "https://media.synthetic.invalid/no-extension";
const VIDEO = "https://media.synthetic.invalid/walkthrough.mp4";

describe("reading the photos saved with a text", () => {
  const { smsMessageMedia, smsMediaIsVideo, smsMediaDisplayUrl } = actualSmsMedia;
  it("reads both ways a text's photos are saved, each link once, and only web links", () => {
    expect(smsMessageMedia({ media: [PHOTO_A, PHOTO_B] })).toEqual([PHOTO_A, PHOTO_B]);
    expect(smsMessageMedia({ mediaUrls: [PHOTO_C] })).toEqual([PHOTO_C]);
    expect(smsMessageMedia({ media: [PHOTO_A], mediaUrls: [PHOTO_A, ` ${PHOTO_B} `] })).toEqual([PHOTO_A, PHOTO_B]);
    expect(smsMessageMedia({ media: [null, 7, "", "javascript:alert(1)", "data:image/png;base64,AAAA", "/relative.png", { url: PHOTO_A }] })).toEqual([]);
    expect(smsMessageMedia({})).toEqual([]);
    expect(smsMessageMedia({ media: "not a list", mediaUrls: undefined })).toEqual([]);
  });
  it("recognizes videos and sends only our own storage through the media proxy, like the SMS page", () => {
    expect([VIDEO, "https://x.invalid/a.MOV?x=1", "https://x.invalid/a.webm#t"].map(smsMediaIsVideo)).toEqual([true, true, true]);
    expect([PHOTO_A, PHOTO_C, "https://x.invalid/movie.mp4.jpg"].map(smsMediaIsVideo)).toEqual([false, false, false]);
    expect(smsMediaDisplayUrl(PHOTO_A)).toBe(PHOTO_A);
    const own = "https://pub-synthetic.r2.dev/mms/photo one.jpg";
    expect(smsMediaDisplayUrl(own)).toBe(`/api/media-proxy?url=${encodeURIComponent(own)}`);
  });
});

describe("photos under a text", () => {
  it("shows each photo as a lazy-loading thumbnail, labels several as 1 of N, and plays videos in place", () => {
    const html = renderToStaticMarkup(React.createElement(actualSmsMedia.SmsMessageMedia, { urls: [PHOTO_A, VIDEO, PHOTO_B], onOpenPhoto: vi.fn() }));
    expect(html).toContain('class="ccc-live-sms-media is-count-3"');
    expect(html).toContain('aria-label="3 attachments"');
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).toContain(`src="${PHOTO_A}"`); expect(html).toContain('alt="Photo 1 of 2"'); expect(html).toContain('alt="Photo 2 of 2"');
    expect(html.match(/loading="lazy"/g)).toHaveLength(2);
    expect(html).toContain(`<video class="ccc-live-sms-media-video" controls="" preload="metadata" src="${VIDEO}" aria-label="Video sent by text">`);
    const single = renderToStaticMarkup(React.createElement(actualSmsMedia.SmsMessageMedia, { urls: [PHOTO_C], onOpenPhoto: vi.fn() }));
    expect(single).toContain("is-count-1"); expect(single).toContain('alt="Photo sent by text"'); expect(single).toContain('aria-label="Open photo sent by text"');
  });
  it("opens the viewer on the clicked photo, with only the photos of that text", () => {
    const onOpenPhoto = vi.fn();
    const tree = actualSmsMedia.SmsMessageMedia({ urls: [PHOTO_A, VIDEO, PHOTO_B], onOpenPhoto });
    const tiles = elements(tree).filter(node => node.type === actualSmsMedia.SmsMediaTile);
    expect(tiles.map(tile => tile.props.url)).toEqual([PHOTO_A, VIDEO, PHOTO_B]);
    tiles[2].props.onOpen();
    expect(onOpenPhoto).toHaveBeenCalledWith({ urls: [PHOTO_A, PHOTO_B], index: 1 });
  });
  it("replaces a photo or video whose link no longer works with a tidy 'unavailable' tile that opens the original", () => {
    for (const url of [PHOTO_A, VIDEO]) {
      let failed = false;
      const media = compileSmsMedia({ useState: () => [failed, (value: boolean) => { failed = value; }] });
      const first = media.SmsMediaTile({ url, label: "Photo sent by text", onOpen: vi.fn() });
      const broken = elements(first).find(node => node.type === "img" || node.type === "video")!;
      broken.props.onError();
      const after = media.SmsMediaTile({ url, label: "Photo sent by text", onOpen: vi.fn() });
      expect(after.type).toBe("a");
      expect(after.props.href).toBe(url); expect(after.props.target).toBe("_blank"); expect(after.props.rel).toBe("noreferrer");
      expect(text(after)).toBe(`${url === VIDEO ? "Video" : "Photo"} unavailableOpen original`);
    }
  });
});

describe("full-screen photo viewer", () => {
  function viewerHarness(urls: string[], index: number) {
    const slots: unknown[] = []; let cursor = 0; const effects: (() => void | (() => void))[] = []; const cleanups: (() => void)[] = [];
    const listeners: { type: string; listener: (event: any) => void; capture: unknown }[] = [];
    class FakeElement { focus = vi.fn(); }
    const opener = new FakeElement();
    const media = compileSmsMedia({
      useState: (initial: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (value: unknown) => { slots[i] = value; }]; },
      useRef: (initial: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
      useEffect: (effect: () => void | (() => void)) => { const i = cursor++; if (!(i in slots)) { slots[i] = true; effects.push(effect); } },
      window: { addEventListener: (type: string, listener: any, capture: unknown) => listeners.push({ type, listener, capture }),
        removeEventListener: (type: string, listener: any) => { const at = listeners.findIndex(entry => entry.type === type && entry.listener === listener); if (at >= 0) listeners.splice(at, 1); } },
      document: { activeElement: opener }, HTMLElement: FakeElement,
    });
    const onChange = vi.fn(), onClose = vi.fn();
    let state = { urls, index };
    const render = () => {
      cursor = 0;
      const tree = media.SmsPhotoViewer({ viewer: state, onChange, onClose }) as Element;
      for (const node of elements(tree)) if (node.props.ref && typeof node.props.ref === "object" && !node.props.ref.current) node.props.ref.current = { focus: vi.fn() };
      effects.splice(0).forEach(effect => { const cleanup = effect(); if (typeof cleanup === "function") cleanups.push(cleanup); });
      return tree;
    };
    const key = (name: string) => { const event = { key: name, preventDefault: vi.fn(), stopPropagation: vi.fn() }; listeners.forEach(entry => entry.listener(event)); return event; };
    return { render, onChange, onClose, opener, listeners, key, setIndex: (next: number) => { state = { urls, index: next }; }, unmount: () => cleanups.splice(0).forEach(cleanup => cleanup()) };
  }
  const button = (tree: unknown, label: string) => elements(tree).find(node => node.props["aria-label"] === label);

  it("shows the photo with '2 of 3', previous/next, the original and close, and moves focus to close", () => {
    const viewer = viewerHarness([PHOTO_A, PHOTO_B, PHOTO_C], 1);
    const tree = viewer.render();
    expect(tree.props.role).toBe("dialog"); expect(tree.props["aria-modal"]).toBe("true"); expect(tree.props.className).toBe("ccc-live-sms-photo-viewer");
    expect(elements(tree).find(node => node.type === "img")!.props.src).toBe(PHOTO_B);
    expect(text(tree)).toContain("2 of 3");
    expect(button(tree, "Open original photo")!.props.href).toBe(PHOTO_B);
    button(tree, "Previous photo")!.props.onClick(); expect(viewer.onChange).toHaveBeenLastCalledWith(0);
    button(tree, "Next photo")!.props.onClick(); expect(viewer.onChange).toHaveBeenLastCalledWith(2);
    const close = button(tree, "Close photo")!;
    expect(close.props.ref.current.focus).toHaveBeenCalled();
    close.props.onClick(); expect(viewer.onClose).toHaveBeenCalledTimes(1);
  });
  it("hides previous on the first photo, next on the last, and the counter for a single photo", () => {
    const first = viewerHarness([PHOTO_A, PHOTO_B], 0).render();
    expect(button(first, "Previous photo")).toBeUndefined(); expect(button(first, "Next photo")).toBeDefined();
    const last = viewerHarness([PHOTO_A, PHOTO_B], 1).render();
    expect(button(last, "Next photo")).toBeUndefined(); expect(button(last, "Previous photo")).toBeDefined();
    const single = viewerHarness([PHOTO_A], 0).render();
    expect(text(single)).not.toContain("of"); expect(button(single, "Previous photo")).toBeUndefined(); expect(button(single, "Next photo")).toBeUndefined();
  });
  it("works from the keyboard (arrows, Escape) without the drawer seeing Escape, and gives focus back when closed", () => {
    const viewer = viewerHarness([PHOTO_A, PHOTO_B, PHOTO_C], 1);
    viewer.render();
    expect(viewer.listeners).toHaveLength(1); expect(viewer.listeners[0].capture).toBe(true);
    viewer.key("ArrowRight"); expect(viewer.onChange).toHaveBeenLastCalledWith(2);
    viewer.key("ArrowLeft"); expect(viewer.onChange).toHaveBeenLastCalledWith(0);
    viewer.setIndex(2); viewer.render(); viewer.key("ArrowRight"); expect(viewer.onChange).toHaveBeenCalledTimes(2);
    viewer.setIndex(0); viewer.render(); viewer.key("ArrowLeft"); expect(viewer.onChange).toHaveBeenCalledTimes(2);
    const escape = viewer.key("Escape");
    expect(viewer.onClose).toHaveBeenCalledTimes(1); expect(escape.stopPropagation).toHaveBeenCalled(); expect(escape.preventDefault).toHaveBeenCalled();
    viewer.unmount();
    expect(viewer.listeners).toHaveLength(0); expect(viewer.opener.focus).toHaveBeenCalled();
  });
  it("closes on a click beside the photo, not on the photo, and never lets the click close the text drawer", () => {
    const viewer = viewerHarness([PHOTO_A], 0);
    const tree = viewer.render();
    const onPhoto = { target: {}, currentTarget: {}, stopPropagation: vi.fn() };
    tree.props.onMouseDown(onPhoto);
    expect(onPhoto.stopPropagation).toHaveBeenCalled(); expect(viewer.onClose).not.toHaveBeenCalled();
    const backdrop = {} as object, beside = { target: backdrop, currentTarget: backdrop, stopPropagation: vi.fn() };
    tree.props.onMouseDown(beside);
    expect(beside.stopPropagation).toHaveBeenCalled(); expect(viewer.onClose).toHaveBeenCalledTimes(1);
  });
  it("shows 'Photo unavailable – open original' when the full-size photo cannot load", () => {
    const viewer = viewerHarness([PHOTO_A, PHOTO_B], 0);
    elements(viewer.render()).find(node => node.type === "img")!.props.onError();
    const tree = viewer.render();
    expect(elements(tree).some(node => node.type === "img")).toBe(false);
    const missing = elements(tree).find(node => node.props.className === "ccc-live-sms-photo-viewer-missing")!;
    expect(missing.props.href).toBe(PHOTO_A); expect(text(missing)).toBe("Photo unavailableOpen original");
    viewer.setIndex(1);
    expect(elements(viewer.render()).find(node => node.type === "img")!.props.src).toBe(PHOTO_B);
  });
});

describe("the Claude reply helper reads the same conversation as before photos were shown", () => {
  const page = readFileSync(new URL("../client/src/pages/CommandChatExactLive.tsx", import.meta.url), "utf8");
  const start = page.indexOf("  const smsConversationContext = useMemo(() => ") + "  const smsConversationContext = useMemo(() => ".length;
  const body = page.slice(start, page.indexOf(", [messages]);", start));
  const context = (messages: unknown[]) => runInNewContext(`(${ts.transpile(`(messages) => ${body}`).trim().replace(/;$/, "")})`, {})(messages) as string;
  it("leaves photo-only texts out, exactly as when they were not displayed", () => {
    const worded = [1, 2, 3, 4, 5, 6].map(n => ({ role: n % 2 ? "user" : "assistant", content: `Text ${n}`, ts: n * 10 }));
    const withPhotos = [...worded.slice(0, 3), { role: "user", content: "", ts: 35, media: [PHOTO_A] }, ...worded.slice(3), { role: "user", content: "  ", ts: 70, mediaUrls: [PHOTO_B] }];
    expect(context(withPhotos)).toBe(context(worded));
    expect(context(worded)).toBe("Agent: Text 2\nCustomer: Text 3\nAgent: Text 4\nCustomer: Text 5\nAgent: Text 6");
  });
});

// Execute ONLY the actual existing getCsConversation query arrow, with a read-only stand-in database.
const routerSource = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
const routerAst = ts.createSourceFile("routers.ts", routerSource, ts.ScriptTarget.Latest, true);
let queryArrow: ts.ArrowFunction | null = null;
(function visit(node: ts.Node) {
  if (ts.isPropertyAssignment(node) && node.name.getText(routerAst) === "getCsConversation" && ts.isCallExpression(node.initializer)) {
    const arrow = node.initializer.arguments[0]; if (ts.isArrowFunction(arrow)) queryArrow = arrow;
  }
  ts.forEachChild(node, visit);
})(routerAst);
async function loadConversation(primaryHistory: unknown[], siblingHistory: unknown[]) {
  const exports = {} as { run: (args: { input: { sessionId: number } }) => Promise<any> };
  const code = ts.transpileModule(`exports.run = ${queryArrow!.getText(routerAst)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const primary = { id: 42, leadPhone: "+12025550123", leadName: "Synthetic customer", messageHistory: JSON.stringify(primaryHistory) };
  const sibling = { id: 43, messageHistory: JSON.stringify(siblingHistory) };
  const selections = [[primary], [primary, sibling]];
  const db: any = {
    select: vi.fn(() => { const result = selections.shift()!; const chain: any = { from: () => chain, where: () => chain, limit: async () => result, then: (resolve: any) => Promise.resolve(result).then(resolve) }; return chain; }),
    execute: vi.fn(async () => [[], []]),
  };
  db.update = db.insert = db.delete = db.transaction = vi.fn(() => { throw Error("READ_ONLY"); });
  const { sql } = await import("drizzle-orm");
  runInNewContext(code, { exports, getDb: async () => db, projectAcceptedCustomerSmsSenders, sql,
    conversationSessions: { id: "id", leadPhone: "phone", leadSource: "source", messageHistory: "history", updatedAt: "updatedAt" },
    eq: () => null, and: () => null, or: () => null, samePhone10: () => null, console: { log: vi.fn(), error: vi.fn() }, Date });
  const result = await exports.run({ input: { sessionId: 42 } });
  expect(db.update).not.toHaveBeenCalled();
  return JSON.parse(result.messageHistory) as Array<Record<string, unknown>>;
}
describe("loading a conversation kept in more than one record", () => {
  it("keeps two different photo-only texts sent seconds apart, and still removes true duplicates", async () => {
    const photoOne = { role: "user", content: "", ts: 1_000, media: [PHOTO_A] };
    const photoTwo = { role: "user", content: "", ts: 4_000, media: [PHOTO_B] };
    const firstNumberText = { role: "user", content: "", ts: 6_000, mediaUrls: [PHOTO_C] };
    const hello = { role: "user", content: "Hello", ts: 9_000 };
    const merged = await loadConversation([photoOne, hello], [photoTwo, { ...photoOne }, firstNumberText, { ...hello, ts: 9_500 }]);
    expect(merged).toEqual([photoOne, photoTwo, firstNumberText, hello]);
  });
  it("still removes the same photo saved twice, and the same words saved twice", async () => {
    const photo = { role: "user", content: "Look", ts: 1_000, media: [PHOTO_A] };
    const merged = await loadConversation([photo], [{ ...photo, ts: 2_000 }, { role: "user", content: "Look", ts: 3_000, media: [PHOTO_B] }]);
    expect(merged).toEqual([photo, { role: "user", content: "Look", ts: 3_000, media: [PHOTO_B] }]);
  });
});
