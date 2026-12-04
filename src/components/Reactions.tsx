import { useLayoutEffect, useRef } from "react";
import { REACTIONS, type Reaction } from "../../shared/reactions";
import { useCanWriteIn, useReactor } from "@/lib/cloud-guest";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { api, type Bot, type Message } from "@/state/store";
import { useStoreRef } from "@/state/store-ref";

const LABEL: Record<Reaction, LocaleKey> = {
  "👍": "chat.reaction.yes",
  "👎": "chat.reaction.no",
  "❤️": "chat.reaction.love",
  "😂": "chat.reaction.laugh",
  "🎉": "chat.reaction.celebrate",
  "👀": "chat.reaction.looking",
};

const labelOf = (emoji: string) => (Object.hasOwn(LABEL, emoji) ? t(LABEL[emoji as Reaction]) : emoji);

type Entry = NonNullable<Message["reactions"]>[number];
const sameEntry = (a: Entry | null | undefined, b: Entry | null | undefined) => a?.emoji === b?.emoji && a?.at === b?.at;

function withOwn(message: Message, by: string, entry: Entry | null | undefined): Message {
  const reactions = [...(message.reactions ?? []).filter((reaction) => reaction.by !== by), ...(entry ? [entry] : [])];
  return { ...message, reactions: reactions.length ? reactions : undefined };
}

/** The newest tap on each message, from any of its controls: the server's answer to an older tap is out of date. */
const newestTap = new Map<string, number>();
let taps = 0;

function useReaction(threadId: string, message: Message) {
  const { dispatch } = useStoreRef();
  const me = useReactor();
  const latest = useRef(message);
  useLayoutEffect(() => { latest.current = message; });
  const own = message.reactions?.find((reaction) => reaction.by === me);
  const mine = own?.emoji ?? null;
  const react = (emoji: Reaction) => {
    const on = mine !== emoji;
    const shown = on ? { emoji, by: me, at: Date.now() } : null;
    const key = `${threadId}:${message.id}`;
    const tap = ++taps;
    newestTap.set(key, tap);
    const newest = () => newestTap.get(key) === tap;
    dispatch({ type: "messagePatched", threadId, message: withOwn(message, me, shown) });
    api<{ message?: Message }>(`/api/threads/${threadId}/messages/${message.id}/reactions`, {
      method: "POST",
      body: JSON.stringify({ emoji, on }),
    })
      .then((body) => { if (body.message && newest()) dispatch({ type: "messagePatched", threadId, message: body.message }); })
      .catch((error: unknown) => {
        const now = latest.current.reactions?.find((reaction) => reaction.by === me);
        if (newest() && (sameEntry(now, shown) || sameEntry(now, own))) dispatch({ type: "messagePatched", threadId, message: withOwn(latest.current, me, own) });
        dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => { if (newest()) newestTap.delete(key); });
  };
  return { me, mine, react };
}

export const useCanReact = (threadId: string) => useCanWriteIn(threadId) !== false;

type ChipProps = { threadId: string; message: Message; bots?: readonly Bot[]; align?: "start" | "end"; canReact?: boolean };

export function ReactionChips(props: ChipProps) {
  return props.message.reactions?.length ? <Chips {...props} /> : null;
}

function Chips({ threadId, message, bots = [], align = "start", canReact = true }: ChipProps) {
  const { me, mine, react } = useReaction(threadId, message);
  const reactions = message.reactions ?? [];
  const nameOf = (reaction: NonNullable<Message["reactions"]>[number]) => reaction.by === me ? t("chat.you")
    : reaction.name ?? bots.find((bot) => bot.id === reaction.by)?.name ?? t("approval.someone");
  const justNow = Date.now() - 4_000;
  const shown = [...new Set(reactions.map((reaction) => reaction.emoji))]
    .sort((a, b) => REACTIONS.indexOf(a as Reaction) - REACTIONS.indexOf(b as Reaction))
    .map((emoji) => {
      const chose = reactions.filter((reaction) => reaction.emoji === emoji);
      return { emoji, people: chose.map(nameOf), fresh: chose.some((reaction) => (reaction.at ?? 0) > justNow) };
    });
  return (
    <div role="group" aria-label={t("chat.reactions")} className={cn("mt-1 flex flex-wrap gap-1", align === "end" ? "justify-end" : "justify-start")}>
      {shown.map(({ emoji, people, fresh }) => {
        const label = t("chat.reaction.chip", { reaction: labelOf(emoji), people: people.join(", ") });
        const chip = cn(
          "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[13px] leading-5",
          fresh && "animate-pop-in",
          mine === emoji ? "border-accent/50 bg-accent/15" : "border-hairline/40 bg-panel",
        );
        const face = (
          <>
            <span aria-hidden="true">{emoji}</span>
            {people.length > 1 && <span aria-hidden="true" className="text-[12px] tabular-nums text-ink-secondary">{people.length}</span>}
          </>
        );
        return canReact && Object.hasOwn(LABEL, emoji) ? (
          <button key={emoji} type="button" aria-pressed={mine === emoji} aria-label={label} title={people.join(", ")}
            onClick={() => react(emoji as Reaction)}
            className={cn(chip, "hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus")}>
            {face}
          </button>
        ) : (
          <span key={emoji} role="img" aria-label={label} title={people.join(", ")} className={chip}>{face}</span>
        );
      })}
    </div>
  );
}
