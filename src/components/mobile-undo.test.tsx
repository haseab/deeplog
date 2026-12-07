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


// Exercise the installed window listener, including propagation into table handlers.
import { afterEach, beforeEach, describe } from "vitest";
import { installShortcutBindings, SHORTCUT_STORAGE_KEY } from "@/lib/keyboard-shortcuts";
import { configureDeepLogFrontend } from "@/lib/frontend-runtime";
describe("compact history undo shortcut", () => {
  let release: () => void;
  let compact = true;
  beforeEach(() => {
    compact = true;
    clearUndoAction();
    localStorage.clear();
    vi.stubGlobal("matchMedia", () => ({ matches: compact }));
    release = installShortcutBindings();
  });
  afterEach(() => {
    release();
    clearUndoAction();
    toast.dismiss();
    configureDeepLogFrontend({});
    document.body.replaceChildren();
    document.documentElement.removeAttribute("data-settings-open");
    document.documentElement.removeAttribute("data-shortcut-recording");
    vi.unstubAllGlobals();
  });
  function press(target: EventTarget = document.body, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: true, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
  }
  it.each(["metaKey", "ctrlKey"])("undoes exactly one latest change using %s", modifier => {
    const first = vi.fn(), second = vi.fn(), table = vi.fn();
    toast("Earlier shortcut change", { action: { label: "Undo", onClick: first } });
    toast("Latest shortcut change", { action: { label: "Undo", onClick: second } });
    document.addEventListener("keydown", table, { once: true });
    expect(press(document.body, { metaKey: false, [modifier]: true }).defaultPrevented).toBe(true);
    expect(second).toHaveBeenCalledOnce(); expect(first).not.toHaveBeenCalled(); expect(table).not.toHaveBeenCalled();
    document.removeEventListener("keydown", table);
    press(); expect(first).toHaveBeenCalledOnce();
    expect(press().defaultPrevented).toBe(false);
  });
  it.each(["input", "textarea", "editable", "textbox"])("preserves native undo in %s", kind => {
    const undo = vi.fn(); toast("Editing shortcut change", { action: { label: "Undo", onClick: undo } });
    const field = document.createElement(kind === "editable" || kind === "textbox" ? "div" : kind);
    if (kind === "editable") field.setAttribute("contenteditable", "");
    if (kind === "textbox") field.setAttribute("role", "textbox");
    document.body.append(field);
    expect(press(field).defaultPrevented).toBe(false); expect(undo).not.toHaveBeenCalled();
  });
  it("respects custom and disabled bindings", () => {
    const undo = vi.fn(); toast("Custom shortcut change", { action: { label: "Undo", onClick: undo } });
    localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify({ undo: "Mod+u" }));
    window.dispatchEvent(new Event("shortcuts-changed"));
    press(); expect(undo).not.toHaveBeenCalled();
    press(document.body, { key: "u", code: "KeyU" }); expect(undo).toHaveBeenCalledOnce();
    toast("Disabled shortcut change", { action: { label: "Undo", onClick: undo } });
    localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify({ undo: "" }));
    window.dispatchEvent(new Event("shortcuts-changed"));
    press(); expect(undo).toHaveBeenCalledOnce();
  });
  it("does not consume desktop, hidden, composing, modified, or settings events", () => {
    const undo = vi.fn(); toast("Guarded shortcut change", { action: { label: "Undo", onClick: undo } });
    compact = false; expect(press().defaultPrevented).toBe(false); compact = true;
    configureDeepLogFrontend({ isActive: () => false }); expect(press().defaultPrevented).toBe(false); configureDeepLogFrontend({});
    press(document.body, { isComposing: true }); press(document.body, { shiftKey: true }); press(document.body, { altKey: true });
    document.documentElement.setAttribute("data-settings-open", ""); press(); document.documentElement.removeAttribute("data-settings-open");
    document.documentElement.setAttribute("data-shortcut-recording", ""); press();
    expect(undo).not.toHaveBeenCalled();
  });
  it("suppresses held-key repeats and releases its listener", () => {
    const undo = vi.fn(); toast("Repeat shortcut change", { action: { label: "Undo", onClick: undo } });
    expect(press(document.body, { repeat: true }).defaultPrevented).toBe(true); expect(undo).not.toHaveBeenCalled();
    release(); expect(press().defaultPrevented).toBe(false); expect(undo).not.toHaveBeenCalled();
  });
});
