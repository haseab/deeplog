// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { DurationEditor } from "@/components/duration-editor";
import { configureDeepLogFrontend } from "./frontend-runtime";
import { toast as sonner } from "sonner";
import { toast, markToastSaving, triggerUndo, triggerToastSubmit, clearUndoAction } from "./toast";
vi.mock("./toast-diagnostics", () => ({recordToastDiagnostic:vi.fn()}));
afterEach(() => {clearUndoAction(); sonner.dismiss();});
it.each(["metaKey", "ctrlKey"])("lets %s+Enter save the active duration before submitting an older toast", async modifier => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const submit = vi.fn(), save = vi.fn();
  toast("Earlier pending edit", { submitAction: submit });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const capture = (event: KeyboardEvent) => {
    if (event.key === "Enter" && triggerToastSubmit(event)) {
      event.preventDefault(); event.stopPropagation();
    }
  };
  document.addEventListener("keydown", capture, true);
  try {
    await React.act(async () => root.render(React.createElement(DurationEditor, {
      duration: 240, startTime: "2026-01-01T10:00:00Z", endTime: "2026-01-01T10:04:00Z",
      onSaveWithForcePush: save, "data-testid": "duration",
    })));
    await React.act(async () => host.querySelector<HTMLElement>('[data-testid="duration"]')!.click());
    const input = host.querySelector("input")!;
    expect(input).not.toBeNull();
    await React.act(async () => input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", [modifier]: true, bubbles: true, cancelable: true,
    })));
    expect(save).toHaveBeenCalledExactlyOnceWith(240);
    expect(submit).not.toHaveBeenCalled();
    // Closing the editor preserves the older action for an explicit submit.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", [modifier]: true, bubbles: true, cancelable: true }));
    expect(submit).toHaveBeenCalledOnce();
  } finally {
    document.removeEventListener("keydown", capture, true);
    await React.act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});
it("removes the committed toast's visible Undo and keyboard actions while preserving another pending edit", () => {
  const earlierUndo = vi.fn(), committedUndo = vi.fn(), committedSubmit = vi.fn();
  const earlier = toast("Pending first", {action:{label:"Undo",onClick:earlierUndo}})!;
  const committed = toast("Pending second", {action:{label:"Undo",onClick:committedUndo},submitAction:committedSubmit})!;
  markToastSaving(committed,"Deleting entry…");
  const saved = sonner.getToasts().find(item => item.id === committed);
  expect(saved && "action" in saved ? saved.action : undefined).toBeNull();
  expect(triggerUndo()).toEqual({toastId:earlier});
  expect(earlierUndo).toHaveBeenCalledOnce(); expect(committedUndo).not.toHaveBeenCalled();
  expect(triggerToastSubmit()).toBe(false); expect(committedSubmit).not.toHaveBeenCalled();
});

it.each(["hidden", "pagehide"])("submits every pending toast once on %s without waiting for its timer", event => {
  const first = vi.fn(), second = vi.fn(), undone = vi.fn();
  toast("Undone change", { submitAction: undone, action: { label: "Undo", onClick: vi.fn() } });
  triggerUndo();
  toast("First pending change", { submitAction: first });
  toast("Second pending change", { submitAction: second });
  const visibility = vi.spyOn(document, "visibilityState", "get");
  try {
    visibility.mockReturnValue("visible"); document.dispatchEvent(new Event("visibilitychange"));
    expect(first).not.toHaveBeenCalled(); expect(second).not.toHaveBeenCalled();
    visibility.mockReturnValue("hidden");
    if (event === "hidden") document.dispatchEvent(new Event("visibilitychange"));
    else window.dispatchEvent(new Event("pagehide"));
    // Browser exit can deliver both events, then the original timer can fire.
    window.dispatchEvent(new Event("pagehide")); document.dispatchEvent(new Event("visibilitychange"));
    expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce();
    expect(undone).not.toHaveBeenCalled(); expect(triggerToastSubmit()).toBe(false);
  } finally { visibility.mockRestore(); }
});

it("preserves review-only actions and continues submitting other pending changes", () => {
  const deferred = vi.fn(() => false), ready = vi.fn();
  toast("Bulk preview", { backgroundSubmitAction: deferred, action: {label:"Undo", onClick:vi.fn()} });
  expect(triggerToastSubmit()).toBe(false);
  toast("Ready edit", {submitAction: ready});
  window.dispatchEvent(new Event("pagehide"));
  expect(deferred).toHaveBeenCalledOnce(); expect(ready).toHaveBeenCalledOnce();
  expect(triggerUndo()).toBeTruthy();
});

it("submits when the BB tracker is hidden and releases its host subscription", () => {
  let visible = true;
  let changed: (() => void) | undefined;
  const stop = vi.fn();
  configureDeepLogFrontend({ isTrackingVisible: () => visible, subscribeTrackingVisibility: listener => { changed = listener; return stop; } });
  try {
    const submit = vi.fn();
    toast("BB pending edit", { submitAction: submit });
    changed?.(); expect(submit).not.toHaveBeenCalled();
    visible = false; changed?.();
    expect(submit).toHaveBeenCalledOnce(); expect(stop).toHaveBeenCalledOnce();
  } finally { clearUndoAction(); configureDeepLogFrontend({}); }
});
