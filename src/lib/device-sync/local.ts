import { auditProtection, auditTimer } from "../timer-audit";
import { entryVersion, validVersion, validProtection, type EntryVersion, type ProtectedVersion } from "./model";
export const PROTECTIONS_DIRTY = "deeplog-protections-dirty";
const prefix = "deeplog.protected-versions.v1:";
export function syncDevice() {
  let id = localStorage.getItem("deeplog.sync-device.v1");
  if (!id) { id = crypto.randomUUID(); localStorage.setItem("deeplog.sync-device.v1", id); }
  return id;
}
let writer: string | undefined;
export function syncWriter() { return writer ??= crypto.randomUUID(); }
export function localProtections(account: string): ProtectedVersion[] {
  const rows: ProtectedVersion[] = [];
  const scope = prefix + account + ":";
  const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i));
  for (const key of keys) {
    if (!key?.startsWith(scope)) continue;
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!validProtection(value)) throw new Error("Pending timer storage could not be read. Saved copies have been retained.");
    if(value.state==="resolved") {
      // Migrate any old recovery copy to a content-free release message.
      const minimal=resolvedMetadata(value);
      if(JSON.stringify(value)!==JSON.stringify(minimal))localStorage.setItem(key,JSON.stringify(minimal));
      rows.push(minimal);
    } else rows.push(value);
  }
  return rows;
}
export function putProtection(account: string, row: ProtectedVersion) {
  if (!validProtection(row)) throw new Error("This timer version could not be saved locally. Keep this page open and review its values.");
  // Independent per-version keys avoid lost updates between browser tabs.
  // A storage failure is surfaced; pending versions are never silently evicted.
  const key = prefix + account + ":" + row.id;
  const serialized = JSON.stringify(row);
  const changed = localStorage.getItem(key) !== serialized;
  localStorage.setItem(key, serialized);
  if (changed) auditProtection(row);
}
export function captureProtection(account: string, entryId: number, value: EntryVersion | null, base: EntryVersion | null) {
  const device = syncDevice();
  const old = localProtections(account).find(d => d.device === device && d.writer === syncWriter() && d.entryId === entryId && !d.queuedWrite && d.state === "active");
  if (old && JSON.stringify(old.value) === JSON.stringify(value)) return old;
  const row: ProtectedVersion = { ...old, id: old?.id ?? crypto.randomUUID(), device, writer:syncWriter(), entryId,
    version: (old?.version ?? 0) + 1, state: "active", value, base: old?.base ?? base, runningBase: old?.runningBase ?? runningBaseline(), updatedAt: Date.now() };
  putProtection(account, row);
  return row;
}
function resolvedMetadata(row:ProtectedVersion):ProtectedVersion {
  return {id:row.id,device:row.device,entryId:row.entryId>0?row.entryId:(row.base?.id??row.entryId),version:row.version,state:"resolved",value:null,base:null,
    updatedAt:row.updatedAt,protectionScope:row.protectionScope??(row.value&&!row.value.stop?"timer":"entry")};
}
export function removeLocalProtection(account:string,id:string) {
  let row: ProtectedVersion | undefined;
  try { row = localProtections(account).find(row => row.id === id); } catch { /* Cleanup must not depend on logging. */ }
  localStorage.removeItem(prefix+account+":"+id);
  if (row) auditProtection(row, "protection-removed");
}
export function resolveLocal(account: string, row: ProtectedVersion) {
  putProtection(account,resolvedMetadata({...row,version:row.version+1,updatedAt:Date.now()}));
  window.dispatchEvent(new Event(PROTECTIONS_DIRTY));
}
/** Explicit review creates a fresh protection; queued old requests retain their old ID. */
export function recheckLocalProtection(account:string,row:ProtectedVersion,base:EntryVersion|null,renewCreation=false,recreateMissing=false) {
  const current=localProtections(account).find(d=>d.id===row.id&&d.state==="active");
  if(!current||current.version!==row.version)throw new Error("This local timer changed. Review the latest version before saving.");
  if(recreateMissing&&(base!==null||current.entryId<=0||!current.value))throw new Error("Only a confirmed missing timer can be recreated.");
  if(renewCreation&&(!recreateMissing&&current.entryId>0||!current.value))throw new Error("Only a new local timer can renew its save request.");
  let entryId=base?.id??current.entryId;
  if(recreateMissing){entryId=-Date.now();while(localProtections(account).some(row=>row.entryId===entryId))entryId--;}
  const fresh:ProtectedVersion={id:crypto.randomUUID(),device:syncDevice(),writer:syncWriter(),entryId,version:1,
    state:"active",...(current.queuedWrite?{queuedWrite:true}:{}),value:current.value&&{...current.value,id:entryId},base,runningBase:runningBaseline(),updatedAt:Date.now(),
    // Explicit Use local creates a new attempt after checking the original save.
    // Ordinary reviews preserve a dispatched request identity and uncertainty.
    ...(renewCreation?{createRequestId:crypto.randomUUID()}:current.dispatched?{dispatched:true,...(current.createRequestId?{createRequestId:current.createRequestId}:{})}:{})};
  // Persist the pending contents before removing the superseded local copy.
  putProtection(account,fresh);resolveLocal(account,current);return fresh;
}
// The acknowledged baseline is separate from optimistic UI values.
const baselines = new Map<number, EntryVersion>();
let acknowledgement = 0;
const acknowledgedAt = new Map<number, number>();
const acknowledgedWrites = new Map<number, { writer: string; sequence: number }>();
export const baselineReadVersion = () => acknowledgement;
let baselineAccount = "";
export function selectBaselineAccount(account: string) {
  if (account !== baselineAccount) { baselines.clear(); acknowledgedAt.clear(); acknowledgedWrites.clear(); baselineAccount = account; }
}
export function observeEntries(rows: (Partial<EntryVersion> & {id:number})[], readVersion = acknowledgement) {
  for (const row of rows) {
    const ignored = (acknowledgedAt.get(row.id) ?? 0) > readVersion;
    const next = entryVersion(row);
    const old = baselines.get(row.id);
    if (ignored || !old && next.stop === null || old && (old.start !== next.start || old.stop !== next.stop || (!old.stop && old.duration >= 0 !== (next.duration >= 0))))
      auditTimer(ignored ? "baseline-ignored" : "baseline-accepted", row.id, { readVersion, acknowledgement, source: "read", running: next.stop === null });
    if (!ignored) baselines.set(row.id, next);
  }
}
/** Only our confirmed writes may advance a pending edit's base. Reads cannot rebase it. */
export function acknowledgeEntries(rows: (Partial<EntryVersion> & {id:number; _deeplog_write?: {writer?:string;sequence?:number}})[]) {
  const versions = rows.filter(row => {
    if (!validVersion(entryVersion(row))) return false;
    const origin = row._deeplog_write;
    if (origin?.writer && Number.isSafeInteger(origin.sequence) && origin.sequence! > 0) {
      const previous = acknowledgedWrites.get(row.id);
      if (previous?.writer === origin.writer && previous.sequence >= origin.sequence!) return false;
      acknowledgedWrites.set(row.id, { writer: origin.writer, sequence: origin.sequence! });
    }
    return true;
  }).map(row => entryVersion(row));
  const revision = ++acknowledgement;
  for (const row of versions) { acknowledgedAt.set(row.id, revision); baselines.set(row.id, row);
    auditTimer("baseline-accepted", row.id, { acknowledgement: revision, source: "write", running: row.stop === null });
  }
  if (!baselineAccount || !versions.length) return versions;
  const confirmed = new Map(versions.map(row => [row.id, row]));
  for (const pending of localProtections(baselineAccount)) {
    if (pending.state !== "active" || pending.device !== syncDevice()) continue;
    const base = confirmed.get(pending.entryId);
    if (base && JSON.stringify(base) !== JSON.stringify(pending.base))
      putProtection(baselineAccount, { ...pending, base, version: pending.version + 1 });
  }
  return versions;
}
/** Advance this device's queued edits after its own successful split.
 * Acknowledgement updates the comparison base, never the pending desired value.
 * Ordinary network reads cannot use this path: foreign changes still conflict.
 */
export function acknowledgeSplitEntries(rows: EntryVersion[]) { acknowledgeEntries(rows); }

export function baseline(id: number) { return baselines.get(id) ?? null; }

export function runningBaseline() { return [...baselines.values()].find(e=>e.id>0&&!e.stop) ?? null; }
export function observeCurrent(entry: EntryVersion | null, readVersion = acknowledgement) {
  for (const [id,row] of baselines) if (!row.stop && (acknowledgedAt.get(id) ?? 0) <= readVersion) baselines.delete(id);
  if (entry) observeEntries([entry], readVersion);
}

/** Keep the submitted snapshot separate from edits made while its request waits. */
export function forkRecoveryProtection(account: string, row: ProtectedVersion): ProtectedVersion {
  const frozen: ProtectedVersion = { ...row, id: crypto.randomUUID(), device: syncDevice(), writer: syncWriter(),
    queuedWrite: true, version: 1, state: "active", updatedAt: Date.now() };
  putProtection(account, frozen);
  return frozen;
}
