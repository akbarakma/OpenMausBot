import type { Message } from "@/state/store";
import { isReceipt } from "@/lib/receipts";
import { plainPreviewText } from "@/lib/plain-preview";
import { t } from "@/lib/i18n";

const EXCERPT = 60;
const SILENT_KINDS = new Set(["activity", "screen", "digest"]);

/** "Mira reacted 👍 to “okay thanks”": the preview while a bot's reaction is the last thing that happened, the person's
 * line it reacted to being the newest besides steps. `botName` names a bot by id and is undefined for a person. */
export function botReactionPreview(messages: readonly Message[] | undefined, botName: (id: string) => string | undefined): string | undefined {
  const newest = messages?.findLast((message) => !SILENT_KINDS.has(message.kind) && !isReceipt(message));
  if (newest?.role !== "user" || !newest.text) return undefined;
  const reaction = (newest.reactions ?? [])
    .filter((entry) => botName(entry.by) !== undefined)
    .reduce<NonNullable<Message["reactions"]>[number] | undefined>((latest, entry) => (entry.at ?? 0) >= (latest?.at ?? -1) ? entry : latest, undefined);
  if (!reaction) return undefined;
  const text = plainPreviewText(newest.text);
  return t("sidebar.preview.botReacted", {
    name: botName(reaction.by)!, emoji: reaction.emoji, text: text.length > EXCERPT ? `${text.slice(0, EXCERPT - 1)}…` : text,
  });
}
