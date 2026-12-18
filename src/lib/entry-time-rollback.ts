import type { TimeEntry } from "@/types";

// Alignment writes only start and stop. Analytics can round a fractional
// second differently from the editor, even for an already aligned neighbor.
export function alignedEntry<T extends Pick<TimeEntry, "start" | "stop">>(original: T, proposed: T): T {
  const sameStart = Date.parse(original.start) === Date.parse(proposed.start);
  const sameStop = (original.stop ? Date.parse(original.stop) : null) ===
    (proposed.stop ? Date.parse(proposed.stop) : null);
  return sameStart && sameStop ? original : proposed;
}

/** Undo an alignment without restoring a stale snapshot of the whole timeline. */
export function restoreEntryTimes(current: TimeEntry[], before: TimeEntry[], ids: number[]) {
  const affected = new Set(ids);
  const originals = new Map(before.filter(entry => affected.has(entry.id)).map(entry => [entry.id, entry]));
  return current.map(entry => {
    const original = originals.get(entry.id);
    return original ? {...entry, start: original.start, stop: original.stop, duration: original.duration} : entry;
  });
}
