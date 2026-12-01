"use client";
import * as React from "react";
/** Keep a growing draft's final line visible without scrolling the iframe/page. */
export function useMobileInputScroll(ref: React.RefObject<HTMLTextAreaElement | null>, value: string, autoSize = false) {
  React.useLayoutEffect(() => {
    const input = ref.current;
    if (input && autoSize) {
      input.style.height = "auto";
      const border = input.offsetHeight - input.clientHeight;
      input.style.height = `${input.scrollHeight + border}px`;
    }
    if (input && input.ownerDocument.activeElement === input && input.selectionStart === input.selectionEnd && input.selectionEnd === value.length) {
      input.scrollTop = input.scrollHeight;
    }
  }, [ref, value, autoSize]);
  React.useLayoutEffect(() => {
    const input = ref.current;
    if (!input || !autoSize || typeof ResizeObserver === "undefined") return;
    let width = input.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = input.getBoundingClientRect().width;
      if (next === width) return;
      width = next;
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [ref, autoSize]);
}
