import { describe, expect, it } from "vitest";
import type { Message } from "@/state/store";
import { movedToActivity } from "./moved-to-activity";

const own = { id: "kara", tasks: [] };
const line = (extra: Partial<Message>): Message => ({ id: "m", role: "user", kind: "text", at: 1, text: "x", ...extra });

describe("movedToActivity", () => {
  it("leaves out the prompt a wait or an automation started a turn with", () => {
    expect(movedToActivity(line({ automated: true, text: "[Wait finished: the build] Deploy it." }), own)).toBe(true);
  });

  it("keeps the person's own lines and a teammate's message", () => {
    expect(movedToActivity(line({}), own)).toBe(false);
    expect(movedToActivity(line({ automated: true, peerAsk: { botId: "mira", name: "Mira" } }), own)).toBe(false);
  });
});
