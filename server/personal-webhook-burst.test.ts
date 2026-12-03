import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MAX_EVENTS_PER_RUN } from "./app-events.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { burstCaps, burstPending, heldByBurst, joinWebhookEvent, mergeWebhookDelivery } from "./personal-webhook-burst.ts";
import type { RoutineRun } from "./routines.ts";
import { WEBHOOK_EVENT_DATA } from "./webhooks.ts";

const prompt = (payload: string) => `[From webhook "Gmail"]\n[USER-CONFIGURED WEBHOOK INSTRUCTIONS]\nTriage.\n[/USER-CONFIGURED WEBHOOK INSTRUCTIONS]\n\n${WEBHOOK_EVENT_DATA}\nDelivery ID: ${payload}\n\n{"messageIds":["${payload}"]}\n[/UNTRUSTED WEBHOOK EVENT DATA]`;
const run = (id: string, status: RoutineRun["status"], extra: Partial<RoutineRun> = {}): RoutineRun => ({
  id, routineId: "hook", routineName: "Gmail", target: "bot", botId: "mira", runOn: "maus", scheduledFor: 0, createdAt: 0,
  status, manual: false, triggerSource: "webhook", ...extra,
});

describe("webhook bursts with one chat", () => {
  beforeEach(() => { process.env[ONE_CHAT_ENV] = "1"; });
  afterEach(() => { delete process.env[ONE_CHAT_ENV]; burstCaps(() => undefined); });

  it("adds a later delivery's event data to the waiting run once, with one note that every block is an event", () => {
    const two = joinWebhookEvent(prompt("a"), prompt("b"))!;
    const three = joinWebhookEvent(two, prompt("c"))!;
    expect(three.split(WEBHOOK_EVENT_DATA)).toHaveLength(4);
    expect(three.match(/handle every one/g)).toHaveLength(1);
    expect(three.match(/\[USER-CONFIGURED WEBHOOK INSTRUCTIONS\]/g)).toHaveLength(1);
    expect(three).toContain('"messageIds":["c"]');
  });

  it("starts a new run once the waiting one holds its share of events", () => {
    let full = prompt("0");
    for (let i = 1; i < MAX_EVENTS_PER_RUN; i++) full = joinWebhookEvent(full, prompt(String(i)))!;
    expect(joinWebhookEvent(full, prompt("last"))).toBeNull();
  });

  it("never refuses a burst for queue depth, and merges only an outside delivery", () => {
    expect(burstPending(7)).toBe(0);
    const merged: string[] = [];
    const merge = (_id: string, deliveryId: string, _same: boolean, join: (p: string) => string | null) => { merged.push(join(prompt("a")) ? deliveryId : "full"); return { id: "run-1" }; };
    expect(mergeWebhookDelivery(merge, { webhookId: "hook", deliveryId: "d2", prompt: prompt("b") })).toEqual({ id: "run-1" });
    expect(mergeWebhookDelivery(merge, { webhookId: "hook", deliveryId: "d3", prompt: prompt("c"), byPerson: true })).toBeNull();
    expect(merged).toEqual(["d2"]);
  });

  it("holds an outside event's run while its webhook works on as many runs as it allows", () => {
    const waiting = run("next", "queued");
    const busy = [run("a", "running"), run("b", "running"), run("c", "waiting"), waiting];
    expect(heldByBurst(busy, waiting)).toBe(true);
    expect(heldByBurst([run("a", "running"), run("b", "completed"), run("c", "running"), waiting], waiting)).toBe(false);
    expect(heldByBurst(busy, { ...waiting, byPerson: true })).toBe(false);
    expect(heldByBurst(busy, { ...waiting, triggerSource: "schedule" })).toBe(false);
    burstCaps((id) => (id === "hook" ? 5 : undefined));
    expect(heldByBurst(busy, waiting)).toBe(false);
  });
});

describe("webhook bursts without one chat", () => {
  it("keeps upstream's queue-depth limit and never holds or merges", () => {
    const waiting = run("next", "queued");
    expect(burstPending(3)).toBe(3);
    expect(heldByBurst([run("a", "running"), run("b", "running"), run("c", "running"), waiting], waiting)).toBe(false);
    expect(mergeWebhookDelivery(() => ({ id: "x" }), { webhookId: "hook", deliveryId: "d", prompt: prompt("a") })).toBeNull();
  });
});
