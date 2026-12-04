import { utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { capturePrompt } from "./memory-capture.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { CAPTURE_TOPIC_NOTES_MAX_CHARS, topicsWithNotes } from "./personal-capture-topics.ts";
import { memoryTopicIndex, workspaceDir, writeMemoryTopic } from "./workspace.ts";

let bot: string;
const saved = process.env[ONE_CHAT_ENV];

beforeEach(() => {
  bot = `test-bot-${Math.random().toString(36).slice(2, 10)}`;
  process.env[ONE_CHAT_ENV] = "1";
});
afterEach(() => { if (saved === undefined) delete process.env[ONE_CHAT_ENV]; else process.env[ONE_CHAT_ENV] = saved; });

const topic = (name: string, body: string, ageSeconds: number) => {
  writeMemoryTopic(bot, name, `---\ntitle: ${name}\naliases: [x]\n---\n\n${body}\n`);
  const at = Date.now() / 1000 - ageSeconds;
  utimesSync(join(workspaceDir(bot), "memory", name), at, at);
};

describe("topicsWithNotes", () => {
  it("puts what the topic files say into the capture prompt, newest file first", () => {
    topic("pluto.md", "- Mega Fitria: product manager for KKI.", 60);
    topic("rsf.md", "- RSF demo is on Tuesday.", 10);
    const prompt = capturePrompt({ botName: "Chloe", turns: [{ person: "Mega is the PM for KKI", bot: "Noted." }], notebook: "", today: "2026-12-04", topics: topicsWithNotes(bot, memoryTopicIndex(bot)) });
    expect(prompt).toContain("Mega Fitria: product manager for KKI.");
    expect(prompt.indexOf("### memory/rsf.md")).toBeLessThan(prompt.indexOf("### memory/pluto.md"));
    expect(prompt).not.toContain("aliases: [x]\n---\n\n- Mega");
  });

  it("stops at the character cap", () => {
    topic("big.md", `- ${"a".repeat(CAPTURE_TOPIC_NOTES_MAX_CHARS * 2)}`, 10);
    topic("old.md", "- an older fact", 60);
    const index = memoryTopicIndex(bot);
    const notes = topicsWithNotes(bot, index).slice(index.length);
    expect(notes.length).toBeLessThan(CAPTURE_TOPIC_NOTES_MAX_CHARS + 200);
    expect(notes).not.toContain("an older fact");
  });

  it("leaves the topic list as it was without one chat, or with no topic files", () => {
    expect(topicsWithNotes(bot, "")).toBe("");
    topic("pluto.md", "- a fact", 10);
    delete process.env[ONE_CHAT_ENV];
    expect(topicsWithNotes(bot, "index")).toBe("index");
  });
});
