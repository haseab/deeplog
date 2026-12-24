"use client";
import { useEffect, type RefObject } from "react";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";

export const MOBILE_CREATE_EVENT = "deeplog:mobile-create";
const rowSelector = "button[data-mobile-entry-id]";
const focusableSelector = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]';
function focusable(element: HTMLElement) {
  if (element.tabIndex < 0 || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const closedDetails = element.closest("details:not([open])");
  if (closedDetails && element !== closedDetails.querySelector("summary")) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}
const interactive = 'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="dialog"], [role="menu"], [role="listbox"]';

type Options = {
  root: RefObject<HTMLElement | null>;
  delegateEntryActions?: boolean;
  onAction: (id: number, action: "start" | "delete" | "split" | "combine" | "combine-reverse" | "pin" | "toggle-sharing" | "select") => void;
  onStop: () => void;
};
/** Compact controls and the separate portal dock share one explicit Tab order. */
export function installCompactTrackerKeyboard({ root, onAction, onStop, delegateEntryActions }: Options) {
  const handle = (event: KeyboardEvent) => {
    if (!window.matchMedia("(max-width: 767px)").matches || deepLogFrontendHost().isActive?.() === false ||
        event.defaultPrevented || event.isComposing || document.documentElement.hasAttribute("data-shortcut-recording") ||
        document.documentElement.hasAttribute("data-settings-open")) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('[role="dialog"], [role="menu"], [role="listbox"]') ||
        document.querySelector('[role="dialog"][data-state="open"], [role="menu"][data-state="open"]')) return;
    // A split pane, sidebar, or another app's controls retain their own shortcuts.
    if (target && target !== document.body && !root.current?.contains(target) && !target.closest('[data-testid="mobile-timer-dock"]')) return;
    const portal = deepLogFrontendHost().getPortalContainer?.() ?? document;
    const dock = portal.querySelector<HTMLElement>('[data-testid="mobile-timer-dock"]');
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const controls = [...Array.from(root.current?.querySelectorAll<HTMLElement>(focusableSelector) ?? []),
        ...Array.from(dock?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])];
      const index = controls.indexOf(target!);
      const step = event.shiftKey ? -1 : 1;
      let next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) : index + step;
      while (next >= 0 && next < controls.length && !focusable(controls[next])) next += step;
      if (next < 0 || next >= controls.length) return; // Boundary Tab may leave the tracker.
      event.preventDefault(); event.stopPropagation();
      controls[next].focus({ preventScroll: true });
      if (root.current?.contains(controls[next])) controls[next].scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (target?.closest(interactive)) return;
    if (event.key === "0" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      const current = dock?.querySelector<HTMLElement>('[aria-label="Edit running timer"]');
      if (current && focusable(current)) { event.preventDefault(); event.stopPropagation(); current.focus({ preventScroll: true }); }
      return;
    }
    const rows = Array.from(root.current?.querySelectorAll<HTMLButtonElement>(rowSelector) ?? []).filter(focusable);
    const row = target?.closest<HTMLButtonElement>(rowSelector);
    const current = target?.closest<HTMLButtonElement>("button[data-mobile-current-entry-id]");
    const key = event.key.toLowerCase();
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (plain && /^[1-9]$/.test(key)) {
      const entry = rows[Number(key) - 1];
      if (entry) {
        event.preventDefault(); event.stopPropagation();
        entry.focus({ preventScroll: true });
        entry.scrollIntoView?.({ block: "nearest" });
      }
      return;
    }
    if (plain && (key === "n" || key === "e")) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent(MOBILE_CREATE_EVENT, { detail: { manual: key === "e" } }));
      return;
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (key === "s" || event.code === "KeyS")) {
      event.preventDefault(); if (!event.repeat) onStop(); return;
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
    if (current && (event.metaKey || event.ctrlKey) && event.key === "Backspace" && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) onAction(Number(current.dataset.mobileCurrentEntryId), "delete");
      return;
    }
    if ((!row && !current) || event.metaKey || event.ctrlKey) return;
    // The timeline owns desktop-compatible entry actions, including bulk selection.
    if (delegateEntryActions && !current && key !== " ") return;
    const actions: Record<string, Parameters<Options["onAction"]>[1]> = { s: "start", d: "delete", x: "split", c: "combine", p: "pin", u: "toggle-sharing", " ": "select" };
    const action = plain ? actions[key] :
      event.altKey && !event.shiftKey && (key === "c" || event.code === "KeyC") ? "combine-reverse" : undefined;
    if (!action) return;
    event.preventDefault();
    if (event.repeat) return;
    onAction(Number(current?.dataset.mobileCurrentEntryId ?? row!.dataset.mobileEntryId), action);
  };
  document.addEventListener("keydown", handle, true);
  return () => document.removeEventListener("keydown", handle, true);
}
export function useCompactTrackerKeyboard(options: Options) {
  const {root,onAction,onStop,delegateEntryActions}=options;
  useEffect(() => installCompactTrackerKeyboard({root,onAction,onStop,delegateEntryActions}), [root,onAction,onStop,delegateEntryActions]);
}
