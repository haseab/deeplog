import { applyFields, changedFields, stoppedCreation } from "./saved-version";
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
// Only a failed submission from this tab may resume after reload. The shared
// journal also contains unsubmitted Undo previews and edits from other tabs.
const retryKey = (account:string, id:string) => "deeplog.retry-edit:" + account + ":" + id;
export function rememberFailedEdit(account:string, row:ProtectedVersion) {
  try { sessionStorage.setItem(retryKey(account,row.id), JSON.stringify([row.writer,row.version])); }
  catch { /* Storage unavailable: keep the original manual recovery path. */ }
}
export function isFailedEdit(account:string, row:ProtectedVersion) {
  try {
    return !!row.writer && row.device === syncDevice() && account.startsWith("deeplog:") &&
      sessionStorage.getItem(retryKey(account,row.id)) === JSON.stringify([row.writer,row.version]);
  } catch { return false; }
}
export function forgetFailedEdit(account:string, id:string) {
  try { sessionStorage.removeItem(retryKey(account,id)); } catch { /* Optional retry marker. */ }
}
const damaged=new Set<string>();
export function journalDamaged(account:string){return damaged.has(account);}
export function localProtections(account: string): ProtectedVersion[] {
  damaged.delete(account);
  const rows: ProtectedVersion[] = [];
  const scope = prefix + account + ":";
  const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i));
  for (const key of keys) {
    if (!key?.startsWith(scope)) continue;
    const raw=localStorage.getItem(key);
    if(raw===null)continue;
    let value:unknown;
    try {value=JSON.parse(raw);} catch {value=null;}
    if (!validProtection(value)) {
      // Leave damaged data intact for recovery. A single bad key cannot
      // prevent unrelated saves or silently acknowledge a broken journal.
      damaged.add(account);
      continue;
    }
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
  const previous=localStorage.getItem(key);
  if(previous){
    const prior:unknown=JSON.parse(previous);
    if(!validProtection(prior) || prior.version>row.version ||
       (prior.state==="resolved" && row.state!=="resolved") ||
       (prior.version===row.version && JSON.stringify(prior.value)!==JSON.stringify(row.value)))
      throw new Error("A different timer version is already saved locally. Review the latest copy.");
  }
  const changed = previous !== serialized;
  localStorage.setItem(key, serialized);
  if (row.state === "resolved") forgetFailedEdit(account,row.id);
  if (changed) auditProtection(row);
}
export function rebaseProtection(row:ProtectedVersion,base:EntryVersion):ProtectedVersion {
  if(!row.base || !row.value || row.entryId<=0 || row.value.id!==base.id || row.base.id!==base.id)
    return {...row,base,version:row.version+1};
  const edits=row.changedFields??changedFields(row.base,row.value);
  const value=applyFields(base,row.value,edits);
  return {...row,base,value,changedFields:changedFields(base,value),version:row.version+1};
}
export function captureProtection(account: string, entryId: number, value: EntryVersion | null, base: EntryVersion | null, rendered?:EntryVersion, createRequestId?:string) {
  const device = syncDevice();
  const old = localProtections(account).find(d => d.device === device && d.writer === syncWriter() && d.entryId === entryId && !d.queuedWrite && d.state === "active");
  // A stale render after a sibling save must not turn untouched fields
  // back into edits. Apply only changes since the last displayed snapshot.
  if(old?.value && value && rendered && entryId>0 && rendered.id===entryId)
    value=applyFields(old.value,value,changedFields(rendered,value));
  const bindKey = entryId < 0 && createRequestId && !old?.createRequestId;
  if (old && !bindKey && JSON.stringify(old.value) === JSON.stringify(value)) return old;
  const row: ProtectedVersion = { ...old, ...(bindKey ? {createRequestId} : {}), id: old?.id ?? crypto.randomUUID(), device, writer:syncWriter(), entryId,
    version: (old?.version ?? 0) + 1, state: "active", value, base: old?.base ?? base, runningBase: old?.runningBase ?? runningBaseline(), updatedAt: Date.now() };
  row.changedFields=row.base && value && entryId>0 ? changedFields(row.base,value) : undefined;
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
  forgetFailedEdit(account,id);
  if (row) auditProtection(row, "protection-removed");
}
export function resolveLocal(account: string, row: ProtectedVersion) {
  const current=localProtections(account).find(item=>item.id===row.id);
  if(!current || current.state==="resolved")return;
  if(current.version!==row.version || JSON.stringify(current.value)!==JSON.stringify(row.value))
    throw new Error("A newer timer edit is still pending. Review the latest version.");
  putProtection(account,resolvedMetadata({...row,version:row.version+1,updatedAt:Date.now()}));
  window.dispatchEvent(new Event(PROTECTIONS_DIRTY));
}
/** Explicit review creates a fresh protection; queued old requests retain their old ID. */
export function recheckLocalProtection(account:string,row:ProtectedVersion,base:EntryVersion|null,renewCreation=false,missing?:{id:number;receiptId?:number}) {
  const current=localProtections(account).find(d=>d.id===row.id&&d.state==="active");
  if(!current||current.version!==row.version)throw new Error("This local timer changed. Review the latest version before saving.");
  const recreateMissing = missing !== undefined;
  // A temporary creation may already have a confirmed server identity.
  // Only a missing read of that exact identity permits a new creation key.
  const savedId = current.entryId > 0 ? current.entryId : current.base?.id ?? (current.createRequestId ? missing?.receiptId : undefined);
  if(recreateMissing && (base !== null || !savedId || savedId <= 0 || missing.id !== savedId || !current.value))throw new Error("Only a confirmed missing timer can be recreated.");
  if(renewCreation&&(!recreateMissing&&current.entryId>0||!current.value))throw new Error("Only a new local timer can renew its save request.");
  let entryId=base?.id??current.entryId;
  if(recreateMissing){entryId=-Date.now();while(localProtections(account).some(row=>row.entryId===entryId))entryId--;}
  const fresh:ProtectedVersion={id:crypto.randomUUID(),device:syncDevice(),writer:syncWriter(),entryId,version:1,
    state:"active",...(current.queuedWrite?{queuedWrite:true}:{}),value:current.value&&{...stoppedCreation(current.value),id:entryId},base,runningBase:runningBaseline(),updatedAt:Date.now(),
    // Explicit Use local creates a new attempt after checking the original save.
    // Ordinary reviews preserve a dispatched request identity and uncertainty.
    ...(renewCreation?{createRequestId:!recreateMissing && entryId<0 && account.startsWith("deeplog:") && current.createRequestId
      ?current.createRequestId:crypto.randomUUID()}:current.dispatched?{dispatched:true,...(current.createRequestId?{createRequestId:current.createRequestId}:{})}:{})};
  // Persist the pending contents before removing the superseded local copy.
  putProtection(account,fresh);resolveLocal(account,current);return fresh;
}
// The acknowledged baseline is separate from optimistic UI values.
const baselines = new Map<number, EntryVersion>();
let acknowledgement = 0;
const acknowledgedAt = new Map<number, number>();
const acknowledgedWrites = new Map<number, { writer: string; sequence: number }>();
// Allocate a ticket when the read starts. A refresh of X must not suppress a
// concurrent refresh of Y, but a current-timer read also fences absent rows.
const readAt = new Map<number,number>();
const revisions = new Map<number,bigint>();
let currentAt = 0;
export const baselineReadVersion = () => ++acknowledgement;
function olderRevision(row: {id:number; revision?:unknown}) {
  const value=String(row.revision);
  if(!/^\d{1,20}$/.test(value))return false;
  const revision=BigInt(value);
  if(revision < (revisions.get(row.id) ?? BigInt(0)))return true;
  revisions.set(row.id,revision);
  return false;
}
let baselineAccount = "";
export function selectBaselineAccount(account: string) {
  if (account !== baselineAccount) { readAt.clear();revisions.clear();currentAt=baselineReadVersion();baselines.clear(); acknowledgedAt.clear(); acknowledgedWrites.clear(); baselineAccount = account; }
}
export function observeEntries(rows: (Partial<EntryVersion> & {id:number;revision?:unknown})[], readVersion = baselineReadVersion()) {
  for (const row of rows) {
    const ignored = Math.max(acknowledgedAt.get(row.id) ?? 0, readAt.get(row.id) ?? 0,
      row.stop ? 0 : currentAt) > readVersion || olderRevision(row);
    const next = entryVersion(row);
    const old = baselines.get(row.id);
    if (ignored || !old && next.stop === null || old && (old.start !== next.start || old.stop !== next.stop || (!old.stop && old.duration >= 0 !== (next.duration >= 0))))
      auditTimer(ignored ? "baseline-ignored" : "baseline-accepted", row.id, { readVersion, acknowledgement, source: "read", running: next.stop === null });
    if (!ignored) {
      if(!next.stop)currentAt=readVersion;
      readAt.set(row.id,readVersion);
      baselines.set(row.id, next);
    }
  }
}
/** Only our confirmed writes may advance a pending edit's base. Reads cannot rebase it. */
export function acknowledgeEntries(rows: (Partial<EntryVersion> & {id:number; revision?:unknown; _deeplog_write?: {writer?:string;sequence?:number}})[], fromSibling=false) {
  const versions = rows.filter(row => {
    if (!validVersion(entryVersion(row)) || olderRevision(row)) return false;
    const origin = row._deeplog_write;
    if (origin?.writer && Number.isSafeInteger(origin.sequence) && origin.sequence! > 0) {
      const previous = acknowledgedWrites.get(row.id);
      if (previous?.writer === origin.writer && previous.sequence >= origin.sequence!) return false;
      acknowledgedWrites.set(row.id, { writer: origin.writer, sequence: origin.sequence! });
    }
    return true;
  }).map(row => ({...entryVersion(row),...(/^\d{1,20}$/.test(String(row.revision))?{revision:String(row.revision)}:{})}));
  const revision = ++acknowledgement;
  for (const row of versions) { acknowledgedAt.set(row.id, revision); baselines.set(row.id, entryVersion(row));
    if(!row.stop)currentAt=revision;
    auditTimer("baseline-accepted", row.id, { acknowledgement: revision, source: "write", running: row.stop === null });
  }
  if (!baselineAccount || !versions.length) return versions;
  const confirmed = new Map(versions.map(row => [row.id, entryVersion(row)]));
  for (const pending of localProtections(baselineAccount)) {
    if (pending.state !== "active" || pending.device !== syncDevice()) continue;
    const base = confirmed.get(pending.entryId);
    // An acknowledgement from a sibling tab cannot authorize overwriting
    // another edit of that field. Leave its comparison base intact.
    if(base && pending.base && (fromSibling || pending.writer!==syncWriter())){
      if(!pending.value)continue;
      const edited=changedFields(pending.base,pending.value);
      const advanced=changedFields(pending.base,base);
      const differs=changedFields(pending.value,base);
      // A queued edit may already incorporate a split boundary. Every
      // boundary changed by the sibling must match the draft in that case.
      const intervalCompatible=(Date.parse(pending.base.start)===Date.parse(base.start) ||
        Date.parse(pending.value.start)===Date.parse(base.start)) &&
        (pending.base.stop===base.stop || pending.value.stop===base.stop);
      if(edited.some(field=>advanced.includes(field)&&differs.includes(field) &&
        (field!=="time" || !intervalCompatible)))continue;
    }
    if (base && JSON.stringify(base) !== JSON.stringify(pending.base))
      putProtection(baselineAccount, rebaseProtection(pending,base));
  }
  return versions;
}
/** Advance this device's queued edits after its own successful split.
 * Acknowledgements preserve edited fields and advance untouched fields.
 * Ordinary network reads cannot use this path: foreign changes still conflict.
 */
