"use client";
import * as React from "react";

type Snapshot = { value: string; start: number; end: number; direction: "forward" | "backward" | "none" };
const snapshot = (value: string): Snapshot => ({ value, start: value.length, end: value.length, direction: "none" });
const read = (input: HTMLTextAreaElement): Snapshot => ({ value: input.value, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection });

/** In-memory history for one controlled input, including non-typing replacements. */
export function useTextHistory(value: string, onChange: (value: string) => void, inputRef: React.RefObject<HTMLTextAreaElement | null>) {
  const history = React.useRef({ past: [] as Snapshot[], current: snapshot(value), future: [] as Snapshot[] });
  const pending = React.useRef<Snapshot | null>(null);
  const [, update] = React.useReducer((n: number) => n + 1, 0);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const record = React.useCallback((next: Snapshot) => {
    const state = history.current;
    if (next.value !== state.current.value) {
      state.past.push(state.current);
      if (state.past.length > 100) state.past.shift();
      state.future = [];
    }
    state.current = next;
  }, []);
  React.useLayoutEffect(() => {
    const restored = pending.current;
    if (restored && value === restored.value) {
      pending.current = null;
      inputRef.current?.setSelectionRange(restored.start, restored.end, restored.direction);
      return;
    }
    if (value !== history.current.current.value) {
      pending.current = null;
      record(snapshot(value));
      update();
    }
  }, [value, record, inputRef]);
  const travel = React.useCallback((redo: boolean) => {
    const state = history.current;
    const next = (redo ? state.future : state.past).pop();
    if (!next) return;
    const input = inputRef.current;
    if (input?.value === state.current.value) state.current = read(input);
    (redo ? state.past : state.future).push(state.current);
    state.current = next;
    pending.current = next;
    onChangeRef.current(next.value);
    input?.focus({ preventScroll: true });
    update();
  }, [inputRef]);
  // iOS editing menus emit beforeinput rather than a keydown.
  React.useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const before = (event: InputEvent) => {
      if (event.isComposing) return;
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        if (!event.cancelable) return;
        event.preventDefault(); event.stopPropagation();
        travel(event.inputType === "historyRedo");
      } else if (input.value === history.current.current.value) {
        history.current.current = read(input);
      }
    };
    const select = () => {
      if (input.value === history.current.current.value) history.current.current = read(input);
    };
    input.addEventListener("beforeinput", before);
    input.addEventListener("select", select);
    return () => { input.removeEventListener("beforeinput", before); input.removeEventListener("select", select); };
  }, [inputRef, travel]);
  return {
    canUndo: history.current.past.length > 0,
    canRedo: history.current.future.length > 0,
    undo: () => travel(false), redo: () => travel(true),
    rememberSelection: () => {
      const input = inputRef.current;
      if (input?.value === history.current.current.value) history.current.current = read(input);
    },
    change: (input: HTMLTextAreaElement) => { record(read(input)); update(); },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && !(key === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey)) return;
      event.preventDefault(); event.stopPropagation();
      travel(key === "y" || event.shiftKey);
    },
  };
}
