import type { TimeEntry } from "../types";

export function reconcileSplit(
  entries: TimeEntry[],
  tempId: number,
  created: TimeEntry,
  sourceId: number,
  updated?: TimeEntry,
): TimeEntry[] {
  // A refresh may publish the saved child before the split response arrives.
  // Keep the preview's editor key and live edits if it still owns the row.
  const rows = entries.some(entry => entry.id === tempId)
    ? entries.filter(entry => entry.id !== created.id)
    : entries;
  return rows.map((entry) => {
    if (entry.id === tempId) {
      return { ...created, ...entry, id: created.id, tempId, syncStatus: "syncing" };
    }
    if (updated && entry.id === sourceId) {
      return { ...updated, ...entry, id: updated.id };
    }
    return entry;
  });
}
