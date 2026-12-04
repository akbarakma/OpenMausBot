// One section of the Apps page (PluginsPanel.tsx): its title, a note beside it, View all, and its apps in a grid.
export function AppsSection({ id, title, note, viewAll, after, children }: {
  id: string;
  title: string;
  note?: string;
  viewAll?: { label: string; onClick: () => void };
  after?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} data-apps-section={id}>
      <div className="mb-1.5 flex h-7 items-center justify-between gap-3 px-1">
        <h3 id={id} className="min-w-0 truncate text-[12px] font-medium leading-4 text-ink-tertiary">
          {title}
          {note && <span className="ms-2 font-normal">{note}</span>}
        </h3>
        {viewAll && (
          <button
            type="button"
            onClick={viewAll.onClick}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full px-2 text-[12px] font-medium text-accent-text transition-colors hover:bg-ink/[0.06]"
          >
            {viewAll.label}
          </button>
        )}
      </div>
      <div className="grid grid-cols-1 gap-2 @xl:grid-cols-2">{children}</div>
      {after}
    </section>
  );
}
