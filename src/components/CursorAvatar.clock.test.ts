// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MausAvatar, type MausAvatarHandle, type MausAvatarProps } from "./Avatar";
import { EFFECTS, EXPRESSIONS, POOLS } from "./CursorAvatar";
import { mascotClock } from "./mascot-clock";
import { BLEND_MS } from "./mascot-motion";
import { UNREAD_NOTICE_MS, useUnreadNotice } from "./unread-notice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const observed: { callback: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | null } = { callback: null };
class FakeIntersectionObserver {
  constructor(callback: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
    observed.callback = callback;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);

let reducedMotion = false;
const motionListeners = new Set<() => void>();
vi.stubGlobal("matchMedia", (query: string) => ({
  get matches() { return query.includes("reduce") && reducedMotion; },
  addEventListener: (_: string, listener: () => void) => motionListeners.add(listener),
  removeEventListener: (_: string, listener: () => void) => motionListeners.delete(listener),
}));

let frameRequests = 0;
let host: HTMLDivElement;
let root: Root;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  const raf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
    frameRequests++;
    return raf(callback);
  };
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  frameRequests = 0;
  reducedMotion = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const render = (avatars: Array<Partial<MausAvatarProps> & { ref?: React.Ref<MausAvatarHandle> }>) =>
  act(() => root.render(avatars.map((props, key) => createElement(MausAvatar, { key, color: "green", ...props }))));
const run = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const eyePaths = () => [...host.querySelectorAll("svg")].map((svg) => svg.querySelector("g[clip-path] path")!.getAttribute("d"));
const toPath = (ring: Array<[number, number]>) => "M" + ring.map((p) => p[0].toFixed(2) + " " + p[1].toFixed(2)).join("L") + "Z";

