// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { toast, markToastSaving, clearUndoAction } from "@/lib/toast";
import { MobileUndo } from "./mobile-undo";
vi.mock("@/lib/toast-diagnostics",()=>({recordToastDiagnostic:vi.fn()}));
it("keeps one inline control for the latest undoable change and reveals the previous one",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  const first=vi.fn(),second=vi.fn();
  await React.act(async()=>root.render(<MobileUndo/>));expect(host.querySelector("button")).toBeNull();
  let earlier:string|number|undefined;
  await React.act(async()=>{
    earlier=toast("First change",{action:{label:"Undo",onClick:first}});
    toast("Second change",{action:{label:"Undo",onClick:second}});
  });
  expect(host.querySelectorAll("button")).toHaveLength(1);
  await React.act(async()=>host.querySelector("button")!.click());expect(second).toHaveBeenCalledOnce();expect(first).not.toHaveBeenCalled();
  expect(host.querySelector("button")).not.toBeNull();
  await React.act(async()=>markToastSaving(earlier!,"Saving…"));expect(host.querySelector("button")).toBeNull();
  await React.act(async()=>root.unmount());host.remove();clearUndoAction();toast.dismiss();vi.unstubAllGlobals();
});
