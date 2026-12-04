import type { HostedMcpApp } from "@/lib/hosted-mcp-apps";

/** The app's tile, 40 px or 28 px: its logo, or its glyph on a neutral tile. */
export function HostedMcpIcon({ app, small = false }: { app: HostedMcpApp; small?: boolean }) {
  const tile = small ? "size-7 rounded-[7px]" : "size-10 rounded-xl";
  if ("image" in app.icon) return <img src={app.icon.image} alt="" className={`${tile} shrink-0 object-contain`} />;
  const Glyph = app.icon.glyph;
  return <span className={`${tile} flex shrink-0 items-center justify-center bg-raised text-ink-secondary`}><Glyph size={small ? 15 : 19} aria-hidden="true" /></span>;
}
