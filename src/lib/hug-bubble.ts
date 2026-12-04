/** A wrapped line leaves a `w-fit` bubble at its max width, with empty space after its longest line. `hugBubble` sets
 * the bubble's width to its widest line, measured from the text itself. Content that needs the full width keeps it. */

const FULL_WIDTH = "table, pre, img, video, audio, iframe, canvas, textarea, input, [data-voice-note]";
// A line's measured width rounds down on some screens; without the slack its last word wraps after the width is set.
const SLACK_PX = 1;

export interface LineBox { left: number; right: number; width: number }

/** The content width the widest line needs: from the content's start edge to the farthest line end. */
export function widestLine(lines: readonly LineBox[], contentLeft: number, contentRight: number, rtl: boolean): number | null {
  const drawn = lines.filter((line) => line.width > 0);
  if (drawn.length === 0) return null;
  return rtl
    ? contentRight - Math.min(...drawn.map((line) => line.left))
    : Math.max(...drawn.map((line) => line.right)) - contentLeft;
}

function lineBoxes(bubble: HTMLElement): LineBox[] {
  const boxes: LineBox[] = [];
  const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      range.selectNodeContents(node);
      boxes.push(...range.getClientRects());
    } else if (getComputedStyle(node as Element).display.startsWith("inline")) {
      // An inline chip's padding sits outside its text, so its own boxes count too.
      boxes.push(...(node as Element).getClientRects());
    }
  }
  return boxes;
}

function measure(bubble: HTMLElement): number | null {
  if (!bubble.isConnected || bubble.querySelector(FULL_WIDTH)) return null;
  const style = getComputedStyle(bubble);
  const box = bubble.getBoundingClientRect();
  const padStart = parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
  const padEnd = parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight);
  const content = widestLine(lineBoxes(bubble), box.left + padStart, box.right - padEnd, style.direction === "rtl");
  if (content === null) return null;
  const width = Math.ceil(content + padStart + padEnd + SLACK_PX);
  return width < box.width - 1 ? width : null;
}

const queued = new Set<HTMLElement>();
let frame = 0;

/** Every queued bubble is reset, then read, then set, in one frame, so a long chat lays out once instead of per bubble. */
function flush() {
  frame = 0;
  const bubbles = [...queued];
  queued.clear();
  for (const bubble of bubbles) bubble.style.width = "";
  const widths = bubbles.map(measure);
  bubbles.forEach((bubble, index) => { const width = widths[index]; if (width) bubble.style.width = `${width}px`; });
}

function schedule(bubble: HTMLElement) {
  queued.add(bubble);
  if (!frame) frame = requestAnimationFrame(flush);
}

let rows: ResizeObserver | null = null;
const watching = new Map<Element, Set<HTMLElement>>();

/** A ref callback for a `w-fit` chat bubble. It measures again when the text changes or the row it sits in resizes. */
export function hugBubble(bubble: HTMLElement | null): (() => void) | undefined {
  if (!bubble || typeof ResizeObserver === "undefined" || typeof requestAnimationFrame === "undefined") return undefined;
  const row = bubble.parentElement;
  if (!row) return undefined;
  rows ??= new ResizeObserver((entries) => { for (const entry of entries) watching.get(entry.target)?.forEach(schedule); });
  if (!watching.has(row)) { watching.set(row, new Set()); rows.observe(row); }
  watching.get(row)!.add(bubble);
  const edits = new MutationObserver(() => schedule(bubble));
  edits.observe(bubble, { childList: true, subtree: true, characterData: true });
  schedule(bubble);
  void document.fonts?.ready.then(() => schedule(bubble));
  return () => {
    edits.disconnect();
    queued.delete(bubble);
    bubble.style.width = "";
    const set = watching.get(row);
    set?.delete(bubble);
    if (set && set.size === 0) { watching.delete(row); rows?.unobserve(row); }
  };
}
