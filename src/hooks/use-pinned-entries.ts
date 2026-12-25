"use client";

import { toast } from "@/lib/toast";
import { undoWindow } from "@/lib/undo-window";
import { PinnedEntry } from "@/types";
import * as React from "react";

const STORAGE_KEY = "deeplog_pinned_entries";

export function usePinnedEntries() {
  const [pinnedEntries, setPinnedEntries] = React.useState<PinnedEntry[]>([]);

  // Load pinned entries from localStorage on mount
  React.useEffect(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        setPinnedEntries(JSON.parse(stored));
      }
    } catch (error) {
      console.error("Failed to load pinned entries:", error);
    }
  }, []);

  const latest = React.useRef(pinnedEntries);
  React.useLayoutEffect(() => { latest.current = pinnedEntries; }, [pinnedEntries]);
  const pending = React.useRef(new Map<string, ReturnType<typeof undoWindow>>());
  React.useEffect(() => {
    const windows = pending.current;
    return () => { for (const action of windows.values()) action.submit(); };
  }, []);
  const change = React.useCallback((id: string, entry?: PinnedEntry) => {
    const entries = latest.current;
    const index = entries.findIndex(row => row.id === id);
    if (!!entry === (index >= 0)) return;
    pending.current.get(id)?.submit();
    const update = (next: PinnedEntry[]) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        toast.error("Could not save pinned entries on this device.");
        return false;
      }
      latest.current = next;
      setPinnedEntries(next);
      return true;
    };
    if (!update(entry ? [...entries, entry] : entries.filter(row => row.id !== id))) return;
    pending.current.set(id, undoWindow(entry ? "Entry pinned" : "Entry unpinned", {
      undo: () => {
        const next = latest.current.filter(row => row.id !== id);
        if (!entry) next.splice(index, 0, entries[index]);
        update(next);
      },
      finish: () => { pending.current.delete(id); },
    }));
  }, []);
  const pinEntry = React.useCallback((entry: PinnedEntry) => change(entry.id, entry), [change]);
  const unpinEntry = React.useCallback((id: string) => change(id), [change]);

  const isPinned = React.useCallback(
    (id: string) => {
      return pinnedEntries.some((entry) => entry.id === id);
    },
    [pinnedEntries]
  );

  return {
    pinnedEntries,
    pinEntry,
    unpinEntry,
    isPinned,
  };
}
