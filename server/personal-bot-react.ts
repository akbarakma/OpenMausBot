import { normalizeReaction, REACTIONS } from "../shared/reactions.ts";
import type { Json } from "./drivers/agents-client.ts";
import { oneChatOn } from "./one-chat.ts";
import { replyExcerpt } from "./replies.ts";
import { serverLine } from "./server-lines.ts";
import type { Message, Store } from "./store.ts";

const LOOK_BACK = 10;

const plain = (text: string) => text.toLowerCase().replace(/[“”"'‘’]/g, "").replace(/\s+/g, " ").trim();

/** The person's own typed lines, newest first: never a teammate's ask or a reaction they sent as a reply. */
function personLines(path: readonly Message[]): Message[] {
  return path.filter((message) => message.role === "user" && message.kind === "text" && !message.peerAsk && !message.reaction && message.text?.trim())
    .slice(-LOOK_BACK).reverse();
}

const lastReaction = new Map<string, string>();

type ReactStore = Pick<Store, "activePath" | "setReaction" | "taskByThread">;

export function botReact(store: ReactStore, bot: { id: string; name: string }, threadId: string, body: unknown, now = Date.now()): { status: number; body: Json } {
  if (!oneChatOn()) return { status: 404, body: { error: "Reactions are not available here." } };
  const input = (body && typeof body === "object" ? body : {}) as { emoji?: unknown; quote?: unknown };
  const emoji = normalizeReaction(input.emoji);
  if (!emoji) return { status: 400, body: { error: `emoji must be one of ${REACTIONS.join(" ")}` } };
  if (store.taskByThread(bot.id, threadId)?.routineRunId) return { status: 409, body: { error: "This is background work: there is no message from the person here to react to." } };
  const lines = personLines(store.activePath(threadId));
  if (!lines.length) return { status: 404, body: { error: "There is no message from the person here to react to." } };
  const quote = typeof input.quote === "string" ? plain(input.quote) : "";
  const target = quote ? lines.find((line) => plain(line.text!).includes(quote)) : lines[0];
  if (!target) return { status: 404, body: { error: `None of the person's last ${LOOK_BACK} messages contains that quote. Quote a few exact words, or omit quote for their newest message.` } };
  store.setReaction(threadId, target.id, bot.id, { emoji, name: bot.name, at: now });
  const excerpt = replyExcerpt(target.text!, 80);
  lastReaction.set(threadId, serverLine(undefined, "server.oneChat.reacted", { emoji, text: excerpt }));
  return { status: 200, body: { emoji, excerpt } };
}

/** What a turn's "done" notification says: its reply, or for a turn that only reacted, the reaction. */
export function replyOrReaction(threadId: string, reply: string): string {
  const reacted = lastReaction.get(threadId);
  lastReaction.delete(threadId);
  return reply || reacted || "";
}
