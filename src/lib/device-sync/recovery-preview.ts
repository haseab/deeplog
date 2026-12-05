import type {TimeEntry} from "@/types";
import type {EntryVersion} from "./model";
export type RecoveryPreview={entry:TimeEntry;at:string};
/** Display-only overlay. Removing it rolls back without overwriting new server data. */
export function previewRecovery(entries:TimeEntry[],previews:RecoveryPreview[]):TimeEntry[]{
 let result=entries;
 for(const {entry,at} of previews){
  result=result.filter(saved=>saved.id!==entry.id).map(saved=>!entry.stop&&!saved.stop&&Date.parse(saved.start)<=Date.parse(at)?{...saved,stop:at,duration:Math.max(0,Math.floor((Date.parse(at)-Date.parse(saved.start))/1000)),recoverySaving:true,syncStatus:"syncing" as const}:saved);
  result=[...result,{...entry,recoverySaving:true,syncStatus:"syncing"}];
 }
 return previews.length?result.sort((a,b)=>Date.parse(b.start)-Date.parse(a.start)):result;
}
export function recoveredEntry(value:EntryVersion,previous?:TimeEntry):TimeEntry{
 return {...previous,...value,stop:value.stop??"",project_name:previous?.project_name??"No Project",project_color:previous?.project_color??"#6b7280",tags:previous?.tags??[],recoverySaving:false,syncStatus:"synced"};
}
