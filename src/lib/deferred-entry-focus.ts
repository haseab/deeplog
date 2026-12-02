import { editorIsVisible } from "./entry-open-timing";
import { deepLogFrontendHost } from "./frontend-runtime";

export type EntryKeyboardReport = {
  revision: "entry-keyboard-v1"; mode: "inputmode-handoff"; id: string; at: number;
  outcome: "viewport-shrank" | "not-observed" | "cancelled" | "not-visible" | "focus-failed" | "focus-moved" | "hidden";
  primed: boolean; focused: boolean; viewportDrop: number;
  ms: { prime: number; request?: number; viewportChange?: number };
};

/** Preserve the gesture's input session, then enable the keyboard after paint. */
export function focusEntryAfterPaint(input: HTMLTextAreaElement, heading: HTMLElement | null, id = crypto.randomUUID()) {
  let ended = false, frame = 0, requested = false;
  let task: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const start = performance.now(), at = Date.now();
  const view = window.visualViewport;
  const initialHeight = view?.height ?? window.innerHeight;
  const originalMode = input.getAttribute("inputmode");
  let requestTime: number | undefined;
  let viewportDrop = 0;
  const restoreMode = () => {
    if (originalMode === null) input.removeAttribute("inputmode");
    else input.setAttribute("inputmode", originalMode);
  };
  // Focus the actual editor, not a proxy that has to transfer focus later.
  // inputmode=none establishes the input session without requesting a keyboard.
  const handoff = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const focusAtEnd = () => {
    input.focus({ preventScroll: true });
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
  };
  if (handoff) {
    input.setAttribute("inputmode", "none");
    focusAtEnd();
  }
  const primed = document.activeElement === input;
  const prime = performance.now() - start;
  const finish = (outcome: EntryKeyboardReport["outcome"]) => {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(frame); clearTimeout(task); clearTimeout(deadline);
    view?.removeEventListener("resize", resized);
    window.removeEventListener("resize", resized);
    // Never leave a suppressed keyboard behind after cancellation/failure.
    // Blur before restoring if we never requested it, to avoid opening on close.
    if (handoff && !requested && document.activeElement === input) input.blur();
    restoreMode();
    const report: EntryKeyboardReport = {
      revision: "entry-keyboard-v1", mode: "inputmode-handoff", id, at, outcome,
      primed, focused: document.activeElement === input, viewportDrop: Math.round(viewportDrop),
      ms: { prime: Math.round(prime), ...(requestTime === undefined ? {} : { request: Math.round(requestTime - start) }),
        ...(outcome !== "viewport-shrank" ? {} : { viewportChange: Math.round(performance.now() - start) }) },
    };
    setTimeout(() => {
      try {
        const key = "deeplog_entry_keyboard_timings_v1";
        const old = JSON.parse(localStorage.getItem(key) || "[]");
        localStorage.setItem(key, JSON.stringify([...(Array.isArray(old) ? old.slice(-29) : []), report]));
      } catch { /* Optional diagnostic storage. */ }
      console.info("[deeplog-entry-keyboard]", report);
      try { deepLogFrontendHost().reportEntryKeyboardTiming?.(report); } catch { /* Optional host. */ }
    }, 0);
  };
  const resized = () => {
    if (!requested || ended) return;
    viewportDrop = Math.max(viewportDrop, initialHeight - (view?.height ?? window.innerHeight));
    // A viewport reduction is evidence, not a native keyboard visibility API.
    if (document.activeElement === input && viewportDrop >= 100) finish("viewport-shrank");
  };
  const request = () => {
    if (ended) return;
    if (!input.isConnected) { finish("cancelled"); return; }
    if (document.visibilityState !== "visible") { finish("hidden"); return; }
    if (handoff ? document.activeElement !== input : (document.activeElement !== heading && document.activeElement !== document.body)) { finish("focus-moved"); return; }
    if (!editorIsVisible(input)) {
      if (performance.now() - start < 1000) frame = requestAnimationFrame(request);
      else finish("not-visible");
      return;
    }
    requested = true;
    requestTime = performance.now();
    view?.addEventListener("resize", resized);
    window.addEventListener("resize", resized);
    // WebKit updates the input view when inputmode changes on its focused input.
    // Keep focus throughout; a new asynchronous focus would lose the gesture.
    restoreMode();
    if (!handoff) focusAtEnd();
    resized();
    if (!ended) deadline = setTimeout(() => finish("not-observed"), 1500);
  };
  if (handoff && !primed) task = setTimeout(() => finish("focus-failed"), 0);
  else frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => { task = setTimeout(request, 0); });
  });
  return () => finish("cancelled");
}