describe("CursorAvatar on the shared clock", () => {
  it("draws every animated mascot from one animation frame", () => {
    render(Array.from({ length: 12 }, () => ({ state: "working" as const, size: 96 })));
    run(100);
    frameRequests = 0;
    run(1000);
    expect(frameRequests).toBeGreaterThan(30);
    expect(frameRequests).toBeLessThanOrEqual(70);
    expect(mascotClock().pending()).toBe(12);
  });

  it("draws a sidebar full of working mascots 20 times a second", () => {
    render(Array.from({ length: 12 }, (_, i) => ({ state: "working" as const, size: [24, 28, 42, 56][i % 4] })));
    run(100);
    frameRequests = 0;
    run(1000);
    expect(frameRequests).toBeGreaterThanOrEqual(18);
    expect(frameRequests).toBeLessThanOrEqual(21);
  });

  it("paints a still mascot with its state's face and then asks for nothing", () => {
    render([{ state: "sleeping", animated: false, size: 24 }]);
    run(100);
    expect(eyePaths()[0]).toBe(toPath(EXPRESSIONS[POOLS.sleeping[0]][0]));
    frameRequests = 0;
    run(2000);
    expect(frameRequests).toBe(0);
    expect(mascotClock().pending()).toBe(0);
  });

  it.each([
    ["paused", { animated: false }],
    ["still", { still: true }],
  ])("rests on its state's first face once %s, whichever face it had drifted to", (_, rest) => {
    const first = toPath(EXPRESSIONS[POOLS.curious[0]][0]);
    render([{ state: "curious", size: 42 }]);
    run(3500);
    expect(eyePaths()[0]).not.toBe(first);
    render([{ state: "curious", size: 42, ...rest }]);
    run(2000);
    expect(eyePaths()[0]).toBe(first);
  });

  it("redraws a still mascot when its look changes", () => {
    render([{ state: "idle", animated: false, size: 24, turn: 0 }]);
    run(100);
    const eye = () => host.querySelector("g[clip-path] path")!.getAttribute("transform");
    const before = eye();
    render([{ state: "idle", animated: false, size: 24, turn: 40 }]);
    run(100);
    expect(eye()).not.toBe(before);
    expect(mascotClock().pending()).toBe(0);
  });

  it("lets a small idle mascot settle to no frames, and wakes it for a blink", () => {
    const ref = createRef<MausAvatarHandle>();
    render([{ state: "idle", size: 24, ref }]);
    run(3000);
    expect(mascotClock().pending()).toBe(0);
    frameRequests = 0;
    run(2000);
    expect(frameRequests).toBe(0);
    act(() => ref.current!.blink());
    run(500);
    expect(frameRequests).toBeGreaterThan(5);
    expect(mascotClock().pending()).toBe(0);
  });

  it("leaves an alert glyph's layer alone between its appearances", () => {
    render([{ state: "confused", size: 64 }]);
    const { period } = EFFECTS.confused!.glyph!;
    run(period - (performance.now() % period) + 100);
    const glyphLayer = [...host.querySelectorAll("svg g")].find((g) => (g as SVGGElement).style.opacity === "0")!;
    const writes = vi.spyOn(glyphLayer, "setAttribute");
    run(3000);
    expect(writes).not.toHaveBeenCalled();
    run(1500);
    expect(writes).toHaveBeenCalled();
  });

  it("lets an unread mascot play its notice, eases it to rest, then draws nothing while the news waits", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.1);
    function Row({ unread }: { unread: boolean }) {
      return createElement(MausAvatar, { color: "green", state: unread ? "notifying" : "idle", size: 42, animated: useUnreadNotice(unread) });
    }
    act(() => root.render(createElement(Row, { unread: false })));
    run(200);
    act(() => root.render(createElement(Row, { unread: true })));
    frameRequests = 0;
    run(2000);
    expect(frameRequests).toBeGreaterThan(20);
    run(UNREAD_NOTICE_MS);
    run(BLEND_MS * 3);
    frameRequests = 0;
    run(30_000);
    expect(frameRequests).toBe(0);
    expect(mascotClock().pending()).toBe(0);
  });

  it("eases a mascot that stops animating back to its rest pose instead of freezing mid-bounce", () => {
    const body = () => host.querySelector("svg")!.querySelector("g > g:nth-child(2)")!.getAttribute("transform");
    render([{ state: "working", size: 96 }]);
    run(500);
    render([{ state: "idle", size: 96, animated: false }]);
    frameRequests = 0;
    run(BLEND_MS / 2);
    expect(frameRequests).toBeGreaterThan(5);
    run(BLEND_MS * 3);
    expect(body()).toBeNull();
    frameRequests = 0;
    run(5_000);
    expect(frameRequests).toBe(0);
  });

  it("eases a still mascot's body to rest and then draws only its blinks", () => {
    const body = () => host.querySelector("svg")!.querySelector("g > g:nth-child(2)")!.getAttribute("transform");
    render([{ state: "happy", size: 96 }]);
    run(500);
    render([{ state: "happy", size: 96, still: true }]);
    run(BLEND_MS * 3);
    expect(body()).toBeNull();
    frameRequests = 0;
    run(10_000);
    expect(frameRequests).toBeGreaterThan(0);
    expect(frameRequests).toBeLessThan(150);
  });

  it("settles an entrance cut short by a pause at the still pose", () => {
    const body = () => host.querySelector("svg")!.querySelector("g > g:nth-child(2)")!.getAttribute("transform");
    render([{ state: "spawning", size: 96, expression: 0 }]);
    run(100);
    render([{ state: "spawning", size: 96, expression: 0, animated: false }]);
    run(BLEND_MS * 3);
    expect(body()).toBeNull();
    frameRequests = 0;
    run(5_000);
    expect(frameRequests).toBe(0);
  });

  it("holds a still carved body without drawing, so only the CSS hop moves it", () => {
    render([{ state: "happy", size: 96, bodyId: "pumpkin", still: true }]);
    run(500);
    frameRequests = 0;
    run(6_000);
    expect(frameRequests).toBe(0);
  });

  it("stops drawing a mascot that leaves the screen", () => {
    render([{ state: "working", size: 36 }]);
    run(200);
    act(() => observed.callback!([{ target: host.querySelector("svg")!, isIntersecting: false }]));
    frameRequests = 0;
    run(1000);
    expect(frameRequests).toBe(0);
    act(() => observed.callback!([{ target: host.querySelector("svg")!, isIntersecting: true }]));
    run(500);
    expect(frameRequests).toBeGreaterThan(5);
  });

  it("holds still under reduced motion: no body motion, blinks or spins", () => {
    reducedMotion = true;
    const ref = createRef<MausAvatarHandle>();
    render([{ state: "celebrate", size: 220, ref }]);
    run(200);
    const svg = host.querySelector("svg")!;
    expect(svg.querySelector("g > g:nth-child(2)")!.getAttribute("transform")).toBeNull();
    frameRequests = 0;
    act(() => { ref.current!.blink(); ref.current!.spin(); });
    run(2000);
    expect(frameRequests).toBe(0);
    expect(mascotClock().pending()).toBe(0);
  });

  it("calms an animating mascot when reduced motion is switched on", () => {
    render([{ state: "working", size: 36 }]);
    run(200);
    expect(mascotClock().pending()).toBe(1);
    reducedMotion = true;
    act(() => { for (const listener of motionListeners) listener(); });
    run(200);
    expect(mascotClock().pending()).toBe(0);
  });
});
