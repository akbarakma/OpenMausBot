import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

export type AppRowTone = "ok" | "warning" | null;

export function AppList({ children }: { children: ReactNode }) {
  return <div data-app-list="" className="overflow-hidden rounded-xl bg-card divide-y divide-hairline/50">{children}</div>;
}

export function AppGroup({ id, title, action, children }: {
  id: string;
  title: string;
  action?: { label: string; onClick: () => void; disabled?: boolean };
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} data-apps-section={id}>
      <div className="mb-1.5 flex h-7 items-center justify-between gap-3 px-1">
        <h3 id={id} className="truncate text-[12px] font-medium leading-4 text-ink-tertiary">{title}</h3>
        {action && (
          <button type="button" disabled={action.disabled} onClick={action.onClick}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full px-2 text-[12px] font-medium text-accent-text transition-colors hover:bg-ink/[0.06] disabled:cursor-not-allowed disabled:opacity-40">
            {action.label}
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

export function AppRow({ id, icon, name, tone, subtitle, open, onToggle, children }: {
  id: string;
  icon: ReactNode;
  name: string;
  tone: AppRowTone;
  subtitle: string;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const bodyId = useId();
  return (
    <div data-app-row={id} className={cn(open && "bg-ink/[0.03]")}>
      <button type="button" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggle}
        className="flex h-[52px] w-full cursor-pointer items-center gap-3 px-3 text-start transition-colors hover:bg-ink/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus">
        <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px]">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13px] font-medium leading-[18px] text-ink">{name}</span>
            {tone && <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", tone === "ok" ? "bg-success" : "bg-warning")} />}
          </span>
          <span className="truncate text-[12px] leading-4 text-ink-tertiary" title={subtitle}>{subtitle}</span>
        </span>
        <ChevronDown size={15} aria-hidden="true" className={cn("shrink-0 text-ink-tertiary transition-transform", open && "rotate-180")} />
      </button>
      {open && children && <div id={bodyId} className="flex flex-col gap-1.5 pb-3 pe-3 ps-[52px] text-[12px] leading-5">{children}</div>}
    </div>
  );
}

export function AppDetail({ label, children, action }: { label?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2">
      {label !== undefined && <span className="w-14 shrink-0 text-ink-tertiary">{label}</span>}
      <span className="min-w-0 flex-1 truncate text-ink">{children}</span>
      {action}
    </div>
  );
}

export const APP_DETAIL_ACTION = "inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full px-2 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40";
