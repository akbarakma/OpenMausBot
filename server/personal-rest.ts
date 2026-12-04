import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { oneChatOn, PERSONAL_SETTINGS_FILE } from "./one-chat.ts";
import type { RequestAuth } from "./request-auth.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";
import { createWarmSummary, type WarmSummaryDeps } from "./warm-summary.ts";

// "Summarize before the cache goes cold": keep-warm sends no pings, and a long chat nobody came back to is summarized
// 45 minutes after its last turn, while the hour-long prompt cache of that turn still holds it.

export const REST_SUMMARY_MS = 45 * 60_000;
/** Past this, the cache may be gone and the summary would write the whole chat again. */
export const REST_GIVE_UP_MS = 55 * 60_000;
/** A restored summary waits this long after a restart, so the engines are registered before it runs. */
export const REST_RESTORE_MIN_MS = 30_000;
const PENDING_FILE = "personal-rest-pending.json";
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

/** Keep-warm's window for a bot: none while the switch is on, since the summary replaces the pings. */
export function restWindowMs(upstream: number | null): number | null {
  return restOn() ? null : upstream;
}

/** `GET` and `PUT /api/personal/rest` with `{ "on": boolean }`; the owner only. */
export function restRoutes(deps: { owner(auth: RequestAuth): boolean; changed(): void }): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/personal/rest" || !oneChatOn()) return PASS;
    if (method === "GET") return json(res, 200, { on: restOn() });
    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    if (!deps.owner(auth)) return json(res, 403, { error: "Only this place's owner can change Summarize before the cache goes cold." });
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

const savedSchema = z.array(z.object({
  target: z.object({ threadId: z.string(), botId: z.string(), instanceId: z.string() }),
  contextTokens: z.number().optional(),
  turnEndedAt: z.number(),
}));
type Saved = z.infer<typeof savedSchema>[number];

function loadPending(path: string): Saved[] {
  try {
    const parsed = savedSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/**
 * Upstream's warm summary, with its idle summary moved while the switch is on: a conversation near the engine's own
 * compaction point is still summarized at once (`soon` or `ahead`), and any other long one 45 minutes after its last
 * turn. Pending summaries are saved to the data folder, so a restart keeps them. Off, it is upstream's unchanged.
 */
export function createRestWarmSummary(deps: WarmSummaryDeps, options: { on?: () => boolean; dataDir?: string } = {}) {
  const on = options.on ?? restOn;
  const path = join(options.dataDir ?? DATA_DIR, PENDING_FILE);
  const pending = new Map<string, { saved: Saved; timer: { cancel(): void } }>();
  const forcedTurnEnd = new Map<string, number>();
  let forcing: string | null = null;
  const persist = () => {
    try {
      writeFileAtomic(path, `${JSON.stringify([...pending.values()].map((p) => p.saved))}\n`, { mode: 0o600 });
    } catch (error) {
      deps.log?.(`rest summary: pending summaries could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const cancel = (threadId: string) => {
    forcedTurnEnd.delete(threadId);
    const p = pending.get(threadId);
    if (!p) return;
    p.timer.cancel();
    pending.delete(threadId);
    persist();
  };
  const arm = (saved: Saved, delay: number) => {
    const { target } = saved;
    const timer = deps.after(delay, () => {
      pending.delete(target.threadId);
      persist();
      if (!on()) return deps.log?.(`rest summary ${target.threadId}: skipped: the switch is off`);
      forcedTurnEnd.set(target.threadId, saved.turnEndedAt);
      forcing = target.threadId;
      try {
        warm.turnCompleted(target, { ok: true, contextTokens: saved.contextTokens });
      } finally {
        forcing = null;
      }
    });
    pending.set(target.threadId, { saved, timer });
    persist();
    deps.log?.(`rest summary ${target.threadId}: due in ${Math.round(delay / 60_000)} min`);
  };
  const warm = createWarmSummary({
    ...deps,
    plan: (target, contextTokens) => {
      const upstream = deps.plan(target, contextTokens);
      if (forcing === target.threadId) return upstream?.way === "native" ? { ...upstream, ahead: true } : null;
      cancel(target.threadId);
      if (!on() || !upstream || upstream.way !== "native" || upstream.soon || upstream.ahead) return upstream;
      arm({ target, contextTokens, turnEndedAt: deps.now() }, REST_SUMMARY_MS);
      return null;
    },
    hold: (target) => {
      const turnEndedAt = forcedTurnEnd.get(target.threadId);
      if (turnEndedAt !== undefined && deps.now() - turnEndedAt >= REST_GIVE_UP_MS) return { reason: "the prompt cache has gone cold", retry: false };
      return deps.hold(target);
    },
  });
  const restored = loadPending(path);
  for (const saved of restored) {
    const age = deps.now() - saved.turnEndedAt;
    if (age < REST_GIVE_UP_MS) arm(saved, Math.max(REST_RESTORE_MIN_MS, REST_SUMMARY_MS - age));
    else deps.log?.(`rest summary ${saved.target.threadId}: skipped: the prompt cache went cold during a restart`);
  }
  if (restored.length > 0) persist();
  return {
    ...warm,
    turnStarted(threadId: string): void { cancel(threadId); warm.turnStarted(threadId); },
    forget(threadId: string): void { cancel(threadId); warm.forget(threadId); },
    forgetBot(botId: string): void {
      for (const [threadId, p] of pending) if (p.saved.target.botId === botId) cancel(threadId);
      warm.forgetBot(botId);
    },
    dispose(): void {
      for (const p of pending.values()) p.timer.cancel();
      warm.dispose();
    },
  };
}
