// The real server with one chat and the fake Claude Code, as in warm-summary.e2e.test.ts: after an idle summary the
// context meter's reading is gone until the next turn reports, and the chat shows the compaction row.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { readRegistry } from "./testing/registry.ts";

const COMPACT_MS = 1_000;

it("an idle summary drops the context reading and leaves the compaction row; the next turn reads it again", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-context-reset-e2e-"));
  const prompts = join(scratch, "prompts.jsonl");
  writeFileSync(prompts, "");
  const session = await launchVerificationServer({
    ...process.env, FAKE_CLAUDE_VERSION: "2.1.312", FAKE_CLAUDE_TOOL_CALLS: "[]", FAKE_CLAUDE_PROMPTS: prompts,
    FAKE_CLAUDE_CONTEXT_GROWTH: "110000:20000", FAKE_CLAUDE_CONTEXT_STATE: join(scratch, "context"), FAKE_CLAUDE_AUTOCOMPACT_AT: "162000",
    FAKE_CLAUDE_COMPACT_MS: String(COMPACT_MS), FAKE_CLAUDE_COMPACT_DUMP: join(scratch, "compact.json"), OMB_WARM_SUMMARY_TIME_SCALE: "0.01",
  }, undefined, undefined, undefined, undefined, { scripted: false, oneChat: true });
  try {
    const url = session.info.url;
    const cli = (...args: string[]) => runControlOmb(args, { env: { OPENMAUSBOT_URL: url } }) as Promise<any>;
    const bot = (await cli("new-bot", "--name", "Context reset probe")).bot;
    const thread = bot.activeTaskId as string;
    await cli("set-model", "--bot", bot.id, "--instance", "claude", "--model", "claude-opus-5-5");
    const task = () => readRegistry(session.info.dataDir).bots.find((b: any) => b.id === bot.id).tasks.find((t: any) => t.threadId === thread);
    const send = async (text: string) => {
      await cli("send", "--bot", bot.id, "--task", thread, "--text", text);
      expect((await cli("wait", "--bot", bot.id, "--task", thread, "--timeout", "60")).status).toBe("settled");
    };
    for (const text of ["MSG-1 build the landing page", "MSG-2 make the title bold", "MSG-3 and the subtitle"]) await send(text);
    expect(task().usage.context.tokens).toBeGreaterThan(100_000);
    const before = task().resumeCursors.claude;

    await expect.poll(() => task().resumeCursors.claude, { timeout: 20_000, interval: 250 }).not.toBe(before);
    await expect.poll(() => task().usage.context, { timeout: 5_000, interval: 100 }).toBeUndefined();
    expect(task().usage.turns).toBe(3);
    const rows = (await request(`/api/threads/${thread}/messages?limit=200`, {}, url) as any).messages as any[];
    expect(rows.some((m) => m.kind === "compaction" && m.engineCompaction === true)).toBe(true);
    expect(rows.some((m) => m.kind === "activity" && /while it was idle/.test(m.tool?.name ?? ""))).toBe(false);

    await send("MSG-4 what changed?");
    expect(task().usage.context.tokens).toBeGreaterThan(0);
  } finally {
    await session.close();
    await removeTempDir(scratch);
  }
}, 120_000);
