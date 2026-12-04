import { useState } from "react";
import { cn } from "@/lib/cn";

/** One connectable app as the Apps catalog lists it. */
export interface ToolkitCard {
  slug: string;
  label: string;
  blurb: string;
  logo: string | null;
  noAuth?: boolean;
  domain: string | null;
  categories?: string[];
}

/** An app's logo, then its site's favicon, then its initial. `plate`: the logo sits on a white plate, since a dark logo
 * with a transparent background (Parallel, Tavily) vanishes on a dark card. */
export function ServiceIcon({ card, className = "size-11", plate = false }: { card: Pick<ToolkitCard, "logo" | "domain" | "label">; className?: string; plate?: boolean }) {
  const [stage, setStage] = useState(card.logo ? 0 : card.domain ? 1 : 2);
  const src = stage === 0 && card.logo ? card.logo : stage === 1 && card.domain ? `https://www.google.com/s2/favicons?domain=${card.domain}&sz=64` : null;
  if (src) {
    const image = <img src={src} alt="" loading="lazy" className={cn("object-contain", plate ? "size-full" : cn("rounded-xl", className))} onError={() => setStage(stage + 1)} />;
    return plate
      ? <span className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-[3px] shadow-[inset_0_0_0_0.5px_rgba(0,0,0,0.08)]", className)}>{image}</span>
      : image;
  }
  return (
    <div className={cn("flex items-center justify-center rounded-xl bg-raised text-[15px] font-semibold text-ink-secondary", className)}>
      {card.label.slice(0, 1).toUpperCase()}
    </div>
  );
}
