import type { ProtectedVersion } from "./model";

/** Identity conflicts and competing running timers, never ordinary time overlaps. */
export function conflictGroups(versions: ProtectedVersion[], currentEntryId?: number): ProtectedVersion[][] {
  const groups: ProtectedVersion[][] = [];
  for (const version of new Map(versions.filter(row => row.state === "active").map(row => [row.id, row])).values()) {
    const matches = groups.filter(group => group.some(other =>
      other.entryId === version.entryId ||
      (other.value?.stop === null && version.value?.stop === null) ||
      (other.value?.stop === null && (other.runningBase?.id === version.entryId || currentEntryId === version.entryId)) ||
      (version.value?.stop === null && (version.runningBase?.id === other.entryId || currentEntryId === other.entryId)),
    ));
    const group = [version, ...matches.flat()];
    for (const match of matches) groups.splice(groups.indexOf(match), 1);
    groups.push(group.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id)));
  }
  return groups;
}
