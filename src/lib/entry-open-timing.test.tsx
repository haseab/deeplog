// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configureDeepLogFrontend } from "./frontend-runtime";
import { editorIsVisible, useEntryOpenTiming } from "./entry-open-timing";
let root: ReturnType<typeof createRoot>, host: HTMLDivElement, node: HTMLDivElement;
let timing: ReturnType<typeof useEntryOpenTiming>, now: number, frames: Map<number, FrameRequestCallback>, sequence: number;
const publish = vi.fn();
function Harness() { timing = useEntryOpenTiming(); return null; }
async function step(at: number, fn: () => void) { now = at; await React.act(async () => fn()); }
async function frame(at: number) { await step(at, () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(at)); }); }
beforeEach(async () => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  now = 0; sequence = 0; frames = new Map(); publish.mockReset(); localStorage.clear();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { frames.set(++sequence, fn); return sequence; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  node = document.createElement("div"); document.body.append(node);
  vi.spyOn(node, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 } as DOMRect);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => node });
  configureDeepLogFrontend({ reportEntryOpenTiming: publish });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await React.act(async () => root.render(<Harness/>));
});
afterEach(async () => { await React.act(async () => root.unmount()); node.remove(); host.remove(); configureDeepLogFrontend({}); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
async function open() {
  await step(30, () => timing.pointerDown({ timeStamp: 10, pointerType: "touch", button: 0 } as React.PointerEvent));
  await step(70, () => timing.pointerUp({ timeStamp: 60 } as React.PointerEvent));
  await step(90, () => timing.click({ detail: 1, timeStamp: 80 } as React.MouseEvent));
  await step(100, timing.ready); await step(140, timing.mounted); await step(150, () => timing.focused(node));
}
it("separates input delivery, finger hold, click, mount and visible-frame latency without uploading before feedback", async () => {
  await open(); expect(publish).not.toHaveBeenCalled();
  await frame(160); expect(timing.report).toBeNull();
  await frame(180);
  expect(timing.report?.outcome).toBe("visible");
  expect(timing.report?.mode).toBe("inputmode-handoff");
  expect(timing.report?.ms).toEqual({ inputDelivery: 20, releaseDelivery: 10, clickDelivery: 10, touchHold: 50, releaseToClick: 30, handler: 10, clickToMount: 50, focus: 10, clickToVisible: 90, touchToVisible: 170, releaseToVisible: 120 });
  expect(publish).not.toHaveBeenCalled();
  await React.act(async () => vi.runOnlyPendingTimers());
  expect(publish).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem("deeplog_entry_open_timings_v1")!)[0].revision).toBe("entry-open-v1");
});
it("waits for foreground visibility and does not label an occluded editor as feedback", async () => {
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => host });
  await open(); await frame(160); await frame(180); expect(timing.report).toBeNull();
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => node });
  await frame(250); expect(timing.report?.ms.touchToVisible).toBe(240);
  node.style.opacity = "0"; expect(editorIsVisible(node)).toBe(false);
});
it("reports dismissal and cancels pending frame work instead of inventing a visible duration", async () => {
  await open(); await step(160, timing.dismiss); await frame(180);
  expect(timing.report?.outcome).toBe("dismissed"); expect(timing.report?.ms.touchToVisible).toBeUndefined(); expect(frames.size).toBe(0);
});
it("labels hidden documents separately and retains offline measurements locally", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await open(); vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await frame(160); await frame(180);
  expect(timing.report?.outcome).toBe("hidden"); expect(timing.report?.online).toBe(false);
  await React.act(async () => vi.runOnlyPendingTimers());
  expect(JSON.parse(localStorage.getItem("deeplog_entry_open_timings_v1")!)[0].online).toBe(false);
});
it("does not report scrolling/swiping without an editor click", async () => {
  await step(30, () => timing.pointerDown({ timeStamp: 10, pointerType: "touch", button: 0 } as React.PointerEvent));
  await step(50, timing.dismiss); expect(timing.report).toBeNull(); expect(publish).not.toHaveBeenCalled();
});
it("identifies a released stationary tap that never reaches the click handler", async () => {
  await step(30, () => timing.pointerDown({ timeStamp: 10, clientX: 20, clientY: 20, pointerType: "touch", button: 0 } as React.PointerEvent));
  await step(70, () => timing.pointerUp({ timeStamp: 60 } as React.PointerEvent));
  now = 1270; await React.act(async () => vi.advanceTimersByTime(1200));
  expect(timing.report?.outcome).toBe("no-click"); expect(timing.report?.ms.clickToVisible).toBeUndefined();
});
it("reports a click that fails to mount and excludes scroll gestures", async () => {
  await step(30, () => timing.pointerDown({ timeStamp: 10, clientX: 20, clientY: 20, pointerType: "touch", button: 0 } as React.PointerEvent));
  await step(40, () => timing.pointerMove({ clientX: 20, clientY: 50 } as React.PointerEvent));
  await step(70, () => timing.pointerUp({ timeStamp: 60 } as React.PointerEvent));
  await React.act(async () => vi.advanceTimersByTime(1500)); expect(timing.report).toBeNull();
  await step(2000, () => timing.click({ detail: 0, timeStamp: 1990 } as React.MouseEvent));
  now = 7000; await React.act(async () => vi.advanceTimersByTime(5000));
  expect(timing.report?.outcome).toBe("timeout"); expect(timing.report?.ms.clickToMount).toBeUndefined();
});
it("records initial press feedback separately from the full editor becoming visible", async () => {
  await step(30, () => timing.pointerDown({ timeStamp: 10, pointerType: "touch", button: 0 } as React.PointerEvent));
  await step(50, () => timing.feedback(50));
  await step(70, () => timing.pointerUp({ timeStamp: 60 } as React.PointerEvent));
  await step(90, () => timing.click({ detail: 1, timeStamp: 80 } as React.MouseEvent));
  await step(100, timing.ready); await step(140, timing.mounted); await step(150, () => timing.focused(node));
  await frame(160); await frame(180);
  expect(timing.report?.pressFeedback).toBe("v1");
  expect(timing.report?.ms.touchToFeedback).toBe(40);
  expect(timing.report?.ms.handlerToFeedback).toBe(20);
  expect(timing.report?.ms.touchToVisible).toBe(170);
});
