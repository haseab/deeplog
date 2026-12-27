import type { NextRequest } from "next/server";
import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";
import { TrackingError } from "@/lib/tracking/runtime";
import { protectionStore } from "./server";
import { conflictGroups, isInterruptedStart } from "./conflict-groups";
import { matchesCreationReceipt, changedFields, isRunningClockPreview, type EditField } from "./saved-version";
import { entryVersion, uuidPattern, type EntryVersion } from "./model";
import { diagnosticIdentity, recordOperationDecision } from "../tracking/operation-diagnostics";
const unknownDevice = "00000000-0000-4000-8000-000000000000";
/** Legacy clients are also checked. Missing device headers do not bypass protection. */
export async function protectEntryWrite(request: NextRequest, session: SessionApiSetup, entryId: number | null,
  intent: boolean | { start: string } | "stop" = false, timerAction = false, guardedMetadata = false, touched?: EditField[]) {
  const starting = typeof intent === "object";
  const runningCreate = intent === true || starting;
  let verifyCurrent = false;
  const device = request.headers.get("x-deeplog-device-id") ?? unknownDevice;
  if (!uuidPattern.test(device)) throw new TrackingError("Invalid timer device.",400);
  const id = request.headers.get("x-deeplog-protection-id");
  if (id && !uuidPattern.test(id)) throw new TrackingError("Invalid pending timer identity.",400);
  const store = await protectionStore(session);
  const versions = await store.call("inspect",device);
  const selected = versions.versions.find(d=>d.id===id);
  const unpublished = !store.isToggl && !selected && (timerAction || guardedMetadata) &&
    request.headers.get("x-deeplog-backup")==="unpublished";
  if (id && !unpublished && (!selected || selected.state!=="active" || selected.device!==device)) {
    recordOperationDecision({ reason: "selected-protection-invalid", targetEntryId: entryId,
      selectedPresent: !!selected, selectedState: selected?.state ?? null,
      selectedDevice: diagnosticIdentity(selected?.device), selectedVersion: selected?.version ?? null });
    throw new TrackingError("This timer protection was released. Recheck the saved timer before retrying.",409,"DEEPLOG_PROTECTION_RELEASED");
  }
  // New timers all have a null entry reference. They are independent entries,
  // not a shared identity. Ordinary historical activations share timer scope.
  // Native tap actions preserve drafts and record their own boundary atomically.
  let blockers = timerAction || guardedMetadata ? [] : versions.versions.filter(d=>d.state==="active" && d.id !== id && d.device !== device && ((entryId!==null && d.entryId===entryId) || (runningCreate && d.scope==="timer")));
  // Only the exact published snapshot can establish that another edit is
  // independent. The route also verifies the touched fields against Toggl.
  if (store.isToggl && touched?.length && entryId && blockers.length) {
    const { versions } = await store.pending("list", device);
    blockers = blockers.filter(blocker => {
      const row = versions.find(item => item.id === blocker.id);
      if (!row?.base || !row.value || row.device !== blocker.device || row.version !== blocker.version ||
          row.entryId !== entryId || row.base.id !== entryId || row.value.id !== entryId ||
          row.creationUncertain || row.state !== "active") return true;
      const fields = changedFields(row.base,row.value);
      return !fields.length || fields.some(field=>touched.includes(field));
    });
  }
  // A Toggl switch writes only the predecessor's stop. Check each competing
  // snapshot against its ledger revision without resolving anyone else's draft.
  if (store.isToggl && (starting || intent === "stop") &&
      blockers.length) {
    const { versions: snapshots } = await store.pending("list", device);
    const byId = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]));
    // Only exact, active ledger revisions can establish a redundant backup.
    const starts = blockers.flatMap(row => {
      const draft = byId.get(row.id);
      return row.entryId === null && row.scope === "timer" && draft && draft.entryId < 0 &&
        draft.version === row.version && draft.device === row.device ? [draft] : [];
    });
    const independent = new Set(conflictGroups(starts, true).filter(isInterruptedStart).flat().map(row => row.id));
    // An unconfirmed creation may already exist on Toggl. A distinct later
    // start can proceed only against a freshly checked current timer. Preserve
    // the original for review and never replay its request or infer success.
    if (starting && entryId === null) {
      for (const draft of starts) {
        // A pre-dispatch rejection is also independent. Missing flags
        // are a live publication, not proof of rejection.
        const rejected = draft.dispatched === false && draft.creationUncertain === false;
        if ((rejected || (draft.dispatched && draft.creationUncertain)) && draft.createRequestId &&
            draft.createRequestId !== request.headers.get("x-deeplog-request-id") &&
            !draft.base && draft.value?.id === draft.entryId && draft.value.stop === null &&
            draft.value.duration < 0 &&
            Math.floor(Date.parse(draft.value.start) / 1000) < Math.floor(Date.parse(intent.start) / 1000)) {
          independent.add(draft.id);
          verifyCurrent = true;
        }
      }
    }
    blockers = blockers.filter(row => {
      if (independent.has(row.id)) return false;
      const draft = byId.get(row.id);
      if (!draft || draft.version !== row.version || draft.device !== row.device ||
          draft.entryId !== row.entryId || draft.creationUncertain ||
          !draft.base || !draft.value || draft.base.id !== row.entryId || draft.value.id !== row.entryId ||
          draft.base.stop !== null || draft.base.duration >= 0) return true;
      // A different browser may never reopen to retire an old clock.
      // Ignore the overlay for this boundary without releasing its record.
      if (isRunningClockPreview(draft)) return false;
      const fields = changedFields(draft.base, draft.value);
      return fields.length === 0 || fields.includes("time");
    });
  }
  recordOperationDecision({ reason: blockers.length ? "foreign-protection" : "protection-allowed",
    targetEntryId: entryId, runningCreate, timerAction,
    ledger: diagnosticIdentity(versions.ledger), blockerCount: blockers.length,
    blockerIds: blockers.slice(0,10).map(d=>diagnosticIdentity(d.id)),
    blockerDevices: blockers.slice(0,10).map(d=>diagnosticIdentity(d.device)),
    blockerEntries: blockers.slice(0,10).map(d=>d.entryId),
    blockerVersions: blockers.slice(0,10).map(d=>d.version),
    blockerScopes: blockers.slice(0,10).map(d=>d.scope) });
  if (blockers.length) {
    throw new TrackingError("This timer has a pending version on another device. Review Pending timers before changing it.",409,"DEEPLOG_PENDING_VERSION");
  }
  const requestId = request.headers.get("x-deeplog-request-id");
  // Bind cleanup to the revision inspected BEFORE the upstream write.
  // A later draft, even from the same device, must survive this response.
  const settleCreation = store.isToggl && starting && selected && selected.entryId === null &&
    requestId && uuidPattern.test(requestId) ? async (created: EntryVersion) => {
      try {
        const { versions } = await store.pending("list", device);
        const row = versions.find(item => item.id === selected.id);
        if (!row || row.device !== device || row.version !== selected.version ||
            row.createRequestId !== requestId || row.entryId >= 0 || row.base ||
            !row.value || row.value.id !== row.entryId || row.value.stop !== null ||
            Date.parse(row.value.start) !== Date.parse(intent.start)) return;
        // Toggl truncates the submitted instant to whole seconds.
        const saved = entryVersion(created);
        if (Date.parse(saved.start) === Math.floor(Date.parse(intent.start) / 1000) * 1000)
          saved.start = intent.start;
        if (!matchesCreationReceipt(row.value, saved, false)) return;
        // The RPC checks both snapshot and ledger versions under lock.
        await store.pending("discard", device, [], { id: row.id, version: row.version });
        recordOperationDecision({ reason: "toggl-creation-settled" });
      } catch {
        // Never turn a confirmed creation into a retryable failure.
        recordOperationDecision({ reason: "toggl-creation-cleanup-deferred" });
      }
    } : undefined;
  return {
    ...(settleCreation ? { settleCreation } : {}),
    ...(verifyCurrent ? { verifyCurrent: true } : {}),
    _deeplog_device:device,
    ...(id && !unpublished ? {_deeplog_protection:id} : {}),
  };
}
export function expectedTiming(body: Record<string,unknown>) {
  const value = body._deeplog_expected;
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object") throw new TrackingError("Invalid timer baseline.",400);
  const base = value as {start:unknown;stop:unknown;description?:unknown;project_id?:unknown;tag_ids?:unknown};
  if (typeof base.start !== "string" || !Number.isFinite(Date.parse(base.start)) || !(base.stop===null || (typeof base.stop==="string"&&Number.isFinite(Date.parse(base.stop))))) throw new TrackingError("Invalid timer baseline.",400);
  if (base.description !== undefined && (typeof base.description!=="string" || base.description.length>1_000_000)) throw new TrackingError("Invalid timer baseline.",400);
  if (base.project_id !== undefined && base.project_id !== null && !Number.isSafeInteger(base.project_id)) throw new TrackingError("Invalid timer baseline.",400);
  if (base.tag_ids !== undefined && (!Array.isArray(base.tag_ids) || base.tag_ids.length>100 || !base.tag_ids.every(Number.isSafeInteger))) throw new TrackingError("Invalid timer baseline.",400);
  return {start:base.start,stop:base.stop,
    ...(base.description!==undefined ? {description:base.description as string} : {}),
    ...(base.project_id!==undefined ? {project_id:base.project_id as number|null} : {}),
    ...(base.tag_ids!==undefined ? {tag_ids:base.tag_ids as number[]} : {})};
}
