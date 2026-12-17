import { HOLD_LIMITS, type HoldLimits } from "./browser/hold.ts";
import { oneChatOn } from "./one-chat.ts";

/**
 * A phone in the background loses its live view, and the desktop keeps its view open. With one chat, a hold whose
 * last view dropped lasts as long as the idle limit, so a person keeps it 5 minutes after their last input on either.
 */
export function personalHoldLimits(): HoldLimits {
  return oneChatOn() ? { ...HOLD_LIMITS, graceMs: HOLD_LIMITS.idleMs } : HOLD_LIMITS;
}
