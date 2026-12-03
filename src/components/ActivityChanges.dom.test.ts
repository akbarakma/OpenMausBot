// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ActivityRow } from "../../shared/activity";
import type { AppState, Bot } from "@/state/store";

vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useCaptionChrome: () => ({ padClass: undefined }),
}));

const { ActivityPanel } = await import("./ActivityPanel");
const { BotEditorStore, initialState } = await import("@/state/store");

const bot = {
  id: "kara", threadId: "main", name: "Kara", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, messages: [], modelSelection: { instanceId: "fake", model: "m" },
  tasks: [{ threadId: "main", title: "Main Chat", createdAt: 1, approvalMode: "ask" }],
} as unknown as Bot;
const rows: ActivityRow[] = [
  { at: "2026-12-03T08:03:00.000Z", threadId: "main", tool: "Bash", app: null, label: "Ran a command", outcome: "ran" },
  { at: "2026-12-03T08:02:00.000Z", threadId: "main", tool: "change", app: null, label: "Skill updated", outcome: "ran", requestId: "req-1", change: {
    kind: "applied", messageId: "m1",
    card: { title: "Skill updated", subtitle: "", options: [], answered: "allow", autoApplied: true, requestId: "req-1",
      skillRequest: { action: "update", name: "cloudflare-dns-management", botId: "kara", previous: "old" } } as never,
  } },
  { at: "2026-12-03T08:01:00.000Z", threadId: "main", tool: "change", app: null, label: "Started a side job: Renew cert", outcome: "ran",
    change: { kind: "sideJob", threadId: "job", title: "Renew cert", ended: false, ok: true, detail: "Started a side job: Renew cert" } },
];

const calls: Array<{ path: string; body?: string }> = [];
let root: Root;
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const text = () => document.body.textContent ?? "";

beforeEach(async () => {
  calls.length = 0;
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    calls.push({ path, body: typeof init?.body === "string" ? init.body : undefined });
    return Promise.resolve(new Response(JSON.stringify(path.endsWith("/undo") ? { ok: true } : { rows })));
  });
  const state: AppState = { ...initialState, bots: [bot], selectedId: bot.id };
  const value = { state, dispatch: vi.fn(), flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root.render(createElement(BotEditorStore, { value, children: createElement(ActivityPanel, { bot }) })));
  await settle();
});
afterEach(() => {
  root.unmount();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("opens on the bot's changes, with Undo beside a skill it edited, and keeps tool rows under Tools", async () => {
  expect(document.querySelector('[data-activity-view="changes"]')?.getAttribute("aria-selected")).toBe("true");
  expect(text()).toContain("Kara updated a skill: cloudflare-dns-management");
  expect(text()).toContain("Started a side job: Renew cert");
  expect(text()).not.toContain("Ran a command");

  flushSync(() => document.querySelector<HTMLButtonElement>("[data-activity-change-action]")!.click());
  await settle();
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("Undo this change?");
  expect(calls.some((call) => call.path.endsWith("/undo"))).toBe(false);
  flushSync(() => [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Undo")!.click());
  await settle();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(calls.find((call) => call.path.endsWith("/undo"))).toEqual({ path: "/api/threads/main/undo", body: JSON.stringify({ requestId: "req-1" }) });
  expect(calls.filter((call) => call.path.startsWith("/api/bots/kara/activity"))).toHaveLength(2);

  flushSync(() => document.querySelector<HTMLButtonElement>('[data-activity-view="tools"]')!.click());
  expect(text()).toContain("Ran a command");
  expect(text()).not.toContain("cloudflare-dns-management");
});
