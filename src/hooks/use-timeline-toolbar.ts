"use client";
import { useLayoutEffect, type RefObject } from "react";

/** Keep focused/scrolled entries below the compact sticky toolbar, including wrapped controls. */
export function useTimelineToolbar(rootRef: RefObject<HTMLElement | null>, toolbarRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = rootRef.current, toolbar = toolbarRef.current;
    if (!root || !toolbar) return;
    const previous = root.style.scrollPaddingTop;
    const compact = window.matchMedia("(max-width: 767px)");
    const update = () => {
      root.style.scrollPaddingTop = compact.matches ? `${Math.ceil(toolbar.getBoundingClientRect().height) + 8}px` : "0px";
    };
    const observer = new ResizeObserver(update);
    observer.observe(toolbar);
    compact.addEventListener("change", update);
    update();
    return () => { observer.disconnect(); compact.removeEventListener("change", update); root.style.scrollPaddingTop = previous; };
  }, [rootRef, toolbarRef]);
}
