// Nothing here reaches a real browser, the user's data or port 8799.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function makeFakeAgentBrowser(dir: string, shotPath: string): string {
  const scriptPath = join(dir, "agent-browser-mcp.mjs");
  writeFileSync(scriptPath, `
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const PNG = Buffer.from(${JSON.stringify(ONE_PIXEL_PNG)}, "base64");
const SHOT = ${JSON.stringify(shotPath)};
const args = process.argv.slice(2);
if (args[0] === "session" && args[1] === "list") {
  process.stdout.write(JSON.stringify({ success: true, data: { sessions: [] } }));
  process.exit(0);
}
if (args[0] !== "mcp") process.exit(0);
const rl = createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    return send({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake-ab", version: "0.1" } } });
  }
  if (req.method === "tools/list") {
    return send({ jsonrpc: "2.0", id: req.id, result: { tools: [
      { name: "agent_browser_screenshot", description: "Take screenshot", inputSchema: { type: "object", properties: {} } },
    ] } });
  }
  if (req.method === "tools/call" && req.params?.name === "agent_browser_screenshot") {
    writeFileSync(SHOT, PNG);
    return send({ jsonrpc: "2.0", id: req.id, result: { content: [
      { type: "text", text: SHOT },
      { type: "image", data: ${JSON.stringify(ONE_PIXEL_PNG)}, mimeType: "image/png" },
    ] } });
  }
  if (req.id !== undefined) send({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: "ok" }] } });
});
`);
  const binaryPath = join(dir, "agent-browser");
  writeFileSync(binaryPath, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`, { mode: 0o755 });
  return binaryPath;
}

it.skipIf(process.platform === "win32")("stops browser auto-screen, lets attach_file send dot-folder browser screenshots directly, and parks them on the reply bubble", async () => {
  const tools = mkdtempSync(join(tmpdir(), "omb-browser-media-e2e-"));
  const hiddenShots = join(tools, ".agent-browser", "tmp", "screenshots");
  mkdirSync(hiddenShots, { recursive: true });
  const shotPath = join(hiddenShots, "screenshot-live.png");
  const siblingPath = join(hiddenShots, "screenshot-forbidden.png");
  writeFileSync(siblingPath, Buffer.from(ONE_PIXEL_PNG, "base64"));
  const binaryPath = makeFakeAgentBrowser(tools, shotPath);

  const fixture = await launchVerificationServer({}, undefined, undefined, { binaryPath, executablePath: join(tools, "chrome") }, undefined, { scripted: true, oneChat: true });
  const url = fixture.info.url;
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, {
      method, headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    expect((await api("PATCH", "/api/config", { features: { browser: true } })).status).toBe(200);
    const bot = (await api("POST", "/api/bots", { name: "Scout" })).body.bot;
    expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "browser" })).status).toBe(200);

    const extraPng = join(fixture.info.dataDir, "workspaces", bot.id, "receipt.png");
    mkdirSync(join(fixture.info.dataDir, "workspaces", bot.id), { recursive: true });
    writeFileSync(extraPng, Buffer.from(ONE_PIXEL_PNG, "base64"));

    const planPath = join(fixture.info.dataDir, "room-plan.json");
    writeFileSync(planPath, JSON.stringify({
      [bot.id]: {
        script: [
          {
            key: "PRIVATE_LOOK",
            match: ["just check quietly"],
            steps: [{ server: "browser", tool: "agent_browser_screenshot", arguments: {} }],
            reply: "Checked privately, no image needed.",
          },
          {
            key: "SEND_PROOF",
            match: ["send proof"],
            steps: [
              { server: "browser", tool: "agent_browser_screenshot", arguments: {}, capture: { shot: "(.+\\.png)" } },
              { tool: "attach_file", arguments: { path: "{{shot}}", name: "Checkout proof.png" } },
              { tool: "attach_file", arguments: { path: siblingPath }, expectError: true },
              { tool: "attach_file", arguments: { path: extraPng, name: "Receipt.png" } },
            ],
            reply: "Here are both visuals.",
          },
        ],
      },
    }));

    const evidence = (): any[] => existsSync(`${planPath}.evidence.jsonl`)
      ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    const messages = async () => (await api("GET", `/api/threads/${bot.threadId}/messages`)).body.messages as any[];

    await runControlOmb(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "just check quietly", "--url", url]);
    await expect.poll(() => evidence().some((entry) => entry.planKey === "PRIVATE_LOOK"), { timeout: 25_000 }).toBe(true);
    const lookTurn = evidence().find((entry) => entry.planKey === "PRIVATE_LOOK");
    expect(lookTurn.system).toContain("Screenshots from agent_browser_screenshot are private to you");
    expect(lookTurn.system).toContain("Images you inspect with Read are private to you");
    const toolsList = lookTurn.evidence[0]?.result?.tools as Array<{ name: string; _meta?: Record<string, unknown> }>;
    expect(toolsList.find((tool) => tool.name === "attach_file")?._meta).toBeUndefined();

    await expect.poll(async () => (await messages()).some((m) => m.text === "Checked privately, no image needed."), { timeout: 10_000 }).toBe(true);
    const afterLook = await messages();
    expect(afterLook.filter((m) => m.kind === "screen")).toEqual([]);
    expect(afterLook.find((m) => m.text === "Checked privately, no image needed.")?.attachments ?? []).toEqual([]);

    await runControlOmb(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "send proof", "--url", url]);
    await expect.poll(() => evidence().some((entry) => entry.planKey === "SEND_PROOF"), { timeout: 25_000 }).toBe(true);
    const proofTurn = evidence().find((entry) => entry.planKey === "SEND_PROOF");
    const attachCalls = proofTurn.evidence.filter((entry: any) => entry.step?.tool === "attach_file");
    expect(attachCalls).toHaveLength(3);
    expect(attachCalls[0].response.result.content[0].text).toContain("It will appear with your reply.");
    expect(attachCalls[1].response.result.isError).toBe(true);
    expect(attachCalls[2].response.result.content[0].text).toContain("It will appear with your reply.");

    await expect.poll(async () => (await messages()).find((m) => m.text === "Here are both visuals.")?.attachments?.length, { timeout: 10_000 }).toBe(2);
    const all = await messages();
    expect(all.filter((m) => m.kind === "screen")).toEqual([]);
    // No separate empty-text attachment bubbles were appended above the reply.
    expect(all.filter((m) => m.role === "bot" && m.kind === "text" && !m.text && (m.attachments?.length ?? 0) > 0)).toEqual([]);
    const proofReply = all.find((m) => m.text === "Here are both visuals.");
    expect(proofReply.attachments.map((file: any) => file.name)).toEqual(["Checkout proof.png", "Receipt.png"]);
  } finally {
    await fixture.close();
    await removeTempDir(tools);
  }
}, 120_000);

it("drops fromTool images from Read/browser tool results only when one chat is on", async () => {
  const toolCalls = JSON.stringify([
    {
      name: "Read",
      input: { file_path: "/tmp/private-check.png" },
      output: [{ type: "image", source: { type: "base64", media_type: "image/png", data: ONE_PIXEL_PNG } }],
    },
  ]);
  const env = { FAKE_CLAUDE_TOOL_CALLS: toolCalls, FAKE_CLAUDE_REPLIES: JSON.stringify(["Inspected privately."]) };

  const runWith = async (oneChat: boolean) => {
    const fixture = await launchVerificationServer(env, undefined, undefined, undefined, undefined, { scripted: false, oneChat });
    const url = fixture.info.url;
    const api = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(url + path, {
        method, headers: { "content-type": "application/json", origin: url },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() as any };
    };
    try {
      const bot = (await api("POST", "/api/bots", { name: "Reader" })).body.bot;
      await runControlOmb(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "Inspect this.", "--url", url]);
      const reply = async () => ((await api("GET", `/api/threads/${bot.threadId}/messages`)).body.messages as any[])
        .find((m) => m.role === "bot" && m.kind === "text" && m.text === "Inspected privately.");
      await expect.poll(async () => Boolean(await reply()), { timeout: 20_000 }).toBe(true);
      return (await reply())?.attachments ?? [];
    } finally {
      await fixture.close();
    }
  };

  expect(await runWith(true)).toEqual([]);
  const upstream = await runWith(false);
  expect(upstream).toHaveLength(1);
  expect(upstream[0]).toMatchObject({ kind: "image", fromTool: true });
}, 120_000);
