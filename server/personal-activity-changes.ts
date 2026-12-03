import type { ActivityChange, ActivityRow } from "../shared/activity.ts";
import { oneChatOn } from "./one-chat.ts";
import type { Message, Store } from "./store.ts";

const MAX_CHANGES = 200;
const MAX_TEXT = 300;
const MAX_ITEMS = 20;

/** The rows a person reads a change by; a skill's body or an automation's prompt can run to many kilobytes. */
function cut(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  if (Array.isArray(value)) return depth > 4 ? [] : value.slice(0, MAX_ITEMS).map((item) => cut(item, depth + 1));
  if (value && typeof value === "object") {
    if (depth > 4) return {};
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cut(item, depth + 1)]));
  }
  return value;
}

/** A change that applied without a person's answer: the card the chat drew as one line. */
export function appliedOnItsOwn(card: Message["card"]): boolean {
  return Boolean(card?.autoApplied && card.answered === "allow" && !card.held);
}

function changeOf(message: Message, ownId: string, ownJobs: ReadonlySet<string>): { change: ActivityChange; label: string; failed: boolean } | null {
  if (message.card && appliedOnItsOwn(message.card)) {
    return { change: { kind: "applied", messageId: message.id, card: cut(message.card) as typeof message.card }, label: message.card.title, failed: false };
  }
  if (message.checkBack) return { change: { kind: "checkBack", line: message.checkBack }, label: message.checkBack.note, failed: message.checkBack.status === "failed" };
  const ref = message.threadRef;
  if (ref && ref.botId === ownId && ownJobs.has(ref.threadId) && !message.sentDirectly) {
    const ok = message.tool?.ok !== false, detail = message.tool?.name ?? ref.title;
    return { change: { kind: "sideJob", threadId: ref.threadId, title: ref.title, ended: message.roomRequest?.phase === "result", ok, detail }, label: detail, failed: !ok };
  }
  return null;
}

/** The changes, check-backs and side jobs of a bot's main chat, newest first, beside its tool rows. */
export function withChangeRows(rows: ActivityRow[], store: Pick<Store, "activePath" | "tasks">, bot: { id: string; threadId: string }): ActivityRow[] {
  if (!oneChatOn()) return rows;
  const ownJobs = new Set(store.tasks(bot.id).filter((task) => task.openedBy?.botId === bot.id).map((task) => task.threadId));
  const changes: ActivityRow[] = [];
  for (const message of store.activePath(bot.threadId)) {
    const found = changeOf(message, bot.id, ownJobs);
    if (!found) continue;
    changes.push({
      at: new Date(message.at).toISOString(), threadId: bot.threadId, tool: "change", app: null, label: found.label,
      ...(found.change.kind === "applied" && message.card?.requestId ? { requestId: message.card.requestId } : {}),
      outcome: found.failed ? "failed" : "ran", change: found.change,
    });
  }
  return [...rows, ...changes.slice(-MAX_CHANGES)].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
