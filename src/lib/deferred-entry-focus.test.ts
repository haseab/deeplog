// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { focusEntryAfterPaint } from "./deferred-entry-focus";
import { editorIsVisible } from "./entry-open-timing";
import { configureDeepLogFrontend } from "./frontend-runtime";
vi.mock("./entry-open-timing", () => ({ editorIsVisible: vi.fn(() => true) }));
afterEach(() => { configureDeepLogFrontend({}); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); });
function setup() {
  vi.useFakeTimers();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
  const frames = new Map<number, FrameRequestCallback>(); let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
  const frame = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn(0)); };
  const heading = document.createElement("h2"); heading.tabIndex = -1;
  const input = document.createElement("textarea");
  document.body.append(heading, input); heading.focus();
  const report = vi.fn(); configureDeepLogFrontend({ reportEntryKeyboardTiming: report });
  return { heading, input, frame, report };
}
it("primes the real input synchronously and enables its keyboard only after paint", () => {
  const { input, heading, frame } = setup();
  input.value = "Planning 📝";
  input.setSelectionRange(0, 0);
  const focus = vi.spyOn(input, "focus");
  const cancel = focusEntryAfterPaint(input, heading);
  expect(document.activeElement).toBe(input); expect(input.inputMode).toBe("none");
  expect(input.selectionStart).toBe(input.value.length);
  expect(input.selectionEnd).toBe(input.value.length);
  frame(); vi.runOnlyPendingTimers(); expect(input.inputMode).toBe("none");
  frame(); expect(input.inputMode).toBe("none");
  vi.runOnlyPendingTimers(); expect(input.hasAttribute("inputmode")).toBe(false);
  expect(focus).toHaveBeenCalledTimes(1); expect(document.activeElement).toBe(input);
  cancel();
});
it("cancels a closed editor, restores inputmode and never steals new focus", () => {
  const { input, heading, frame, report } = setup(); input.inputMode = "text";
  const cancel = focusEntryAfterPaint(input, heading); frame(); cancel(); frame(); vi.runOnlyPendingTimers();
  expect(document.activeElement).not.toBe(input); expect(input.inputMode).toBe("text");
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ outcome: "cancelled", primed: true, ms: { prime: expect.any(Number) } }));
  focusEntryAfterPaint(input, heading);
  const button = document.createElement("button"); document.body.append(button); button.focus();
  frame(); frame(); vi.runOnlyPendingTimers(); vi.runOnlyPendingTimers();
  expect(document.activeElement).toBe(button); expect(input.inputMode).toBe("text");
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "focus-moved" }));
});
it("keeps the keyboard suppressed while the editor is not visible", () => {
  const { input, heading, frame } = setup();
  vi.mocked(editorIsVisible).mockReturnValueOnce(false).mockReturnValue(true);
  const cancel = focusEntryAfterPaint(input, heading); frame(); frame(); vi.runOnlyPendingTimers();
  expect(input.inputMode).toBe("none");
  frame(); expect(input.hasAttribute("inputmode")).toBe(false); cancel();
});
it("reports viewport evidence separately from successful DOM focus", () => {
  const { input, heading, frame, report } = setup();
  const view = new EventTarget() as EventTarget & { height: number }; view.height = 800;
  vi.stubGlobal("visualViewport", view);
  const cancel = focusEntryAfterPaint(input, heading); frame(); frame(); vi.runOnlyPendingTimers();
  view.height = 450; view.dispatchEvent(new Event("resize")); vi.runOnlyPendingTimers();
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "viewport-shrank", primed: true, focused: true, viewportDrop: 350, ms: { prime: expect.any(Number), request: expect.any(Number), viewportChange: expect.any(Number) } }));
  cancel(); vi.runOnlyPendingTimers(); expect(report).toHaveBeenCalledTimes(1);
});
it("reports when the keyboard request produced no viewport evidence", () => {
  const { input, heading, frame, report } = setup();
  focusEntryAfterPaint(input, heading); frame(); frame(); vi.runOnlyPendingTimers();
  vi.advanceTimersByTime(1500); vi.runOnlyPendingTimers();
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ outcome: "not-observed", primed: true, focused: true, viewportDrop: 0 }));
});
it("preserves deferred normal focus on other platforms", () => {
  const { input, heading, frame } = setup();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android");
  input.value = "Example description"; input.setSelectionRange(0, 0);
  const cancel = focusEntryAfterPaint(input, heading);
  expect(document.activeElement).toBe(heading); expect(input.hasAttribute("inputmode")).toBe(false);
  frame(); frame(); vi.runOnlyPendingTimers(); expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(input.value.length); expect(input.selectionEnd).toBe(input.value.length); cancel();
});

it("preserves a manually positioned caret when enabling the keyboard", () => {
  const { input, heading, frame } = setup(); input.value = "Example activity";
  const cancel = focusEntryAfterPaint(input, heading);
  expect(input.selectionStart).toBe(input.value.length);
  input.setSelectionRange(3, 3);
  frame(); frame(); vi.runOnlyPendingTimers();
  expect(input.selectionStart).toBe(3); expect(input.selectionEnd).toBe(3);
  cancel();
});
