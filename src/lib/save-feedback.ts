import {recordSyncDiagnostic} from "./sync-diagnostics";
export type SavePhase="queued"|"preparing"|"sending"|"waiting"|"saved"|"failed"|"conflict";
export type SaveFeedback={entryId:number;phase:SavePhase;message:string;code?:string;status?:number;requestId?:string;retryAt?:number;updatedAt:number};
const rows=new Map<number,SaveFeedback>(),listeners=new Set<()=>void>();
const failures=new WeakMap<Response,Error>();
let scope="";
export function setSaveFeedbackScope(value:string){if(scope===value)return;scope=value;rows.clear();for(const listener of listeners)listener();}
export const subscribeSaveFeedback=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export const entrySaveFeedback=(id:number)=>rows.get(id)??null;
export function clearSaveFeedback(id:number){rows.delete(id);for(const listener of listeners)listener();}
export function publishSaveFeedback(value:Omit<SaveFeedback,"updatedAt">,beginRequest=false){
 const current=rows.get(value.entryId);
 // An older acknowledgement cannot paint a newer edit as saved.
 if(value.requestId&&current&&current.requestId!==value.requestId&&!beginRequest)return;
 const record={...value,updatedAt:Date.now()};rows.set(value.entryId,record);
 if(rows.size>2000)rows.delete(rows.keys().next().value!);
 for(const listener of listeners)listener();
 recordSyncDiagnostic({event:"save.request",entryId:value.entryId,requestId:value.requestId,fields:{phase:value.phase,status:value.status,code:value.code}});
}
export function responseFailure(status:number,data:unknown){
 const body=data&&typeof data==="object"?data as {code?:unknown;error?:unknown;source?:unknown}:{};
 let code=typeof body.code==="string"&&/^[A-Z][A-Z0-9_]{1,70}$/.test(body.code)?body.code:`HTTP_${status}`;
 const hint=typeof body.error==="string"?body.error:"";
 // Legacy servers expose these authored errors without structured codes.
 if(/pending version on another device|pending timer on another device/i.test(hint))code="DEEPLOG_PENDING_VERSION";
 else if(/timer changed on another device|timer changed while|timer changed since/i.test(hint))code="DEEPLOG_STALE_ENTRY";
 else if(/protection was released|protection released/i.test(hint))code="DEEPLOG_PROTECTION_RELEASED";
 const messages:Record<string,string>={
  DEEPLOG_OLDER_EDIT:"A newer edit from this editing session is already saved. Refresh to see it.",
  DEEPLOG_PENDING_VERSION:"Another device has an unsaved version of this timer. Compare the versions in history before applying this change.",
  DEEPLOG_CHECK_RECEIPT:"Toggl may have saved part of this change. Check both entries before combining again.",
  DEEPLOG_STALE_ENTRY:"This timer changed since you loaded it. Your local edit is kept. Compare it with the saved version.",
  DEEPLOG_PROTECTION_RELEASED:"The entries changed. Choose the entry to keep in the outlined group.",
  DEEPLOG_INVALID_TIME:"The end time is before the start time. Adjust the times and try again.",
  DEEPLOG_ENTRY_MISSING:"This timer was deleted or replaced. Your local edit is kept for recovery.",
  DEEPLOG_INVALID_PROJECT:"The selected project is no longer available in this workspace. Choose another project.",
  DEEPLOG_INVALID_TAG:"A selected tag is no longer available in this workspace. Update the tags and try again.",
  DEEPLOG_REQUEST_CHANGED:"This save differs from its earlier attempt. Check the saved entry before trying again.",
  DEEPLOG_SIGN_IN_REQUIRED:"Sign in to DeepLog again. Your local edit is kept.",
 };
 if (code === "DEEPLOG_STALE_ENTRY") {
  const origins:Record<string,string>={"other-device":"Another device changed this timer.","other-session":"Another editing session on this device changed this timer.","same-session":"This editing session changed the saved timer.","unknown":"The saved timer changed; its editing device could not be determined."};
  if (typeof body.source === "string" && origins[body.source]) messages[code]=origins[body.source]+" Your local edit is kept for comparison.";
 }
 const message=messages[code]??(status===401?"Reconnect your tracking account. Your local edit is kept.":status===403?"The server did not allow this edit. Check the workspace permissions.":status===409?"The saved entry or pending version changed. Compare it with your local edit before applying it.":status===400||status===422?"The server rejected the entry values. Check the description, times, project and tags.":status===429?"The server is limiting requests. Your local edit is kept; wait before retrying.":status===402?"The server rejected this request because of a quota or payment restriction. Your local edit is kept.":status>=500?"The save service is unavailable. Your local edit is kept. Try again when the connection recovers.":`The save was rejected (HTTP ${status}). Your local edit is kept.`);
 return {code,message};
}
export class EntrySaveError extends Error {
 readonly definitive: boolean;
 constructor(message: string, readonly status: number, readonly code: string) {
  super(message);
  this.definitive = [400,401,403,404,422].includes(status) || ["DEEPLOG_CREATE_NOT_APPLIED","DEEPLOG_PENDING_VERSION","DEEPLOG_PROTECTION_RELEASED","DEEPLOG_STALE_ENTRY","DEEPLOG_INVALID_TIME","DEEPLOG_ENTRY_MISSING"].includes(code);
 }
}
export function rememberResponseFailure(response:Response,message:string,data?:unknown){
 const code = response.headers.get("x-deeplog-split") === "not-applied"
   ? "DEEPLOG_CREATE_NOT_APPLIED" : responseFailure(response.status,data).code;
 failures.set(response,new EntrySaveError(message,response.status,code));
}
/** Preserve the failure captured at the network boundary instead of generic handlers. */
export function saveResponseError(response:Response,fallback="The change was not saved."){return failures.get(response)??new Error(responseFailure(response.status,null).message||fallback);}
