/** Only known database errors become user-facing messages; never echo SQL details. */
export function storageFailure(error:{code?:string;message?:string;details?:string}) {
 const known:Record<string,{code:string;message:string;status:number}>={
  "Pending timer on another device":{code:"DEEPLOG_PENDING_VERSION",message:"Another device has a pending version of this timer. Compare the versions in history.",status:409},
  "Timer changed on another device":{code:"DEEPLOG_STALE_ENTRY",message:"This timer changed since you loaded it. Your local edit is retained for comparison.",status:409},
  "Timer protection released":{code:"DEEPLOG_PROTECTION_RELEASED",message:"This pending version was already settled or replaced. Check the latest versions.",status:409},
  "End is before start":{code:"DEEPLOG_INVALID_TIME",message:"The end time cannot be before the start time.",status:422},
  "Split outside entry":{code:"DEEPLOG_INVALID_SPLIT",message:"The split must fall inside this entry. Adjust the split offset.",status:422},
  "Invalid split offset":{code:"DEEPLOG_INVALID_SPLIT",message:"Enter a valid split offset.",status:422},
  "Invalid entry operation":{code:"DEEPLOG_INVALID_OPERATION",message:"The entry operation is invalid. Check its inputs.",status:400},
  "Timer clock ahead":{code:"DEEPLOG_CLOCK_AHEAD",message:"This timer is ahead of server time. Check the device clock and review the pending time.",status:409},
  "Older timer edit":{code:"DEEPLOG_OLDER_EDIT",message:"A newer edit from this editing session is already saved.",status:409},
  "Entry not found":{code:"DEEPLOG_ENTRY_MISSING",message:"This timer was deleted or replaced. Your local edit is retained.",status:404},
  "Unknown tag":{code:"DEEPLOG_INVALID_TAG",message:"A selected tag is no longer available in this workspace.",status:422},
  "Project outside workspace":{code:"DEEPLOG_INVALID_PROJECT",message:"The selected project is not available in this workspace.",status:422},
  "Idempotency key conflict":{code:"DEEPLOG_REQUEST_CHANGED",message:"This save no longer matches its earlier attempt. Check the saved entry before retrying.",status:409},
 };
 if (error.message === "Timer changed on another device") {
  let source: string | undefined;
  try { const parsed=JSON.parse(error.details ?? "{}"); if (["same-session","other-session","other-device","unknown"].includes(parsed.source)) source=parsed.source; } catch { /* Ignore unrecognized database details. */ }
  return {...known[error.message],...(source?{source}:{})};
 }
 if (error.code === "40001") return { code: "DEEPLOG_STALE_ENTRY", message: "This timer changed since you loaded it. Your local edit is retained for comparison.", status: 409 };
 return known[error.message??""]??{code:"DEEPLOG_STORAGE_ERROR",message:error.code==="P0001"?"The server rejected this change. Check the latest saved entry before retrying.":"DeepLog storage is temporarily unavailable. Your local edit is retained.",status:error.code==="P0001"?409:503};
}
