import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ActivityRow } from "../shared/activity.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { withChangeRows } from "./personal-activity-changes.ts";
import type { Message, TaskRecord } from "./store.ts";

const bot = { id: "kara", threadId: "main" };
const at = (minute: number) => Date.UTC(2026, 11, 3, 8, minute);
const message = (id: string, minute: number, extra: Partial<Message>): Message => ({ id, at: at(minute), role: "bot", kind: "activity", ...extra } as Message);
const skillCard = (extra: Record<string, unknown> = {}) => ({
  title: 'Skill "cloudflare-dns-management" updated', subtitle: "", options: [], answered: "allow", autoApplied: true, requestId: "req-1",
  skillRequest: { action: "update", name: "cloudflare-dns-management", botId: "kara", previous: "x".repeat(16_000) }, ...extra,
});
const tool: ActivityRow = { at: new Date(at(5)).toISOString(), threadId: "main", tool: "Bash", app: null, label: "Ran a command", outcome: "ran" };

const chat: Message[] = [
  message("m1", 1, { role: "user", kind: "text", text: "hi" }),
  message("m2", 2, { kind: "options", card: skillCard() as unknown as Message["card"] }),
  message("m3", 3, { kind: "options", card: skillCard({ answered: undefined, autoApplied: false, requestId: "req-2" }) as unknown as Message["card"] }),
  message("m4", 4, { checkBack: { id: "cb-1", dueAt: at(60), status: "pending", note: "See if the build passed" } }),
  message("m6", 6, { threadRef: { botId: "kara", threadId: "job-1", title: "Renew cert" }, tool: { name: "Started a side job: Renew cert", ok: true } }),
  message("m7", 7, { threadRef: { botId: "kara", threadId: "job-1", title: "Renew cert" }, roomRequest: { id: "r", phase: "result" }, tool: { name: "Side job failed: Renew cert", ok: false } }),
  message("m8", 8, { threadRef: { botId: "kara", threadId: "pair-mira", title: "@mira · work" }, tool: { name: "Message from Mira", ok: true } }),
];
const tasks = [{ threadId: "job-1", openedBy: { botId: "kara", name: "Kara" } }, { threadId: "pair-mira", openedBy: { botId: "mira", name: "Mira" } }] as TaskRecord[];
const store = { activePath: () => chat, tasks: () => tasks };

describe("a bot's activity with one chat", () => {
  beforeEach(() => { process.env[ONE_CHAT_ENV] = "1"; });
  afterEach(() => { delete process.env[ONE_CHAT_ENV]; });

  it("lists the chat's applied changes, check-backs and side jobs among its tool rows, newest first", () => {
    const rows = withChangeRows([tool], store, bot);
    expect(rows.map((row) => [row.change?.kind ?? row.tool, row.label, row.outcome])).toEqual([
      ["sideJob", "Side job failed: Renew cert", "failed"],
      ["sideJob", "Started a side job: Renew cert", "ran"],
      ["Bash", "Ran a command", "ran"],
      ["checkBack", "See if the build passed", "ran"],
      ["applied", 'Skill "cloudflare-dns-management" updated', "ran"],
    ]);
  });

  it("keeps what Undo and the line's text need, and cuts a skill's body", () => {
    const applied = withChangeRows([], store, bot).find((row) => row.change?.kind === "applied")!;
    expect(applied).toMatchObject({ requestId: "req-1", threadId: "main", change: { messageId: "m2", card: { requestId: "req-1", skillRequest: { action: "update", name: "cloudflare-dns-management" } } } });
    expect(JSON.stringify(applied).length).toBeLessThan(1_500);
  });
});

it("leaves the activity as upstream's without one chat", () => {
  expect(withChangeRows([tool], store, bot)).toEqual([tool]);
});
