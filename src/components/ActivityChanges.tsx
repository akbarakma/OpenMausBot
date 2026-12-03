import { useState } from "react";
import { Clock, GitFork, Undo2, Wrench, type LucideIcon } from "lucide-react";

import type { ActivityChange, ActivityRow } from "../../shared/activity";
import { cn } from "@/lib/cn";
import { formatActivityTime } from "@/lib/activity";
import { t } from "@/lib/i18n";
import { useShowThreads } from "@/lib/thread-preferences";
import { api, ApiError, openThread, useStore, type Bot } from "@/state/store";
import { appliedChange, appliedLineText } from "./ApprovalCard";
import { appliedTarget } from "./BotExchange";
import { checkBackText } from "./CheckBackLine";
import { ConfirmDialog } from "./ConfirmDialog";

export const ACTIVITY_VIEWS = ["changes", "tools", "all"] as const;
export type ActivityView = (typeof ACTIVITY_VIEWS)[number];
const VIEW_LABEL = { changes: "activity.view.changes", tools: "activity.view.tools", all: "activity.view.all" } as const;

export function inActivityView(row: ActivityRow, view: ActivityView): boolean {
  return view === "all" || (view === "changes") === Boolean(row.change);
}

export function ActivityTabs({ view, onView }: { view: ActivityView; onView: (view: ActivityView) => void }) {
  return (
    <div role="tablist" aria-label={t("activity.panel.title")} className="flex items-center gap-1 px-1.5 pt-2 pb-1">
      {ACTIVITY_VIEWS.map((option) => (
        <button key={option} type="button" role="tab" aria-selected={view === option} data-activity-view={option} onClick={() => onView(option)}
          className={cn("flex h-7 cursor-pointer items-center rounded-md px-2.5 text-[12px] font-medium transition-colors",
            view === option ? "bg-accent/12 text-accent" : "text-ink-secondary hover:bg-raised/60 hover:text-ink")}>
          {t(VIEW_LABEL[option])}
        </button>
      ))}
    </div>
  );
}

type Shown = { icon: LucideIcon; text: string; tone?: "danger"; open?: () => void; action?: { label: string; busy: string; confirm: string; run: () => Promise<unknown>; settled?: (failure: unknown) => boolean } };

function useShown(change: ActivityChange, row: ActivityRow, bot: Bot): Shown {
  const { state, dispatch } = useStore();
  const showThreads = useShowThreads();
  if (change.kind === "checkBack") {
    const line = change.line;
    return {
      icon: Clock, text: `${checkBackText(line)} · ${line.note}`, tone: line.status === "failed" ? "danger" : undefined,
      action: line.status === "pending" ? { label: t("chat.checkBack.cancel"), busy: t("approval.applied.cancelling"), confirm: t("activity.change.confirmCancel"), run: () => api(`/api/check-backs/${encodeURIComponent(line.id)}/cancel`, { method: "POST" }) } : undefined,
    };
  }
  if (change.kind === "sideJob") {
    return { icon: GitFork, text: change.detail, tone: change.ok ? undefined : "danger", open: () => openThread(dispatch, { botId: bot.id, threadId: change.threadId }, state, showThreads) };
  }
  const card = change.card, summary = appliedChange(card, bot.name), target = appliedTarget(card);
  // Undoing a team setup deletes the bots it added, and a department memory save is the owner's to take back.
  const undoable = summary?.canUndo && !card.undone && !card.teamSetupRequest && !card.teamMemoryRequest && row.requestId;
  return {
    icon: card.undone ? Undo2 : Wrench, text: appliedLineText(card, bot.name) ?? card.title, open: target && (() => target(dispatch)),
    action: undoable ? {
      label: t(summary.cancels ? "common.cancel" : "approval.applied.undo"), busy: t(summary.cancels ? "approval.applied.cancelling" : "approval.applied.undoing"),
      confirm: t(summary.cancels ? "activity.change.confirmCancel" : "activity.change.confirmUndo"),
      run: () => api(`/api/threads/${row.threadId}/undo`, { method: "POST", body: JSON.stringify({ requestId: row.requestId }) }),
      settled: (failure) => Boolean(summary.cancels && failure instanceof ApiError && failure.status === 409),
    } : undefined,
  };
}

/** One change, check-back or side job the chat leaves to this page: the row opens where it lives, and Undo or Cancel sits beside it. */
export function ChangeLine({ row, change, bot, onChanged }: { row: ActivityRow; change: ActivityChange; bot: Bot; onChanged: () => void }) {
  const shown = useShown(change, row, bot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const Icon = shown.icon;
  const run = () => {
    if (!shown.action || busy) return;
    const action = shown.action;
    setBusy(true);
    setError(undefined);
    action.run()
      .then(onChanged)
      .catch((failure: unknown) => {
        if (action.settled?.(failure)) return onChanged();
        setError(failure instanceof ApiError && failure.body?.code === "changed-since" ? t("approval.applied.changedSince")
          : t("approval.applied.undoFailed", { error: failure instanceof Error ? failure.message : String(failure) }));
      })
      .finally(() => setBusy(false));
  };
  const body = (
    <>
      <span className="shrink-0 tabular-nums text-[11px] text-ink-secondary">{formatActivityTime(row.at)}</span>
      <Icon aria-hidden="true" size={14} className={cn("shrink-0", shown.tone === "danger" ? "text-danger" : "text-ink-secondary")} />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[13px]", shown.tone === "danger" ? "text-danger" : "text-ink")}>{shown.text}</span>
        {error && <span className="mt-0.5 block text-[12px] text-danger">{error}</span>}
      </span>
    </>
  );
  const open = shown.open;
  return (
    <div data-activity-change={change.kind} className="flex items-center gap-1 border-b border-hairline/20 pr-2 hover:bg-raised/60">
      {open ? (
        <button type="button" onClick={open} title={shown.text} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2 pl-4 text-left">{body}</button>
      ) : <div title={shown.text} className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-4">{body}</div>}
      {shown.action && (
        <button type="button" data-activity-change-action="" onClick={() => setConfirming(true)} disabled={busy}
          className="flex h-7 shrink-0 cursor-pointer items-center rounded-md px-2 text-[12px] font-medium text-accent hover:bg-accent/12 disabled:cursor-not-allowed disabled:opacity-60">
          {busy ? shown.action.busy : shown.action.label}
        </button>
      )}
      {shown.action && (
        <ConfirmDialog open={confirming} tone="danger" title={shown.action.confirm} body={shown.text} confirmLabel={shown.action.label}
          cancelLabel={t("activity.change.keep")} onCancel={() => setConfirming(false)} onConfirm={() => { setConfirming(false); run(); }} />
      )}
    </div>
  );
}
