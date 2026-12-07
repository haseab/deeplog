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
import { entrySaveFeedback, subscribeSaveFeedback } from "@/lib/save-feedback";
import { entryVersion,validVersion,type EntryVersion,type ProtectedVersion } from "@/lib/device-sync/model";
import { readTimerResponse } from "@/lib/device-sync/response";
import { recheckLocalProtection,localProtections,forkRecoveryProtection,resolveLocal,baseline } from "@/lib/device-sync/local";
import { entryMutations, CURRENT_TIMER_RESOURCE } from "@/lib/entry-mutations";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import type { useDeviceProtections } from "@/hooks/use-device-protections";
import type { Project,Tag,TimeEntry } from "@/types";

function PendingSaveIssue({entryId}:{entryId:number}) {
  const feedback=React.useSyncExternalStore(subscribeSaveFeedback,()=>entrySaveFeedback(entryId),()=>null);
  if(!feedback || !["failed","conflict"].includes(feedback.phase))return null;
  return <div className="border-t bg-amber-500/5 px-4 py-3 text-sm whitespace-normal break-words" role="status" data-pending-save-issue>
    <p>{feedback.code==="DEEPLOG_STALE_ENTRY"?"Saved version changed. Your local edit needs review.":feedback.message}</p>
    {feedback.requestId&&<details className="mt-2 text-xs text-muted-foreground"><summary>Save details</summary><p className="mt-1 break-all">{feedback.code} · HTTP {feedback.status} · Request {feedback.requestId}</p></details>}
  </div>;
}

