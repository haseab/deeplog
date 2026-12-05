import { entryVersion, validProtection, type EntryVersion, type ProtectedVersion } from "./model";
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
  localStorage.setItem(prefix + account + ":" + row.id, JSON.stringify(row));
}
export function captureProtection(account: string, entryId: number, value: EntryVersion | null, base: EntryVersion | null) {
  const device = syncDevice();
  const old = localProtections(account).find(d => d.device === device && d.writer === syncWriter() && d.entryId === entryId && d.state === "active");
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
export function removeLocalProtection(account:string,id:string) { localStorage.removeItem(prefix+account+":"+id); }
export function resolveLocal(account: string, row: ProtectedVersion) {
  putProtection(account,resolvedMetadata({...row,version:row.version+1,updatedAt:Date.now()}));
  window.dispatchEvent(new Event(PROTECTIONS_DIRTY));
}
/** Explicit review creates a fresh protection; queued old requests retain their old ID. */
export function recheckLocalProtection(account:string,row:ProtectedVersion,base:EntryVersion|null,renewCreation=false) {
  const current=localProtections(account).find(d=>d.id===row.id&&d.state==="active");
  if(!current||current.version!==row.version)throw new Error("This local timer changed. Review the latest version before saving.");
  if(renewCreation&&(current.entryId>0||!current.value))throw new Error("Only a new local timer can renew its save request.");
  const fresh:ProtectedVersion={id:crypto.randomUUID(),device:syncDevice(),writer:syncWriter(),entryId:base?.id??current.entryId,version:1,
    state:"active",value:current.value&&{...current.value,id:base?.id??current.entryId},base,runningBase:runningBaseline(),updatedAt:Date.now(),
    // Explicit Use local creates a new attempt after checking the original save.
    // Ordinary reviews preserve a dispatched request identity and uncertainty.
    ...(renewCreation?{createRequestId:crypto.randomUUID()}:current.dispatched?{dispatched:true,...(current.createRequestId?{createRequestId:current.createRequestId}:{})}:{})};
  // Persist the pending contents before removing the superseded local copy.
  putProtection(account,fresh);resolveLocal(account,current);return fresh;
}
// The acknowledged baseline is separate from optimistic UI values.
const baselines = new Map<number, EntryVersion>();
let baselineAccount = "";
export function selectBaselineAccount(account: string) {
  if (account !== baselineAccount) { baselines.clear(); baselineAccount = account; }
}
export function observeEntries(rows: (Partial<EntryVersion> & {id:number})[]) {
  for (const row of rows) baselines.set(row.id, entryVersion(row));
}
export function baseline(id: number) { return baselines.get(id) ?? null; }

export function runningBaseline() { return [...baselines.values()].find(e=>e.id>0&&!e.stop) ?? null; }
export function observeCurrent(entry: EntryVersion | null) {
  for (const [id,row] of baselines) if (!row.stop) baselines.delete(id);
  if (entry) observeEntries([entry]);
}
