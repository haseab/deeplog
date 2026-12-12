import type { NextRequest } from "next/server";
import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";
import { TrackingError } from "@/lib/tracking/runtime";
import { protectionStore } from "./server";
import { uuidPattern } from "./model";
import { diagnosticIdentity, recordOperationDecision } from "../tracking/operation-diagnostics";
const unknownDevice = "00000000-0000-4000-8000-000000000000";
/** Legacy clients are also checked. Missing device headers do not bypass protection. */
export async function protectEntryWrite(request: NextRequest, session: SessionApiSetup, entryId: number | null, runningCreate = false, timerAction = false, guardedMetadata = false) {
  const device = request.headers.get("x-deeplog-device-id") ?? unknownDevice;
  if (!uuidPattern.test(device)) throw new TrackingError("Invalid timer device.",400);
  const id = request.headers.get("x-deeplog-protection-id");
  if (id && !uuidPattern.test(id)) throw new TrackingError("Invalid pending timer identity.",400);
  const versions = await (await protectionStore(session)).call("inspect",device);
  const selected = versions.versions.find(d=>d.id===id);
  if (id && (!selected || selected.state!=="active" || selected.device!==device)) {
    recordOperationDecision({ reason: "selected-protection-invalid", targetEntryId: entryId,
      selectedPresent: !!selected, selectedState: selected?.state ?? null,
      selectedDevice: diagnosticIdentity(selected?.device), selectedVersion: selected?.version ?? null });
    throw new TrackingError("This timer protection was released. Recheck the saved timer before retrying.",409,"DEEPLOG_PROTECTION_RELEASED");
  }
  // New timers all have a null entry reference. They are independent entries,
  // not a shared identity. Ordinary historical activations share timer scope.
  // Native tap actions preserve drafts and record their own boundary atomically.
  const blockers = timerAction || guardedMetadata ? [] : versions.versions.filter(d=>d.state==="active" && d.id !== id && d.device !== device && ((entryId!==null && d.entryId===entryId) || (runningCreate && d.scope==="timer")));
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
  return {
    _deeplog_device:device,
    ...(id ? {_deeplog_protection:id} : {}),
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
