"use client";
import * as React from "react";

/** Follow keyboard layout changes by scrolling only the editor's field pane. */
export function useTimeFieldScroll(root: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    const section = root.current;
    if (!section) return;
    let release: (() => void) | undefined;
    const focus = (event: FocusEvent) => {
      release?.();
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      const pane = section.closest<HTMLElement>("[data-mobile-entry-choices], [data-mobile-entry-fields]");
      if (!pane) return;
      const view = input.ownerDocument.defaultView!;
      const viewport = view.visualViewport;
      let frame = 0;
      const reveal = () => {
        frame = 0;
        if (!input.isConnected || input.ownerDocument.activeElement !== input) return;
        const bounds = pane.getBoundingClientRect();
        const footer = pane.closest("form")?.querySelector("[data-mobile-entry-footer]")?.getBoundingClientRect();
        const top = Math.max(bounds.top, viewport?.offsetTop ?? 0) + 12;
        const bottom = Math.min(bounds.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? view.innerHeight), footer?.top ?? Infinity) - 12;
        if (bottom <= top) return;
        const field = input.getBoundingClientRect();
        const heading = input.closest("[data-time-row]")?.querySelector("[data-time-row-heading]")?.getBoundingClientRect();
        // Keep the heading and active digit together, excluding the previous-entry callout.
        const fieldTop = heading?.top ?? field.top;
        const delta = field.bottom - fieldTop <= bottom - top
          ? (fieldTop + field.bottom - top - bottom) / 2
          : field.bottom - bottom;
        if (Math.abs(delta) > 1) pane.scrollTop = Math.max(0, Math.min(pane.scrollHeight - pane.clientHeight, pane.scrollTop + delta));
      };
      const schedule = () => {
        if (frame) view.cancelAnimationFrame(frame);
        frame = view.requestAnimationFrame(reveal);
      };
      const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
      observer?.observe(pane);
      viewport?.addEventListener("resize", schedule);
      viewport?.addEventListener("scroll", schedule);
      view.addEventListener("resize", schedule);
      schedule();
      release = () => {
        view.cancelAnimationFrame(frame);
        observer?.disconnect();
        viewport?.removeEventListener("resize", schedule);
        viewport?.removeEventListener("scroll", schedule);
        view.removeEventListener("resize", schedule);
      };
    };
    const blur = () => { release?.(); release = undefined; };
    section.addEventListener("focusin", focus);
    section.addEventListener("focusout", blur);
    return () => {
      blur();
      section.removeEventListener("focusin", focus);
      section.removeEventListener("focusout", blur);
    };
  }, [root]);
}
