import { ONE_CHAT } from "@/lib/one-chat";
import type { Bot, Message } from "@/state/store";
import { appliedLineText } from "./ApprovalCard";

/** A line the bot's chat leaves out: a quiet run, a change that applied on its own, a check-back, a side job, or the prompt an automation started a turn with. */
export function movedToActivity(message: Message, own: Pick<Bot, "id" | "tasks">): boolean {
  if (!ONE_CHAT) return false;
  if (message.automation?.quiet || message.checkBack) return true;
  if (message.role === "user" && message.automated && !message.peerAsk) return true;
  if (message.card && appliedLineText(message.card, "") !== null) return true;
  const ref = message.threadRef;
  return Boolean(ref && ref.botId === own.id && !message.sentDirectly
    && own.tasks?.some((task) => task.threadId === ref.threadId && task.openedBy?.botId === own.id));
}
