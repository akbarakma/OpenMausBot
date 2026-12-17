import { oneChatOn } from "./one-chat.ts";

const ALT = 1, CONTROL = 2, META = 4;

/**
 * Chrome on Linux and Windows takes its editing shortcuts with Ctrl, and does nothing with Cmd: a Mac viewer's Cmd+A
 * reached the page as Meta+A and selected nothing. With one chat, Cmd (with Shift or alone) and a letter becomes Ctrl
 * and that letter there. Other Cmd keys keep their meaning, since Ctrl+Arrow on Linux moves by word, not to the line end.
 */
export function hostShortcutModifiers(key: unknown, modifiers: unknown, platform: NodeJS.Platform = process.platform): unknown {
  if (!oneChatOn() || platform === "darwin" || typeof modifiers !== "number") return modifiers;
  if ((modifiers & (ALT | CONTROL | META)) !== META || typeof key !== "string" || !/^[a-z]$/i.test(key)) return modifiers;
  return (modifiers & ~META) | CONTROL;
}
