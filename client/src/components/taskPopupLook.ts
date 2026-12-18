import { createContext, useContext } from "react";

/** Baseboard pages (owner, 2026-12-18: "Restyle task popup") show the customer task popup and its confirm dialogs in the
 *  light Baseboard look; everywhere else (Command Chat) keeps the dark look. The dialogs are portalled to <body>, so the
 *  look travels by React context (BbShell provides "light") and is set as an attribute on each dialog; the colours are in
 *  task-popup-light.css. A separate small file so Baseboard pages can provide it without loading the task components. */
export const TaskPopupLookContext = createContext<"dark" | "light">("dark");

export function useTaskPopupLook(): { "data-cct-look"?: "light" } {
  return useContext(TaskPopupLookContext) === "light" ? { "data-cct-look": "light" } : {};
}
