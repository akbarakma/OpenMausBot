import { readFileSync } from "node:fs";
import { join } from "node:path";

import WebSocket, { WebSocketServer, type RawData } from "ws";
import { z } from "zod";

import { DATA_DIR } from "./config.ts";
import { oneChatOn } from "./one-chat.ts";
import { isSameOrigin } from "./request-auth.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";
import type { Upgrades } from "./routes/upgrades.ts";

// Live dictation for the fork's apps. A client streams 16 kHz mono 16-bit PCM here, sends {"type":"stop"}, and gets one
// {"type":"transcript","text"} or {"type":"error","code","message"} before the socket closes. The audio goes on to a
// Wispr Free server's live route, the same protocol Orebyte streams, so its token never leaves this machine.

export const DICTATION_PATH = "/api/personal/dictation";
export const DICTIONARY_FILE = "dictation-dictionary.json";

const SAMPLE_RATE = 16_000;
/** Wispr Free's file route takes 32 MB, so a recording the live route drops can still go as one WAV. */
const MAX_AUDIO_BYTES = 32 * 1024 * 1024 - 44;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const KEYTERMS_MAX = 200;
const LIVE_ANSWER_MS = 60_000;
const FILE_ANSWER_MS = 120_000;
/** Orebyte's defaults: light cleanup, formal style, automatic language. */
const REQUEST = { cleanup: "light", style: "formal", language: "" } as const;
const APP = { name: "MausBot", bundleId: "com.akbarakma.mausbot" } as const;

const entrySchema = z.object({ word: z.string().trim().min(1), replacement: z.string().optional() });
export type DictionaryEntry = z.infer<typeof entrySchema>;

const answerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("transcript"), text: z.string() }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string().default("") }),
]);
type Answer = { type: "transcript"; text: string } | { type: "error"; code: string; message: string };

const fileAnswerSchema = z.union([
  z.object({ text: z.string() }),
  z.object({ error: z.object({ code: z.string(), message: z.string().default("") }) }),
]);

type Wispr = { http: string; ws: string; token: string };

export function wisprServer(env: NodeJS.ProcessEnv = process.env): Wispr | null {
  const token = env.OMB_WISPR_TOKEN?.trim();
  if (!token) return null;
  const http = (env.OMB_WISPR_URL?.trim() || "http://127.0.0.1:3011").replace(/\/+$/, "");
  return { http, ws: http.replace(/^http/, "ws"), token };
}

export function readDictionary(dataDir: string = DATA_DIR): DictionaryEntry[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dataDir, DICTIONARY_FILE), "utf8"));
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const entry = entrySchema.safeParse(item);
    return entry.success ? [entry.data] : [];
  });
}

/** Orebyte's `DictationText.apply`: each heard word is replaced whole, case-insensitively, with spaces matching any run of space. */
export function applyReplacements(entries: readonly DictionaryEntry[], text: string): string {
  let result = text;
  for (const { word, replacement } of entries) {
    if (!replacement) continue;
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ +/g, "\\s+");
    const startsWord = /^[\p{L}\p{N}]/u.test(word);
    const endsWord = /[\p{L}\p{N}]$/u.test(word);
    const pattern = new RegExp(`${startsWord ? "(?<![\\p{L}\\p{N}])" : ""}${escaped}${endsWord ? "(?![\\p{L}\\p{N}])" : ""}`, "giu");
    result = result.replace(pattern, () => replacement);
  }
  return result;
}

export function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function parseAnswer(data: RawData): Answer | null {
  try {
    const parsed = answerSchema.safeParse(JSON.parse(data.toString()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function transcribeFile(wispr: Wispr, pcm: Buffer, keyterms: readonly string[], fetchImpl: typeof fetch): Promise<Answer> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav(pcm))], { type: "audio/wav" }), "dictation.wav");
  form.append("cleanup", REQUEST.cleanup);
  form.append("style", REQUEST.style);
  for (const term of keyterms) form.append("keyterms", term);
  try {
    const res = await fetchImpl(`${wispr.http}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${wispr.token}` },
      body: form,
      signal: AbortSignal.timeout(FILE_ANSWER_MS),
    });
    const parsed = fileAnswerSchema.safeParse(await res.json());
    if (!parsed.success) return { type: "error", code: "upstream_error", message: "The speech server sent an unreadable answer." };
    return "text" in parsed.data ? { type: "transcript", text: parsed.data.text } : { type: "error", ...parsed.data.error };
  } catch (error) {
    return { type: "error", code: "upstream_unreachable", message: error instanceof Error ? error.message : String(error) };
  }
}

