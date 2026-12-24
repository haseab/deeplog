"use client";

import { useEffect, type ReactNode } from "react";

// In the embedded tracker, inserting/removing body siblings on every popup
// invalidates styles across the table. Keep our own pair for the tracker
// lifetime, independent of other Radix bundles sharing the host document.
function createGuard() {
  const node = document.createElement("span");
  node.setAttribute("data-radix-focus-guard", "");
  node.tabIndex = -1;
  node.style.cssText = "position:fixed;opacity:0;outline:none;pointer-events:none";
  return node;
}

let pair: { start: HTMLElement; end: HTMLElement } | undefined;
let trackers = 0;
let overlays = 0;

function acquire(overlay: boolean) {
  const { start, end } = pair ??= { start: createGuard(), end: createGuard() };
  if (overlay) overlays++;
  else trackers++;

  // Host portals may have moved the edges since the previous opening.
  if (document.body.firstElementChild !== start) document.body.prepend(start);
  if (document.body.lastElementChild !== end) document.body.append(end);
  if (overlay && overlays === 1) start.tabIndex = end.tabIndex = 0;

  return () => {
    if (overlay) overlays--;
    else trackers--;
    if (!overlays && !trackers) {
      start.remove();
      end.remove();
      pair = undefined;
    } else if (overlay && !overlays) {
      start.tabIndex = end.tabIndex = -1;
    }
  };
}

export function useTrackerFocusGuards(embedded: boolean) {
  useEffect(() => embedded ? acquire(false) : undefined, [embedded]);
}

// Match the public @radix-ui/react-focus-guards entry points in the embed.
export function useFocusGuards() {
  useEffect(() => acquire(true), []);
}

export function FocusGuards({ children }: { children?: ReactNode }) {
  useFocusGuards();
  return children;
}

export { FocusGuards as Root };
