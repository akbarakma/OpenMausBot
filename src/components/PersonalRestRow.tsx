import { useEffect, useState, useSyncExternalStore } from "react";
import { t } from "@/lib/i18n";
import { api } from "@/state/store";
import { Select } from "./Select";
import { SettingRow, SettingsGroup, SettingsRows, Switch } from "./SettingsPrimitives";

type Rest = { on: boolean; minutes: number };

const REST_MINUTES = [5, 10, 15, 20, 30, 45, 50];

let current: Rest | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const publish = (rest: Rest | null) => { current = rest; for (const listener of listeners) listener(); };

function load(): Promise<void> {
  loading ??= api<Rest>("/api/personal/rest").then(publish, () => publish(null)).finally(() => { loading = null; });
  return loading;
}

function useRest(): Rest | null {
  const rest = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => current, () => null);
  useEffect(() => { void load(); }, []);
  return rest;
}

/** The server's "Summarize before the cache goes cold" switch; null on a server without the one-chat fork, or before it answers. */
export function useRestAfter(): boolean | null {
  return useRest()?.on ?? null;
}

export function RestAfterRow() {
  const rest = useRest();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (rest === null) return null;
  const save = async (change: Partial<Rest>) => {
    setSaving(true);
    setError("");
    try {
      publish(await api<Rest>("/api/personal/rest", { method: "PUT", body: JSON.stringify(change) }));
    } catch {
      setError(t("settings.rest.error"));
    } finally {
      setSaving(false);
    }
  };
  const choices = REST_MINUTES.includes(rest.minutes) ? REST_MINUTES : [...REST_MINUTES, rest.minutes].sort((a, b) => a - b);
  return <>
    <SettingRow title={t("settings.rest.title")} subtitle={t("settings.rest.subtitle", { minutes: rest.minutes })}
      message={error ? <span role="alert" className="text-danger">{error}</span> : undefined}>
      <Switch checked={rest.on} disabled={saving} aria-label={t("settings.rest.title")} onClick={() => void save({ on: !rest.on })} />
    </SettingRow>
    {rest.on && (
      <SettingRow title={t("settings.rest.minutes")}>
        <Select id="rest-summary-minutes" aria-label={t("settings.rest.minutes")} value={rest.minutes} disabled={saving}
          onChange={(event) => void save({ minutes: Number(event.target.value) })}>
          {choices.map((minutes) => <option key={minutes} value={minutes}>{t("settings.rest.minutesValue", { minutes })}</option>)}
        </Select>
      </SettingRow>
    )}
  </>;
}

export function RestAfterGroup() {
  const on = useRestAfter();
  if (on === null) return null;
  return <SettingsGroup label={t("settings.rest.group")} block="rest"><SettingsRows><RestAfterRow /></SettingsRows></SettingsGroup>;
}
