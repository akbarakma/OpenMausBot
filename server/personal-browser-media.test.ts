import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { saveBotAttachment } from "./bot-attachment.ts";
import { executeTool, type ToolContext } from "./browser/dispatch.ts";
import { ALWAYS_LOAD_META, DEFER_TOOLS_ENV } from "./drivers/agents-claude-defer.ts";
import { agentsToolList } from "./drivers/agents-mcp.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import {
  attachFileReplyText,
  browserMediaPrompt,
  createTurnBrowserScreenshots,
  dropToolImage,
  extractBrowserScreenshotPaths,
  generatedImageCount,
  publishTurnAttachment,
  skipBrowserScreenPoller,
  workspaceMediaPrompt,
} from "./personal-browser-media.ts";
import { SECRET_FOLDER } from "./secret-folder.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { workspaceLocationsPrompt } from "./workspace.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const createdDirs: string[] = [];
const previousOneChat = process.env[ONE_CHAT_ENV];

afterEach(async () => {
  if (previousOneChat === undefined) delete process.env[ONE_CHAT_ENV];
  else process.env[ONE_CHAT_ENV] = previousOneChat;
  while (createdDirs.length) await removeTempDir(createdDirs.pop()!);
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

describe("personal browser media", () => {
  it("stays inactive when one chat is off", () => {
    delete process.env[ONE_CHAT_ENV];
    expect(skipBrowserScreenPoller()).toBe(false);
    expect(dropToolImage({ fromTool: true })).toBe(false);
    expect(dropToolImage({})).toBe(false);
    expect(browserMediaPrompt()).toBe("");
    expect(workspaceMediaPrompt()).toBe("");
    expect(workspaceLocationsPrompt("bot-1", "/tmp/work", undefined, { attachFile: true })).not.toContain("private to you");
    expect(attachFileReplyText("shot.png", 42, false)).toContain("now appears in the chat");

    const parked = new Map<string, any[]>();
    let appended = 0;
    expect(publishTurnAttachment({
      parked,
      key: "t1:turn1",
      attachment: { kind: "image", path: "/a.png", mime: "image/png", name: "a.png", source: "/work/a.png" },
      append: () => { appended++; },
    })).toBe(false);
    expect(appended).toBe(1);
    expect(parked.size).toBe(0);
  });

  it("drops browser auto-screen, fromTool images, and parks attach_file onto the reply when one chat is on", () => {
    process.env[ONE_CHAT_ENV] = "1";
    expect(skipBrowserScreenPoller()).toBe(true);
    expect(dropToolImage({ fromTool: true })).toBe(true);
    expect(dropToolImage({})).toBe(false);
    expect(browserMediaPrompt()).toContain("private to you");
    expect(browserMediaPrompt()).toContain("attach_file");
    expect(workspaceLocationsPrompt("bot-1", "/tmp/work", undefined, { attachFile: true })).toContain("Read are private to you");
    expect(attachFileReplyText("shot.png", 42, true)).toBe("Attached shot.png (42 bytes). It will appear with your reply.");

    const parked = new Map<string, any[]>();
    let appended = 0;
    const attached = { kind: "image" as const, path: "/store/1.png", mime: "image/png", name: "shot.png", source: "/tmp/shot.png" };
    const generated = { kind: "image" as const, path: "/store/2.png", mime: "image/png" };
    expect(publishTurnAttachment({ parked, key: "t1:turn1", attachment: attached, append: () => { appended++; } })).toBe(true);
    expect(appended).toBe(0);
    parked.get("t1:turn1")!.push(generated);
    expect(generatedImageCount(parked.get("t1:turn1"))).toBe(1);
  });

  it("always-loads attach_file for Claude only when one chat is on", () => {
    const base = {
      OMB_BOT_ID: "bot-1", OMB_CHIEF_OF_STAFF: "0", OMB_COMPUTER_SELECTION: "1",
      OMB_SKILL_AUTHORING_ENABLED: "0", OMB_SHARED_COMPUTERS_ENABLED: "0", OMB_VOICE_NOTES: "0",
      [DEFER_TOOLS_ENV]: "1",
    };
    const withoutOneChat = agentsToolList(base).listed as Array<{ name: string; _meta?: Record<string, unknown> }>;
    expect(withoutOneChat.find((tool) => tool.name === "attach_file")?._meta?.[ALWAYS_LOAD_META]).toBe(false);

    const withOneChat = agentsToolList({ ...base, [ONE_CHAT_ENV]: "1" }).listed as Array<{ name: string; _meta?: Record<string, unknown> }>;
    expect(withOneChat.find((tool) => tool.name === "attach_file")?._meta).toBeUndefined();
    expect(withOneChat.find((tool) => tool.name === "memory_update")?._meta?.[ALWAYS_LOAD_META]).toBe(false);
  });

  it("extracts screenshot paths from agent-browser and Chrome tool results", () => {
    expect(extractBrowserScreenshotPaths({
      content: [
        { type: "text", text: "/home/user/.agent-browser/tmp/screenshots/screenshot-123.png" },
        { type: "image", data: "abc", mimeType: "image/png" },
      ],
    })).toEqual(["/home/user/.agent-browser/tmp/screenshots/screenshot-123.png"]);

    expect(extractBrowserScreenshotPaths({
      content: [
        { type: "text", text: "Screenshot of Example (https://example.com), 1280×720.\nScreenshot saved at /data/browser/screenshots/shot.png" },
      ],
    })).toEqual(["/data/browser/screenshots/shot.png"]);

    expect(extractBrowserScreenshotPaths({
      isError: true,
      content: [{ type: "text", text: "/home/user/.agent-browser/tmp/screenshots/screenshot-123.png" }],
    })).toEqual([]);
  });

  it("lets attach_file read only exact current-turn browser screenshots inside dot-folders and refuses siblings or secrets", async () => {
    process.env[ONE_CHAT_ENV] = "1";
    const root = tempDir("omb-browser-media-");
    const workDir = join(root, "work");
    const hiddenShots = join(root, ".agent-browser", "tmp", "screenshots");
    const secretDir = join(root, SECRET_FOLDER);
    mkdirSync(workDir, { recursive: true });
    mkdirSync(hiddenShots, { recursive: true });
    mkdirSync(secretDir, { recursive: true });

    const allowedShot = join(hiddenShots, "screenshot-1.png");
    const siblingShot = join(hiddenShots, "screenshot-other-bot.png");
    const secretPng = join(secretDir, "secret.png");
    const symlinkToSecret = join(hiddenShots, "sneaky.png");
    writeFileSync(allowedShot, PNG);
    writeFileSync(siblingShot, PNG);
    writeFileSync(secretPng, PNG);
    symlinkSync(secretPng, symlinkToSecret);

    const tracker = createTurnBrowserScreenshots();
    tracker.note("gen-1", "agent_browser_open", { content: [{ type: "text", text: siblingShot }] });
    tracker.note("gen-1", "agent_browser_screenshot", { content: [{ type: "text", text: allowedShot }] });
    tracker.note("gen-1", "agent_browser_screenshot", { content: [{ type: "text", text: symlinkToSecret }] });

    const saved = await saveBotAttachment({
      path: allowedShot,
      name: "Cart proof.png",
      roots: [workDir],
      allowedFiles: tracker.allowed("gen-1"),
    });
    expect(saved.attachment).toMatchObject({ kind: "image", mime: "image/png", name: "Cart proof.png" });
    expect(saved.bytes).toBe(PNG.byteLength);

    await expect(saveBotAttachment({
      path: siblingShot,
      roots: [workDir],
      allowedFiles: tracker.allowed("gen-1"),
    })).rejects.toMatchObject({ status: 403 });

    await expect(saveBotAttachment({
      path: symlinkToSecret,
      roots: [workDir],
      allowedFiles: tracker.allowed("gen-1"),
    })).rejects.toMatchObject({ status: 403 });

    tracker.endTurn("gen-1");
    expect(tracker.allowed("gen-1")).toBeUndefined();
    await expect(saveBotAttachment({
      path: allowedShot,
      roots: [workDir],
      allowedFiles: tracker.allowed("gen-1"),
    })).rejects.toMatchObject({ status: 403 });
  });

  it("saves Chrome agent_browser_screenshot to disk and reports its path only when one chat is on", async () => {
    const savedCalls: string[] = [];
    const tab = {
      id: "t1",
      page: {
        url: () => "https://example.com/cart",
        title: () => "Cart",
        bringToFront: async () => {},
        dialogs: { pending: null },
        screenshot: async () => ({ data: PNG, width: 1280, height: 720, scale: 1, region: { x: 0, y: 0, width: 1280, height: 720 } }),
      },
    };
    const context = {
      control: { agent: async (_tab: unknown, run: () => Promise<unknown>) => run() },
      tabs: { get: () => tab, list: () => [tab] },
      browser: { refreshTargets: async () => {} },
      deadline: Date.now() + 10_000,
      active: () => tab,
      openTab: async () => tab,
      closeTab: async () => {},
      closeBrowser: async () => {},
      pointer: () => undefined,
      paused: async (_tab: unknown, work: () => Promise<unknown>) => work(),
      health: () => null,
      secretOnPage: async () => false,
      saveScreenshot: (_data: Buffer, url: string) => {
        const path = `/tmp/data/browser/screenshots/shot-${savedCalls.length}.png`;
        savedCalls.push(url);
        return path;
      },
      downloads: () => [],
    } as unknown as ToolContext;

    delete process.env[ONE_CHAT_ENV];
    const off = await executeTool(context, { name: "agent_browser_screenshot", input: {} });
    expect(savedCalls).toEqual([]);
    expect((off.content[0] as { text: string }).text).not.toContain("Screenshot saved at");

    process.env[ONE_CHAT_ENV] = "1";
    const on = await executeTool(context, { name: "agent_browser_screenshot", input: {} });
    expect(savedCalls).toEqual(["https://example.com/cart"]);
    expect((on.content[0] as { text: string }).text).toContain("Screenshot saved at /tmp/data/browser/screenshots/shot-0.png");
  });
});