function clientText(data: RawData): string | null {
  try {
    const parsed = z.object({ type: z.string() }).safeParse(JSON.parse(data.toString()));
    return parsed.success ? parsed.data.type : null;
  } catch {
    return null;
  }
}

/** One recording: the live route while it holds, the file route with everything recorded if it breaks. */
function relay(client: WebSocket, wispr: Wispr, dictionary: readonly DictionaryEntry[], fetchImpl: typeof fetch): void {
  const keyterms = dictionary.slice(0, KEYTERMS_MAX).map((entry) => entry.word);
  const audio: Buffer[] = [];
  let bytes = 0;
  let stopped = false;
  let done = false;
  let liveBroken = false;
  let answerTimer: NodeJS.Timeout | undefined;

  const live = new WebSocket(`${wispr.ws}/v1/dictations`, { headers: { authorization: `Bearer ${wispr.token}` }, perMessageDeflate: false });
  const outbox: Array<string | Buffer> = [JSON.stringify({ type: "start", ...REQUEST, keyterms, app: APP })];
  const toLive = (message: string | Buffer) => {
    if (liveBroken) return;
    if (live.readyState === WebSocket.OPEN) live.send(message);
    else outbox.push(message);
  };

  const finish = (answer: Answer) => {
    if (done) return;
    done = true;
    clearTimeout(answerTimer);
    const final = answer.type === "transcript" ? { type: "transcript", text: applyReplacements(dictionary, answer.text) } : answer;
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(final));
      client.close(1000);
    }
    live.terminate();
  };

  const fallBack = () => {
    if (done || liveBroken) return;
    liveBroken = true;
    live.terminate();
    if (stopped) void transcribeFile(wispr, Buffer.concat(audio), keyterms, fetchImpl).then(finish);
  };

  live.on("open", () => {
    for (const message of outbox.splice(0)) live.send(message);
  });
  live.on("message", (data, isBinary) => {
    if (isBinary || done) return;
    const answer = parseAnswer(data);
    if (answer) finish(answer);
    else fallBack();
  });
  live.on("unexpected-response", (_req, res) => {
    if (res.statusCode === 401) finish({ type: "error", code: "invalid_api_key", message: "The speech server refused MausBot's token." });
    else fallBack();
  });
  live.on("error", fallBack);
  live.on("close", fallBack);

  client.on("message", (data, isBinary) => {
    if (done || stopped) return;
    if (isBinary) {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
      bytes += chunk.length;
      if (bytes > MAX_AUDIO_BYTES) return finish({ type: "error", code: "too_long", message: "The recording is too long." });
      audio.push(chunk);
      toLive(chunk);
      return;
    }
    if (clientText(data) !== "stop") return;
    stopped = true;
    if (bytes === 0) return finish({ type: "transcript", text: "" });
    if (liveBroken) {
      void transcribeFile(wispr, Buffer.concat(audio), keyterms, fetchImpl).then(finish);
      return;
    }
    toLive(JSON.stringify({ type: "stop" }));
    answerTimer = setTimeout(fallBack, LIVE_ANSWER_MS);
  });
  client.on("close", () => {
    if (done) return;
    done = true;
    clearTimeout(answerTimer);
    live.terminate();
  });
  client.on("error", () => client.terminate());
}

export function dictationRoutes(deps: { upgrades: Upgrades; dataDir?: string; env?: NodeJS.ProcessEnv; fetch?: typeof fetch }): RouteHandler {
  const dataDir = deps.dataDir ?? DATA_DIR;
  const fetchImpl = deps.fetch ?? fetch;
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: MAX_MESSAGE_BYTES });
  deps.upgrades.route((path) => path === DICTATION_PATH && oneChatOn());
  return async ({ req, res, path, method, auth, json }) => {
    if (path !== DICTATION_PATH || !oneChatOn()) return PASS;
    res.setHeader("cache-control", "no-store");
    if (method !== "GET") return json(res, 405, { error: "method not allowed" });
    const wispr = wisprServer(deps.env);
    const pending = deps.upgrades.pending(req);
    if (!pending) return json(res, 200, { available: wispr !== null });
    if (!isSameOrigin(req)) return json(res, 403, { error: "forbidden: cross-origin request" });
    // A bot's shell is a service loopback caller; dictation is for people.
    if (auth.kind === "loopback" && auth.trust === "service") return json(res, 403, { error: "forbidden" });
    if (!wispr) return json(res, 503, { error: "Dictation isn't set up on this server." });
    if (pending.socket.destroyed) return;
    pending.release();
    sockets.handleUpgrade(req, pending.socket, pending.head, (ws) => relay(ws, wispr, readDictionary(dataDir), fetchImpl));
  };
}
