import React from "react";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";

// Photos in texts (owner-approved 2026-12-12): the actual photo helpers and components from the Command Chat page,
// for the drawer tests that run the drawer on its own. Pure source extraction: no network, database or app imports.
const path = "client/src/pages/CommandChatExactLive.tsx";
const source = readFileSync(path, "utf8");
const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ["smsMessageMedia", "smsMediaIsVideo", "smsMediaDisplayUrl", "SmsMediaTile", "SmsMessageMedia", "SmsPhotoViewer"] as const;
const pieces = names.map(name => {
  const node = ast.statements.find((statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  if (!node) throw new Error(`Missing actual SMS photo helper ${name}`);
  return node.getText(ast);
});
const icon = (name: string) => (props: Record<string, unknown>) => React.createElement("svg", { "data-icon": name, ...props });
type SmsMedia = {
  smsMessageMedia: (message: { media?: unknown; mediaUrls?: unknown }) => string[];
  smsMediaIsVideo: (url: string) => boolean;
  smsMediaDisplayUrl: (url: string) => string;
  SmsMediaTile: (props: { url: string; label: string; onOpen?: () => void }) => React.ReactElement;
  SmsMessageMedia: (props: { urls: string[]; onOpenPhoto: (viewer: { urls: string[]; index: number }) => void }) => React.ReactElement;
  SmsPhotoViewer: (props: { viewer: { urls: string[]; index: number }; onChange: (index: number) => void; onClose: () => void }) => React.ReactElement | null;
};
const compiled = ts.transpileModule(`${pieces.join("\n\n")}\nexports.media = { ${names.join(", ")} };`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
}).outputText;
const icons = { ImageOff: icon("ImageOff"), ExternalLink: icon("ExternalLink"), X: icon("X"), ChevronLeft: icon("ChevronLeft"), ChevronRight: icon("ChevronRight") };
/** Compiles the actual photo code with the given hooks and browser stand-ins (tests drive state and keys by hand). */
export function compileSmsMedia(env: Record<string, unknown> = {}): SmsMedia {
  const module = { exports: {} as { media: SmsMedia } };
  runInNewContext(compiled, { module, exports: module.exports, React, useState: React.useState, useRef: React.useRef, useEffect: React.useEffect,
    createPortal: (node: React.ReactNode) => node, ...icons, ...env }, { timeout: 1500 });
  return module.exports.media;
}
export const actualSmsMedia = compileSmsMedia();
