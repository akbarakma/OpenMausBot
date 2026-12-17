import { afterEach, describe, expect, it } from "vitest";

import { HOLD_LIMITS } from "./browser/hold.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { personalHoldLimits } from "./personal-browser-hold.ts";

describe("personalHoldLimits", () => {
  afterEach(() => { delete process.env[ONE_CHAT_ENV]; });

  it("keeps a dropped view's hold until the idle limit with one chat", () => {
    process.env[ONE_CHAT_ENV] = "1";
    expect(personalHoldLimits()).toEqual({ graceMs: 5 * 60_000, idleMs: 5 * 60_000 });
  });

  it("keeps upstream's limits without one chat", () => {
    expect(personalHoldLimits()).toBe(HOLD_LIMITS);
  });
});
