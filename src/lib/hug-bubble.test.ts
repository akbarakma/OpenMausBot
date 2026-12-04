import { describe, expect, it } from "vitest";
import { widestLine } from "./hug-bubble";

const line = (left: number, right: number) => ({ left, right, width: right - left });

describe("a bubble's widest line", () => {
  it("runs from the content's start to the farthest line end, so a short last line leaves no gap", () => {
    expect(widestLine([line(112, 400), line(112, 220)], 112, 672, false)).toBe(288);
  });

  it("counts an indented line, as a list item draws one, from the content's start", () => {
    expect(widestLine([line(112, 300), line(136, 360)], 112, 672, false)).toBe(248);
  });

  it("measures from the right edge in right-to-left text", () => {
    expect(widestLine([line(500, 672), line(380, 672)], 112, 672, true)).toBe(292);
  });

  it("has nothing to measure without a drawn line", () => {
    expect(widestLine([line(112, 112)], 112, 672, false)).toBeNull();
    expect(widestLine([], 112, 672, false)).toBeNull();
  });
});
