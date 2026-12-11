import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";

it("lets a bot with one chat react to the person's message instead of writing an acknowledgment", async () => {
  const session = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted: true, oneChat: true });
  const cli = (...args: string[]) => runControlOmb(args, { env: { OPENMAUSBOT_URL: session.info.url } }) as Promise<any>;
  const api = (path: string, body?: unknown, method = "POST") =>
    request(path, body === undefined ? {} : { method, body: JSON.stringify(body) }, session.info.url) as Promise<any>;
  try {
    const mira = (await cli("new-bot", "--name", "Mira")).bot;
    const planPath = join(session.info.dataDir, "room-plan.json");
    writeFileSync(planPath, JSON.stringify({
      [mira.id]: { script: [
        { key: "THANKS", match: ["okay thanks"], steps: [{ tool: "react", arguments: { emoji: "👍" }, expectError: false }], reply: "" },
        { key: "QUOTE", match: ["second line"], steps: [
          { tool: "react", arguments: { emoji: "❤️", quote: "First Line" }, expectError: false },
          { tool: "react", arguments: { emoji: "🎉", quote: "never said this" }, expectError: true },
          { tool: "react", arguments: { emoji: "🤖" }, expectError: true },
        ], reply: "Both noted." },
      ] },
    }));
    const evidence = (): any[] => existsSync(`${planPath}.evidence.jsonl`)
      ? readFileSync(`${planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    const turn = (key: string) => evidence().find((entry) => entry.planKey === key);
    const messages = async () => (await api(`/api/threads/${mira.activeTaskId}/messages`)).messages as any[];

    await cli("send", "--bot", mira.id, "--task", mira.activeTaskId, "--text", "okay thanks");
    await expect.poll(() => Boolean(turn("THANKS")), { timeout: 30_000 }).toBe(true);
    const thanks = turn("THANKS");
    expect(JSON.stringify(thanks.evidence[0])).toContain("\"react\"");
    expect(thanks.system).toContain("react to it with the react tool and write nothing");
    await expect.poll(async () => (await messages()).find((message) => message.text === "okay thanks")?.reactions, { timeout: 10_000 })
      .toEqual([{ emoji: "👍", by: mira.id, name: "Mira", at: expect.any(Number) }]);
    await expect.poll(async () => ((await api("/api/notifications", undefined, "GET")).notifications ?? []).map((note: any) => note.body), { timeout: 10_000 })
      .toContain("Reacted 👍 to “okay thanks”");
    const afterThanks = (await messages()).slice((await messages()).findIndex((message) => message.text === "okay thanks") + 1);
    expect(afterThanks.filter((message) => message.role === "bot" && message.kind === "text" && message.text?.trim())).toEqual([]);

    await cli("send", "--bot", mira.id, "--task", mira.activeTaskId, "--text", "first line about the invoice");
    await cli("send", "--bot", mira.id, "--task", mira.activeTaskId, "--text", "second line");
    await expect.poll(() => Boolean(turn("QUOTE")), { timeout: 30_000 }).toBe(true);
    const all = await messages();
    expect(all.find((message) => message.text === "first line about the invoice")?.reactions).toEqual([expect.objectContaining({ emoji: "❤️", by: mira.id })]);
    expect(all.find((message) => message.text === "okay thanks")?.reactions).toEqual([expect.objectContaining({ emoji: "👍", by: mira.id })]);
    const errors = turn("QUOTE").evidence.filter((entry: any) => entry.step?.expectError).map((entry: any) => JSON.stringify(entry.response));
    expect(errors[0]).toContain("contains that quote");
    expect(errors[1]).toContain("emoji must be one of");
  } finally {
    await session.close();
  }
}, 120_000);
