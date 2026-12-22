import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loginPlace } from "../shared/logins.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { createSavedLoginFirst } from "./personal-saved-login-first.ts";

const ask = { botId: "mira", threadId: "main", place: "browser" as const, host: "app.example.com" };

function guard(clock = { at: 1_000_000 }) {
  return createSavedLoginFirst((botId) => (botId === "mira" ? [loginPlace("example.com")] : []), () => clock.at);
}

describe("a saved login is tried before the person is asked", () => {
  beforeEach(() => { vi.stubEnv(ONE_CHAT_ENV, "1"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("turns down the first ask for the site and lets the second through", () => {
    const first = guard();
    expect(first.refusal(ask)).toContain("fill_login");
    expect(first.refusal(ask)).toBeNull();
  });

  it("asks at once after fill_login was tried in the conversation", () => {
    const first = guard();
    first.fillTried("main");
    expect(first.refusal(ask)).toBeNull();
    expect(first.refusal({ ...ask, threadId: "other" })).not.toBeNull();
  });

  it("holds again for a later sign-in", () => {
    const clock = { at: 1_000_000 };
    const first = guard(clock);
    first.refusal(ask);
    clock.at += 31 * 60_000;
    expect(first.refusal(ask)).not.toBeNull();
  });

  it("never holds an ask the bot has no login for, one outside its browser, or any ask without one chat", () => {
    expect(guard().refusal({ ...ask, host: "example.org" })).toBeNull();
    expect(guard().refusal({ ...ask, botId: "maui" })).toBeNull();
    expect(guard().refusal({ ...ask, place: "vm" })).toBeNull();
    vi.stubEnv(ONE_CHAT_ENV, "");
    expect(guard().refusal(ask)).toBeNull();
  });
});
