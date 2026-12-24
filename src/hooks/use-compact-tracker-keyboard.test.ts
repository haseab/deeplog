// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installCompactTrackerKeyboard, MOBILE_CREATE_EVENT } from "./use-compact-tracker-keyboard";
import { configureDeepLogFrontend } from "@/lib/frontend-runtime";
let root: HTMLDivElement, dock: HTMLDivElement;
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
  dock = document.createElement("div"); dock.dataset.testid = "mobile-timer-dock";
  dock.innerHTML = '<button aria-label="Edit running timer">Current timer</button><button>New timer</button>';
  document.body.append(dock);
  dispose = installCompactTrackerKeyboard({ root: { current: root }, onAction, onStop });
});
afterEach(() => { dispose(); root.remove(); dock.remove(); configureDeepLogFrontend({}); vi.unstubAllGlobals(); vi.clearAllMocks(); document.documentElement.removeAttribute("data-settings-open"); });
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
it("moves actual focus with Tab and Shift+Tab, while preserving entry Enter and toolbar arrows", () => {
  rows()[0].focus();
  expect(key("Tab").defaultPrevented).toBe(true); expect(document.activeElement).toBe(rows()[1]);
  expect(key("Tab", { shiftKey: true }).defaultPrevented).toBe(true); expect(document.activeElement).toBe(rows()[0]);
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

it("traverses the separate timer dock after the list, even without browser native Tab behavior", () => {
  root.querySelector("input")!.focus();
  expect(key("Tab").defaultPrevented).toBe(true); expect(document.activeElement).toBe(dock.querySelector("button"));
  key("Tab"); expect(document.activeElement).toBe(dock.querySelectorAll("button")[1]);
  expect(key("Tab").defaultPrevented).toBe(false); // May leave the tracker at its boundary.
  key("Tab", { shiftKey: true }); expect(document.activeElement).toBe(dock.querySelector("button"));
  key("Tab", { shiftKey: true }); expect(document.activeElement).toBe(root.querySelector("input"));
});
it("focuses the running timer with 0 and never starts or stops a timer", () => {
  rows()[0].focus(); expect(key("0").defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(dock.querySelector("button"));
  expect(onAction).not.toHaveBeenCalled(); expect(onStop).not.toHaveBeenCalled();
  root.querySelector("input")!.focus(); expect(key("0").defaultPrevented).toBe(false);
});
it("skips hidden and disabled controls rather than parking focus in invisible desktop rows", () => {
  rows()[0].insertAdjacentHTML("afterend", '<div style="display:none"><button>Hidden</button></div><button disabled>Disabled</button>');
  rows()[0].focus(); key("Tab"); expect(document.activeElement).toBe(rows()[1]);
});
it("leaves modal Tab trapping to the modal rather than moving to the dock", () => {
  const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); modal.dataset.state = "open";
  modal.innerHTML = '<input />'; document.body.append(modal); modal.querySelector("input")!.focus();
  expect(key("Tab").defaultPrevented).toBe(false); modal.remove();
});

it("delegates entry actions to the shared table handler while keeping native mobile navigation", () => {
  dispose();
  dispose = installCompactTrackerKeyboard({ root: { current: root }, onAction, onStop, delegateEntryActions: true });
  rows()[1].focus();
  for (const [name, init] of [["c", {}], ["ç", { altKey: true, code: "KeyC" }], ["x", {}], ["d", {}], ["s", {}], ["p", {}], ["t", {}]] as [string, KeyboardEventInit][]) {
    expect(key(name, init).defaultPrevented).toBe(false);
  }
  expect(onAction).not.toHaveBeenCalled();
  expect(key("ArrowUp").defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(rows()[0]);
  key(" "); expect(onAction).toHaveBeenCalledWith(11, "select");
});

it("routes shortcuts to the focused running timer in the separate dock", () => {
  dispose();
  dispose = installCompactTrackerKeyboard({ root: { current: root }, onAction, onStop, delegateEntryActions: true });
  const current = dock.querySelector<HTMLButtonElement>('[aria-label="Edit running timer"]')!;
  current.dataset.mobileCurrentEntryId = "21";
  key("0", {}, rows()[0]);
  expect(document.activeElement).toBe(current);
  for (const [name, init, action] of [
    ["s", {}, "start"], ["d", {}, "delete"], ["x", {}, "split"], ["c", {}, "combine"],
    ["ç", { altKey: true, code: "KeyC" }, "combine-reverse"], ["p", {}, "pin"],
    ["u", {}, "toggle-sharing"], ["Backspace", { metaKey: true }, "delete"],
  ] as [string, KeyboardEventInit, string][]) {
    expect(key(name, init).defaultPrevented).toBe(true);
    expect(onAction).toHaveBeenLastCalledWith(21, action);
  }
  onAction.mockClear();
  key("u", { repeat: true }); key("u", { ctrlKey: true }); key("u", { shiftKey: true });
  key("d", { repeat: true }); key("x", { isComposing: true }); key("c", { metaKey: true });
  expect(onAction).not.toHaveBeenCalled();
  key("ß", { altKey: true, code: "KeyS" }); expect(onStop).toHaveBeenCalledOnce();
});

it("does not target the running timer from another dock control or an open editor", () => {
  const current = dock.querySelector<HTMLButtonElement>('[aria-label="Edit running timer"]')!;
  current.dataset.mobileCurrentEntryId = "21";
  dock.querySelectorAll<HTMLButtonElement>("button")[1].focus(); key("d");
  const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); dialog.dataset.state = "open";
  document.body.append(dialog); current.focus(); key("d"); dialog.remove();
  expect(onAction).not.toHaveBeenCalled();
});
