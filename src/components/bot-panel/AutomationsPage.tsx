import { useMemo, useState } from "react";
import { ArrowUpRight, Bell, BellOff, ChevronDown, ChevronUp, Plus } from "lucide-react";

import { useAppTriggers } from "@/lib/app-triggers";
import { automationsFrom, automationStatus, capital, lastWhen, latestRun, orderAutomations, runTime, statusLine, type Automation, type AutomationKind } from "@/lib/automations";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { muteInboxAutomation, useInboxView } from "@/state/inbox";
import type { LocaleKey } from "@/locales";
import { useStore } from "@/state/store";
import { useAllAutomationActions } from "../automations/app-actions";
import { StatusMark } from "../automations/parts";
import type { PageContext } from "./pages";
import { BotSwitch, Card, LinkRow, NoteRow, openRowButtonCls, openRowCls, RowText } from "./rows";

const GROUPS: readonly { kind: AutomationKind; title: LocaleKey; hint: LocaleKey }[] = [
  { kind: "schedule", title: "botSettings.simple.routines", hint: "automations.newBox.onSchedule" },
  { kind: "webhook", title: "botPanel.page.webhooks", hint: "automations.newBox.whenApp" },
  { kind: "app", title: "botPanel.automations.appEvents", hint: "automations.newBox.whenAppEvent" },
];

export function useBotAutomations(botId: string): { automations: Automation[]; loading: boolean } {
  const { state } = useStore();
  const appTriggers = useAppTriggers();
  const automations = useMemo(
    () => orderAutomations(automationsFrom({ routines: state.routines, webhooks: state.webhooks, appTriggers: appTriggers.triggers, runs: state.routineRuns })
      .filter((automation) => automation.botId === botId)),
    [state.routines, state.webhooks, appTriggers.triggers, state.routineRuns, botId],
  );
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  return { automations, loading: state.routinesLoadState === "loading" || (!remoteClient && !appTriggers.loaded) };
}

const FINISHED_SHOWN = 3;

const finishedAt = (automation: Automation) => {
  const run = latestRun(automation);
  return run ? runTime(run) : automation.schedule && "at" in automation.schedule ? automation.schedule.at ?? 0 : 0;
};

function automationRow(automation: Automation, { bot, actions, muted, dispatch }: {
  bot: PageContext["bot"];
  actions: ReturnType<typeof useAllAutomationActions>;
  muted: readonly string[] | undefined;
  dispatch: ReturnType<typeof useStore>["dispatch"];
}) {
  const status = automationStatus(automation);
  const finished = status.state === "done";
  const name = automation.name.trim() || t("automations.title");
  const quiet = muted?.includes(automation.id) === true;
  const run = finished ? latestRun(automation) : undefined;
  const hint = status.state === "needs-you" ? t("automations.needsYou", { reason: status.reason ?? "" })
    : run ? capital(t("automations.lastRan", { when: lastWhen(runTime(run)) })) : statusLine(automation);
  return (
    <div key={automation.id} className={openRowCls} data-automation-finished={finished || undefined}>
      <button
        type="button"
        data-panel-open={automation.id}
        title={`${name}\n${hint}`}
        onClick={() => dispatch({ type: "showRoutines", view: "list", routineId: automation.id })}
        className={openRowButtonCls}
      >
        <StatusMark status={status} />
        <RowText
          title={<span className={cn("block truncate", finished && "text-ink-secondary")}>{name}</span>}
          hint={<span className="block truncate">{hint}</span>}
        />
      </button>
      {muted && !finished && (
        <button
          type="button"
          data-panel-inbox-mute={automation.id}
          aria-pressed={quiet}
          aria-label={t(quiet ? "botPanel.automations.unmuteInInbox" : "botPanel.automations.muteInInbox", { name })}
          title={t(quiet ? "botPanel.automations.unmuteInInbox" : "botPanel.automations.muteInInbox", { name })}
          onClick={() => void muteInboxAutomation(automation.id, !quiet)}
          className={cn("relative z-[1] flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors after:absolute after:-inset-1.5",
            quiet ? "bg-ink/[0.08] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink" : "text-ink-tertiary hover:bg-ink/[0.06] hover:text-ink")}
        >
          {quiet ? <BellOff size={14} aria-hidden="true" /> : <Bell size={14} aria-hidden="true" />}
        </button>
      )}
      {!finished && (
        <BotSwitch
          color={bot.color}
          checked={automation.enabled}
          disabled={Boolean(actions.busy)}
          aria-label={t("automations.toggle", { name: automation.name })}
          onClick={() => void actions.toggle(automation)}
        />
      )}
    </div>
  );
}

export function AutomationsPage({ bot }: PageContext) {
  const { state, dispatch } = useStore();
  const actions = useAllAutomationActions();
  const { automations, loading } = useBotAutomations(bot.id);
  const muted = useInboxView()?.mutedAutomations;
  const [olderShown, setOlderShown] = useState(false);
  const finished = automations.filter((automation) => automationStatus(automation).state === "done")
    .sort((left, right) => finishedAt(right) - finishedAt(left));
  const live = automations.filter((automation) => !finished.includes(automation));
  const row = { bot, actions, muted, dispatch };

  return (
    <>
      {GROUPS.map(({ kind, title, hint }) => {
        const items = live.filter((automation) => automation.kind === kind);
        if (items.length === 0) return null;
        return (
          <Card key={kind} anchor={`automations-${kind}`} label={<><span className="font-medium text-ink">{t(title)}</span> · {t(hint)}</>}>
            {items.map((automation) => automationRow(automation, row))}
          </Card>
        );
      })}
      {finished.length > 0 && (
        <Card anchor="automations-finished" label={<><span className="font-medium text-ink">{t("botPanel.automations.finished")}</span> · {t("botPanel.automations.ranOnce")}</>}>
          {(olderShown ? finished : finished.slice(0, FINISHED_SHOWN)).map((automation) => automationRow(automation, row))}
          {finished.length > FINISHED_SHOWN && (
            <LinkRow data-panel-link="older-automations" icon={olderShown ? ChevronUp : ChevronDown} onClick={() => setOlderShown((shown) => !shown)}>
              {t(olderShown ? "botPanel.automations.showFewer" : "botPanel.automations.showOlder")}
            </LinkRow>
          )}
        </Card>
      )}
      {state.routinesLoadState === "error" && <Card><NoteRow tone="warn">{t("routines.loadError")}</NoteRow></Card>}
      {automations.length === 0 && state.routinesLoadState !== "error" && (
        <Card><NoteRow>{loading ? t("common.checking") : t("botPanel.automations.empty")}</NoteRow></Card>
      )}
      {actions.error && <p role="alert" className="mx-1 mt-2 text-[12px] text-danger">{actions.error}</p>}
      <Card>
        <LinkRow data-panel-link="new-automation" icon={Plus} onClick={() => dispatch({ type: "showRoutines", view: "list", compose: true })}>{t("botPanel.automations.new")}</LinkRow>
        {automations.length > 0 && (
          <LinkRow data-panel-link="all-automations" icon={ArrowUpRight} onClick={() => dispatch({ type: "showRoutines", view: "list" })}>{t("botPanel.automations.openAll")}</LinkRow>
        )}
      </Card>
      <p className="mx-1 mt-3 text-[13px] leading-normal text-ink-secondary">{t("botPanel.routines.ask", { name: bot.name })}</p>
    </>
  );
}
