import {validProtection,type ProtectedVersion} from "./model";
const entryKeys=new Set(["id","description","start","stop","duration","project_id","tag_ids"]);
const keys=new Set(["id","device","entryId","version","state","value","base","runningBase","updatedAt","createRequestId","dispatched","creationUncertain"]);
/** Account-private draft contents. Credentials and browser-only bookkeeping are excluded. */
export function pendingSnapshot(row:ProtectedVersion):ProtectedVersion {
 return Object.fromEntries(Object.entries(row).filter(([key])=>keys.has(key))) as ProtectedVersion;
}
export function validSnapshot(value:unknown):value is ProtectedVersion {
 return validProtection(value)&&value.state==="active"&&Object.keys(value).every(key=>keys.has(key))&&[value.value,value.base,value.runningBase].every(entry=>entry==null||Object.keys(entry).every(key=>entryKeys.has(key)));
}

/** Local-only equality marker ignores dispatch bookkeeping, never actual edits. */
export function snapshotContent(row:ProtectedVersion) {
 return JSON.stringify({entryId:row.entryId,value:row.value,base:row.base,runningBase:row.runningBase??null,createRequestId:row.createRequestId??null});
}
