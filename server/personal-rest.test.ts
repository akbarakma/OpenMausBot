import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ONE_CHAT_ENV } from "./one-chat.ts";
import { createRestWarmSummary, REST_GIVE_UP_MS, REST_RESTORE_MIN_MS, restMinutes, restOn, restRoutes, saveRest } from "./personal-rest.ts";
import { PASS } from "./routes/table.ts";
import { WARM_SUMMARY_IDLE_MS, WARM_SUMMARY_SOON_MS, type WarmSummaryPlan, type WarmSummaryTarget } from "./warm-summary.ts";

const REST_SUMMARY_MS = 45 * 60_000;
const target: WarmSummaryTarget = { threadId: "t1", botId: "b1", instanceId: "claude" };
const saved = process.env[ONE_CHAT_ENV];
beforeEach(() => { process.env[ONE_CHAT_ENV] = "1"; });
afterEach(() => { if (saved === undefined) delete process.env[ONE_CHAT_ENV]; else process.env[ONE_CHAT_ENV] = saved; });

function clock() {
  let now = 1_000_000;
  const timers: Array<{ at: number; fn: () => void; cancelled: boolean }> = [];
  return {
    now: () => now,
    after: (ms: number, fn: () => void) => {
      const timer = { at: now + ms, fn, cancelled: false };
      timers.push(timer);
      return { cancel: () => { timer.cancelled = true; } };
    },
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = timers.filter((t) => !t.cancelled && t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.cancelled = true;
        next.fn();
        await new Promise((resolve) => setImmediate(resolve));
      }
      now = until;
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function setup(options: { minutes?: () => number; on?: boolean; plan?: WarmSummaryPlan | null; busyUntil?: number; time?: ReturnType<typeof clock>; dataDir?: string; fork?: () => unknown } = {}) {
  const time = options.time ?? clock();
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), "omb-rest-"));
  const runs: number[] = [];
  let on = options.on ?? true;
  const warm = createRestWarmSummary({
    now: time.now,
    after: time.after,
    plan: () => options.plan === undefined ? { way: "native", soon: false } : options.plan,
    hold: () => options.busyUntil !== undefined && time.now() < options.busyUntil ? { reason: "the bot is busy", retry: true } : null,
    run: async () => { runs.push(time.now()); return { ok: true }; },
  }, { on: () => on, dataDir, fork: options.fork, ...(options.minutes ? { minutes: options.minutes } : {}) });
  return { time, warm, runs, dataDir, setOn: (value: boolean) => { on = value; } };
}

