import type { SyncStatus, TimeEntry } from "@/types";

/** Ordinary rows use the live mutation status, never an old optimistic value. */
export function entrySyncStatus(
  entry: Pick<TimeEntry, "id" | "syncStatus" | "bulkLocked" | "recoverySaving">,
  statuses: ReadonlyMap<number, SyncStatus>,
): SyncStatus | undefined {
  if (entry.bulkLocked) return entry.syncStatus;
  return statuses.get(entry.id) ?? (entry.recoverySaving ? entry.syncStatus : undefined);
}
