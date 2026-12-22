import { TransportError } from "./browser-runtime.ts";
import { oneChatOn } from "./one-chat.ts";

const POINTED = new Set(["agent_browser_click", "agent_browser_check", "agent_browser_uncheck", "agent_browser_hover"]);

/**
 * agent-browser 0.37.0 scrolls to an @eN ref, but not to an element found by CSS or XPath that shows only in part.
 * It then clicks the element's middle outside the window, hits nothing and still answers success.
 */
export async function scrollToTarget(
  tool: string | undefined, args: unknown, send: (command: { action: string; selector: string }) => Promise<unknown> | undefined,
): Promise<void> {
  const selector = args && typeof args === "object" && "selector" in args ? args.selector : undefined;
  if (!oneChatOn() || !tool || !POINTED.has(tool) || typeof selector !== "string" || selector.startsWith("@")) return;
  try {
    await send({ action: "scrollintoview", selector });
  } catch (error) {
    if (error instanceof TransportError) throw error;
  }
}
