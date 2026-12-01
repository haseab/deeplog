// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { toast as sonner } from "sonner";
import { toast, markToastSaving, triggerUndo, triggerToastSubmit, clearUndoAction } from "./toast";
vi.mock("./toast-diagnostics", () => ({recordToastDiagnostic:vi.fn()}));
afterEach(() => {clearUndoAction(); sonner.dismiss();});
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
