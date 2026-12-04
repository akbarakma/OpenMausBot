import { readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { oneChatOn, PERSONAL_SETTINGS_FILE } from "./one-chat.ts";
import type { RequestAuth } from "./request-auth.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";
import { createWarmSummary, type WarmSummaryDeps, type WarmSummaryTarget } from "./warm-summary.ts";

// "Rest after 3 hours": a Claude chat's prompt cache is kept warm for 3 hours after each turn, and a long chat nobody
// came back to is summarized just before that warm time ends, instead of 3 minutes after the turn.

export const REST_WINDOW_MS = 3 * 60 * 60_000;
/** The summary starts this long before keep-warm's window ends: its last ping was under 50 minutes before, so the cache
 * still has at least 10 minutes, and the summary (about 40 s) reads it instead of re-writing it. */
export const REST_LEAD_MS = 60_000;
/** Without a keep-warm window (an engine it cannot ping, the spend limit), the cache lives an hour from the turn. */
export const REST_UNWARMED_MS = 45 * 60_000;
const REST_KEY = "restAfter3h";

function readPersonal(dataDir: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dataDir, PERSONAL_SETTINGS_FILE), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function restOn(dataDir: string = DATA_DIR): boolean {
  return oneChatOn() && readPersonal(dataDir)[REST_KEY] === true;
}

export function saveRest(on: boolean, dataDir: string = DATA_DIR): void {
  writeFileAtomic(join(dataDir, PERSONAL_SETTINGS_FILE), `${JSON.stringify({ ...readPersonal(dataDir), [REST_KEY]: on }, null, 2)}\n`, { mode: 0o600 });
}

/** Keep-warm's window for a bot: 3 hours while the switch is on, unless the bot itself turns keep-warm off. */
export function restWindowMs(botKeepWarm: boolean | undefined, upstream: number | null): number | null {
  if (!restOn()) return upstream;
  return botKeepWarm === false ? null : REST_WINDOW_MS;
}

/** `GET` and `PUT /api/personal/rest` with `{ "on": boolean }`; the owner only. */
export function restRoutes(deps: { owner(auth: RequestAuth): boolean; changed(): void }): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/personal/rest" || !oneChatOn()) return PASS;
    if (method === "GET") return json(res, 200, { on: restOn() });
    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    if (!deps.owner(auth)) return json(res, 403, { error: "Only this place's owner can change Rest after 3 hours." });
    const body: unknown = await readBody(req);
    const on = body && typeof body === "object" ? (body as { on?: unknown }).on : undefined;
    if (typeof on !== "boolean") return json(res, 400, { error: "on must be true or false" });
    try {
      saveRest(on);
    } catch (error) {
      return json(res, 500, { error: `The setting could not be saved: ${error instanceof Error ? error.message : String(error)}` });
    }
    deps.changed();
    return json(res, 200, { on: restOn() });
  };
}

interface Pending {
  target: WarmSummaryTarget;
  timer: { cancel(): void };
}

/**
 * Upstream's warm summary, with its idle summary moved while the switch is on: a conversation near the engine's own
 * compaction point is still summarized at once (`soon` or `ahead`), and any other long one only just before its warm
 * time ends. Off, it is upstream's unchanged.
 */
export function createRestWarmSummary(deps: WarmSummaryDeps, keepWarmUntil: (threadId: string) => number | undefined, on: () => boolean = restOn) {
  const pending = new Map<string, Pending>();
  let forcing: string | null = null;
  const cancel = (threadId: string) => {
    pending.get(threadId)?.timer.cancel();
    pending.delete(threadId);
  };
  const warm = createWarmSummary({
    ...deps,
    plan: (target, contextTokens) => {
      const upstream = deps.plan(target, contextTokens);
      if (forcing === target.threadId) return upstream?.way === "native" ? { ...upstream, ahead: true } : null;
      cancel(target.threadId);
      if (!on() || !upstream || upstream.way !== "native" || upstream.soon || upstream.ahead) return upstream;
      const until = keepWarmUntil(target.threadId);
      const now = deps.now();
      const delay = Math.max(1_000, until !== undefined ? until - REST_LEAD_MS - now : REST_UNWARMED_MS);
      const timer = deps.after(delay, () => {
        pending.delete(target.threadId);
        if (!on()) return deps.log?.(`rest summary ${target.threadId}: skipped: the switch is off`);
        if (until !== undefined && keepWarmUntil(target.threadId) !== until) return deps.log?.(`rest summary ${target.threadId}: skipped: keep-warm stopped early`);
        forcing = target.threadId;
        try { warm.turnCompleted(target, { ok: true, contextTokens }); } finally { forcing = null; }
      });
      pending.set(target.threadId, { target, timer });
      deps.log?.(`rest summary ${target.threadId}: due in ${Math.round(delay / 60_000)} min`);
      return null;
    },
  });
  return {
    ...warm,
    turnStarted(threadId: string): void { cancel(threadId); warm.turnStarted(threadId); },
    forget(threadId: string): void { cancel(threadId); warm.forget(threadId); },
    forgetBot(botId: string): void {
      for (const [threadId, p] of pending) if (p.target.botId === botId) cancel(threadId);
      warm.forgetBot(botId);
    },
    dispose(): void {
      for (const threadId of pending.keys()) cancel(threadId);
      warm.dispose();
    },
  };
}
