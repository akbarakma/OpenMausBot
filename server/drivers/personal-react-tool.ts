import { REACTIONS } from "../../shared/reactions.ts";
import type { Json } from "./agents-client.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";

export const BOT_REACT_TOOL = "react";

export const BOT_REACT_TOOL_DEFINITION = {
  name: BOT_REACT_TOOL,
  description:
    `Put an emoji reaction on the person's message, shown under it with your name. When your whole reply would only acknowledge (ok, thanks, got it), react instead and write nothing. One reaction per message: a second call replaces it. Emoji: ${REACTIONS.join(" ")}.`,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      emoji: { type: "string", enum: [...REACTIONS] },
      quote: { type: "string", maxLength: 200, description: "A few exact words of one of their last 10 messages. Omit for their newest." },
    },
    required: ["emoji"],
  },
};

export async function callBotReactTool(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const r = await context.client.api("/api/internal/react", {
    method: "POST",
    body: JSON.stringify({ emoji: args.emoji, ...(typeof args.quote === "string" && args.quote.trim() ? { quote: args.quote } : {}) }),
  });
  if (r.error) return { text: String(r.error), isError: true };
  return { text: `Reacted ${String(r.emoji)} to "${String(r.excerpt)}"; the person sees it under their message. Do not mention the reaction. Unless you have something new to say, end the turn now with no text.` };
}
