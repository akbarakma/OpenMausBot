import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TransportError } from "./browser-runtime.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { scrollToTarget } from "./personal-browser-scroll.ts";

describe("a click by CSS or text scrolls to its element first", () => {
  beforeEach(() => { vi.stubEnv(ONE_CHAT_ENV, "1"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("scrolls for a selector, and leaves refs, other tools and one chat off alone", async () => {
    const send = vi.fn(async () => {});
    await scrollToTarget("agent_browser_click", { selector: "xpath=//a" }, send);
    expect(send.mock.calls).toEqual([[{ action: "scrollintoview", selector: "xpath=//a" }]]);
    send.mockClear();
    await scrollToTarget("agent_browser_click", { selector: "@e3" }, send);
    await scrollToTarget("agent_browser_get_text", { selector: "#x" }, send);
    await scrollToTarget("agent_browser_click", undefined, send);
    vi.stubEnv(ONE_CHAT_ENV, "");
    await scrollToTarget("agent_browser_click", { selector: "#x" }, send);
    expect(send).not.toHaveBeenCalled();
  });

  it("lets the click run after a refused scroll, but not after a lost one", async () => {
    const failing = (error: Error) => scrollToTarget("agent_browser_click", { selector: "#x" }, async () => { throw error; });
    await expect(failing(new Error("no relay"))).resolves.toBeUndefined();
    await expect(failing(new TransportError("late"))).rejects.toThrow("late");
  });
});
