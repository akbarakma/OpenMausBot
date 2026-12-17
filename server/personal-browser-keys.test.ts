import { afterEach, describe, expect, it } from "vitest";

import { ONE_CHAT_ENV } from "./one-chat.ts";
import { hostShortcutModifiers } from "./personal-browser-keys.ts";

const SHIFT = 8, META = 4, CONTROL = 2, ALT = 1;

describe("hostShortcutModifiers", () => {
  afterEach(() => { delete process.env[ONE_CHAT_ENV]; });

  it("turns a Mac's Cmd and a letter into Ctrl and that letter for Chrome on Linux", () => {
    process.env[ONE_CHAT_ENV] = "1";
    expect(hostShortcutModifiers("a", META, "linux")).toBe(CONTROL);
    expect(hostShortcutModifiers("Z", META | SHIFT, "linux")).toBe(CONTROL | SHIFT);
  });

  it("leaves other keys, other chords and a Mac host as they are", () => {
    process.env[ONE_CHAT_ENV] = "1";
    expect(hostShortcutModifiers("ArrowLeft", META, "linux")).toBe(META);
    expect(hostShortcutModifiers("a", META | ALT, "linux")).toBe(META | ALT);
    expect(hostShortcutModifiers("a", CONTROL, "linux")).toBe(CONTROL);
    expect(hostShortcutModifiers("a", META, "darwin")).toBe(META);
  });

  it("changes nothing without one chat", () => {
    expect(hostShortcutModifiers("a", META, "linux")).toBe(META);
  });
});
