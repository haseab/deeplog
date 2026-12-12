/** Full pending versions have a local journal and a separate account-private sync copy. */
export type EntryVersion = {
  id: number; description: string; start: string; stop: string | null;
  duration: number; project_id: number | null; tag_ids: number[];
};
// Local only. Never persist a session, arbitrary URL, request headers or a
// callback. Reissue only native, explicitly submitted actions with a receipt key.
export type SubmittedAction = {
  id:string; writer:string; sequence:number; protection:string;
  body: { _deeplog_action:"start"|"stop"; start?:string; stop?:string; description?:string;
    project_id?:number|null; tag_ids?:number[] };
};

export type ProtectedVersion = {
  action?:SubmittedAction;
  // Browser-only. Shared snapshots encode these fields as the base/value delta.
  changedFields?:import("./saved-version").EditField[];
  id: string; device: string; writer?: string; createRequestId?: string; dispatched?: boolean; creationUncertain?: boolean; entryId: number; version: number;
  queuedWrite?: boolean; state: "active" | "resolved"; value: EntryVersion | null;
  base: EntryVersion | null; runningBase?: EntryVersion | null; updatedAt: number;
  sharedAcknowledged?: boolean; sharedContent?: string; protectionInvalid?: boolean; protectionScope?: "entry" | "timer";
};
export function entryVersion(entry: Partial<EntryVersion> & { id: number }): EntryVersion {
  return { id: entry.id, description: entry.description ?? "", start: entry.start ?? "",
    stop: entry.stop || null, duration: entry.duration ?? -1,
    project_id: entry.project_id ?? null, tag_ids: entry.tag_ids ?? [] };
}
export function validVersion(value: unknown): value is EntryVersion {
  if (!value || typeof value !== "object") return false;
  const v = value as EntryVersion;
  return Number.isSafeInteger(v.id) && v.id !== 0 && typeof v.description === "string" && v.description.length <= 1_000_000 &&
    typeof v.start === "string" && Number.isFinite(Date.parse(v.start)) &&
    (v.stop === null || (typeof v.stop === "string" && Number.isFinite(Date.parse(v.stop)))) &&
    Number.isFinite(v.duration) && (v.project_id === null || Number.isSafeInteger(v.project_id)) &&
    Array.isArray(v.tag_ids) && v.tag_ids.length <= 100 && v.tag_ids.every(Number.isSafeInteger);
}
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validProtection(value: unknown): value is ProtectedVersion {
  if (!value || typeof value !== "object") return false;
  const d = value as ProtectedVersion;
  return typeof d.id === "string" && uuidPattern.test(d.id) && typeof d.device === "string" && uuidPattern.test(d.device) &&
    Number.isSafeInteger(d.entryId) && d.entryId !== 0 && Number.isSafeInteger(d.version) && d.version > 0 &&
    (d.changedFields === undefined || (Array.isArray(d.changedFields) && d.changedFields.every(f=>["time","description","project_id","tag_ids"].includes(f)))) &&
    (d.queuedWrite === undefined || typeof d.queuedWrite === "boolean") &&
    (d.writer === undefined || (typeof d.writer === "string" && uuidPattern.test(d.writer))) &&
    (d.createRequestId === undefined || (typeof d.createRequestId === "string" && uuidPattern.test(d.createRequestId))) &&
    (d.dispatched === undefined || typeof d.dispatched === "boolean") &&
    (d.creationUncertain === undefined || typeof d.creationUncertain === "boolean") &&
    (d.sharedAcknowledged === undefined || typeof d.sharedAcknowledged === "boolean") &&
    (d.sharedContent === undefined || (typeof d.sharedContent === "string" && d.sharedContent.length<=4_000_000)) &&
    (d.protectionInvalid === undefined || typeof d.protectionInvalid === "boolean") &&
    ["active", "resolved"].includes(d.state) && Number.isSafeInteger(d.updatedAt) &&
    (d.value === null || validVersion(d.value)) && (d.base === null || validVersion(d.base)) && (d.runningBase === undefined || d.runningBase === null || validVersion(d.runningBase));
}

export type SharedProtection = {
  id: string; device: string; entryId: number | null; version: number;
  scope: "entry" | "timer"; state: "active" | "resolved";
};
const sharedKeys = new Set(["id", "device", "entryId", "version", "scope", "state"]);
export function validSharedProtection(value: unknown): value is SharedProtection {
  if (!value || typeof value !== "object" || Object.keys(value).some(key => !sharedKeys.has(key))) return false;
  const row = value as SharedProtection;
  return typeof row.id === "string" && uuidPattern.test(row.id) && typeof row.device === "string" && uuidPattern.test(row.device) &&
    (row.entryId === null || (Number.isSafeInteger(row.entryId) && row.entryId > 0)) &&
    Number.isSafeInteger(row.version) && row.version > 0 && ["entry", "timer"].includes(row.scope) && ["active", "resolved"].includes(row.state);
}
export type ProtectionLedger = {ledger:string; sequence:number; versions:SharedProtection[]; devices:{id:string;acknowledged:boolean}[]};
export function validLedger(value:unknown):value is ProtectionLedger {
  if(!value||typeof value!=="object")return false;
  const data=value as ProtectionLedger;
  return typeof data.ledger==="string"&&uuidPattern.test(data.ledger)&&Number.isSafeInteger(data.sequence)&&data.sequence>=0&&
    Array.isArray(data.versions)&&data.versions.every(validSharedProtection)&&Array.isArray(data.devices)&&
    data.devices.every(d=>typeof d.id==="string"&&uuidPattern.test(d.id)&&typeof d.acknowledged==="boolean");
}
/** Explicit allowlist: even temporary negative IDs can encode creation times. */
export function sharedMetadata(row: ProtectedVersion): SharedProtection {
  return {id:row.id,device:row.device,entryId:row.entryId>0?row.entryId:null,version:row.version,
    scope:row.protectionScope ?? (row.value && !row.value.stop ? "timer" : "entry"),state:row.state};
}
