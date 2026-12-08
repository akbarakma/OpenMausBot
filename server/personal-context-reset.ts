import { oneChatOn } from "./one-chat.ts";
import type { Store } from "./store.ts";

/** The engine measures the summarized context only on the next turn, so the old reading is dropped rather than shown as
 * still full; clients hide the meter until that turn reports. */
export function forgetContextReading(store: Pick<Store, "taskByThread" | "patchTask">, botId: string, threadId: string): void {
  if (!oneChatOn()) return;
  const usage = store.taskByThread(botId, threadId)?.usage;
  if (!usage?.context) return;
  const { context: _dropped, ...kept } = usage;
  store.patchTask(botId, threadId, { usage: kept, lastContextModel: undefined });
}

