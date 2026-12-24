import type { ProtectedVersion } from "./model";

/** Only mutually exclusive versions belong in a single destructive choice.
 * The live timer is read independently for each operation. A predecessor or
 * clock overlap does not give this choice ownership of any other draft. */
export function conflictGroups(versions: ProtectedVersion[], toggl = false): ProtectedVersion[][] {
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
  // Older recovery previews generated new request IDs for the same blank
  // start. Require the same device, temporary ID and exact instant, plus
  // evidence of a rejected attempt. Never combine ambiguous submissions.
  if (toggl) {
    const starts = new Map<string, string[]>();
    for (const [key, group] of groups) {
      const [row] = group;
      const v = row.value;
      if (group.length !== 1 || row.entryId >= 0 || row.base || row.action ||
          row.protectionInvalid || row.dispatched || row.creationUncertain ||
          !v || v.id !== row.entryId || v.stop !== null || v.duration >= 0 ||
          v.description || v.project_id !== null || v.tag_ids.length) continue;
      const identity = JSON.stringify([row.device, row.entryId, v.start]);
      const keys = starts.get(identity) ?? [];
      keys.push(key);
      starts.set(identity, keys);
    }
    for (const [first, ...rest] of starts.values()) {
      const copies = [first, ...rest].flatMap(key => groups.get(key)!);
      if (!isInterruptedStart(copies)) continue;
      groups.set(first, copies);
      for (const key of rest) groups.delete(key);
    }
  }
  return [...groups.values()].map((group) =>
    group.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id)),
  );
}

// Keep these unsaved backups available in Device sync. A negative ID
// cannot prove a Toggl write succeeded, so never auto-submit or delete it.
export function isInterruptedStart(group: ProtectedVersion[]) {
  return group.length > 1 && group.some(row => row.dispatched === false &&
    row.creationUncertain === false && row.createRequestId) &&
    group.some(row => !row.createRequestId) && group.every(row => row.entryId < 0);
}

/** A different browser can publish a backup before Toggl confirms its write.
 * Keep those copies in device sync. Only show a comparison inline when this
 * browser has an alternative for the same entry or creation request. */
export function timelineRecoveries(
  versions: ProtectedVersion[], device: string, backend: import("../tracking-backend").TrackingBackend,
) {
  if (backend !== "toggl" || !device) return versions;
  return conflictGroups(versions, true)
    .filter(group => !isInterruptedStart(group) && group.some(row => row.device === device))
    .flat();
}
