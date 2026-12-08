// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { DurationEditor } from "@/components/duration-editor";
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
