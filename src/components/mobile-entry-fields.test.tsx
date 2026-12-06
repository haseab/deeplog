// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileEntryDescription } from "./mobile-entry-fields";
import { installShortcutBindings, SHORTCUT_STORAGE_KEY } from "@/lib/keyboard-shortcuts";

let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear(); host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { dispose?.(); dispose = undefined; await React.act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
function Editor({ initial = "Example activity" }: { initial?: string }) {
  const [value, setValue] = React.useState(initial);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  return <><MobileEntryDescription inputRef={ref} value={value} onValueChange={setValue} onClear={() => setValue("")} onChange={event => setValue(event.target.value)}/><button onClick={() => setValue("Suggested activity")}>Suggestion</button></>;
}
const input = () => host.querySelector("textarea")!;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const click = (element: HTMLElement) => React.act(async () => element.click());
async function type(value: string) {
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const key = (key: string, init: KeyboardEventInit = {}) => React.act(async () => {
  const event = new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true, ...init }); input().dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});
it("keeps undo scoped to description edits and restores Clear, including an empty field", async () => {
  await React.act(async () => root.render(<Editor/>));
  expect(button("Undo description edit")).toBeNull();
  await type("Edited notes"); await click(button("Clear description")); expect(input().value).toBe("");
  await click(button("Undo description edit")); expect(input().value).toBe("Edited notes"); expect(document.activeElement).toBe(input());
  await key("z"); expect(input().value).toBe("Example activity"); expect(button("Undo description edit").disabled).toBe(true);
  await key("z", { shiftKey: true }); expect(input().value).toBe("Edited notes");
  await click(button("Redo description edit")); expect(input().value).toBe("");
});
it("undoes suggestion replacement and restores its previous selection", async () => {
  await React.act(async () => root.render(<Editor/>));
  input().focus(); input().setSelectionRange(2, 7, "backward");
  await React.act(async () => input().dispatchEvent(new Event("select", { bubbles: true })));
  await click([...host.querySelectorAll("button")].find(el => el.textContent === "Suggestion")!);
  expect(input().value).toBe("Suggested activity"); await key("z");
  expect(input().value).toBe("Example activity"); expect(input().selectionStart).toBe(2); expect(input().selectionEnd).toBe(7); expect(input().selectionDirection).toBe("backward");
});
it("clears redo after a new edit and never reverts to another mounted editor's text", async () => {
  await React.act(async () => root.render(<Editor/>));
  await type("First edit"); await type("Second edit"); await key("z");
  await type("Different edit"); expect(button("Redo description edit").disabled).toBe(true);
  await React.act(async () => root.render(<Editor key="another-entry" initial="Another entry"/>));
  expect(input().value).toBe("Another entry"); expect(button("Undo description edit")).toBeNull();
});
it("supports editing-menu historyUndo and historyRedo events", async () => {
  await React.act(async () => root.render(<Editor/>)); await type("Edited notes");
  for (const [inputType, value] of [["historyUndo", "Example activity"], ["historyRedo", "Edited notes"]]) {
    await React.act(async () => {
      const event = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }); input().dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
    });
    expect(input().value).toBe(value);
  }
});
it("leaves text undo available when application Undo is disabled or rebound", async () => {
  localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify({ undo: "" })); dispose = installShortcutBindings();
  await React.act(async () => root.render(<Editor/>)); await type("Edited notes"); await key("z"); expect(input().value).toBe("Example activity");
  await key("y", { metaKey: false, ctrlKey: true }); expect(input().value).toBe("Edited notes");
});
it("does not treat composing keyboard events as Undo", async () => {
  await React.act(async () => root.render(<Editor/>)); await type("Edited notes");
  await React.act(async () => {
    const event = new KeyboardEvent("keydown", { key: "z", metaKey: true, isComposing: true, bubbles: true, cancelable: true }); input().dispatchEvent(event); expect(event.defaultPrevented).toBe(false);
  });
  expect(input().value).toBe("Edited notes");
});
