import { PencilLine } from "lucide-react";

import { t } from "@/lib/i18n";

export function SidebarDraftLine({ text }: { text: string }) {
  return (
    <span data-draft-line="" className="flex min-w-0 animate-fade-in items-center gap-1 motion-reduce:animate-none">
      <PencilLine size={13} aria-hidden="true" className="shrink-0 text-warning" />
      <span className="shrink-0 font-medium text-warning">{t("sidebar.preview.draft")}</span>
      <span aria-hidden="true" className="shrink-0">·</span>
      <span dir="auto" className="min-w-0 truncate">{text.replace(/\s+/g, " ")}</span>
    </span>
  );
}

/** The icons-only rail has no preview line, so a draft marks the face's top corner instead. */
export function SidebarDraftBadge() {
  return (
    <span data-draft-badge="" title={t("sidebar.preview.draft")} className="absolute -right-1 -top-1 flex animate-fade-in rounded-full bg-panel p-0.5 motion-reduce:animate-none">
      <PencilLine className="size-3 shrink-0 text-warning" role="img" aria-label={t("sidebar.preview.draft")} />
    </span>
  );
}
