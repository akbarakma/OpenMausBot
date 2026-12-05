import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

import { json, readBody } from "./harness/http.ts";
import { applyReplacements, DICTATION_PATH, DICTIONARY_FILE, dictationRoutes, readDictionary } from "./personal-dictation.ts";
import type { RequestAuth } from "./request-auth.ts";
import { dispatchRoutes } from "./routes/table.ts";
import { createUpgrades } from "./routes/upgrades.ts";

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const SHELL: RequestAuth = { kind: "loopback", scopes: ["client"], trust: "service" };

type Upstream = {
  url: string;
  starts: unknown[];
  liveAudio: Buffer[];
  files: FormData[];
  /** What the fake does on the live route: answer at stop, refuse at once, or drop the socket after the first audio. */
  mode: "answer" | "refuse" | "drop";
};

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function fakeWispr(mode: Upstream["mode"]): Promise<Upstream> {
  const up: Upstream = { url: "", starts: [], liveAudio: [], files: [], mode };
  const sockets = new WebSocketServer({ noServer: true });
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer wsk_test") return res.writeHead(401).end();
    const form = await new Request("http://x", { method: "POST", headers: { "content-type": req.headers["content-type"] ?? "" }, body: req, duplex: "half" } as RequestInit).formData();
    up.files.push(form);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "from the file route" }));
  });
  server.on("upgrade", (req, socket, head) => {
    if (req.headers.authorization !== "Bearer wsk_test") {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          up.liveAudio.push(Buffer.from(data as Buffer));
          if (up.mode === "drop") ws.terminate();
          return;
        }
        const message = JSON.parse(data.toString()) as { type: string };
        if (message.type === "start") {
          up.starts.push(message);
          if (up.mode === "refuse") ws.send(JSON.stringify({ type: "error", code: "quota_exceeded", message: "Every account is at its weekly limit" }));
        }
        if (message.type === "stop" && up.mode === "answer") {
          ws.send(JSON.stringify({ type: "transcript", text: "ask cloud about tail scale", raw: "", language: "en", account: "a" }));
          ws.close();
        }
      });
    });
  });
  up.url = await listen(server);
  return up;
}

async function mausbot({ upstream, auth = OWNER, token = "wsk_test", dictionary }: { upstream: Upstream; auth?: RequestAuth; token?: string; dictionary?: unknown }) {
  vi.stubEnv("OMB_ONE_CHAT", "1");
  const dataDir = mkdtempSync(join(tmpdir(), "omb-dictation-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  if (dictionary !== undefined) writeFileSync(join(dataDir, DICTIONARY_FILE), JSON.stringify(dictionary));
  const upgrades = createUpgrades();
  const route = dictationRoutes({ upgrades, dataDir, env: { OMB_WISPR_URL: upstream.url, ...(token ? { OMB_WISPR_TOKEN: token } : {}) } });
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!await dispatchRoutes([route], { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody })) json(res, 404, { error: "no route" });
  };
  const server = createServer((req, res) => void handle(req, res));
  upgrades.attach(server, handle);
  cleanups.push(() => upgrades.close());
  return await listen(server);
}

/** Streams `packets` the way a client does, then stop, and resolves with the one answer. */
function dictate(base: string, packets: Buffer[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}${DICTATION_PATH}`);
    let answer: unknown = null;
    ws.on("open", () => {
      for (const packet of packets) ws.send(packet);
      ws.send(JSON.stringify({ type: "stop" }));
    });
    ws.on("message", (data) => { answer = JSON.parse(data.toString()); });
    ws.on("close", () => resolve(answer));
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("error", reject);
  });
}

const DICTIONARY = [{ word: "Tailscale" }, { word: "tail scale", replacement: "Tailscale" }, { word: "cloud", replacement: "claude" }];
const PCM = [Buffer.alloc(3200, 1), Buffer.alloc(3200, 2)];

describe("dictation relay", () => {
  it("streams to the live route with Orebyte's request and applies the dictionary to the answer", async () => {
    const upstream = await fakeWispr("answer");
    const base = await mausbot({ upstream, dictionary: DICTIONARY });

    expect(await dictate(base, PCM)).toEqual({ type: "transcript", text: "ask claude about Tailscale" });
    expect(upstream.starts).toEqual([{
      type: "start", cleanup: "light", style: "formal", language: "",
      keyterms: ["Tailscale", "tail scale", "cloud"], app: { name: "MausBot", bundleId: "com.akbarakma.mausbot" },
    }]);
    expect(Buffer.concat(upstream.liveAudio)).toEqual(Buffer.concat(PCM));
    expect(upstream.files).toHaveLength(0);
  });

  it("sends everything recorded through the file route when the live socket breaks", async () => {
    const upstream = await fakeWispr("drop");
    const base = await mausbot({ upstream, dictionary: DICTIONARY });

    expect(await dictate(base, PCM)).toEqual({ type: "transcript", text: "from the file route" });
    const form = upstream.files[0]!;
    const file = form.get("file") as Blob;
    expect(file.size).toBe(44 + 6400);
    expect(form.getAll("keyterms")).toEqual(["Tailscale", "tail scale", "cloud"]);
    expect(form.get("cleanup")).toBe("light");
  });

  it("passes a refusal on without retrying it", async () => {
    const upstream = await fakeWispr("refuse");
    const base = await mausbot({ upstream });

    expect(await dictate(base, PCM)).toEqual({ type: "error", code: "quota_exceeded", message: "Every account is at its weekly limit" });
    expect(upstream.files).toHaveLength(0);
  });

  it("answers a refused token as an error, not a file retry", async () => {
    const upstream = await fakeWispr("answer");
    const base = await mausbot({ upstream, token: "wsk_wrong" });

    expect(await dictate(base, PCM)).toMatchObject({ type: "error", code: "invalid_api_key" });
    expect(upstream.files).toHaveLength(0);
  });

  it("answers an empty recording without calling Wispr Free", async () => {
    const upstream = await fakeWispr("answer");
    const base = await mausbot({ upstream });

    expect(await dictate(base, [])).toEqual({ type: "transcript", text: "" });
  });

  it("says whether dictation is set up, and turns a bot's shell away", async () => {
    const upstream = await fakeWispr("answer");
    expect(await (await fetch(`${await mausbot({ upstream })}${DICTATION_PATH}`)).json()).toEqual({ available: true });
    expect(await (await fetch(`${await mausbot({ upstream, token: "" })}${DICTATION_PATH}`)).json()).toEqual({ available: false });
    expect(await dictate(await mausbot({ upstream, auth: SHELL }), PCM)).toEqual({ status: 403 });
  });
});

describe("dictionary", () => {
  it("replaces whole words only, case-insensitively, as Orebyte does", () => {
    const entries = [{ word: "cloud", replacement: "claude" }, { word: "end dot", replacement: "." }, { word: "Kaki", replacement: "KKI" }];
    expect(applyReplacements(entries, "Cloud said clouds; end  dot. kaki")).toBe("claude said clouds; .. KKI");
  });

  it("skips a malformed file or entry instead of failing the recording", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-dictionary-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    expect(readDictionary(dir)).toEqual([]);
    writeFileSync(join(dir, DICTIONARY_FILE), JSON.stringify([{ word: "mb-0" }, { word: "" }, { nope: 1 }]));
    expect(readDictionary(dir)).toEqual([{ word: "mb-0" }]);
    writeFileSync(join(dir, DICTIONARY_FILE), "{");
    expect(readDictionary(dir)).toEqual([]);
  });
});
