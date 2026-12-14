"use client";
import * as React from "react";

/** Measure the visual line, including soft wrapping, rather than just newlines. */
export function isDescriptionCaretOnFirstLine(input: HTMLTextAreaElement) {
  if (input.selectionStart !== input.selectionEnd) return false;
  const document = input.ownerDocument;
  const styles = document.defaultView!.getComputedStyle(input);
  const mirror = document.createElement("div");
  for (const property of ["box-sizing", "width", "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "line-height", "padding", "border", "tab-size", "text-indent", "word-spacing"]) {
    mirror.style.setProperty(property, styles.getPropertyValue(property));
  }
  Object.assign(mirror.style, {
    position: "fixed", visibility: "hidden", pointerEvents: "none", top: "0", left: "0",
    height: "auto", whiteSpace: "pre-wrap", overflowWrap: "break-word",
  });
  // clientWidth excludes a possible textarea scrollbar.
  mirror.style.boxSizing = "content-box";
  mirror.style.width = `${Math.max(0, input.clientWidth - (parseFloat(styles.paddingLeft) || 0) - (parseFloat(styles.paddingRight) || 0))}px`;
  mirror.textContent = input.value.slice(0, input.selectionStart);
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.append(marker);
  document.body.append(mirror);
  try {
    const firstTop = mirror.getBoundingClientRect().top + (parseFloat(styles.borderTopWidth) || 0) + (parseFloat(styles.paddingTop) || 0);
    const lineHeight = parseFloat(styles.lineHeight) || parseFloat(styles.fontSize) * 1.2 || 20;
    return marker.getBoundingClientRect().top - firstTop < lineHeight / 2;
  } finally {
    mirror.remove();
  }
}

export function MobileDescriptionCounter({ inputRef, value }: {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
}) {
  const [firstLine, setFirstLine] = React.useState(true);
  React.useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const update = () => setFirstLine(isDescriptionCaretOnFirstLine(input));
    update();
    const events = ["input", "select", "keyup", "click", "focus"];
    events.forEach(event => input.addEventListener(event, update));
    const onSelection = () => { if (input.ownerDocument.activeElement === input) update(); };
    input.ownerDocument.addEventListener("selectionchange", onSelection);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(input);
    return () => {
      events.forEach(event => input.removeEventListener(event, update));
      input.ownerDocument.removeEventListener("selectionchange", onSelection);
      observer?.disconnect();
    };
  }, [inputRef, value]);
  if (firstLine) return null;
  const remaining = 3000 - value.length;
  return <span data-testid="description-character-counter" className={`pointer-events-none absolute right-2 top-2 z-10 rounded-md bg-background/90 px-2 py-1 text-xs tabular-nums ${remaining < 0 ? "text-destructive" : remaining < 100 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
    {value.length} used · {remaining < 0 ? `${-remaining} over limit` : `${remaining} left`}
  </span>;
}
