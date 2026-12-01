"use client";

import * as React from "react";

// Actions and React render from the same snapshot. Evaluate transitions once,
// immediately, so a following action cannot read the previous render's rows.
export function useOptimisticEntries<T>(onTransition?: (previous: T[], next: T[]) => void) {
  const [entries, publish] = React.useState<T[]>([]);
  const current = React.useRef(entries);
  const observer = React.useRef(onTransition);
  observer.current = onTransition;
  const update = React.useCallback((action: React.SetStateAction<T[]>) => {
    const previous = current.current;
    const next = typeof action === "function" ? action(current.current) : action;
    current.current = next;
    publish(next);
    try { observer.current?.(previous, next); } catch { /* Diagnostics cannot fail a state transition. */ }
  }, []);
  return [entries, update, current] as const;
}
