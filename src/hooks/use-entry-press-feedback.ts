"use client";
import * as React from "react";
import { editorIsVisible } from "@/lib/entry-open-timing";

type Press = { node: HTMLElement; id: number; x: number; y: number; frame: number };
/** Write the tiny pressed state directly, before any React editor work. */
export function useEntryPressFeedback(onPaint: (at: number) => void) {
  const current = React.useRef<Press | null>(null);
  const cancelled = React.useRef(false);
  const notify = React.useRef(onPaint); notify.current = onPaint;
  const clear = () => {
    const press = current.current;
    current.current = null;
    if (!press) return;
    press.node.removeAttribute("data-press-feedback");
    cancelAnimationFrame(press.frame);
  };
  const cancel = () => { cancelled.current = true; current.current?.node.setAttribute("data-press-cancelled", "true"); clear(); };
  const begin = (event: React.PointerEvent<HTMLElement>) => {
    if (event.isPrimary === false || event.button !== 0) return;
    clear(); cancelled.current = false;
    const node = event.currentTarget;
    node.removeAttribute("data-press-cancelled");
    node.setAttribute("data-press-feedback", "true");
    const press: Press = { node, id: event.pointerId, x: event.clientX, y: event.clientY, frame: 0 };
    current.current = press;
    // Observe feedback without delaying activation or losing the user gesture.
    const painted = () => {
      if (current.current !== press) return;
      if (editorIsVisible(node)) {
        notify.current(performance.now());
      }
    };
    press.frame = requestAnimationFrame(() => { press.frame = requestAnimationFrame(painted); });
  };
  const move = (event: React.PointerEvent) => {
    const press = current.current;
    if (press && press.id === event.pointerId && Math.max(Math.abs(event.clientX - press.x), Math.abs(event.clientY - press.y)) >= 8) cancel();
  };
  const activate = (action: () => void, keyboard: boolean) => {
    if (!keyboard && cancelled.current) return false;
    action();
    return true;
  };
  const clearRef = React.useRef(clear); clearRef.current = clear;
  React.useEffect(() => () => clearRef.current(), []);
  return { begin, move, cancel, clear, activate, isCancelled: () => cancelled.current };
}
