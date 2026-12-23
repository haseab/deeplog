import type { ProtectedVersion } from "./model";

/** Only mutually exclusive versions belong in a single destructive choice.
 * The live timer is read independently for each operation. A predecessor or
 * clock overlap does not give this choice ownership of any other draft. */
export function conflictGroups(versions: ProtectedVersion[]): ProtectedVersion[][] {
  const groups = new Map<string, ProtectedVersion[]>();
  const latest = new Map<string, ProtectedVersion>();
  for (const row of versions) {
    const previous = latest.get(row.id);
    if (
      !previous ||
      row.version > previous.version ||
      (row.version === previous.version && row.state === "resolved")
    )
      latest.set(row.id, row);
  }
  for (const row of latest.values()) {
    if (row.state !== "active") continue;
    const key =
      row.entryId > 0
        ? "entry:" + row.entryId
        : row.createRequestId
          ? "request:" + row.createRequestId
          : "draft:" + row.id;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) =>
    group.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id)),
  );
}

/** A different browser can publish a backup before Toggl confirms its write.
 * Keep those copies in device sync. Only show a comparison inline when this
 * browser has an alternative for the same entry or creation request. */
export function timelineRecoveries(
  versions: ProtectedVersion[], device: string, backend: import("../tracking-backend").TrackingBackend,
) {
  if (backend !== "toggl" || !device || versions.every(row => row.device === device)) return versions;
  return conflictGroups(versions)
    .filter(group => group.some(row => row.device === device))
    .flat();
}
