"use client";
import * as React from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Laptop, RefreshCw } from "lucide-react";
import { ReviewControlsContext } from "@/contexts/review-controls-context";
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription } from "./ui/dialog";
import { Button } from "./ui/button";
import { MobileEntrySwipe } from "./mobile-entry-swipe";
import {TableRow,TableCell} from "./ui/table";
import {PendingTimerTableRow} from "./pending-timer-table-row";
import { PendingTimerRow } from "./pending-timer-row";
import { apiFetch } from "@/lib/api-fetch";
import { entryVersion,validVersion,type EntryVersion,type ProtectedVersion } from "@/lib/device-sync/model";
import { readTimerResponse } from "@/lib/device-sync/response";
import { recheckLocalProtection,localProtections } from "@/lib/device-sync/local";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import type { useDeviceProtections } from "@/hooks/use-device-protections";
import type { Project,Tag,TimeEntry } from "@/types";

type Props={sync:ReturnType<typeof useDeviceProtections>;liveIds:Map<number,string>;onRestored:(entryId:number)=>void;onApply?:(row:ProtectedVersion,at:string)=>{rollback:()=>void;commit:(saved:EntryVersion,stopped:EntryVersion|null)=>void};projects?:Project[];tags?:Tag[];loadedEntries?:TimeEntry[];timeZone?:string;children?:(renderRow:(row:ProtectedVersion,layout?:{fullscreen:boolean})=>React.ReactNode)=>React.ReactNode};
export function PendingTimerVersions({sync,liveIds,onRestored,projects=[],tags=[],loadedEntries=[],children,onApply,timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone}:Props) {
  const reviewControls=React.useContext(ReviewControlsContext);
  const [open,setOpen]=React.useState(false),[selected,setSelected]=React.useState<ProtectedVersion|null>(null);
  const [saved,setSaved]=React.useState<EntryVersion|null>(null),[current,setCurrent]=React.useState<EntryVersion|null>(null);
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState("");
  const [discard,setDiscard]=React.useState<ProtectedVersion|null>(null);
  const working=React.useRef(false);
  const optimisticSource=React.useRef<ProtectedVersion|null>(null);
  const [inlineSource,setInlineSource]=React.useState<string|null>(null);
  const [hiddenRows,setHiddenRows]=React.useState<Set<string>>(()=>new Set());
  const [reviewing,setReviewing]=React.useState(false);
  const namespace=`${browserTrackingBackend()}:${sync.account}`;
  const remoteCopies=sync.remoteVersions??[];
  const isRemote=(row:ProtectedVersion)=>remoteCopies.some(copy=>copy.id===row.id);
  const saving=(row:ProtectedVersion)=>row.device===sync.device&&["pending","syncing"].includes(liveIds.get(row.entryId)??"");
  const compare=async(row:ProtectedVersion)=>{
    let server:EntryVersion|null=null,running:EntryVersion|null=null;
    if(row.entryId>0){
      const response=await apiFetch(`/api/time-entries/${row.entryId}`);
      if(!response.ok)throw Error("Could not read the saved timer. Your local copy is retained.");
      server=entryVersion(await readTimerResponse(response,"Saved timer") as EntryVersion);
      if(!validVersion(server)||server.id!==row.entryId)throw Error("The saved timer could not be verified.");
    }
    if(row.value&&!row.value.stop){
      const response=await apiFetch("/api/time-entries/current");
      const result=await readTimerResponse(response,"Current timer") as {entry?:EntryVersion|null;error?:string};
      if(!response.ok||!("entry" in result))throw Error(result.error??"Could not read the current timer. Your local copy is retained.");
      running=result.entry?entryVersion(result.entry):null;
      if(running&&!validVersion(running))throw Error("The current timer could not be verified.");
    }
    setSaved(server);setCurrent(running);return {server,running};
  };
  const review=async(row:ProtectedVersion)=>{
    if(working.current)return;working.current=true;
    setInlineSource(row.id);setReviewing(true);
    setSelected(row);setSaved(null);setCurrent(null);setError("");setDiscard(null);setBusy(true);
    try{await compare(row);}catch(e){setError(e instanceof Error?e.message:"Could not read saved timers.");}finally{working.current=false;setBusy(false);}
  };
  const restore=async(row:ProtectedVersion)=>{
    if(!row.value||working.current||saving(row))return;
    setInlineSource(row.id);setReviewing(false);
    setSelected(row);setError("");setDiscard(null);

    working.current=true;setBusy(true);let attempted=row;
    const actionTime=new Date().toISOString();
    const optimistic=children?onApply?.(row,actionTime):undefined;
    if(optimistic){optimisticSource.current=row;setHiddenRows(previous=>new Set(previous).add(row.id));}
    try{
      if(isRemote(row)){attempted=await sync.claim(row);setSelected(attempted);if(optimistic)setHiddenRows(previous=>new Set(previous).add(attempted.id));}
      const activeRow=attempted;
      let verified:EntryVersion|null=activeRow.base&&activeRow.base.id>0?activeRow.base:null;
      if(activeRow.entryId<0&&activeRow.dispatched&&activeRow.createRequestId){
        const response=await apiFetch(`/api/time-entries/requests?requestId=${activeRow.createRequestId}`);
        const result=await readTimerResponse(response,"Earlier timer save") as {entry?:EntryVersion|null;error?:string};
        if(!response.ok||!("entry" in result))throw Error(result.error??"Could not check the earlier save. Your local copy is retained. Try Use local again.");
        verified=result.entry?entryVersion(result.entry):verified;
        if(verified&&(!validVersion(verified)||verified.id<=0))throw Error("The earlier saved timer could not be verified. Your local copy is retained.");
      }
      const checked=await compare(verified?{...activeRow,entryId:verified.id}:activeRow);
      const fresh=recheckLocalProtection(namespace,activeRow,checked.server,activeRow.entryId<0);attempted=fresh;setSelected(fresh);if(optimistic)setHiddenRows(previous=>new Set(previous).add(fresh.id));
      const value=fresh.value!,running=!value.stop;
      const expected=checked.server&&{start:checked.server.start,stop:checked.server.stop,description:checked.server.description,project_id:checked.server.project_id,tag_ids:checked.server.tag_ids};
      const body={...value,...(fresh.entryId>0?{_deeplog_expected:expected}:{}),...(running?{entry_id:fresh.entryId>0?fresh.entryId:null,stop:null,stopped_at:actionTime,_deeplog_current:checked.running&&{id:checked.running.id,start:checked.running.start,stop:checked.running.stop}}:{})};
      const response=await apiFetch(running?"/api/time-entries/reconcile":fresh.entryId>0?`/api/time-entries/${fresh.entryId}`:"/api/time-entries",{method:running||fresh.entryId<0?"POST":"PATCH",headers:{"Content-Type":"application/json","x-toggl-session-token":localStorage.getItem("toggl_session_token")??"","x-deeplog-protection-id":fresh.id,...(fresh.createRequestId?{"x-deeplog-request-id":fresh.createRequestId}:{})},body:JSON.stringify(body)});
      const result=await readTimerResponse(response,"Timer save") as {error?:string;createdEntry?:Partial<EntryVersion>;stoppedEntry?:EntryVersion|null} & Partial<EntryVersion>;
      if(!response.ok)throw Error(result.error??"The saved timer changed. Review it again before saving.");
      const raw=result.createdEntry??result,confirmed=entryVersion({...raw,id:raw.id??0});
      if(confirmed.id<=0||!validVersion(confirmed)||(running&&confirmed.stop!==null))throw Error("The server did not confirm the local timer. Your pending copy is retained.");
      const stopped=result.stoppedEntry?entryVersion(result.stoppedEntry):null;
      if(stopped&&!validVersion(stopped))throw Error("The previous timer could not be confirmed. Your pending copy is retained.");
      await sync.discardSaved(fresh.id);setSelected(null);setSaved(null);setCurrent(null);if(optimistic)optimistic.commit(confirmed,stopped);else onRestored(activeRow.entryId);
    }catch(e){optimistic?.rollback();if(optimistic)setHiddenRows(previous=>{const next=new Set(previous);next.delete(attempted.id);return next;});const latest=localProtections(namespace).find(item=>item.id===attempted.id);if(latest)setSelected(latest);setError(e instanceof Error?e.message:"Could not save the local timer.");}
    finally{optimisticSource.current=null;working.current=false;setBusy(false);}
  };
  const keepSaved=async()=>{
    if(!discard||working.current)return;working.current=true;setBusy(true);setError("");
    try{await sync.resolve(discard);setDiscard(null);setSelected(null);}catch(e){setError(e instanceof Error?e.message:"Could not discard the local version.");}finally{working.current=false;setBusy(false);}
  };
  const discardInline=async(row:ProtectedVersion)=>{
    if(working.current||saving(row))return;
    working.current=true;setBusy(true);setSelected(row);setInlineSource(row.id);setReviewing(false);setError("");
    setHiddenRows(previous=>new Set(previous).add(row.id));
    try{if(isRemote(row))await sync.resolveRemote(row);else await sync.resolve(row);setSelected(null);}
    catch(e){setHiddenRows(previous=>{const next=new Set(previous);next.delete(row.id);return next;});setError(e instanceof Error?e.message:"Could not discard the local version.");}
    finally{working.current=false;setBusy(false);}
  };
  const chooseSaved=(row:ProtectedVersion)=>{
    if(children){void discardInline(row);return;}
    setDiscard(row);setSelected(row);setError("");
  };
  const renderRow=(row:ProtectedVersion,layout?:{fullscreen:boolean})=>{
    if(children&&hiddenRows.has(row.id))return null;
    const applyingSource=optimisticSource.current;
    if(children&&applyingSource&&row.value&&applyingSource.value&&JSON.stringify({...row.value,id:0})===JSON.stringify({...applyingSource.value,id:0})&&(row.entryId===applyingSource.entryId||(row.createRequestId&&row.createRequestId===applyingSource.createRequestId)))return null;
    const active=inlineSource===row.id||selected?.id===row.id;
    const applying=!!children&&active&&busy&&!reviewing;
    const remote=isRemote(row),useLabel=remote?"Use this version":"Use local";
    const loaded=loadedEntries.find(entry=>entry.id===row.entryId);
    const differs=loaded&&JSON.stringify(entryVersion(loaded))!==JSON.stringify(row.value);
    const changes=loaded&&row.value?[
      loaded.description!==row.value.description?"Description":null,
      loaded.start!==row.value.start||(loaded.stop||null)!==row.value.stop?"Time":null,
      loaded.project_id!==row.value.project_id?"Project":null,
      JSON.stringify([...(loaded.tag_ids??[])].sort())!==JSON.stringify([...row.value.tag_ids].sort())?"Tags":null,
    ].filter(Boolean):!row.value?["Deletion"]:[];
    const preview=<MobileEntrySwipe disabled={busy||saving(row)} fullSwipeLabel={remote?"Release to use this version":"Release to use local"} onStart={()=>void restore(row)} actions={<>
          <button type="button" className="flex-1 bg-emerald-600 px-3 text-sm font-semibold text-white disabled:opacity-50" disabled={busy||saving(row)||!row.value} onClick={()=>void restore(row)}>{useLabel}</button>
          <button type="button" className="flex-1 bg-muted px-3 text-sm font-semibold" disabled={busy||saving(row)} onClick={()=>chooseSaved(row)}>Keep saved</button>
        </>}><PendingTimerRow value={row.value??row.base} projects={projects} tags={tags} timeZone={timeZone} label={applying||saving(row)?"Saving local changes…":!row.value?"Deleted locally · Not saved":!row.value.stop?"Running locally · Not saved":remote?"Other device · Not saved":"Local version · Not saved"} onReview={()=>void review(row)}/></MobileEntrySwipe>;
    const card=<div key={row.id} data-pending-entry-id={row.entryId} className="overflow-hidden rounded-xl border border-amber-500/30 bg-card" aria-busy={applying||undefined}>
      {children&&changes.length>0&&<div className="flex flex-wrap items-center gap-1.5 border-b bg-amber-500/5 px-4 py-2 text-xs text-muted-foreground" aria-label="Changed fields"><span className="mr-1">Changes</span>{changes.map(change=><span key={change} className="rounded-full border border-amber-500/20 px-2 py-0.5 text-amber-700 dark:text-amber-400">{change}</span>)}</div>}
      {children&&differs?<div className="md:grid md:grid-cols-2" data-inline-timer-comparison>
        <div className="hidden border-r bg-muted/15 md:block"><p className="px-5 pt-3 text-xs font-medium text-muted-foreground">Saved version</p><PendingTimerRow value={entryVersion(loaded)} projects={projects} tags={tags} timeZone={timeZone} label="Saved"/></div>
        <div><p className="px-4 pt-3 text-xs font-medium text-amber-700 dark:text-amber-400">{remote?"Changes from another device":"Your pending changes"}</p>{preview}</div>
      </div>:preview}
          {!applying&&<div className={children?"flex justify-end gap-2 border-t bg-muted/20 px-4 py-3":"hidden flex-col justify-center gap-2 border-l bg-muted/20 px-4 py-4 sm:flex"} data-desktop-recovery-actions><Button size="sm" disabled={busy||saving(row)||!row.value} onClick={()=>void restore(row)}>{useLabel}</Button><Button size="sm" variant="outline" disabled={busy||saving(row)} onClick={()=>chooseSaved(row)}>Keep saved</Button></div>}
          {children&&active&&reviewing&&<section className="space-y-2 border-t px-4 py-3 sm:col-span-2" aria-label="Compare local timer">
            {busy&&<p role="status" className="text-sm text-muted-foreground">Checking saved timer…</p>}
            {saved&&<PendingTimerRow value={saved} projects={projects} tags={tags} timeZone={timeZone} label="Saved version"/>}
            {current&&current.id!==row.entryId&&<PendingTimerRow value={current} projects={projects} tags={tags} timeZone={timeZone} label="Current timer will stop when you use local"/>}
          </section>}
          {children&&active&&error&&<p role="alert" className="border-t px-4 py-3 text-sm text-amber-700 sm:col-span-2">{error}</p>}
        </div>;
    if(!layout)return card;
    const tableProps={projects,tags,timeZone,fullscreen:layout.fullscreen,busy:busy||saving(row),onUse:()=>void restore(row),onKeep:()=>chooseSaved(row),onCompare:()=>{if(active&&reviewing)setReviewing(false);else void review(row);}};
    return <React.Fragment key={row.id}>
      <TableRow className="md:hidden" data-local-timer-history={row.id} data-mobile-pending-timer-row><TableCell colSpan={9} className="p-0">{card}</TableCell></TableRow>
      <PendingTimerTableRow {...tableProps} protectionId={row.id} useLabel={useLabel} value={row.value??row.base} label={applying||saving(row)?"Saving…":!row.value?"Deleted locally · Not saved":remote?"Other device · Not saved":"Not saved"}/>
      {active&&reviewing&&saved&&<PendingTimerTableRow {...tableProps} value={saved} label="Saved version" readOnly/>}
      {active&&reviewing&&current&&current.id!==row.entryId&&<PendingTimerTableRow {...tableProps} value={current} label="Current timer will stop when you use local" readOnly/>}
      {active&&error&&<TableRow className="hidden md:table-row"><TableCell colSpan={9} className="px-4 py-2 text-sm text-amber-600" role="alert">{error}</TableCell></TableRow>}
    </React.Fragment>;
  };
  const localCount=sync.versions.length+remoteCopies.length;
  const remoteCounts=new Map<string,number>();
  for(const row of sync.remote.filter(row=>!remoteCopies.some(copy=>copy.id===row.id)))remoteCounts.set(row.device,(remoteCounts.get(row.device)??0)+1);
  const remoteGroups=Array.from(remoteCounts,([device,count])=>({device,count})).sort((a,b)=>a.device.localeCompare(b.device));
  const missingRemote=sync.remote.filter(row=>!remoteCopies.some(copy=>copy.id===row.id)).length;
  const count=localCount+missingRemote;
  const control=<Button className={count===0&&!sync.error?"hidden sm:inline-flex":undefined} variant="outline" size="sm" onClick={()=>setOpen(true)} aria-label={localCount>0?`Review pending timers (${localCount})`:count>0?"View changes on other browsers":sync.error?"Review timer sync error":"Open device sync"}>
    {count>0||sync.error?<AlertTriangle aria-hidden className="mr-2 h-4 w-4 text-amber-500"/>:<Laptop aria-hidden className="mr-2 h-4 w-4 text-muted-foreground"/>}
    {localCount>0?`Review ${localCount} ${localCount===1?"timer":"timers"}`:sync.error?"Timer sync issue":count>0?"Changes on other browsers":"Device sync"}
  </Button>;
  return <>
    {children&&children(renderRow)}
    {children ? ((remoteGroups.length>0||sync.error)&&<div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 text-sm text-muted-foreground" data-timer-sync-notice>{missingRemote>0&&<span>{missingRemote} unsaved {missingRemote===1?"timer":"timers"} on other browsers</span>}{sync.error&&<span role="status">{sync.error}</span>}<Button variant="ghost" size="sm" onClick={()=>setOpen(true)}>View sync details</Button></div>) : reviewControls?createPortal(control,reviewControls):control&&<div className={`${count===0&&!sync.error?"hidden sm:block ":""}fixed bottom-[calc(max(0.5rem,env(safe-area-inset-bottom))+7rem)] md:bottom-16 right-4 z-40 rounded-md border bg-background p-2 shadow-sm`} data-pending-timer-fallback>{control}</div>}
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto p-0 sm:w-[calc(100%-3rem)] sm:max-w-3xl lg:max-w-5xl">
      <DialogHeader className="px-5 pt-6"><DialogTitle>{localCount>0?"Local changes":"Device sync"}</DialogTitle><DialogDescription>{localCount>0?"Choose the changes to keep. Use local applies your version; Keep saved discards it. A running local timer replaces the current timer.":sync.remote.length>0?"This browser has no local changes to review. Unsaved timers are still stored in the browsers where they were edited.":"Your changes are saved. Check sync to refresh this browser."}</DialogDescription></DialogHeader>
      {sync.error&&<p role="status" className="px-5 text-sm text-amber-700">{sync.error}</p>}
      {localCount>0&&<div className="divide-y border-y sm:space-y-3 sm:divide-y-0 sm:border-0 sm:px-5" data-pending-timer-rows>
        {[...sync.versions,...remoteCopies].map(row=>renderRow(row))}
      </div>}
      {remoteGroups.length>0&&<section className="mx-5 space-y-3 rounded-xl border p-4" aria-label="Changes on other browsers">
        <h3 className="text-sm font-medium">{sync.remote.length} unsaved {sync.remote.length===1?"timer":"timers"} on {remoteGroups.length} other {remoteGroups.length===1?"browser":"browsers"}</h3>
        <p className="text-sm text-muted-foreground">Return to the DeepLog or BB page where you made these edits, and reconnect it once to share these older pending copies. After that, either device can settle them.</p>
        <ul className="space-y-2">{remoteGroups.map((group,index)=><li key={group.device} className="flex items-center justify-between gap-3 text-sm"><span>Other browser {index+1}</span><span className="text-muted-foreground">{group.count} {group.count===1?"timer":"timers"}</span></li>)}</ul>
      </section>}
      {!localCount&&!sync.remote.length&&!sync.error&&<p role="status" className="px-5 text-sm text-muted-foreground">All changes are saved.</p>}
      <details className="mx-5 text-xs text-muted-foreground"><summary className="cursor-pointer">Browser sync details</summary><p className="mt-2">Compare these IDs with Browser sync details on your other browsers.</p><p className="mt-1 break-all">This browser: <code>{sync.device}</code></p>{remoteGroups.map((group,index)=><p key={group.device} className="mt-1 break-all">Other browser {index+1}: <code>{group.device}</code></p>)}{sync.waitingFor>0&&<p className="mt-2">{sync.waitingFor} registered {sync.waitingFor===1?"browser has":"browsers have"} yet to acknowledge saved changes. Saved entries are available while acknowledgments are pending.</p>}</details>
      {selected&&<section className="space-y-3 px-5" aria-label="Review local changes">
        {saved&&<div className="overflow-hidden rounded-xl border"><p className="px-4 pt-3 text-xs font-medium text-muted-foreground">Saved version</p><PendingTimerRow value={saved} projects={projects} tags={tags} timeZone={timeZone} label="Saved to DeepLog"/></div>}
        {current&&current.id!==selected.entryId&&<div className="overflow-hidden rounded-xl border"><p className="px-4 pt-3 text-xs font-medium text-muted-foreground">Current timer will stop when you use the local timer</p><PendingTimerRow value={current} projects={projects} tags={tags} timeZone={timeZone} label="Current running timer"/></div>}
        {saving(selected)?<p role="status">This page is still saving this timer.</p>:<div className="flex flex-wrap gap-2"><Button disabled={busy||!selected.value} onClick={()=>void restore(selected)}>{selected.value&&!selected.value.stop?"Use local timer":"Use local changes"}</Button><Button variant="outline" disabled={busy} onClick={()=>setDiscard(selected)}>Keep saved version</Button></div>}

      </section>}
      {discard&&<div role="alert" className="mx-5 space-y-3 rounded-xl border p-4"><p>Keep the saved version and discard this local change?</p><div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={()=>setDiscard(null)}>Cancel</Button><Button disabled={busy||sync.busy} onClick={()=>void keepSaved()}>Discard local changes</Button></div></div>}
      {error&&<p role="alert" className="px-5 text-sm text-amber-700">{error}</p>}
      <div className="flex items-center justify-between gap-3 px-5 pb-5">{localCount>0&&<p className="text-xs text-muted-foreground">Local copies stay here until saved or discarded.</p>}<Button variant="outline" size="sm" className="ml-auto" disabled={sync.checking||busy||sync.busy} onClick={()=>void sync.checkSync()}><RefreshCw aria-hidden className={`mr-2 h-4 w-4 ${sync.checking?"animate-spin":""}`}/>{sync.checking?"Checking…":"Check sync"}</Button></div>
    </DialogContent></Dialog>
  </>;
}
