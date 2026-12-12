import { parseTimerAuditReport } from "./timer-audit-data";
import type { TIMER_AUDIT_EVENTS } from "./timer-audit-data";
export { parseTimerAuditReport };
import { recordSyncDiagnostic } from "./sync-diagnostics";
import type { ProtectedVersion } from "./device-sync/model";

export type TimerAuditEvent = typeof TIMER_AUDIT_EVENTS[number];
type Fields = Record<string, string | number | boolean | null | undefined>;

/** Structural facts only. Never pass descriptions, request bodies or error messages. */
export function auditTimer(event: TimerAuditEvent, entryId?: number, fields: Fields = {}, requestId?: string) {
  try { recordSyncDiagnostic({ event: `timer.${event}`, entryId, requestId, fields }); }
  catch { /* Observation must never prevent saving or recovering a timer. */ }
}

export function auditProtection(row: ProtectedVersion, event: "protection-saved" | "protection-removed" = "protection-saved") {
  auditTimer(event, row.entryId, {
    protectionId: row.id, originDevice: row.device, originWriter: row.writer,
    protectionVersion: row.version, state: row.state, queuedWrite: !!row.queuedWrite,
    dispatched: !!row.dispatched, uncertain: !!row.creationUncertain,
    invalid: !!row.protectionInvalid, sharedAcknowledged: !!row.sharedAcknowledged,
    running: row.value ? row.value.stop === null : false, deleted: row.value === null,
    baseEntryId: row.base?.id, runningBaseId: row.runningBase?.id,
  }, row.createRequestId);
}
