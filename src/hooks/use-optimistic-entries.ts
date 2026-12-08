"use client";

import * as React from "react";
import { EntryProjection } from "../lib/entry-projection";

// Actions and React render from the same snapshot. Evaluate transitions once,
// immediately, so a following action cannot read the previous render's rows.
export function useOptimisticEntries<T>(onTransition?: (previous: T[], next: T[]) => void) {
  const [entries, publish] = React.useState<T[]>([]);
  const current = React.useRef(entries);
  const observer = React.useRef(onTransition);
  const projection = React.useRef(new EntryProjection());
  const rollback = React.useRef<((current: T[], proposed: T[]) => T[]) | null>(null);
  observer.current = onTransition;
  const update = React.useCallback((action: React.SetStateAction<T[]>) => {
    const previous = current.current;
    let next = typeof action === "function" ? action(current.current) : action;
    if (rollback.current) next = rollback.current(previous, next);
    const isRow = (row: T) => !!row && typeof row === "object" && "id" in row;
    if (previous.every(isRow) && next.every(isRow)) projection.current.observe(previous as {id:number}[], next as {id:number}[]);
    current.current = next;
    publish(next);
    try { observer.current?.(previous, next); } catch { /* Diagnostics cannot fail a state transition. */ }
  }, []);
  const protectRollback = React.useCallback((ids: number[], undo: () => void, normalize?: (rows: T[]) => T[]) => {
    const restore = projection.current.capture(current.current as {id:number}[], ids);
    return () => {
      const previous = rollback.current;
      rollback.current = (live, proposed) => {
        const restored = restore(live as {id:number}[], proposed as {id:number}[]) as T[];
        return normalize ? normalize(restored) : restored;
      };
      try { undo(); } finally { rollback.current = previous; }
    };
  }, []);
  return [entries, update, current, protectRollback] as const;
}
