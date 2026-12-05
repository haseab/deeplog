"use client";
import * as React from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { Button } from "./ui/button";
import { apiFetch } from "@/lib/api-fetch";
import { entryVersion, validVersion, type EntryVersion, type ProtectedVersion } from "@/lib/device-sync/model";
import { readTimerResponse } from "@/lib/device-sync/response";
import { recheckLocalProtection, localProtections } from "@/lib/device-sync/local";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { isEncryptedDescription } from "@/lib/ai-summary";
import type { useDeviceProtections } from "@/hooks/use-device-protections";
export function PendingTimerVersions({sync,liveIds,onRestored}:{sync:ReturnType<typeof useDeviceProtections>;liveIds:Map<number,string>;onRestored:(entryId:number)=>void}) {
  const [open,setOpen]=React.useState(false),[selected,setSelected]=React.useState<ProtectedVersion|null>(null);
  const [saved,setSaved]=React.useState<EntryVersion|null>(null);
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
  const [canRestore,setCanRestore]=React.useState(false);
  const review=async(row:ProtectedVersion)=>{
    setSelected(row);setSaved(null);setError("");setBusy(true);setCanRestore(false);
    try{if(row.entryId>0){const response=await apiFetch(`/api/time-entries/${row.entryId}`);if(!response.ok)throw Error("Could not read the saved timer. Your local pending timer is retained.");const value=entryVersion(await readTimerResponse(response,"Saved timer") as EntryVersion);if(!validVersion(value)||value.id!==row.entryId)throw Error("The saved timer could not be verified. Your local pending timer is retained.");setSaved(value);}setCanRestore(true);}
    catch(e){setError(e instanceof Error?e.message:"Could not read the saved timer.");}
    finally{setBusy(false);}
  };
  const restore=async()=>{
    if(!selected?.value)return;
    setBusy(true);setError("");
    let attempted=selected;
    try {
      if(selected.entryId>0&&!saved)throw Error("Read the saved timer before applying your local changes.");
      const account=sync.account;
      const fresh=recheckLocalProtection(`${browserTrackingBackend()}:${account}`,selected,saved);
      attempted=fresh;
      setSelected(fresh);
      const value=fresh.value!;
      const body=fresh.entryId>0?{...value,_deeplog_expected:saved&&{start:saved.start,stop:saved.stop,description:saved.description,project_id:saved.project_id,tag_ids:saved.tag_ids}}:{...value,stop:value.stop??new Date().toISOString()};
      const response=await apiFetch(fresh.entryId>0?`/api/time-entries/${fresh.entryId}`:"/api/time-entries",{method:fresh.entryId>0?"PATCH":"POST",headers:{"Content-Type":"application/json","x-toggl-session-token":localStorage.getItem("toggl_session_token")??"",...(fresh.createRequestId?{"x-deeplog-request-id":fresh.createRequestId}:{})},body:JSON.stringify(body)});
      const result=await readTimerResponse(response,"Timer save") as {error?:string;createdEntry?:Partial<EntryVersion>} & Partial<EntryVersion>;
      if(!response.ok)throw Error(result.error??"The saved timer changed. Review it again before saving.");
      const confirmed=entryVersion({...result.createdEntry??result,id:(result.createdEntry??result).id??0});
      if(confirmed.id<=0||!validVersion(confirmed))throw Error("The server did not confirm the saved timer. Your local pending timer is retained for review.");
      // Read the latest local journal revision; the acknowledgement advances it.
      await sync.discardSaved(fresh.id);setSelected(null);onRestored(fresh.entryId);
    }catch(e){
      // Preparation may advance the local journal, even when saving fails.
      // Keep the review attached to that version so another try is possible.
      const latest=localProtections(`${browserTrackingBackend()}:${sync.account}`).find(row=>row.id===attempted.id);
      if(latest)setSelected(latest);
      setError(e instanceof Error?e.message:"Could not save the pending timer.");
    }
    finally{setBusy(false);}
  };
  return <div className="space-y-2 px-2 text-sm" data-pending-timers>
    {(sync.versions.length>0||sync.remote.length>0)&&<Button variant="outline" size="sm" onClick={()=>setOpen(true)}>Review pending timers ({sync.versions.length+sync.remote.length})</Button>}
    {sync.waitingFor>0&&<p role="status">Saved changes are waiting for confirmation from {sync.waitingFor} other {sync.waitingFor===1?"device":"devices"}.</p>}
    {sync.error&&<p role="status" className="text-amber-700">{sync.error}</p>}
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[85dvh] overflow-y-auto"><DialogHeader><DialogTitle>Pending timers</DialogTitle><DialogDescription>Timer contents stay on this device. Other devices share only pending sync metadata.</DialogDescription></DialogHeader>
      {sync.remote.map(row=><div key={row.id} className="rounded border p-3">{row.entryId?`Timer ${row.entryId}`:"A timer"} has unsaved changes on another device.<br/>Protection remains until its changes are reconciled. Reopen that device to review its contents.</div>)}
      {sync.versions.map(row=><button key={row.id} className="block w-full rounded border p-3 text-left" onClick={()=>void review(row)}>{row.entryId<0?"New timer":`Timer ${row.entryId}`} · Saved only on this device{row.protectionInvalid?" · Recheck required":""}</button>)}
      {selected&&<div className="space-y-3 border-t pt-3"><h3 className="font-medium">Your local pending timer</h3><Version value={selected.value}/>{saved&&<><h3 className="font-medium">Current server version</h3><Version value={saved}/></>}
        {selected.device===sync.device&&["pending","syncing"].includes(liveIds.get(selected.entryId)??"")?<p>This page is still saving this timer.</p>:<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy||sync.busy} onClick={()=>void sync.resolve(selected).then(()=>setSelected(null)).catch(()=>{})}>Discard local changes</Button>{selected.entryId<0&&selected.dispatched?<p>This timer may already have reached the server. Check history before creating another entry.</p>:selected.value&&<Button disabled={busy||sync.busy||!canRestore} onClick={()=>void restore()}>{selected.entryId<0?"Save as completed timer":"Save reviewed local changes"}</Button>}</div>}
      </div>}
      {error&&<p role="alert">{error}</p>}
    </DialogContent></Dialog>
  </div>;
}
function Version({value}:{value:EntryVersion|null}) {
  if(!value)return <p>Timer deletion requested.</p>;
  return <div className="space-y-1 rounded bg-muted p-3"><p className="whitespace-pre-wrap break-words">{isEncryptedDescription(value.description)?"Encrypted description":value.description||"Untitled timer"}</p><p>Start: {new Date(value.start).toLocaleString()}</p><p>Stop: {value.stop?new Date(value.stop).toLocaleString():"Running"}</p></div>;
}
