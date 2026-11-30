"use client";
import * as React from "react";
import { apiFetch } from "@/lib/api-fetch";
type Status={storage_enabled:boolean;sync_enabled:boolean;pending:number;attention:number;worker?:{updated_at:string}|null};
export function TrackingSyncStatus(){
 const [signIn,setSignIn]=React.useState(false);
 const [status,setStatus]=React.useState<Status|null>(null);
 const [unavailable,setUnavailable]=React.useState(false);
 React.useEffect(()=>{
  let disposed=false;const controller=new AbortController();
  const read=async()=>{try{const response=await apiFetch("/api/tracking/status",{signal:controller.signal});if(response.status===401){const data=await response.json();if(!disposed)setSignIn(data.code==="DEEPLOG_SIGN_IN_REQUIRED");return;}if(!response.ok)throw Error();const value=await response.json();if(!disposed){setStatus(value);setUnavailable(false);}}catch{if(!disposed)setUnavailable(true);}};
  void read();const timer=setInterval(()=>void read(),10000);
  return()=>{disposed=true;controller.abort();clearInterval(timer);};
 },[]);
 if(signIn)return <span role="status" className="text-xs text-muted-foreground">Your DeepLog session needs to be renewed.</span>;
 if(!status?.storage_enabled)return null;
 const stale=status.sync_enabled&&(!status.worker||Date.now()-Date.parse(status.worker.updated_at)>120000);
 const attention=status.attention>0||unavailable||stale;
 const text=unavailable?"Sync unavailable":status.attention?`${status.attention} need review`:stale?"Sync paused":status.pending?`${status.pending} syncing to Toggl`:status.sync_enabled?"Synced with Toggl":"Saved to DeepLog";
 return <span role="status" className="flex items-center gap-2 text-xs text-muted-foreground" title="Changes save to DeepLog first. Toggl sync continues in the background."><span className={`h-2 w-2 rounded-full ${attention?"bg-amber-500":status.pending?"bg-blue-500 animate-pulse":"bg-emerald-500"}`}/>{text}</span>;
}
