"use client";
import { useEffect, type RefObject } from "react";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";

export const MOBILE_CREATE_EVENT = "deeplog:mobile-create";
const rowSelector = "button[data-mobile-entry-id]";
const interactive = 'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="dialog"], [role="menu"], [role="listbox"]';

type Options = {
  root: RefObject<HTMLElement | null>;
  onAction: (id: number, action: "start" | "delete" | "split" | "combine" | "combine-reverse" | "pin" | "select") => void;
  onStop: () => void;
};
/** Compact cards use real DOM focus; Tab keeps reaching the toolbar and timer dock. */
export function installCompactTrackerKeyboard({ root, onAction, onStop }: Options) {
  const handle = (event: KeyboardEvent) => {
    if (!window.matchMedia("(max-width: 767px)").matches || deepLogFrontendHost().isActive?.() === false ||
        event.defaultPrevented || event.isComposing || document.documentElement.hasAttribute("data-shortcut-recording") ||
        document.documentElement.hasAttribute("data-settings-open")) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest(interactive) || document.querySelector('[role="dialog"][data-state="open"], [role="menu"][data-state="open"]')) return;
    // A split pane, sidebar, or another app's controls retain their own shortcuts.
    if (target && target !== document.body && !root.current?.contains(target) && !target.closest('[data-testid="mobile-timer-dock"]')) return;
    const rows = Array.from(root.current?.querySelectorAll<HTMLButtonElement>(rowSelector) ?? []);
    const row = target?.closest<HTMLButtonElement>(rowSelector);
    const key = event.key.toLowerCase();
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (plain && (key === "n" || key === "e")) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent(MOBILE_CREATE_EVENT, { detail: { manual: key === "e" } }));
      return;
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (key === "s" || event.code === "KeyS")) {
      event.preventDefault(); onStop(); return;
    }
    const refocus = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === ".";
    if (refocus || (plain && ["arrowdown", "arrowup", "j", "k", "home", "end"].includes(key) &&
        (!target?.closest('button, a, summary, [role="button"]') || row))) {
      if (!rows.length) return;
      event.preventDefault();
      const current = row ? rows.indexOf(row) : -1;
      const next = refocus || key === "home" ? 0 : key === "end" ? rows.length - 1 :
        Math.max(0, Math.min(rows.length - 1, current < 0 ? 0 : current + (["arrowup", "k"].includes(key) ? -1 : 1)));
      rows[next].focus({ preventScroll: true });
      rows[next].scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (!row || event.metaKey || event.ctrlKey) return;
    const actions: Record<string, Parameters<Options["onAction"]>[1]> = { s: "start", d: "delete", x: "split", c: "combine", p: "pin", " ": "select" };
    const action = plain ? actions[key] :
      event.altKey && !event.shiftKey && (key === "c" || event.code === "KeyC") ? "combine-reverse" : undefined;
    if (!action) return;
    event.preventDefault();
    onAction(Number(row.dataset.mobileEntryId), action);
  };
  document.addEventListener("keydown", handle);
  return () => document.removeEventListener("keydown", handle);
}
export function useCompactTrackerKeyboard(options: Options) {
  useEffect(() => installCompactTrackerKeyboard(options), [options.root, options.onAction, options.onStop]);
}
