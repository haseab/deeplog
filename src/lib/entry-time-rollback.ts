import type { TimeEntry } from "@/types";

export function sameEntryTimes(a: TimeEntry, b: TimeEntry) {
  return Date.parse(a.start) === Date.parse(b.start) &&
    (a.stop ? Date.parse(a.stop) : null) === (b.stop ? Date.parse(b.stop) : null) &&
    (a.stop ? a.duration === b.duration : a.duration < 0 && b.duration < 0);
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
