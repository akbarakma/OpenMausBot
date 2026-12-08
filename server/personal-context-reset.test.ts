import { afterEach, describe, expect, it, vi } from "vitest";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { forgetContextReading } from "./personal-context-reset.ts";

function fakeStore(usage: Record<string, unknown> | undefined) {
  const task = { usage, lastContextModel: "claude:claude-opus-5-5" as string | undefined };
  const patchTask = vi.fn((_botId: string, _threadId: string, patch: Partial<typeof task>) => Object.assign(task, patch));
  return { task, patchTask, store: { taskByThread: () => task, patchTask } as never };
}

describe("forgetContextReading", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("drops the context reading and keeps the token totals with one chat on", () => {
    vi.stubEnv(ONE_CHAT_ENV, "1");
    const f = fakeStore({ input: 900, output: 40, costUsd: 1, turns: 3, context: { tokens: 160_000, window: 200_000, compactAt: 167_000 } });
    forgetContextReading(f.store, "b1", "t1");
    expect(f.task.usage).toEqual({ input: 900, output: 40, costUsd: 1, turns: 3 });
    expect(f.task.lastContextModel).toBeUndefined();
  });

  it("leaves upstream's behaviour alone with one chat off, and skips a thread with no reading", () => {
    const off = fakeStore({ input: 1, output: 1, costUsd: null, turns: 1, context: { tokens: 5 } });
    forgetContextReading(off.store, "b1", "t1");
    expect(off.patchTask).not.toHaveBeenCalled();

    vi.stubEnv(ONE_CHAT_ENV, "1");
    const none = fakeStore({ input: 1, output: 1, costUsd: null, turns: 1 });
    forgetContextReading(none.store, "b1", "t1");
    expect(none.patchTask).not.toHaveBeenCalled();
  });
});
