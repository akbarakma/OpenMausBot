import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ONE_CHAT_ENV } from "./one-chat.ts";
import { createRestWarmSummary, REST_GIVE_UP_MS, REST_SUMMARY_MS, restOn, saveRest } from "./personal-rest.ts";
import { WARM_SUMMARY_IDLE_MS, WARM_SUMMARY_SOON_MS, type WarmSummaryPlan, type WarmSummaryTarget } from "./warm-summary.ts";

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

function setup(options: { on?: boolean; plan?: WarmSummaryPlan | null; busyUntil?: number; time?: ReturnType<typeof clock>; dataDir?: string } = {}) {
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
  }, { on: () => on, dataDir });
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
});

describe("the Summarize before the cache goes cold switch", () => {
  it("is saved in personal.json beside the fork's other settings, and needs one chat", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-rest-"));
    expect(restOn(dir)).toBe(false);
    saveRest(true, dir);
    expect(restOn(dir)).toBe(true);
    delete process.env[ONE_CHAT_ENV];
    expect(restOn(dir)).toBe(false);
  });
});
