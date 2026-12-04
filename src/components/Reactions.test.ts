// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Message } from "@/state/store";

const fixture = vi.hoisted(() => ({ api: vi.fn(), dispatch: vi.fn() }));
vi.mock("@/state/store", async (original) => {
  const store = await original<typeof import("@/state/store")>();
  return { ...store, api: fixture.api, useStore: () => ({ state: store.initialState, dispatch: fixture.dispatch }) };
});
const { setLocale } = await import("@/lib/i18n");
const { ReactionChips } = await import("./Reactions");

const ASKED: Message = { id: "m1", at: 1, role: "bot", kind: "text", text: "Shall I send it?" };

let host: HTMLDivElement;
let root: Root;

async function render(element: ReturnType<typeof createElement>) {
  await act(async () => root.render(element));
}
const click = (target: HTMLElement) => act(async () => { target.click(); });
const patched = () => fixture.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "messagePatched");

beforeEach(() => {
  setLocale("en");
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ kind: "loopback" }))));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("reaction chips under a message", () => {
  const reacted: Message = { ...ASKED, reactions: [
    { emoji: "❤️", by: "p_bob", name: "Bob" },
    { emoji: "👍", by: "user" },
    { emoji: "👍", by: "p_alice", name: "alice@example.test" },
  ] };
  const chips = () => [...host.querySelectorAll<HTMLElement>('[role="group"] > *')];

  it("shows each reaction once, in the offered order, with how many and who chose it", async () => {
    await render(createElement(ReactionChips, { threadId: "t1", message: reacted }));
    expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Reactions");
    expect(chips().map((chip) => [chip.tagName, chip.textContent, chip.getAttribute("aria-label"), chip.getAttribute("aria-pressed"), chip.getAttribute("title")])).toEqual([
      ["BUTTON", "👍2", "Thumbs up: yes, go ahead: You, alice@example.test", "true", "You, alice@example.test"],
      ["BUTTON", "❤️", "Heart: Bob", "false", "Bob"],
    ]);
  });

  it("sets or clears the viewer's own reaction from a chip", async () => {
    fixture.api.mockResolvedValue({ delivery: "noted" });
    await render(createElement(ReactionChips, { threadId: "t1", message: reacted }));
    await click(chips()[1]!);
    expect(fixture.api.mock.calls[0]![1]).toEqual({ method: "POST", body: JSON.stringify({ emoji: "❤️", on: true }) });
    expect(patched()[0]?.message.reactions).toEqual([
      { emoji: "❤️", by: "p_bob", name: "Bob" },
      { emoji: "👍", by: "p_alice", name: "alice@example.test" },
      { emoji: "❤️", by: "user", at: expect.any(Number) },
    ]);
  });

  it("shows a viewer who cannot write here the chips as labels, not buttons", async () => {
    await render(createElement(ReactionChips, { threadId: "t1", message: reacted, canReact: false }));
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(chips().map((chip) => [chip.getAttribute("role"), chip.getAttribute("aria-label")])).toEqual([
      ["img", "Thumbs up: yes, go ahead: You, alice@example.test"],
      ["img", "Heart: Bob"],
    ]);
  });

  it("pops in only a reaction made just now, not every reaction a transcript loads", async () => {
    const message: Message = { ...ASKED, reactions: [{ emoji: "👍", by: "p_bob", at: Date.now() }, { emoji: "❤️", by: "p_ada", at: 1 }, { emoji: "🎉", by: "p_cy" }] };
    await render(createElement(ReactionChips, { threadId: "t1", message }));
    expect(chips().map((chip) => chip.classList.contains("animate-pop-in"))).toEqual([true, false, false]);
  });

  it("draws nothing for a message nobody reacted to", async () => {
    await render(createElement(ReactionChips, { threadId: "t1", message: ASKED }));
    expect(host.innerHTML).toBe("");
  });
});
