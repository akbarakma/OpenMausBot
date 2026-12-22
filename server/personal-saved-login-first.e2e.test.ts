// Nothing here reaches a real browser, the user's data or port 8799.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";

// The browser stand-in is a shell script.
it.skipIf(process.platform === "win32")("sends a bot with a saved login to fill_login, and asks the person once that failed", async () => {
  const tools = mkdtempSync(join(tmpdir(), "omb-saved-login-first-"));
  const binaryPath = join(tools, "agent-browser");
  writeFileSync(binaryPath, `#!/bin/sh\nif [ "$1" = session ] && [ "$2" = list ]; then printf '{"success":true,"data":{"sessions":[]}}'; fi\nexit 0\n`, { mode: 0o755 });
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
    const bot = (await api("POST", "/api/bots", { name: "Signer" })).body.bot;
    expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "browser" })).status).toBe(200);
    expect((await api("POST", "/api/logins", { site: "example.com", username: "alice@example.com", password: "fake-E2E-Passw0rd!" })).status).toBe(201);
    const ask = { tool: "request_sign_in", arguments: { site: "https://app.example.com/", reason: "The dashboard is behind a login." } };
    const planPath = join(fixture.info.dataDir, "room-plan.json");
    writeFileSync(planPath, JSON.stringify({ [bot.id]: { turns: [
      { steps: [{ ...ask, expectError: true }, { tool: "fill_login", arguments: {}, expectError: true }, ask], reply: "I asked you to sign in." },
    ] } }));
    await runControlOmb(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "Check my dashboard.", "--url", url]);
    const evidencePath = `${planPath}.evidence.jsonl`;
    await expect.poll(() => existsSync(evidencePath), { timeout: 20_000 }).toBe(true);
    const calls = JSON.parse(readFileSync(evidencePath, "utf8").trim().split("\n")[0]!).evidence
      .filter((entry: any) => entry.step?.tool === "request_sign_in").map((entry: any) => entry.response.result);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("you have a saved login for app.example.com") }] });
    expect(calls[1].isError).toBeFalsy();
    const cards = async () => (await api("GET", `/api/threads/${bot.threadId}/messages`)).body.messages.filter((message: any) => message.kind === "signin");
    await expect.poll(async () => (await cards()).length, { timeout: 15_000 }).toBe(1);
  } finally {
    await fixture.close();
    await removeTempDir(tools);
  }
}, 120_000);
