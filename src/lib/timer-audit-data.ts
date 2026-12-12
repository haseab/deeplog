/** Shared content-free telemetry boundary for website and BB. */
export const TIMER_AUDIT_EVENTS = ["protection-saved", "protection-removed", "baseline-accepted", "baseline-ignored", "exchange-result", "reconciled", "choice", "choice-result", "conflict-candidate", "create-requested", "stop-requested", "connection-wait", "connection-resumed", "connection-aborted", "write-attempt", "write-response", "write-retry", "write-unconfirmed", "lifecycle"] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = new Set(["protectionId", "originDevice", "originWriter", "ledgerId", "groupId"]);
const numbers = new Set(["protectionVersion", "baseEntryId", "runningBaseId", "readVersion", "acknowledgement", "ledgerSequence", "activeCount", "resolvedCount", "deviceCount", "waitingCount", "copyCount", "remoteVersion", "candidateCount", "detailLimit", "currentEntryId", "retryDelay", "attempt", "status"]);
const booleans = new Set(["resumed","queuedWrite", "dispatched", "uncertain", "invalid", "sharedAcknowledged", "running", "deleted", "saved", "accepted", "temporary", "online", "aborted", "native", "startDiffers", "stopDiffers", "durationDiffers", "descriptionDiffers", "projectDiffers", "tagsDiffer", "identityMatches"]);
const enums: Record<string, readonly string[]> = {
  state: ["active", "resolved"], source: ["read", "write"],
  exchange: ["list", "publish", "resolve", "ack"],
  reason: ["remote-settled", "newer-local-kept", "missing-shared-protection", "server-response", "saved-match", "user-discard", "write-acknowledged", "mounted", "disposed", "online", "offline", "focus", "visible", "hidden"],
};
export type TimerAuditReport = {
  version: 1; id: string; at: number; sequence: number;
  pageId?: string; deviceId?: string; droppedBefore?: number; entryId?: number; requestId?: string;
  event: string; fields: Record<string, string | number | boolean | null | undefined>;
};
export function parseTimerAuditReport(value: unknown): TimerAuditReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row=value as TimerAuditReport;
  if (Object.keys(row).some(key=>!["version","id","at","sequence","pageId","deviceId","droppedBefore","entryId","requestId","event","fields"].includes(key))) return null;
  if (row.version!==1 || !uuid.test(row.id) || !Number.isSafeInteger(row.at) || row.at<0 || !Number.isSafeInteger(row.sequence) || row.sequence<0 ||
      !TIMER_AUDIT_EVENTS.some(event=>row.event===`timer.${event}`)) return null;
  for (const key of ["pageId","deviceId","requestId"] as const) if (row[key]!==undefined && (typeof row[key]!=="string" || !uuid.test(row[key]))) return null;
  if (row.droppedBefore!==undefined && (!Number.isSafeInteger(row.droppedBefore) || row.droppedBefore<0)) return null;
  if (row.entryId!==undefined && !Number.isSafeInteger(row.entryId)) return null;
  if (!row.fields || typeof row.fields!=="object" || Array.isArray(row.fields)) return null;
  for (const [key,item] of Object.entries(row.fields)) {
    if (item===undefined) continue;
    if (ids.has(key)) { if(typeof item!=="string" || !uuid.test(item)) return null; }
    else if (numbers.has(key)) { if(!Number.isSafeInteger(item)) return null; }
    else if (booleans.has(key)) { if(typeof item!=="boolean") return null; }
    else if (!Object.hasOwn(enums,key) || !enums[key].includes(String(item))) return null;
  }
  return row;
}
