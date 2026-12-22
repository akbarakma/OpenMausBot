import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { oneChatOn, PERSONAL_SETTINGS_FILE } from "./one-chat.ts";
import { saveForks, takeForks } from "./personal-rest-forks.ts";
import type { RequestAuth } from "./request-auth.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";
import { createWarmSummary, type WarmSummaryDeps, type WarmSummaryTarget } from "./warm-summary.ts";

// "Summarize before the cache goes cold": keep-warm sends no pings, and a long chat nobody came back to is summarized
// a chosen number of minutes after its last turn (45 by default), while the hour-long prompt cache of that turn still holds it.

/** Every choice stays under REST_GIVE_UP_MS, so a summary that waits a few minutes for a busy bot still finds the cache. */
export const REST_MINUTES = [5, 10, 15, 20, 30, 45, 50] as const;
export const REST_DEFAULT_MINUTES = 45;
/** Past this, the cache may be gone and the summary would write the whole chat again. */
export const REST_GIVE_UP_MS = 55 * 60_000;
/** A restored or re-timed summary waits at least this long, so the engines are registered before it runs. */
export const REST_RESTORE_MIN_MS = 30_000;
const PENDING_FILE = "personal-rest-pending.json";
const REST_KEY = "restAfter3h";
const MINUTES_KEY = "restSummaryMinutes";

export function isRestMinutes(value: unknown): value is typeof REST_MINUTES[number] {
  return REST_MINUTES.some((minutes) => minutes === value);
}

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

export function restMinutes(dataDir: string = DATA_DIR): number {
  const minutes = readPersonal(dataDir)[MINUTES_KEY];
  return isRestMinutes(minutes) ? minutes : REST_DEFAULT_MINUTES;
}

export function saveRest(change: { on?: boolean; minutes?: number }, dataDir: string = DATA_DIR): void {
  const next = { ...readPersonal(dataDir), ...(change.on === undefined ? {} : { [REST_KEY]: change.on }), ...(change.minutes === undefined ? {} : { [MINUTES_KEY]: change.minutes }) };
  writeFileAtomic(join(dataDir, PERSONAL_SETTINGS_FILE), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

/** Keep-warm's window for a bot: none while the switch is on, since the summary replaces the pings. */
export function restWindowMs(upstream: number | null): number | null {
  return restOn() ? null : upstream;
}

const restBodySchema = z.object({ on: z.boolean().optional(), minutes: z.number().refine(isRestMinutes).optional() })
  .refine((body) => body.on !== undefined || body.minutes !== undefined);

/** `GET` and `PUT /api/personal/rest` with `{ "on"?: boolean, "minutes"?: one of REST_MINUTES }`; the owner only. */
export function restRoutes(deps: { owner(auth: RequestAuth): boolean; changed(): void; dataDir?: string }): RouteHandler {
  const dataDir = deps.dataDir ?? DATA_DIR;
  const state = () => ({ on: restOn(dataDir), minutes: restMinutes(dataDir) });
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/personal/rest" || !oneChatOn()) return PASS;
    if (method === "GET") return json(res, 200, state());
    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    if (!deps.owner(auth)) return json(res, 403, { error: "Only this place's owner can change Summarize before the cache goes cold." });
    const body = restBodySchema.safeParse(await readBody(req));
    if (!body.success) return json(res, 400, { error: `Send on (true or false) or minutes (${REST_MINUTES.join(", ")}).` });
    try {
      saveRest(body.data, dataDir);
    } catch (error) {
      return json(res, 500, { error: `The setting could not be saved: ${error instanceof Error ? error.message : String(error)}` });
    }
    deps.changed();
    return json(res, 200, state());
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
 * compaction point is still summarized at once (`soon` or `ahead`), and any other long one the chosen minutes after its
 * last turn. Pending summaries are saved to the data folder, so a restart keeps them. Off, it is upstream's unchanged.
 * `fork`: what the engine needs to summarize the chat once a restart has closed its process.
 */
export function createRestWarmSummary(deps: WarmSummaryDeps, options: { on?: () => boolean; minutes?: () => number; dataDir?: string; fork?: (target: WarmSummaryTarget) => unknown } = {}) {
  const on = options.on ?? restOn;
  const delayMs = () => (options.minutes ?? restMinutes)() * 60_000;
  const dataDir = options.dataDir ?? DATA_DIR;
  const path = join(dataDir, PENDING_FILE);
  const forks = takeForks(dataDir);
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
    forks.delete(threadId);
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
      arm({ target, contextTokens, turnEndedAt: deps.now() }, delayMs());
      forks.set(target.threadId, options.fork?.(target));
      return null;
    },
    hold: (target) => {
      const turnEndedAt = forcedTurnEnd.get(target.threadId);
      if (turnEndedAt !== undefined && deps.now() - turnEndedAt >= REST_GIVE_UP_MS) return { reason: "the prompt cache has gone cold", retry: false };
      return deps.hold(target);
    },
  });
  const rearm = (saved: Saved, why: string) => {
    const age = deps.now() - saved.turnEndedAt;
    if (age < REST_GIVE_UP_MS) arm(saved, Math.max(REST_RESTORE_MIN_MS, delayMs() - age));
    else deps.log?.(`rest summary ${saved.target.threadId}: skipped: the prompt cache went cold ${why}`);
  };
  const restored = loadPending(path);
  for (const saved of restored) rearm(saved, "during a restart");
  if (restored.length > 0) persist();
  return {
    ...warm,
    forkOf: (threadId: string): unknown => forks.get(threadId),
    /** The minutes changed: each waiting summary moves to its last turn plus the new minutes. */
    retime(): void {
      const waiting = [...pending.values()];
      for (const p of waiting) {
        p.timer.cancel();
        pending.delete(p.saved.target.threadId);
      }
      for (const p of waiting) rearm(p.saved, "before the new time");
      persist();
    },
    turnStarted(threadId: string): void { cancel(threadId); warm.turnStarted(threadId); },
    forget(threadId: string): void { cancel(threadId); warm.forget(threadId); },
    forgetBot(botId: string): void {
      for (const [threadId, p] of pending) if (p.saved.target.botId === botId) cancel(threadId);
      warm.forgetBot(botId);
    },
    dispose(): void {
      for (const p of pending.values()) p.timer.cancel();
      try {
        saveForks(dataDir, new Map([...forks].filter(([threadId, fork]) => fork && pending.has(threadId))));
      } catch (error) {
        deps.log?.(`rest summary: a waiting chat's session could not be saved: ${error instanceof Error ? error.message : String(error)}`);
      }
      warm.dispose();
    },
  };
}
