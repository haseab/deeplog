// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CombineEntryDialog } from "./src/components/combine-entry-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./src/components/ui/dialog";
import type { TimeEntry } from "./src/types";
import { SplitEntryDialog } from "./src/components/split-entry-dialog";

const older:TimeEntry={id:101,description:"Example activity",start:"2026-01-01T10:00:00Z",stop:"2026-01-01T10:10:00Z",duration:600,project_id:null,project_name:"No Project",project_color:"#6b7280",tags:[],tag_ids:[]};
const newer:TimeEntry={...older,id:102,start:older.stop!,stop:"2026-01-01T10:20:00Z"};

it("skips motion for desktop Split and Combine including their backdrops only", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const props = { open: true, onOpenChange: vi.fn(), onConfirm: vi.fn() };
  const check = async (element: React.ReactElement, animated: boolean) => {
    await React.act(async () => root.render(element));
    const dialog = document.querySelector('[role="dialog"]');
    const backdrop = document.querySelector(".fixed.inset-0[data-state]");
    for (const node of [dialog, backdrop]) {
      expect(node).not.toBeNull();
      expect(node!.classList.contains("data-[state=open]:animate-in")).toBe(animated);
      expect(node!.classList.contains("data-[state=closed]:animate-out")).toBe(animated);
      expect(node!.hasAttribute("animated")).toBe(false);
    }
    await React.act(async () => root.render(null));
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    expect(document.body.style.pointerEvents).not.toBe("none");
  };
  try {
    await check(React.createElement(SplitEntryDialog, props), false);
    await check(React.createElement(CombineEntryDialog, {
      ...props, previousEntry: older, currentEntry: newer,
    }), false);
    await check(React.createElement(Dialog, { open: true },
      React.createElement(DialogContent, null,
        React.createElement(DialogTitle, null, "Settings"),
        React.createElement(DialogDescription, null, "Preferences"),
      )), true);
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("confirms once per opening even if Enter repeats before the dialog unmounts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const confirm = vi.fn();
  const changed = vi.fn();
  const render = (open: boolean) =>
    root.render(
      React.createElement(SplitEntryDialog, { open, onOpenChange: changed, onConfirm: confirm }),
    );
  try {
    await React.act(async () => render(true));
    const input = document.querySelector("input")!;
    await React.act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat: true }),
      );
      expect(confirm).not.toHaveBeenCalled();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith(false);
    await React.act(async () => render(false));
    await React.act(async () => render(true));
    await React.act(async () => {
      document
        .querySelector("input")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("offers beginning and end offsets without starting a timer", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);const confirm=vi.fn();
 try {
  await React.act(async()=>root.render(React.createElement(SplitEntryDialog,{open:true,onOpenChange:vi.fn(),onConfirm:confirm,entryDuration:10})));
  const end=Array.from(document.querySelectorAll("button")).find(button=>button.textContent==="From end")!;
  const input = document.querySelector<HTMLInputElement>("input")!;
  await React.act(async()=>input.focus());
  input.setSelectionRange(1, 1);
  const beginning = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "From beginning")!;
  for (const button of [end, beginning, end]) {
    for (const type of ["pointerdown", "mousedown"]) {
      expect(button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))).toBe(false);
    }
    await React.act(async () => button.click());
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 1]);
  }
  expect(document.activeElement).toBe(input);
  expect(end.getAttribute("aria-pressed")).toBe("true");
  await React.act(async()=>document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(5,false);
 } finally {await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});

it("opens split as the shared mobile sheet and closes without applying changes", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.stubGlobal("matchMedia",()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);const confirm=vi.fn(),changed=vi.fn();
 try {
  await React.act(async()=>root.render(React.createElement(SplitEntryDialog,{open:true,onOpenChange:changed,onConfirm:confirm,entryDuration:10})));
  const sheet=document.querySelector('[role="dialog"]')!;
  expect(sheet.classList.contains("mobile-bottom-sheet")).toBe(true);
  expect(sheet.className).not.toMatch(/zoom-|translate-x-/);
  expect(document.querySelector<HTMLInputElement>("input")!.inputMode).toBe("numeric");
  expect(document.activeElement).toBe(document.querySelector("input"));
  await React.act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
  expect(changed).toHaveBeenCalledWith(false);expect(confirm).not.toHaveBeenCalled();
 } finally {await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});

it("keeps combine direction controls inside the mobile sheet without combining on selection",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.stubGlobal("matchMedia",()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);const confirm=vi.fn(),direction=vi.fn();
 try {
  await React.act(async()=>root.render(React.createElement(CombineEntryDialog,{open:true,onOpenChange:vi.fn(),currentEntry:newer,previousEntry:older,onConfirm:confirm,onDirectionChange:direction})));
  expect(document.querySelector('[role="dialog"]')!.classList.contains("mobile-bottom-sheet")).toBe(true);
  const above=Array.from(document.querySelectorAll("button")).find(button=>button.textContent==="Above")!;
  await React.act(async()=>above.click());expect(direction).toHaveBeenCalledWith(true);expect(confirm).not.toHaveBeenCalled();
 } finally {await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});

it("keeps the numeric keyboard focused and accepts negative minutes before or after typing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const confirm = vi.fn();
  try {
    await React.act(async () => root.render(React.createElement(SplitEntryDialog, {
      open: true, onOpenChange: vi.fn(), onConfirm: confirm, entryDuration: 10,
    })));
    const input = document.querySelector<HTMLInputElement>("#offsetMinutes")!;
    const sign = document.querySelector<HTMLButtonElement>('[aria-label="Negative minutes"]')!;
    const type = async (value: string) => React.act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const enter = async () => React.act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await React.act(async () => { sign.dispatchEvent(press); sign.click(); });
    expect(press.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("-5");
    await new Promise(requestAnimationFrame);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2]);
    await React.act(async () => sign.click());
    expect(input.value).toBe("5");
    await type("");
    await React.act(async () => sign.click());
    expect(input.value).toBe("-");
    await enter();
    expect(confirm).not.toHaveBeenCalled();
    await type("12.5");
    await enter();
    expect(confirm).not.toHaveBeenCalled();
    await React.act(async () => sign.click());
    expect(input.value).toBe("-12.5");
    await enter();
    expect(confirm).toHaveBeenCalledExactlyOnceWith(-12.5, true);
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
