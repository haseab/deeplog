import type { TimeEntry, Project, Tag } from "@/types";
export type TrackingChanges = {
  revision: string; currentRevision?: string; reset?: boolean; timeEntries: TimeEntry[]; removed: number[];
  current: TimeEntry | null; projects: Project[] | null; tags: Tag[] | null; hasMoreChanges: boolean;
};
export function validTrackingChanges(value: TrackingChanges): boolean {
  return !!value && typeof value.revision === "string" && /^\d{1,18}$/.test(value.revision) &&
    (value.reset === true || (Array.isArray(value.timeEntries) && Array.isArray(value.removed) &&
      value.timeEntries.every(entry => Number.isSafeInteger(entry.id) && Number.isFinite(Date.parse(entry.start))) &&
      value.removed.every(Number.isSafeInteger) && (value.current === null || !!value.current && Number.isSafeInteger(value.current.id))));
}
/** Remember protected changes until the user finishes editing. A newer server
 * version replaces an older deferred version, including moves and deletions. */
export function mergeTrackingChanges(entries: TimeEntry[], changes: Pick<TrackingChanges, "timeEntries" | "removed">,
  deferred: Map<number, TimeEntry | null>, protectedIds: Set<number>, oldest?: number,
  syncStatus?: ReadonlyMap<number, string>) {
  for (const entry of changes.timeEntries) deferred.set(entry.id, entry);
  for (const id of changes.removed) deferred.set(id, null);
  const next = new Map(entries.map(entry => [entry.id, entry]));
  // A pushed start has no temporary ID. Hold new running rows until
  // confirmation identifies the draft, then replay any unrelated start.
  const starting = entries.some(row => {
    if (row.id >= 0 || row.stop) return false;
    const status = syncStatus?.get(row.id);
    return status === "pending" || status === "syncing";
  });
  for (const [id, entry] of deferred) {
    if (starting && entry && !entry.stop && !next.has(id)) continue;
    if (protectedIds.has(id)) continue;
    if (!entry) next.delete(id);
    else if (next.has(id) || oldest === undefined || Date.parse(entry.start) >= oldest) next.set(id, { ...entry, stop: entry.stop ?? "" });
    deferred.delete(id);
  }
  return [...next.values()].sort((a,b) => Date.parse(b.start)-Date.parse(a.start) || b.id-a.id);
}
