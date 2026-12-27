import { realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, extname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import type { ParkedTurnAttachment } from "./host/turn-attachments.ts";
import { openMessageFile, type OpenedMessageFile } from "./message-file.ts";
import { oneChatOn } from "./one-chat.ts";

const SCREENSHOT_TOOLS = new Set(["agent_browser_screenshot", "agent_browser_snapshot"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MAX_TRACKED_TURNS = 256;
const MAX_PATHS_PER_TURN = 64;

export function skipBrowserScreenPoller(): boolean {
  return oneChatOn();
}

export function dropToolImage(event: { fromTool?: true }): boolean {
  return oneChatOn() && event.fromTool === true;
}

export function alwaysLoadPersonalTool(name: string, oneChat: boolean): boolean {
  return oneChat && name === "attach_file";
}

export function savePersonalBrowserScreenshot(save: () => string): string | null {
  return oneChatOn() ? save() : null;
}

export function generatedImageCount(parked: readonly ParkedTurnAttachment[] | undefined): number {
  return (parked ?? []).filter((item) => item.kind === "image" && !item.source).length;
}

export function browserMediaPrompt(): string {
  return oneChatOn()
    ? " Screenshots from agent_browser_screenshot are private to you and never sent automatically. To show the person a screenshot, pass the path agent_browser_screenshot returned straight to attach_file (with a clear name if helpful); only send one when they ask or when seeing the page clearly helps more than text."
    : "";
}

export function workspaceMediaPrompt(): string {
  return oneChatOn()
    ? " Images you inspect with Read are private to you — the person sees an image or file only when you send it with attach_file (or link it inline from your working folder)."
    : "";
}

export function attachFileReplyText(name: string, bytes: number, parked: boolean): string {
  return parked
    ? `Attached ${name} (${bytes} bytes). It will appear with your reply.`
    : `Attached ${name} (${bytes} bytes). It now appears in the chat with a preview.`;
}

function candidateImagePaths(text: string): string[] {
  const found: string[] = [];
  const add = (raw: string) => {
    const trimmed = raw.trim().replace(/^["'`]|["'`.,;)]+$/gu, "");
    if (!trimmed || trimmed.includes("\0")) return;
    if (!isAbsolute(trimmed)) return;
    if (!IMAGE_EXTENSIONS.has(extname(trimmed).toLowerCase())) return;
    found.push(trimmed);
  };
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const saved = /^Screenshot saved (?:at|to)\s+(.+)$/iu.exec(trimmed);
    if (saved?.[1]) {
      add(saved[1]);
      continue;
    }
    if (isAbsolute(trimmed)) add(trimmed);
  }
  return found;
}

export function extractBrowserScreenshotPaths(result: unknown): string[] {
  if (!result || typeof result !== "object") return [];
  const record = result as { isError?: unknown; content?: unknown };
  if (record.isError === true || !Array.isArray(record.content)) return [];
  const paths: string[] = [];
  for (const part of record.content) {
    if (!part || typeof part !== "object") continue;
    const item = part as { type?: unknown; text?: unknown };
    if (item.type === "text" && typeof item.text === "string") paths.push(...candidateImagePaths(item.text));
  }
  return [...new Set(paths)];
}

function canonicalImageFile(path: string): string | null {
  try {
    const canonical = realpathSync(path);
    if (!IMAGE_EXTENSIONS.has(extname(canonical).toLowerCase())) return null;
    return statSync(canonical).isFile() ? canonical : null;
  } catch {
    return null;
  }
}

/** Tracks exact screenshot paths returned by browser tools in each active turn so attach_file can deliver them without
 * broadening access to ~/.agent-browser or DATA_DIR. */
export function createTurnBrowserScreenshots() {
  const byGeneration = new Map<string, Set<string>>();

  return {
    note(generation: string, toolName: unknown, result: unknown): void {
      if (!oneChatOn() || typeof toolName !== "string" || !SCREENSHOT_TOOLS.has(toolName)) return;
      const paths = extractBrowserScreenshotPaths(result);
      if (!paths.length) return;
      let allowed = byGeneration.get(generation);
      for (const path of paths) {
        const canonical = canonicalImageFile(path);
        if (!canonical) continue;
        if (!allowed) {
          if (byGeneration.size >= MAX_TRACKED_TURNS) {
            const oldest = byGeneration.keys().next().value;
            if (oldest !== undefined) byGeneration.delete(oldest);
          }
          allowed = new Set<string>();
          byGeneration.set(generation, allowed);
        }
        if (allowed.size < MAX_PATHS_PER_TURN) allowed.add(canonical);
      }
    },
    allowed(generation: string): ReadonlySet<string> | undefined {
      if (!oneChatOn()) return undefined;
      const set = byGeneration.get(generation);
      return set && set.size > 0 ? set : undefined;
    },
    endTurn(generation: string): void {
      byGeneration.delete(generation);
    },
  };
}

function normalizeAllowedPath(rawPath: string): string | null {
  let value = rawPath.trim();
  if (!value || value.includes("\0")) return null;
  if (/^file:\/\//i.test(value)) {
    try {
      value = fileURLToPath(value);
    } catch {
      return null;
    }
  }
  return isAbsolute(value) ? value : null;
}

export async function openAllowedTurnFile(
  rawPath: string,
  allowed: ReadonlySet<string>,
  maxBytes: number,
): Promise<OpenedMessageFile | null> {
  if (!allowed.size) return null;
  const candidate = normalizeAllowedPath(rawPath);
  if (!candidate) return null;
  let canonical: string;
  try {
    canonical = await realpath(candidate);
  } catch {
    return null;
  }
  if (!allowed.has(canonical)) return null;
  return openMessageFile(canonical, [dirname(canonical)], maxBytes);
}

export function publishTurnAttachment(input: {
  parked: Map<string, ParkedTurnAttachment[]>;
  key: string;
  attachment: ParkedTurnAttachment;
  append: () => void;
}): boolean {
  if (!oneChatOn()) {
    input.append();
    return false;
  }
  const current = input.parked.get(input.key) ?? [];
  current.push(input.attachment);
  input.parked.set(input.key, current);
  return true;
}
