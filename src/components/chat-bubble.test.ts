import { expect, it } from "vitest";

import type { Message } from "@/state/store";
import { quietRow } from "./chat-bubble";

const compaction = { summary: "The user wants X.", firstKeptId: "", foldedThroughId: "old", tokensBefore: 1, by: "harness" as const };
const row = (extra: Partial<Message>): Message => ({ id: "c", role: "bot", kind: "compaction", at: 1, ...extra });

it("shows a compaction only while tool calls are on, whoever compacted", () => {
  for (const message of [row({ engineCompaction: true }), row({ compaction })]) {
    expect(quietRow(message, false)).toBe(true);
    expect(quietRow(message, true)).toBe(false);
  }
});

it("always shows a Fresh start divider, which marks where the bot's memory was cut", () => {
  expect(quietRow(row({ compaction: { ...compaction, fresh: true } }), false)).toBe(false);
});
