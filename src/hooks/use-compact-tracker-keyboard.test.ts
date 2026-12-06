// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installCompactTrackerKeyboard, MOBILE_CREATE_EVENT } from "./use-compact-tracker-keyboard";
import { configureDeepLogFrontend } from "@/lib/frontend-runtime";
let root: HTMLDivElement;
let dispose: () => void;
let mobile = true, active = true;
const onAction = vi.fn(), onStop = vi.fn();
beforeEach(() => {
  mobile = active = true;
  vi.stubGlobal("matchMedia", () => ({ matches: mobile }));
  configureDeepLogFrontend({ isActive: () => active });
  root = document.createElement("div");
  root.innerHTML = '<button aria-label="Search">Search</button><button data-mobile-entry-id="11">First</button><button data-mobile-entry-id="12">Second</button><input aria-label="Filter" />';
  document.body.append(root);
  dispose = installCompactTrackerKeyboard({ root: { current: root }, onAction, onStop });
});
afterEach(() => { dispose(); root.remove(); configureDeepLogFrontend({}); vi.unstubAllGlobals(); vi.clearAllMocks(); document.documentElement.removeAttribute("data-settings-open"); });
const rows = () => [...root.querySelectorAll<HTMLButtonElement>("[data-mobile-entry-id]")];
function key(key: string, init: KeyboardEventInit = {}, target: Element = document.activeElement!) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event); return event;
}
it("moves real focus through cards with arrows, vim keys and endpoints", () => {
  key("ArrowDown", {}, document.body); expect(document.activeElement).toBe(rows()[0]);
  key("j"); expect(document.activeElement).toBe(rows()[1]);
  key("ArrowDown"); expect(document.activeElement).toBe(rows()[1]);
  key("k"); expect(document.activeElement).toBe(rows()[0]);
  key("End"); expect(document.activeElement).toBe(rows()[1]);
  key("Home"); expect(document.activeElement).toBe(rows()[0]);
});
it("retains native Tab, Enter and toolbar keyboard activation", () => {
  rows()[0].focus();
  expect(key("Tab").defaultPrevented).toBe(false);
  expect(key("Tab", { shiftKey: true }).defaultPrevented).toBe(false);
  expect(key("Enter").defaultPrevented).toBe(false);
  root.querySelector("button")!.focus();
  expect(key("ArrowDown").defaultPrevented).toBe(false);
});
it("routes actions to the focused entry and stops the running timer", () => {
  rows()[1].focus(); key("s"); expect(onAction).toHaveBeenLastCalledWith(12, "start");
  key("d"); expect(onAction).toHaveBeenLastCalledWith(12, "delete");
  key("x"); expect(onAction).toHaveBeenLastCalledWith(12, "split");
  key("c", { altKey: true }); expect(onAction).toHaveBeenLastCalledWith(12, "combine-reverse");
  key(" "); expect(onAction).toHaveBeenLastCalledWith(12, "select");
  key("s", { altKey: true }); expect(onStop).toHaveBeenCalledOnce();
});
it("opens new and past timer composers without starting a timer", () => {
  const create = vi.fn(); window.addEventListener(MOBILE_CREATE_EVENT, create);
  rows()[0].focus(); key("n"); key("e");
  expect(create.mock.calls.map(([event]) => event.detail.manual)).toEqual([false, true]);
  expect(onAction).not.toHaveBeenCalled(); window.removeEventListener(MOBILE_CREATE_EVENT, create);
});
it("leaves typing, composition, host shortcuts, other panes, dialogs and hidden trackers alone", () => {
  root.querySelector("input")!.focus(); expect(key("n").defaultPrevented).toBe(false);
  rows()[0].focus();
  expect(key("n", { metaKey: true }).defaultPrevented).toBe(false);
  expect(key("n", { isComposing: true }).defaultPrevented).toBe(false);
  mobile = false; expect(key("d").defaultPrevented).toBe(false); mobile = true;
  active = false; expect(key("d").defaultPrevented).toBe(false); active = true;
  document.documentElement.setAttribute("data-settings-open", "true"); expect(key("d").defaultPrevented).toBe(false); document.documentElement.removeAttribute("data-settings-open");
  const other = document.createElement("button"); document.body.append(other); other.focus(); expect(key("d").defaultPrevented).toBe(false); other.remove();
  const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); dialog.dataset.state = "open"; document.body.append(dialog);
  rows()[0].focus(); expect(key("d").defaultPrevented).toBe(false); dialog.remove();
  expect(onAction).not.toHaveBeenCalled();
});
it("refocuses cards and disposes its listener", () => {
  root.querySelector("button")!.focus(); key(".", { metaKey: true }); expect(document.activeElement).toBe(rows()[0]);
  dispose(); key("d"); expect(onAction).not.toHaveBeenCalled();
});