type Props={sync:ReturnType<typeof useDeviceProtections>;liveIds:Map<number,string>;onRestored:(entryId:number)=>void;onApply?:(row:ProtectedVersion,at:string,choice?:"local"|"saved")=>{acknowledgeDescription?:(before:EntryVersion|null,confirmed:EntryVersion)=>Promise<void>|void;start?:()=>void;rollback:()=>void;commit:(saved:EntryVersion|null,stopped:EntryVersion|null)=>void|Promise<void>};projects?:Project[];tags?:Tag[];loadedEntries?:TimeEntry[];timeZone?:string;children?:(renderRow:(row:ProtectedVersion,layout?:{fullscreen:boolean})=>React.ReactNode)=>React.ReactNode};
export function PendingTimerVersions({sync,liveIds,onRestored,projects=[],tags=[],loadedEntries=[],children,onApply,timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone}:Props) {
  const reviewControls=React.useContext(ReviewControlsContext);
  type RowState={phase?:"queued"|"saving";busy?:boolean;reviewing?:boolean;error?:string;saved?:EntryVersion|null;current?:EntryVersion|null};
  const [open,setOpen]=React.useState(false),[selected,setSelected]=React.useState<ProtectedVersion|null>(null);
  const [discard,setDiscard]=React.useState<ProtectedVersion|null>(null);
  const [rowStates,setRowStates]=React.useState<Map<string,RowState>>(()=>new Map());
  const working=React.useRef(new Set<string>());
  const optimisticSources=React.useRef(new Map<string,ProtectedVersion>());
  const [hiddenRows,setHiddenRows]=React.useState<Set<string>>(()=>new Set());
  const updateRow=(id:string,patch:RowState)=>setRowStates(previous=>new Map(previous).set(id,{...previous.get(id),...patch}));
  const selectedState=selected?rowStates.get(selected.id):undefined;
  const busy=!!selectedState?.busy,error=selectedState?.error??"",saved=selectedState?.saved??null,current=selectedState?.current??null;
  const namespace=`${browserTrackingBackend()}:${sync.account}`;
  const remoteCopies=sync.remoteVersions??[];
  const isRemote=(row:ProtectedVersion)=>remoteCopies.some(copy=>copy.id===row.id);
  const saving=(row:ProtectedVersion)=>row.device===sync.device&&["pending","syncing"].includes(liveIds.get(row.entryId)??"");
  const compare=async(row:ProtectedVersion,key=row.id)=>{
    let server:EntryVersion|null=null,running:EntryVersion|null=null,missing=false;
    if(row.entryId>0){
      const response=await apiFetch(`/api/time-entries/${row.entryId}`);
      const result=await readTimerResponse(response,"Saved timer") as EntryVersion & {code?:string;error?:string};
      missing=response.status===404&&result.code==="DEEPLOG_ENTRY_MISSING";
      if(!response.ok&&!missing)throw Error(result.error??"Could not read the saved timer. Your local copy is retained.");
      if(!missing){
        server=entryVersion(result);
        if(!validVersion(server)||server.id!==row.entryId)throw Error("The saved timer could not be verified.");
      }
    }
    if(row.value&&!row.value.stop){
      const response=await apiFetch("/api/time-entries/current");
      const result=await readTimerResponse(response,"Current timer") as {entry?:EntryVersion|null;error?:string};
      if(!response.ok||!("entry" in result))throw Error(result.error??"Could not read the current timer. Your local copy is retained.");
      running=result.entry?entryVersion(result.entry):null;
      if(running&&!validVersion(running))throw Error("The current timer could not be verified.");
    }
    updateRow(key,{saved:server,current:running});return {server,running,missing};
  };
  const review=async(row:ProtectedVersion)=>{
    if(working.current.has(row.id))return;
    working.current.add(row.id);setSelected(row);setDiscard(null);
    updateRow(row.id,{busy:true,reviewing:true,error:"",saved:null,current:null});
    try{await compare(row);}catch(e){updateRow(row.id,{error:e instanceof Error?e.message:"Could not read saved timers."});}
    finally{working.current.delete(row.id);updateRow(row.id,{busy:false});}
  };
  const restore=async(row:ProtectedVersion)=>{
    if(!row.value||working.current.has(row.id))return;
    working.current.add(row.id);setSelected(row);setDiscard(null);updateRow(row.id,{busy:true,phase:"queued",reviewing:false,error:""});
    const actionTime=new Date().toISOString();
    const token=localStorage.getItem("toggl_session_token"),backend=browserTrackingBackend();
    let attempted=row,sourceId=row.id,sent=false;
    let optimistic:ReturnType<NonNullable<Props["onApply"]>>|undefined;
    let operation:ReturnType<typeof entryMutations.reserve<void>>|undefined;
    try{
      // Immutable recovery work must not be changed by a later editor's local journal capture.
      if(!isRemote(row))attempted=forkRecoveryProtection(namespace,row);
      const running=!row.value.stop;
      const affected=[row.entryId,...(running?[CURRENT_TIMER_RESOURCE,...loadedEntries.filter(entry=>!entry.stop).map(entry=>entry.id)]:[])];
      operation=entryMutations.reserve(affected,async()=>{
        if(localStorage.getItem("toggl_session_token")!==token||browserTrackingBackend()!==backend)throw Error("The tracking account changed. Your queued local copy is retained.");
        updateRow(row.id,{phase:"saving"});optimistic?.start?.();
        if(isRemote(row)){const claimed=await sync.claim(row);sourceId=claimed.id;attempted=forkRecoveryProtection(namespace,claimed);}
        const activeRow=attempted;
        let verified:EntryVersion|null=activeRow.base&&activeRow.base.id>0?activeRow.base:null;
        if(activeRow.entryId<0&&activeRow.dispatched&&activeRow.createRequestId){
          const response=await apiFetch(`/api/time-entries/requests?requestId=${activeRow.createRequestId}`);
          const result=await readTimerResponse(response,"Earlier timer save") as {entry?:EntryVersion|null;error?:string};
          if(!response.ok||!("entry" in result))throw Error(result.error??"Could not check the earlier save. Your local copy is retained. Try Use local again.");
          verified=result.entry?entryVersion(result.entry):verified;
          if(verified&&(!validVersion(verified)||verified.id<=0))throw Error("The earlier saved timer could not be verified. Your local copy is retained.");
        }
        const checked=await compare(verified?{...activeRow,entryId:verified.id}:activeRow,row.id);
        const fresh=recheckLocalProtection(namespace,activeRow,checked.server,activeRow.entryId<0||checked.missing,checked.missing);attempted=fresh;
        if(optimistic)setHiddenRows(previous=>new Set(previous).add(fresh.id));
        const value=fresh.value!,running=!value.stop;
        const expected=checked.server&&{start:checked.server.start,stop:checked.server.stop,description:checked.server.description,project_id:checked.server.project_id,tag_ids:checked.server.tag_ids};
        const body={...value,...(fresh.entryId>0?{_deeplog_expected:expected}:{}),...(running?{entry_id:fresh.entryId>0?fresh.entryId:null,stop:null,stopped_at:actionTime,_deeplog_current:checked.running&&{id:checked.running.id,start:checked.running.start,stop:checked.running.stop}}:{})};
        sent=true;
        const response=await apiFetch(running?"/api/time-entries/reconcile":fresh.entryId>0?`/api/time-entries/${fresh.entryId}`:"/api/time-entries",{method:running||fresh.entryId<0?"POST":"PATCH",headers:{"Content-Type":"application/json","x-toggl-session-token":localStorage.getItem("toggl_session_token")??"","x-deeplog-protection-id":fresh.id,...(fresh.createRequestId?{"x-deeplog-request-id":fresh.createRequestId}:{})},body:JSON.stringify(body)});
        const result=await readTimerResponse(response,"Timer save") as {error?:string;createdEntry?:Partial<EntryVersion>;stoppedEntry?:EntryVersion|null} & Partial<EntryVersion>;
        if(!response.ok)throw Error(result.error??"The saved timer changed. Review it again before saving.");
        const raw=result.createdEntry??result,confirmed=entryVersion({...raw,id:raw.id??0});
        if(confirmed.id<=0||!validVersion(confirmed)||(running&&confirmed.stop!==null))throw Error("The server did not confirm the local timer. Your pending copy is retained.");
        const stopped=result.stoppedEntry?entryVersion(result.stoppedEntry):null;
        if(stopped&&!validVersion(stopped))throw Error("The previous timer could not be confirmed. Your pending copy is retained.");
        // Advance queued description drafts before letting their writes start.
        await optimistic?.acknowledgeDescription?.(checked.server,confirmed);
        // Commit the acknowledged row before releasing the dependency to later edits.
        if(row.entryId<0)entryMutations.identify(row.entryId,confirmed.id);
        if(optimistic)await optimistic.commit(confirmed,stopped);else onRestored(activeRow.entryId);
        await sync.discardSaved(fresh.id);
        const source=localProtections(namespace).find(item=>item.id===sourceId&&item.state==="active");
        if(source&&JSON.stringify(source.value)===JSON.stringify(row.value))resolveLocal(namespace,source);
        setSelected(previous=>previous?.id===row.id?null:previous);updateRow(row.id,{saved:null,current:null});
      });
      optimistic=children?onApply?.(row,actionTime):undefined;
      if(optimistic){optimisticSources.current.set(row.id,row);setHiddenRows(previous=>new Set(previous).add(row.id));}
      await operation.run();
    }catch(e){
      operation?.cancel();optimistic?.rollback();
      setHiddenRows(previous=>{const next=new Set(previous);next.delete(row.id);next.delete(attempted.id);return next;});
      let latest=localProtections(namespace).find(item=>item.id===attempted.id&&item.state==="active");
      if(!sent&&latest?.queuedWrite){resolveLocal(namespace,latest);latest=undefined;}
      // Keep the dispatched request identity for retry; only replace an unchanged source copy.
      const source=localProtections(namespace).find(item=>item.id===sourceId&&item.state==="active");
      if(latest&&source&&latest.id!==source.id&&JSON.stringify(source.value)===JSON.stringify(row.value))resolveLocal(namespace,source);
      const message=e instanceof Error?e.message:"Could not save the local timer.";
      updateRow(row.id,{error:message});if(latest)updateRow(latest.id,{error:message});
      setSelected(previous=>previous?.id===row.id?(latest??row):previous);
    }finally{optimisticSources.current.delete(row.id);working.current.delete(row.id);updateRow(row.id,{busy:false});}
  };
  const discardInline=async(row:ProtectedVersion)=>{
    if(working.current.has(row.id))return;
    working.current.add(row.id);setSelected(row);updateRow(row.id,{busy:true,reviewing:false,error:""});
    const loaded=loadedEntries.find(entry=>entry.id===row.entryId);
    const known=row.entryId>0?baseline(row.entryId)??row.base??(loaded?entryVersion(loaded):null):null;
    let optimistic:ReturnType<NonNullable<Props["onApply"]>>|undefined;
    const operation=entryMutations.reserve([row.entryId],async()=>{
      const confirmed=row.entryId>0?(await compare({...row,value:null},row.id)).server:null;
      if(isRemote(row))await sync.resolveRemote(row);
      else{
        const latest=localProtections(namespace).find(item=>item.id===row.id&&item.state==="active");
        if(!latest||JSON.stringify(latest.value)!==JSON.stringify(row.value))throw Error("This local timer changed. Review it again before discarding.");
        await sync.resolve(latest);
      }
      if(optimistic)await optimistic.commit(confirmed,null);else onRestored(row.entryId);
    });
    try{
      optimistic=children&&known?onApply?.({...row,value:known},new Date().toISOString(),"saved"):undefined;
      if(optimistic||row.entryId<0)setHiddenRows(previous=>new Set(previous).add(row.id));
      await operation.run();
      setSelected(previous=>previous?.id===row.id?null:previous);setDiscard(null);
    }catch(e){operation.cancel();optimistic?.rollback();setHiddenRows(previous=>{const next=new Set(previous);next.delete(row.id);return next;});updateRow(row.id,{error:e instanceof Error?e.message:"Could not discard the local version."});}
    finally{working.current.delete(row.id);updateRow(row.id,{busy:false});}
  };
  const keepSaved=async()=>{if(discard)await discardInline(discard);};
  const chooseSaved=(row:ProtectedVersion)=>{
    if(children){void discardInline(row);return;}
    setDiscard(row);setSelected(row);updateRow(row.id,{error:""});
  };
  const renderRow=(row:ProtectedVersion,layout?:{fullscreen:boolean})=>{
    if(children&&hiddenRows.has(row.id))return null;
    if(children&&Array.from(optimisticSources.current.values()).some(source=>row.value&&source.value&&JSON.stringify({...row.value,id:0})===JSON.stringify({...source.value,id:0})&&(row.entryId===source.entryId||(row.createRequestId&&row.createRequestId===source.createRequestId))))return null;
    const state=rowStates.get(row.id);
    const busy=!!state?.busy,error=state?.error??"",saved=state?.saved??null,current=state?.current??null,reviewing=!!state?.reviewing;
    const active=selected?.id===row.id||busy||reviewing||!!error;
    const progress=state?.phase==="queued"?"Queued…":"Saving…";
    const applying=!!children&&active&&busy&&!reviewing;
    const remote=isRemote(row),useLabel="Use this row";
    const loaded=loadedEntries.find(entry=>entry.id===row.entryId);
    const differs=loaded&&JSON.stringify(entryVersion(loaded))!==JSON.stringify(row.value);
    const changes=loaded&&row.value?[
      loaded.description!==row.value.description?"Description":null,
      loaded.start!==row.value.start||(loaded.stop||null)!==row.value.stop?"Time":null,
      loaded.project_id!==row.value.project_id?"Project":null,
      JSON.stringify([...(loaded.tag_ids??[])].sort())!==JSON.stringify([...row.value.tag_ids].sort())?"Tags":null,
    ].filter(Boolean):!row.value?["Deletion"]:[];
    const preview=<MobileEntrySwipe disabled={busy} fullSwipeLabel={remote?"Release to use this version":"Release to use local"} onStart={()=>void restore(row)} actions={<>
          <button type="button" className="flex-1 bg-emerald-600 px-3 text-sm font-semibold text-white disabled:opacity-50" disabled={busy||!row.value} onClick={()=>void restore(row)}>{useLabel}</button>
          <button type="button" className="flex-1 bg-muted px-3 text-sm font-semibold" disabled={busy} onClick={()=>chooseSaved(row)}>Discard this row</button>
        </>}><PendingTimerRow value={row.value??row.base} projects={projects} tags={tags} timeZone={timeZone} label={applying||saving(row)?"Saving local changes…":!row.value?"Deleted locally · Not saved":!row.value.stop?"Running locally · Not saved":remote?"Other device · Not saved":"Local version · Not saved"} onReview={()=>void review(row)}/></MobileEntrySwipe>;
    const card=<div key={row.id} data-pending-entry-id={row.entryId} className="overflow-hidden rounded-xl border border-amber-500/30 bg-card" aria-busy={applying||undefined}>
      {children&&changes.length>0&&<div className="flex flex-wrap items-center gap-1.5 border-b bg-amber-500/5 px-4 py-2 text-xs text-muted-foreground" aria-label="Changed fields"><span className="mr-1">Changes</span>{changes.map(change=><span key={change} className="rounded-full border border-amber-500/20 px-2 py-0.5 text-amber-700 dark:text-amber-400">{change}</span>)}</div>}
      {children&&differs&&!layout?<div className="md:grid md:grid-cols-2" data-inline-timer-comparison>
        <div className="hidden border-r bg-muted/15 md:block"><p className="px-5 pt-3 text-xs font-medium text-muted-foreground">Saved version</p><PendingTimerRow value={entryVersion(loaded)} projects={projects} tags={tags} timeZone={timeZone} label="Saved"/></div>
        <div><p className="px-4 pt-3 text-xs font-medium text-amber-700 dark:text-amber-400">{remote?"Changes from another device":"Your pending changes"}</p>{preview}</div>
      </div>:preview}
          {children&&<PendingSaveIssue entryId={row.entryId}/>}
          {layout&&!applying&&!(active&&reviewing)&&<div className="border-t px-4 py-2"><Button variant="ghost" size="sm" className="h-10" disabled={busy} onClick={()=>void review(row)}>Review changes</Button></div>}

          {children&&active&&reviewing&&<section className="space-y-2 border-t px-4 py-3 sm:col-span-2" aria-label="Compare local timer">
            {busy&&<p role="status" className="text-sm text-muted-foreground">Checking saved timer…</p>}
            {saved&&<PendingTimerRow value={saved} projects={projects} tags={tags} timeZone={timeZone} label="Saved version"/>}
            {current&&current.id!==row.entryId&&<PendingTimerRow value={current} projects={projects} tags={tags} timeZone={timeZone} label="Current timer will stop when you use local"/>}
          </section>}
          {!applying&&(!layout||(active&&reviewing))&&<div className={children?"flex justify-end gap-2 border-t bg-muted/20 px-4 py-3":"hidden flex-col justify-center gap-2 border-l bg-muted/20 px-4 py-4 sm:flex"} data-desktop-recovery-actions><Button size="sm" disabled={busy||!row.value} onClick={()=>void restore(row)}>{useLabel}</Button><Button size="sm" variant="outline" disabled={busy} onClick={()=>chooseSaved(row)}>Discard this row</Button></div>}
          {children&&active&&error&&<p role="alert" className="border-t px-4 py-3 text-sm text-amber-700 sm:col-span-2">{error}</p>}
        </div>;
    if(!layout)return card;
    const tableProps={projects,tags,timeZone,fullscreen:layout.fullscreen,busy,onUse:()=>void restore(row),onKeep:()=>chooseSaved(row),onCompare:()=>{if(active&&reviewing)updateRow(row.id,{reviewing:false});else void review(row);}};
    return <React.Fragment key={row.id}>
      <TableRow className="md:hidden" data-local-timer-history={row.id} data-mobile-pending-timer-row><TableCell colSpan={9} className="max-w-0 whitespace-normal p-0">{card}</TableCell></TableRow>
      <PendingTimerTableRow {...tableProps} protectionId={row.id} useLabel={useLabel} value={row.value??row.base} label={applying||saving(row)?progress:!row.value?"Deleted locally · Not saved":remote?"Other device · Not saved":"Not saved"}/>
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
      <DialogHeader className="px-5 pt-6"><DialogTitle>{localCount>0?"Local changes":"Device sync"}</DialogTitle><DialogDescription>{localCount>0?"Choose what to do with each pending row. Use this row saves it; Discard this row removes its pending changes and keeps the saved version. A running pending timer replaces the current timer.":sync.remote.length>0?"This browser has no local changes to review. Unsaved timers are still stored in the browsers where they were edited.":"Your changes are saved. Check sync to refresh this browser."}</DialogDescription></DialogHeader>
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
        <div className="flex flex-wrap gap-2"><Button disabled={busy||!selected.value} onClick={()=>void restore(selected)}>Use this row</Button><Button variant="outline" disabled={busy} onClick={()=>setDiscard(selected)}>Discard this row</Button></div>

      </section>}
      {discard&&<div role="alert" className="mx-5 space-y-3 rounded-xl border p-4"><p>Discard this pending row and keep the saved version?</p><div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={()=>setDiscard(null)}>Cancel</Button><Button disabled={busy||sync.busy} onClick={()=>void keepSaved()}>Discard this row</Button></div></div>}
      {error&&<p role="alert" className="px-5 text-sm text-amber-700">{error}</p>}
      <div className="flex items-center justify-between gap-3 px-5 pb-5">{localCount>0&&<p className="text-xs text-muted-foreground">Local copies stay here until saved or discarded.</p>}<Button variant="outline" size="sm" className="ml-auto" disabled={sync.checking||busy||sync.busy} onClick={()=>void sync.checkSync()}><RefreshCw aria-hidden className={`mr-2 h-4 w-4 ${sync.checking?"animate-spin":""}`}/>{sync.checking?"Checking…":"Check sync"}</Button></div>
    </DialogContent></Dialog>
  </>;
}
