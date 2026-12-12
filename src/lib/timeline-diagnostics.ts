import { recordSyncDiagnostic } from "./sync-diagnostics";
import { isRunningTimeEntry } from "./time-entry-state";

type Row = { id: number; start: string; stop?: string | null; duration: number };
export type TimelineDiagnosticContext = {
  requestId?: string; source: "local" | "refresh" | "pagination";
  from?: string; to?: string; timeZone: string; rolling: boolean;
  rangeStart?: number; rangeEnd?: number; serverEntryIds?: number[];
};

/** Only structural metadata enters the durable log, never row contents. */
export function recordTimelineTransition(previous: Row[], next: Row[], context: TimelineDiagnosticContext) {
  const before = new Set(previous.map(row => row.id));
  const after = new Set(next.map(row => row.id));
  const previousById = new Map(previous.map(row => [row.id, row]));
  const nextById = new Map(next.map(row => [row.id, row]));
  const removed = previous.filter(row => !after.has(row.id));
  const added = next.filter(row => !before.has(row.id));
  const stopped = previous.filter(row => {
    const updated = nextById.get(row.id);
    return isRunningTimeEntry(row) && updated && !isRunningTimeEntry(updated);
  });
  const changed = next.filter(row => {
    const old = previousById.get(row.id);
    return old && (old.start !== row.start || old.stop !== row.stop ||
      (isRunningTimeEntry(old) !== isRunningTimeEntry(row)) ||
      (!isRunningTimeEntry(row) && old.duration !== row.duration));
  });
  if (!removed.length && !added.length && !changed.length) return;
  const { requestId, rangeStart, rangeEnd, serverEntryIds, ...fields } = context;
  const serverIds = serverEntryIds ? new Set(serverEntryIds) : undefined;
  recordSyncDiagnostic({ event: "timeline.rows-changed", requestId, fields: {
    ...fields, beforeCount: previous.length, afterCount: next.length,
    removedCount: removed.length, addedCount: added.length, stoppedCount: stopped.length, changedCount: changed.length,
    beforeRunning: previous.filter(isRunningTimeEntry).length,
    afterRunning: next.filter(isRunningTimeEntry).length,
    detailLimit: 12,
  } });
  for (const [kind, rows] of [["removed", removed], ["added", added], ["stopped", stopped], ["changed", changed]] as const) {
    for (const row of rows.slice(0, 12)) {
      const start = Date.parse(row.start);
      const stop = row.stop ? Date.parse(row.stop) : Infinity;
      const rangeKnown = rangeStart !== undefined && rangeEnd !== undefined && Number.isFinite(start) && !Number.isNaN(stop);
      recordSyncDiagnostic({ event: `timeline.row-${kind}`, entryId: row.id, requestId, fields: {
        returnedByServer: serverIds?.has(row.id),
        source: context.source, running: isRunningTimeEntry(row), temporary: row.id < 0,
        previousRunning: previousById.has(row.id) ? isRunningTimeEntry(previousById.get(row.id)!) : undefined,
        startChanged: previousById.has(row.id) ? previousById.get(row.id)!.start !== row.start : undefined,
        stopChanged: previousById.has(row.id) ? previousById.get(row.id)!.stop !== row.stop : undefined,
        outsideRange: rangeKnown ? start >= rangeEnd! || stop <= rangeStart! : undefined,
      } });
    }
  }
}
