import { acknowledgeDeletions, acknowledgeEntries, syncDevice } from "./local";
import { entryVersion, validVersion, type EntryVersion } from "./model";

const prefix = "deeplog.confirmed-entry-writes.v1:";
const observed = new Map<string, number>();
const seen = new Map<string,Map<number,string>>();
function remember(namespace:string, rows:EntryVersion[]) {
  seen.set(namespace,new Map(rows.map(row=>[row.id,JSON.stringify(row)])));
}
function revision(namespace: string) {
  try { const value=JSON.parse(localStorage.getItem(prefix+namespace)??"null"); return Number.isSafeInteger(value?.revision) ? value.revision as number : 0; }
  catch { return 0; }
}
// Cache eviction is not deletion. Keep a separate bounded set of deletion
// revisions so a sleeping tab can process several writes at the next refresh.
function deletions(namespace:string):[number,number][] {
  try {
    const data=JSON.parse(localStorage.getItem(prefix+namespace)??"null");
    if(data?.device!==syncDevice()||!Array.isArray(data.deleted))return [];
    return data.deleted.slice(-256).filter((item:unknown)=>Array.isArray(item) &&
      item.length===2 && item.every(n=>Number.isSafeInteger(n)&&n>0) && item[1]<=data.revision);
  } catch {return [];}
}
export function selectDeviceAcknowledgements(namespace: string) { observed.set(namespace, revision(namespace));remember(namespace,deviceAcknowledgements(namespace)); }
/** Shared only inside this device's account storage; never a network baseline. */
export function deviceAcknowledgements(namespace: string): EntryVersion[] {
  try {
    const value = JSON.parse(localStorage.getItem(prefix + namespace) ?? "null");
    if (value?.device !== syncDevice() || !Array.isArray(value.entries) || value.entries.length > 256 || !value.entries.every(validVersion)) return [];
    return value.entries;
  } catch { return []; }
}
export function observeDeviceAcknowledgements(namespace: string) {
  const current=revision(namespace);
  if (observed.get(namespace) === current) return [];
  const prior=observed.get(namespace)??0;
  observed.set(namespace,current);
  acknowledgeDeletions(deletions(namespace).filter(([,at])=>at>prior).map(([id])=>id));
  const all=deviceAcknowledgements(namespace);
  const previous=seen.get(namespace);
  const rows=all.filter(row=>previous?.get(row.id)!==JSON.stringify(row));
  remember(namespace,all);
  if (rows.length) acknowledgeEntries(rows,true);
  return rows;
}
export function publishDeviceAcknowledgements(namespace: string, rows: (EntryVersion & {revision?:string})[], deletedIds: number[] = []) {
  if (typeof localStorage === "undefined" || !rows.length && !deletedIds.length) return;
  try {
    const all = new Map(deviceAcknowledgements(namespace).map(row => [row.id, row]));
    const removed=new Map(deletions(namespace));
    const next=revision(namespace)+1;
    for (const id of deletedIds) {all.delete(id);removed.delete(id);removed.set(id,next);}
    for (const row of rows) if (validVersion(row) && !removed.has(row.id)) { all.delete(row.id); all.set(row.id, {...entryVersion(row),...(row.revision?{revision:row.revision}:{})}); }
    localStorage.setItem(prefix + namespace, JSON.stringify({ device: syncDevice(), revision: next, deleted:[...removed].slice(-256), entries: [...all.values()].slice(-256) }));
    observed.set(namespace,next);remember(namespace,[...all.values()].slice(-256));
  } catch { /* A committed write must not fail because an acknowledgement cache is full. */ }
}
