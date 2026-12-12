import type {TimeEntry} from "@/types";
import type {EntryVersion} from "./model";
export type RecoveryPreview={entry:TimeEntry;at:string;stopCurrent?:boolean};
/** Display-only overlay. Removing it rolls back without overwriting new server data. */
export function previewRecovery(entries:TimeEntry[],previews:RecoveryPreview[]):TimeEntry[]{
 let result=entries;
 for(const {entry,at,stopCurrent=true} of previews){
  result=result.filter(saved=>saved.id!==entry.id).map(saved=>stopCurrent&&!entry.stop&&!saved.stop&&Date.parse(saved.start)<=Date.parse(at)?{...saved,stop:at,duration:Math.max(0,Math.floor((Date.parse(at)-Date.parse(saved.start))/1000)),recoverySaving:true,syncStatus:"syncing" as const}:saved);
  result=[...result,{...entry,recoverySaving:true,syncStatus:"syncing"}];
 }
 return previews.length?result.sort((a,b)=>Date.parse(b.start)-Date.parse(a.start)):result;
}
export function recoveredEntry(value:EntryVersion,previous?:TimeEntry):TimeEntry{
 return {...previous,...value,stop:value.stop??"",project_name:previous?.project_name??"No Project",project_color:previous?.project_color??"#6b7280",tags:previous?.tags??[],recoverySaving:false,syncStatus:"synced"};
}

const recoveryFields = ["description", "project_id", "project_name", "project_color", "start", "stop", "duration", "tag_ids", "tags"] as const;
/** An earlier save or rollback may replace only fields that still show its own preview. */
export function settleRecovery(entries: TimeEntry[], before: TimeEntry[], proposed: TimeEntry[], confirmed: TimeEntry[] | null): TimeEntry[] {
  let result = entries;
  for (const preview of proposed) {
    const original = before.find(entry => entry.id === preview.id);
    const saved = confirmed?.find(entry => entry.id === preview.id || entry.tempId === preview.id);
    // A receipt lookup can turn a proposed Start into a metadata patch.
    // Roll back any preview-only predecessor stop that storage never confirmed.
    const target = confirmed ? saved ?? (original && !original.stop && preview.stop ? original : undefined) : original;
    const current = result.find(entry => entry.id === preview.id || saved && entry.id === saved.id);
    if (!current) continue;
    if (!target) {
      if (!original && recoveryFields.every(field => JSON.stringify(current[field]) === JSON.stringify(preview[field]))) {
        result = result.filter(entry => entry !== current);
      } else result = result.map(entry => entry === current ? { ...entry, recoverySaving: false } : entry);
      continue;
    }
    const next = { ...current, id: target.id, ...(target.id !== preview.id ? { tempId: preview.id } : {}), recoverySaving: false };
    for (const field of recoveryFields) {
      if (JSON.stringify(current[field]) === JSON.stringify(preview[field])) Object.assign(next, { [field]: target[field] });
    }
    result = result.map(entry => entry === current ? next : entry);
  }
  // A queued start can create a current timer after the recovery preview was
  // captured. Reconcile its acknowledged stop without replacing later edits.
  for (const saved of confirmed ?? []) {
    if (proposed.some(preview=>preview.id===saved.id||preview.id===saved.tempId)) continue;
    result=result.map(current=>current.id===saved.id&&!current.stop&&saved.stop&&Date.parse(current.start)===Date.parse(saved.start)
      ? {...current,stop:saved.stop,duration:saved.duration,recoverySaving:false} : current);
  }
  return [...result].sort((a,b) => Date.parse(b.start) - Date.parse(a.start));
}
