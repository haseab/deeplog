/** Entries are displayed newest first. The selected row is always folded away. */
export function getCombineEntryPair<T extends { id: number; tempId?: number }>(
  entries: readonly T[],
  selectedId: number,
  reverse = false,
) {
  const index = entries.findIndex(entry => entry.id === selectedId || entry.tempId === selectedId);
  if (index < 0) return null;
  const selected = entries[index];
  const destination = entries[index + (reverse ? -1 : 1)];
  if (!destination) return null;
  return {
    selected,
    destination,
    newer: reverse ? destination : selected,
    older: reverse ? selected : destination,
  };
}

// Walk outward from the survivor so every confirmed pair is a valid timeline
// even when a later pair fails. Resolve equal starts by stable selection order.
export function combineSteps(ids: number[], reverse: boolean) {
  const ordered = reverse ? [...ids].reverse() : ids;
  const [keep, ...others] = ordered;
  return others.map(id => ({
    currentEntryId: reverse ? keep : id,
    olderEntryId: reverse ? id : keep,
    reverse,
    group: ids.length > 2,
  }));
}