export function acknowledgeSplitEntries(rows: EntryVersion[]) { acknowledgeEntries(rows); }

export function acknowledgeDeletions(ids:number[]){
  for(const id of ids){
    if(!Number.isSafeInteger(id) || id<=0)continue;
    baselines.delete(id);
    acknowledgedAt.set(id,++acknowledgement);
  }
}
export function baseline(id: number, account = baselineAccount) { return account === baselineAccount ? baselines.get(id) ?? null : null; }

export function runningBaseline() { return [...baselines.values()].find(e=>e.id>0&&!e.stop) ?? null; }
export function observeCurrent(entry: EntryVersion | null, readVersion = baselineReadVersion()) {
  if(readVersion < currentAt || (entry && (Math.max(readAt.get(entry.id)??0,acknowledgedAt.get(entry.id)??0)>readVersion || olderRevision(entry))))return;
  currentAt=readVersion;
  for (const [id,row] of baselines) if (!row.stop && Math.max(readAt.get(id)??0,acknowledgedAt.get(id) ?? 0) <= readVersion) baselines.delete(id);
  if (entry) observeEntries([entry], readVersion);
}

/** Keep the submitted snapshot separate from edits made while its request waits. */
export function forkRecoveryProtection(account: string, row: ProtectedVersion): ProtectedVersion {
  const frozen: ProtectedVersion = { ...row, action:undefined, id: crypto.randomUUID(), device: syncDevice(), writer: syncWriter(),
    queuedWrite: true, version: 1, state: "active", updatedAt: Date.now() };
  putProtection(account, frozen);
  return frozen;
}
