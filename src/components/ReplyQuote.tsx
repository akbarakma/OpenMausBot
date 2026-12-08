import { X } from "lucide-react";

import { cn } from "@/lib/cn";
import { peerLine } from "@/lib/peer-message";
import { replyAuthor, replySnippet } from "@/lib/replies";
import { t } from "@/lib/i18n";
import type { Message } from "@/state/store";

const QUOTE_BAR = "pointer-events-none absolute inset-y-0 start-0 w-[3px]";

export function ReplyQuote({
  message,
  fallbackName,
  onJump,
}: {
  message: Message;
  fallbackName?: string;
  onJump?: () => void;
}) {
  const name = replyAuthor(message, fallbackName);
  const body = (
    <>
      <span aria-hidden="true" className={cn(QUOTE_BAR, "bg-ink")} />
      <span className="sr-only">{t("chat.reply.replyingTo", { name })}: </span>
      <span aria-hidden="true" className="block truncate text-[12px] font-semibold leading-4 text-ink">{name}</span>
      <span dir="auto" className="line-clamp-2 whitespace-normal text-[13px] leading-[18px] text-ink-secondary">
        {replySnippet(peerLine(message)?.body ?? message.text ?? "")}
      </span>
    </>
  );
  const shape = "relative block w-full min-w-0 overflow-hidden rounded-xl bg-inset py-1.5 ps-3 pe-2.5 text-start";
  return onJump ? (
    <button type="button" data-reply-quote onClick={onJump} title={t("chat.reply.jump")}
      className={cn(shape, "cursor-pointer transition-opacity duration-[120ms] hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none")}>
      {body}
    </button>
  ) : (
    <div data-reply-quote className={shape}>{body}</div>
  );
}

export function ComposerReplyStrip({
  message,
  fallbackName,
  botColor,
  onClear,
}: {
  message: Message;
  fallbackName?: string;
  botColor?: string;
  onClear?: () => void;
}) {
  const who = t("chat.reply.replyingTo", { name: replyAuthor(message, fallbackName) });
  const excerpt = replySnippet(peerLine(message)?.body ?? message.text ?? "");
  const color = message.role === "user" ? undefined : message.from?.color ?? botColor;
  return (
    <div
      role="group"
      aria-label={who}
      title={who}
      data-composer-reply=""
      className="relative mb-1 flex min-w-0 animate-fade-in items-center gap-2 overflow-hidden rounded-2xl bg-ink/[0.06] py-1.5 ps-3.5 pe-1.5 motion-reduce:animate-none"
    >
      <span aria-hidden="true" data-bot-color={color} className={cn(QUOTE_BAR, color ? "bot-identity bg-current" : "bg-ink-secondary")} />
      <span className="min-w-0 flex-1">
        <span data-bot-color={color} className={cn("block truncate text-[12px] font-semibold leading-4", color ? "bot-identity" : "text-ink")}>{who}</span>
        <span dir="auto" className="block truncate text-[13px] leading-[18px] text-ink-secondary">{excerpt}</span>
      </span>
      {onClear && (
        <button
          type="button"
          onClick={onClear}
          aria-label={t("chat.reply.cancel")}
          title={t("chat.reply.cancel")}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-tertiary hover:bg-ink/10 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