describe("Summarize before the cache goes cold", () => {
  it("summarizes a long chat 45 minutes after its last turn, not after 3 minutes", async () => {
    const { time, warm, runs } = setup();
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(WARM_SUMMARY_IDLE_MS + 60_000);
    expect(runs).toEqual([]);
    await time.advance(REST_GIVE_UP_MS);
    expect(runs).toEqual([start + REST_SUMMARY_MS + WARM_SUMMARY_SOON_MS]);
  });

  it("cancels the summary when a new turn starts", async () => {
    const { time, warm, runs } = setup();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(30 * 60_000);
    warm.turnStarted(target.threadId);
    await time.advance(REST_GIVE_UP_MS);
    expect(runs).toEqual([]);
  });

  it("keeps a pending summary across a restart", async () => {
    const first = setup();
    const start = first.time.now();
    first.warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await first.time.advance(20 * 60_000);
    first.warm.dispose();
    const second = setup({ time: first.time, dataDir: first.dataDir });
    await second.time.advance(REST_GIVE_UP_MS);
    expect(first.runs).toEqual([]);
    expect(second.runs).toEqual([start + REST_SUMMARY_MS + WARM_SUMMARY_SOON_MS]);
  });

  it("hands a waiting chat's session over each restart, sealed on disk and only until the next start", async () => {
    const fork = { sessionId: "s-1", contract: { env: { TOKEN: "hunter2-hunter2" } } };
    const files = (dir: string) => readdirSync(dir, { recursive: true }).map(String).filter((name) => name.includes("rest-forks"));
    const first = setup({ fork: () => fork });
    first.warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    expect(files(first.dataDir)).toEqual([]);
    first.warm.dispose();
    expect(files(first.dataDir)).toHaveLength(2);
    expect(readFileSync(join(first.dataDir, "personal-rest-forks.enc"), "latin1")).not.toContain("hunter2");

    const second = setup({ time: first.time, dataDir: first.dataDir });
    expect(files(first.dataDir)).toEqual([]);
    expect(second.warm.forkOf(target.threadId)).toEqual(fork);
    second.warm.dispose();
    const third = setup({ time: first.time, dataDir: first.dataDir });
    expect(third.warm.forkOf(target.threadId)).toEqual(fork);
    third.warm.turnStarted(target.threadId);
    third.warm.dispose();
    expect(files(first.dataDir)).toEqual([]);
  });

  it("drops a pending summary whose cache went cold during a restart", async () => {
    const first = setup();
    first.warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    first.warm.dispose();
    await first.time.advance(REST_GIVE_UP_MS);
    const second = setup({ time: first.time, dataDir: first.dataDir });
    await second.time.advance(REST_GIVE_UP_MS);
    expect(second.runs).toEqual([]);
  });

  it("waits for a busy bot, then summarizes while the cache still holds", async () => {
    const time = clock();
    const start = time.now();
    const { warm, runs } = setup({ time, busyUntil: start + 48 * 60_000 });
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(REST_GIVE_UP_MS * 2);
    expect(runs).toHaveLength(1);
    expect(runs[0]! - start).toBeGreaterThanOrEqual(48 * 60_000);
    expect(runs[0]! - start).toBeLessThan(REST_GIVE_UP_MS);
  });

  it("gives up 55 minutes after the last turn when the bot stays busy", async () => {
    const time = clock();
    const { warm, runs } = setup({ time, busyUntil: time.now() + REST_GIVE_UP_MS });
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(REST_GIVE_UP_MS * 3);
    expect(runs).toEqual([]);
  });

  it("keeps the fast summary for a chat near the engine's compaction point", async () => {
    const { time, warm, runs } = setup({ plan: { way: "native", soon: false, ahead: true } });
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 250_000 });
    await time.advance(60_000);
    expect(runs).toEqual([start + WARM_SUMMARY_SOON_MS]);
  });

  it("runs upstream's 3-minute summary while the switch is off", async () => {
    const { time, warm, runs } = setup({ on: false });
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(10 * 60_000);
    expect(runs).toEqual([start + WARM_SUMMARY_IDLE_MS]);
  });

  it("skips a pending summary when the switch is turned off meanwhile", async () => {
    const { time, warm, runs, setOn } = setup();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    setOn(false);
    await time.advance(REST_GIVE_UP_MS);
    expect(runs).toEqual([]);
  });

  it("leaves a chat upstream would not summarize alone", async () => {
    const { time, warm, runs } = setup({ plan: null });
    warm.turnCompleted(target, { ok: true, contextTokens: 40_000 });
    await time.advance(REST_GIVE_UP_MS);
    expect(runs).toEqual([]);
  });

  it("summarizes after the chosen minutes", async () => {
    const { time, warm, runs } = setup({ minutes: () => 15 });
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(REST_GIVE_UP_MS);
    expect(runs).toEqual([start + 15 * 60_000 + WARM_SUMMARY_SOON_MS]);
  });

  it("moves a waiting summary to its last turn plus the new minutes", async () => {
    let minutes = 45;
    const { time, warm, runs } = setup({ minutes: () => minutes });
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(10 * 60_000);
    minutes = 20;
    warm.retime();
    await time.advance(REST_GIVE_UP_MS);
    expect(runs).toEqual([start + 20 * 60_000 + WARM_SUMMARY_SOON_MS]);
  });

  it("runs a waiting summary soon when the new minutes have already passed", async () => {
    let minutes = 45;
    const { time, warm, runs } = setup({ minutes: () => minutes });
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(30 * 60_000);
    const changedAt = time.now();
    minutes = 10;
    warm.retime();
    await time.advance(REST_GIVE_UP_MS);
    expect(runs).toEqual([changedAt + REST_RESTORE_MIN_MS + WARM_SUMMARY_SOON_MS]);
  });
});

describe("the Summarize before the cache goes cold switch", () => {
  it("is saved in personal.json beside the fork's other settings, and needs one chat", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-rest-"));
    expect(restOn(dir)).toBe(false);
    saveRest({ on: true }, dir);
    expect(restOn(dir)).toBe(true);
    delete process.env[ONE_CHAT_ENV];
    expect(restOn(dir)).toBe(false);
  });

  it("keeps the chosen minutes, and falls back to 45 for a value outside the list", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-rest-"));
    expect(restMinutes(dir)).toBe(45);
    saveRest({ minutes: 15 }, dir);
    expect(restMinutes(dir)).toBe(15);
    saveRest({ minutes: 7 }, dir);
    expect(restMinutes(dir)).toBe(45);
  });

  it("saves the minutes through the route, refuses others, and tells the summaries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-rest-"));
    let changed = 0;
    const route = restRoutes({ owner: () => true, changed: () => { changed += 1; }, dataDir: dir });
    const call = async (method: string, body?: unknown) => {
      let answered: { status: number; body: unknown } | undefined;
      const out = await route({ req: {} as never, res: {} as never, url: new URL("http://x/api/personal/rest"), path: "/api/personal/rest", method, auth: { kind: "local" } as never,
        json: ((_res: unknown, status: number, value: unknown) => { answered = { status, body: value }; }) as never, readBody: (async () => body) as never });
      expect(out).not.toBe(PASS);
      return answered;
    };
    expect(await call("GET")).toEqual({ status: 200, body: { on: false, minutes: 45 } });
    expect(await call("PUT", { minutes: 20 })).toEqual({ status: 200, body: { on: false, minutes: 20 } });
    expect(await call("PUT", { on: true })).toEqual({ status: 200, body: { on: true, minutes: 20 } });
    expect((await call("PUT", { minutes: 60 }))?.status).toBe(400);
    expect((await call("PUT", {}))?.status).toBe(400);
    expect(changed).toBe(2);
    expect(restMinutes(dir)).toBe(20);
  });
});
