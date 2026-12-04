import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ONE_CHAT_ENV } from "./one-chat.ts";
import { createRestWarmSummary, REST_LEAD_MS, REST_UNWARMED_MS, REST_WINDOW_MS, restOn, saveRest } from "./personal-rest.ts";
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

function setup(options: { on?: boolean; plan?: WarmSummaryPlan | null; warmUntil?: () => number | undefined } = {}) {
  const time = clock();
  const runs: number[] = [];
  let on = options.on ?? true;
  const keepWarm = { until: undefined as number | undefined };
  const warm = createRestWarmSummary({
    now: time.now,
    after: time.after,
    plan: () => options.plan === undefined ? { way: "native", soon: false } : options.plan,
    hold: () => null,
    run: async () => { runs.push(time.now()); return { ok: true }; },
  }, options.warmUntil ?? (() => keepWarm.until), () => on);
  return { time, warm, runs, keepWarm, setOn: (value: boolean) => { on = value; } };
}

describe("Rest after 3 hours", () => {
  it("summarizes a long chat just before its 3 warm hours end, not after 3 minutes", async () => {
    const { time, warm, runs, keepWarm } = setup();
    keepWarm.until = time.now() + REST_WINDOW_MS;
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(WARM_SUMMARY_IDLE_MS + 60_000);
    expect(runs).toEqual([]);
    await time.advance(REST_WINDOW_MS);
    expect(runs).toHaveLength(1);
    expect(runs[0]!).toBeLessThan(keepWarm.until);
    expect(runs[0]!).toBe(keepWarm.until - REST_LEAD_MS + WARM_SUMMARY_SOON_MS);
  });

  it("skips the summary when keep-warm stopped before its window ended", async () => {
    const { time, warm, runs, keepWarm } = setup();
    keepWarm.until = time.now() + REST_WINDOW_MS;
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(60 * 60_000);
    keepWarm.until = undefined;
    await time.advance(REST_WINDOW_MS);
    expect(runs).toEqual([]);
  });

  it("cancels the summary when a new turn starts", async () => {
    const { time, warm, runs, keepWarm } = setup();
    keepWarm.until = time.now() + REST_WINDOW_MS;
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(60 * 60_000);
    warm.turnStarted(target.threadId);
    await time.advance(REST_WINDOW_MS);
    expect(runs).toEqual([]);
  });

  it("summarizes 45 minutes after the turn when keep-warm holds no window", async () => {
    const { time, warm, runs } = setup();
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(REST_WINDOW_MS);
    expect(runs).toEqual([start + REST_UNWARMED_MS + WARM_SUMMARY_SOON_MS]);
  });

  it("keeps the fast summary for a chat near the engine's compaction point", async () => {
    const { time, warm, runs, keepWarm } = setup({ plan: { way: "native", soon: false, ahead: true } });
    keepWarm.until = time.now() + REST_WINDOW_MS;
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 250_000 });
    await time.advance(60_000);
    expect(runs).toEqual([start + WARM_SUMMARY_SOON_MS]);
  });

  it("runs upstream's 3-minute summary while the switch is off", async () => {
    const { time, warm, runs, keepWarm } = setup({ on: false });
    keepWarm.until = time.now() + REST_WINDOW_MS;
    const start = time.now();
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    await time.advance(10 * 60_000);
    expect(runs).toEqual([start + WARM_SUMMARY_IDLE_MS]);
  });

  it("skips a pending summary when the switch is turned off meanwhile", async () => {
    const { time, warm, runs, keepWarm, setOn } = setup();
    keepWarm.until = time.now() + REST_WINDOW_MS;
    warm.turnCompleted(target, { ok: true, contextTokens: 150_000 });
    setOn(false);
    await time.advance(REST_WINDOW_MS);
    expect(runs).toEqual([]);
  });

  it("leaves a chat upstream would not summarize alone", async () => {
    const { time, warm, runs } = setup({ plan: null });
    warm.turnCompleted(target, { ok: true, contextTokens: 40_000 });
    await time.advance(REST_WINDOW_MS);
    expect(runs).toEqual([]);
  });
});

describe("the Rest after 3 hours switch", () => {
  it("is saved in personal.json beside the fork's other settings, and needs one chat", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-rest-"));
    expect(restOn(dir)).toBe(false);
    saveRest(true, dir);
    expect(restOn(dir)).toBe(true);
    delete process.env[ONE_CHAT_ENV];
    expect(restOn(dir)).toBe(false);
  });
});
