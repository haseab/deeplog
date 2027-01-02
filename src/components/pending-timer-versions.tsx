"use client";
import * as React from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Laptop, RefreshCw } from "lucide-react";
import { ReviewControlsContext } from "@/contexts/review-controls-context";
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription } from "./ui/dialog";
import { Button } from "./ui/button";
import { EntryConflictGroup,type ConflictSnapshot } from "./entry-conflict-group";
import { conflictGroups, timelineRecoveries } from "@/lib/device-sync/conflict-groups";
import { timerHandoff, matchesCreationReceipt, stoppedCreation, followsRunningTimer,changedFields,mergeEntryIntent,matchesSavedVersion,savedIntent,redundantTogglPreview } from "@/lib/device-sync/saved-version";
import { apiFetch } from "@/lib/api-fetch";
import { clearSaveFeedback, responseFailure } from "@/lib/save-feedback";
import { entryVersion,validVersion,type EntryVersion,type ProtectedVersion } from "@/lib/device-sync/model";
import { readTimerResponse } from "@/lib/device-sync/response";
import { putProtection,recheckLocalProtection,localProtections,forkRecoveryProtection,resolveLocal,observeCurrent,baselineReadVersion } from "@/lib/device-sync/local";
import { entryMutations, CURRENT_TIMER_RESOURCE } from "@/lib/entry-mutations";
import { browserTrackingBackend, TRACKING_BACKEND_HEADER } from "@/lib/tracking-backend";
import type { useDeviceProtections } from "@/hooks/use-device-protections";
import type { Project,Tag,TimeEntry } from "@/types";

/** Recovery reads need the same provider credentials as ordinary timer reads. */
function readRecoveryTimer(url:string) {
  return apiFetch(url,{headers:{
    "x-toggl-session-token":localStorage.getItem("toggl_session_token")??"",
    [TRACKING_BACKEND_HEADER]:browserTrackingBackend(),
  },cache:"no-store"});
}

// Direct Toggl writes have no durable DeepLog receipt. A confirmed identity is
// usable, but entry text or timestamps cannot prove that an uncertain save ran.
const unverifiedTogglCreation=(row:ProtectedVersion)=>browserTrackingBackend()==="toggl"&&row.entryId<0&&!!row.dispatched&&!(row.base&&row.base.id>0);

type Props={sync:Omit<ReturnType<typeof useDeviceProtections>,"unavailable"|"chooseBatch"|"displayStatuses"|"cancelSplitPreview">&Partial<Pick<ReturnType<typeof useDeviceProtections>,"chooseBatch">>;liveIds:Map<number,string>;onRestored:(entryId:number)=>void;onApply?:(row:ProtectedVersion,at:string,choice?:"local"|"saved")=>{acknowledgeDescription?:(before:EntryVersion|null,confirmed:EntryVersion)=>Promise<void>|void;start?:()=>void;rollback:()=>void;dispose?:()=>void;commit:(saved:EntryVersion|null,stopped:EntryVersion|null)=>void|Promise<void>};projects?:Project[];tags?:Tag[];loadedEntries?:TimeEntry[];timeZone?:string;children?:(renderRow:(row:ProtectedVersion,layout?:{fullscreen:boolean})=>React.ReactNode,versions:ProtectedVersion[],hiddenEntries:ReadonlySet<number>)=>React.ReactNode};
export function PendingTimerVersions({sync,liveIds,onRestored,projects=[],tags=[],loadedEntries=[],children,onApply,timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone}:Props) {
  const reviewControls=React.useContext(ReviewControlsContext);
  type RowState={phase?:"queued"|"saving";busy?:boolean;reviewing?:boolean;error?:string;saved?:EntryVersion|null;current?:EntryVersion|null};
  const [confirmCreation,setConfirmCreation]=React.useState<((confirmed:boolean)=>void)|null>(null);
  React.useEffect(()=>()=>confirmCreation?.(false),[confirmCreation]);
  const [open,setOpen]=React.useState(false),[selected,setSelected]=React.useState<ProtectedVersion|null>(null);
  const [rowStates,setRowStates]=React.useState<Map<string,RowState>>(()=>new Map());
  const comparisonCache=React.useRef(new Map<string,{saved:EntryVersion|null;current:EntryVersion|null;missing:boolean}>());
  const working=React.useRef(new Set<string>());
  const optimisticSources=React.useRef(new Map<string,ProtectedVersion>());
  const [hiddenRows,setHiddenRows]=React.useState<Set<string>>(()=>new Set());
  const [resolvingGroups,setResolvingGroups]=React.useState<Map<string,{ids:Set<number>;keepId?:number}>>(()=>new Map());
  const hiddenSnapshots=React.useRef(new Map<string,string>());
  // Save acknowledgements and dispatch bookkeeping advance the journal version
  // without changing the user's choice. Only a different desired value reopens it.
  const signature=(row:ProtectedVersion)=>JSON.stringify([row.entryId,row.value]);
  const hide=(rows:ProtectedVersion[])=>{
    for(const row of rows)hiddenSnapshots.current.set(row.id,signature(row));
    setHiddenRows(previous=>new Set([...previous,...rows.map(row=>row.id)]));
  };
  const updateRow=(id:string,patch:RowState)=>setRowStates(previous=>new Map(previous).set(id,{...previous.get(id),...patch}));
  const selectedState=selected?rowStates.get(selected.id):undefined;
  const busy=!!selectedState?.busy;
  const namespace=`${browserTrackingBackend()}:${sync.account}`;
  const remoteCopies=sync.remoteVersions??[];
  const isRemote=(row:ProtectedVersion)=>remoteCopies.some(copy=>copy.id===row.id);
  const visibleVersions=[...sync.versions,...remoteCopies].filter(row=>row.device!==sync.device||!["pending","syncing"].includes(liveIds.get(row.entryId)??""));
  const resolvingIds=new Set([...resolvingGroups.values()].flatMap(group=>[...group.ids]));
  const hiddenEntries=new Set([...resolvingGroups.values()].flatMap(group=>[...group.ids].filter(id=>id<0&&id!==group.keepId)));
  const historyVersions=visibleVersions.filter(peer=>!resolvingIds.has(peer.entryId)&&!(hiddenRows.has(peer.id)&&hiddenSnapshots.current.get(peer.id)===signature(peer)));
  const inlineVersions=timelineRecoveries(historyVersions,sync.device,browserTrackingBackend());
  const outsideTimeline=historyVersions.filter(row=>!inlineVersions.some(copy=>copy.id===row.id));
  const otherBrowserOnly=outsideTimeline.some(row=>row.device!==sync.device);
  const interrupted=outsideTimeline.some(row=>row.device===sync.device);
  const groups=conflictGroups(historyVersions,browserTrackingBackend()==="toggl");
  const competingStarts=groups.filter(group=>group.some(row=>row.value?.stop===null)).length>1;
  const currentEntry=loadedEntries.find(entry=>entry.id>0 && !entry.stop);
  const groupFor=(row:ProtectedVersion)=>groups.find(group=>group.some(copy=>copy.id===row.id))??[row];
  const settle=async(rows:ProtectedVersion[])=>{
    const remote=rows.filter(isRemote);
    const batch=remote.length>1?sync.chooseBatch:undefined;
    if(batch)await batch("discard",remote);
    for(const row of rows){
      if(isRemote(row)){if(!batch)await sync.resolveRemote(row);}
      else{
        const latest=localProtections(namespace).find(copy=>copy.id===row.id&&copy.state==="active");
        // A later edit is a new decision and must survive this choice.
        if(latest&&signature(latest)===signature(row) && latest.createRequestId===row.createRequestId && latest.writer===row.writer)await sync.resolve(latest);
      }
      clearSaveFeedback(row.entryId);
    }
  };
  const assertSnapshot=(checked:{missing:boolean;server:EntryVersion|null;running:EntryVersion|null},row:ProtectedVersion,snapshot?:ConflictSnapshot)=>{
    if(!snapshot)return;
    if(checked.missing && !snapshot.missingIds?.includes(row.entryId))throw Error("The entry is now missing. Review the updated choices before saving.");
    const expected=snapshot.saved.find(value=>value.id===row.entryId)??null;
    if((expected||checked.server)&&!(expected&&checked.server&&matchesSavedVersion(expected,checked.server)))throw Error("An entry changed. The choices have been refreshed; choose again.");
    if(row.value?.stop===null&&(snapshot.current||checked.running)&&!(snapshot.current&&checked.running&&matchesSavedVersion(snapshot.current,checked.running)))throw Error("The running timer changed. The choices have been refreshed; choose again.");
  };
  const compare=async(row:ProtectedVersion,key=row.id,reads?:Map<string,Promise<Response>>)=>{
    const read=(url:string)=>{
      if(!reads)return readRecoveryTimer(url);
      let request=reads.get(url);if(!request){request=readRecoveryTimer(url);reads.set(url,request);}
      return request.then(response=>response.clone());
    };
    const token=localStorage.getItem("toggl_session_token"),backend=browserTrackingBackend();
    const checkAccount=()=>{if(localStorage.getItem("toggl_session_token")!==token||browserTrackingBackend()!==backend)throw Error("The tracking account changed. Your choices are kept.");};
    let server:EntryVersion|null=null,running:EntryVersion|null=null,missing=false;
    if(row.entryId>0){
      const response=await read(`/api/time-entries/${row.entryId}`);
      const result=await readTimerResponse(response,"Saved timer") as EntryVersion & {code?:string;error?:string};
      missing=response.status===404&&result.code==="DEEPLOG_ENTRY_MISSING";
      if(!response.ok&&!missing)throw Error(result.error??"Could not read the saved timer. Your local copy is retained.");
      if(!missing){
        server=entryVersion(result);
        if(!validVersion(server)||server.id!==row.entryId)throw Error("The saved timer could not be verified.");
      }
    }
    if(row.value&&!row.value.stop){
      const readVersion=baselineReadVersion();
      const response=await read("/api/time-entries/current");
      const result=await readTimerResponse(response,"Current timer") as {entry?:EntryVersion|null;error?:string};
      if(!response.ok||!("entry" in result))throw Error(result.error??"Could not read the current timer. Your local copy is retained.");
      running=result.entry?entryVersion(result.entry):null;
      if(running&&!validVersion(running))throw Error("The current timer could not be verified.");
      checkAccount();observeCurrent(running,readVersion);
    }
    checkAccount();comparisonCache.current.set(`${namespace}:${row.entryId}`,{saved:server,current:running,missing});updateRow(key,{saved:server,current:running});return {server,running,missing};
  };
  const inspectIdentity=async(peer:ProtectedVersion)=>{
    if(peer.entryId>=0)return {inspected:peer};
    let savedId=peer.base?.id;
    let original:EntryVersion|undefined;
    if(browserTrackingBackend()==="deeplog" && peer.createRequestId){
      const response=await readRecoveryTimer(`/api/time-entries/requests?requestId=${peer.createRequestId}`);
      const result=await readTimerResponse(response,"Earlier timer save") as {entry?:EntryVersion|null;original?:EntryVersion;error?:string};
      if(!response.ok||!("entry" in result))throw Error(result.error??"Could not check the earlier save. Your local copy is retained.");
      for(const entry of [result.entry,result.original]){
        if(!entry)continue;
        if(!validVersion(entry)||entry.id<=0)throw Error("The earlier saved timer could not be verified.");
        if(savedId && savedId>0 && savedId!==entry.id)
          throw Error("The saved timer identity changed. Refresh before restoring this draft.");
        savedId=entry.id;
      }
      if(result.original)original=entryVersion(result.original);
    }
    const inspected=savedId && savedId>0?{...peer,entryId:savedId}:peer;
    return {inspected,original};
  };
  const restore=async(row:ProtectedVersion,snapshot?:ConflictSnapshot,peers:ProtectedVersion[]=[row])=>{
    if(!row.value||working.current.has(row.id))return false;
    working.current.add(row.id);setSelected(row);updateRow(row.id,{busy:true,phase:"queued",reviewing:false,error:""});
    const handoff = !competingStarts && peers.length === 1
      ? timerHandoff(row, snapshot)
      : null;
    const reviewed=handoff?.pending ?? mergeEntryIntent(row.base,row.value,snapshot?.saved.find(entry=>entry.id===row.entryId));
    // Recover an interrupted switch at its recorded boundary, not at review time.
    const actionTime=handoff ? (reviewed.stop ?? reviewed.start) : !competingStarts && peers.length===1 && followsRunningTimer(row,snapshot?.current)
      ? reviewed.start : new Date().toISOString();
    const token=localStorage.getItem("toggl_session_token"),backend=browserTrackingBackend();
    let attempted=row,sourceId=row.id,sent=false,committed=false;
    const claimedPeers:ProtectedVersion[]=[];
    let optimistic:ReturnType<NonNullable<Props["onApply"]>>|undefined;
    let operation:ReturnType<typeof entryMutations.reserve<void>>|undefined;
    try{
      // Immutable recovery work must not be changed by a later editor's local journal capture.
      if(!isRemote(row))attempted=forkRecoveryProtection(namespace,row);
      const running=!reviewed.stop;
      const affected = peers.map(peer => peer.entryId);
      if (running || handoff) affected.push(CURRENT_TIMER_RESOURCE);
      if (handoff) affected.push(handoff.current.id);
      if (running) affected.push(...loadedEntries.filter(entry => !entry.stop).map(entry => entry.id));
      operation=entryMutations.reserve(affected,async()=>{
        if(localStorage.getItem("toggl_session_token")!==token||browserTrackingBackend()!==backend)throw Error("The tracking account changed. Your queued local copy is retained.");
        updateRow(row.id,{phase:"saving"});optimistic?.start?.();
        // Bring the reviewed competing copies onto this device without discarding
        // their contents. Guards continue protecting any version we did not see.
        const remote=peers.filter(isRemote);
        const batch=remote.length>1 && sync.chooseBatch?await sync.chooseBatch("claim",remote):undefined;
        for(const [index,peer] of remote.entries()){
          const claimed=batch?.[index]??await sync.claim(peer);
          if(peer.id===row.id){sourceId=claimed.id;attempted=forkRecoveryProtection(namespace,claimed);}
          else{claimedPeers.push(claimed);hide([claimed]);}
        }
        const activeRow=attempted;
        const {inspected,original}=await inspectIdentity(activeRow);
        const intentBase=original??activeRow.base;
        const checked=await compare(inspected,row.id);
        assertSnapshot(checked,inspected,snapshot);
        const missing=checked.missing?{id:inspected.entryId,receiptId:original?.id}:undefined;
        const fresh=recheckLocalProtection(namespace,activeRow,checked.server,activeRow.entryId<0||checked.missing,missing);attempted=fresh;
        if(optimistic)hide([fresh]);
        const value=handoff ? {...handoff.pending,id:fresh.entryId} : mergeEntryIntent(intentBase,fresh.value!,checked.server);
        const fields=intentBase && intentBase.id===fresh.entryId && checked.server
          ?changedFields(intentBase,fresh.value!):null;
        const metadata=(!handoff || checked.server?.stop) && fields && fields.length && !fields.includes("time")
          ? Object.fromEntries(fields.map(field=>[field,value[field as keyof EntryVersion]])):null;
        const running=!(metadata && backend==="deeplog") && !value.stop;
        if(value!==fresh.value){
          const merged={...fresh,value,version:fresh.version+1};
          putProtection(namespace,merged);attempted=merged;
        }
        const expected=checked.server&&{start:checked.server.start,stop:checked.server.stop,description:checked.server.description,project_id:checked.server.project_id,tag_ids:checked.server.tag_ids};
        const body=metadata && backend==="deeplog" ? metadata : {...value,...(fresh.entryId>0?{_deeplog_expected:expected}:{}),...(running?{entry_id:fresh.entryId>0?fresh.entryId:null,stop:null,stopped_at:actionTime,_deeplog_current:checked.running&&{id:checked.running.id,start:checked.running.start,stop:checked.running.stop}}:{})};
        sent=true;
        const response=await apiFetch(running?"/api/time-entries/reconcile":fresh.entryId>0?`/api/time-entries/${fresh.entryId}`:"/api/time-entries",{method:running||fresh.entryId<0?"POST":"PATCH",headers:{"Content-Type":"application/json","x-toggl-session-token":localStorage.getItem("toggl_session_token")??"","x-deeplog-protection-id":fresh.id,...(fresh.createRequestId?{"x-deeplog-request-id":fresh.createRequestId}:{})},body:JSON.stringify(body)});
        const result=await readTimerResponse(response,"Timer save") as {code?:string;error?:string;createdEntry?:Partial<EntryVersion>;stoppedEntry?:EntryVersion|null} & Partial<EntryVersion>;
        if(!response.ok)throw Error(result.code?.startsWith("DEEPLOG_")?responseFailure(response.status,result).message:result.error??"The entries changed. Choose the entry to keep.");
        const raw=result.createdEntry??result,confirmed=entryVersion({...raw,id:raw.id??0});
        if(confirmed.id<=0||!validVersion(confirmed)||(running&&confirmed.stop!==null)||(handoff&&value.stop&&(!confirmed.stop||Math.floor(Date.parse(confirmed.stop)/1000)!==Math.floor(Date.parse(value.stop)/1000))))throw Error("The server did not confirm the local timer. Your pending copy is retained.");
        const stopped=result.stoppedEntry?entryVersion(result.stoppedEntry):null;
        if(stopped&&!validVersion(stopped))throw Error("The previous timer could not be confirmed. Your pending copy is retained.");
        committed=true;
        // Advance queued description drafts before letting their writes start.
        await optimistic?.acknowledgeDescription?.(checked.server,confirmed);
        // Commit the acknowledged row before releasing the dependency to later edits.
        if(row.entryId<0)entryMutations.identify(row.entryId,confirmed.id);
        if(optimistic)await optimistic.commit(confirmed,stopped);else onRestored(activeRow.entryId);
        await sync.discardSaved(fresh.id);
        const source=localProtections(namespace).find(item=>item.id===sourceId&&item.state==="active");
        if(source&&JSON.stringify(source.value)===JSON.stringify(row.value))resolveLocal(namespace,source);
        await settle([...peers.filter(peer=>peer.id!==row.id&&!isRemote(peer)),...claimedPeers]);
        clearSaveFeedback(row.entryId);
        setSelected(previous=>previous?.id===row.id?null:previous);updateRow(row.id,{saved:null,current:null});
      },undefined,{kind:"recover",requires:[]});
      optimistic=children?onApply?.({...row,value:reviewed},actionTime):undefined;
      if(optimistic){optimisticSources.current.set(row.id,row);hide([row]);}
      await operation.run();
      return true;
    }catch(e){
      operation?.cancel();if(!committed)optimistic?.rollback();else onRestored(row.entryId);
      setHiddenRows(previous=>{const next=new Set(previous);next.delete(row.id);next.delete(attempted.id);for(const peer of claimedPeers)next.delete(peer.id);return next;});
      let latest=localProtections(namespace).find(item=>item.id===attempted.id&&item.state==="active");
      if(!sent&&latest?.queuedWrite){resolveLocal(namespace,latest);latest=undefined;}
      // Keep the dispatched request identity for retry; only replace an unchanged source copy.
      const source=localProtections(namespace).find(item=>item.id===sourceId&&item.state==="active");
      if(latest&&source&&latest.id!==source.id&&JSON.stringify(source.value)===JSON.stringify(row.value))resolveLocal(namespace,source);
      const message=committed
        ?"The timer was saved. Cleanup is incomplete. Check sync before choosing another version."
        :e instanceof Error?e.message:"Could not save the local timer.";
      updateRow(row.id,{error:message});if(latest)updateRow(latest.id,{error:message});
      setSelected(previous=>previous?.id===row.id?(latest??row):previous);
      return false;
    }finally{optimistic?.dispose?.();optimisticSources.current.delete(row.id);working.current.delete(row.id);updateRow(row.id,{busy:false});}
  };
  const keepSaved=async(row:ProtectedVersion,snapshot:ConflictSnapshot,peers:ProtectedVersion[])=>{
    if(working.current.has(row.id))return false;
    working.current.add(row.id);setSelected(row);updateRow(row.id,{busy:true,error:""});
    const token=localStorage.getItem("toggl_session_token"),backend=browserTrackingBackend();
    const saved=snapshot.current??snapshot.saved.find(value=>value.id===row.entryId)??snapshot.saved[0]??null;
    let optimistic:ReturnType<NonNullable<Props["onApply"]>>|undefined;
    const operation=entryMutations.reserve([...peers.map(peer=>peer.entryId),...(snapshot.current?[CURRENT_TIMER_RESOURCE]:[])],async()=>{
      if(localStorage.getItem("toggl_session_token")!==token||browserTrackingBackend()!==backend)throw Error("The tracking account changed. Your choices are kept.");
      const reads=new Map<string,Promise<Response>>();
      for(const peer of peers){
        const {inspected}=await inspectIdentity(peer);
        assertSnapshot(await compare(inspected,peer.id,reads),inspected,snapshot);
      }
      await settle(peers);
      if(optimistic)await optimistic.commit(saved,null);else onRestored(row.entryId);
    },undefined,{kind:"recover",requires:[]});
    try{
      optimistic=children&&saved?onApply?.({...row,entryId:saved.id,value:saved},new Date().toISOString(),"saved"):undefined;
      if(optimistic)hide(peers);
      await operation.run();hide(peers);return true;
    }catch(error){
      operation.cancel();optimistic?.rollback();setHiddenRows(previous=>{const next=new Set(previous);for(const peer of peers)next.delete(peer.id);return next;});
      updateRow(row.id,{error:error instanceof Error?error.message:"Could not keep this entry. Try again."});return false;
    }finally{optimistic?.dispose?.();working.current.delete(row.id);updateRow(row.id,{busy:false});}
  };
  const renderRow=(row:ProtectedVersion,layout?:{fullscreen:boolean})=>{
    const peers=groupFor(row);
    if(!historyVersions.some(peer=>peer.id===row.id)||peers[0].id!==row.id)return null;
    if(Array.from(optimisticSources.current.values()).some(source=>peers.some(peer=>peer.value&&source.value&&JSON.stringify({...peer.value,id:0})===JSON.stringify({...source.value,id:0})&&(peer.entryId===source.entryId||(peer.createRequestId&&peer.createRequestId===source.createRequestId)))))return null;
    const states=peers.map(peer=>rowStates.get(peer.id));
    const cached=peers.map(peer=>comparisonCache.current.get(`${namespace}:${peer.entryId}`));
    const initialSnapshot=cached.every(value=>value!==undefined)?{missingIds:cached.flatMap((value,index)=>value?.missing?[peers[index].entryId]:[]),saved:[...new Map(cached.flatMap(value=>value?.saved?[[value.saved.id,value.saved] as const]:[])).values()],current:cached.find(value=>value?.current)?.current??null}:null;
    // Local data may preview the interval, but only the verified snapshot
    // can authorize a choice. Exclude the stale row from current candidates.
    const live = loadedEntries.filter(entry => entry.id > 0 && !entry.stop && entry.id !== row.entryId);
    const prior = loadedEntries.find(entry => entry.id === row.entryId && entry.id > 0);
    const preview = peers.length === 1 && !competingStarts && live.length === 1
      ? timerHandoff(row, { current: entryVersion(live[0]), saved: prior ? [entryVersion(prior)] : [] })
      : null;
    return <EntryConflictGroup preview={preview} key={peers.map(peer=>peer.id).join(":")} rows={peers} projects={projects} tags={tags} timeZone={timeZone} table={!!layout} fullscreen={layout?.fullscreen}
      competingStarts={competingStarts}
      comparisonKey={peers.some(peer=>peer.value?.stop===null || peer.base?.stop===null)
        ? JSON.stringify([currentEntry?.id,currentEntry?.start]) : ""}
      initialSnapshot={initialSnapshot} busy={states.some(state=>state?.busy)} error={states.find(state=>state?.error)?.error}
      inspect={async()=>{
        const saved=new Map<number,EntryVersion>();let current:EntryVersion|null=null;const reads=new Map<string,Promise<Response>>();
        let confirmed=true;
        const missingIds:number[]=[];
        for(const peer of peers){
          const {inspected,original}=await inspectIdentity(peer);
          // A subsequent edit or deletion cannot undo the original receipt.
          if(peers.length===1 && original && peer.value && matchesCreationReceipt(peer.value,original,false))continue;
          const checked=await compare(inspected,peer.id,reads);
          if(checked.missing)missingIds.push(inspected.entryId);
          if(checked.server)saved.set(checked.server.id,checked.server);
          if(checked.running)current=checked.running;
          // A negative ID is only equivalent after a receipt or acknowledged
          // identity. A deletion needs a confirmed missing-entry response.
          if(browserTrackingBackend()==="toggl" && checked.server && peer.device===sync.device &&
              redundantTogglPreview(peer,checked.server))continue;
          // A stale running snapshot is already accounted for by the saved
          // interval. Retire it only when it carries no independent edit.
          if (checked.server?.stop && checked.server.duration >= 0 && peer.value?.stop === null &&
              !peer.action && !peer.protectionInvalid && Date.parse(checked.server.start) === Date.parse(peer.value.start)) {
            const prior = {...peer.value, id: checked.server.id};
            if (matchesSavedVersion(peer.base, prior) ||
                matchesSavedVersion({...prior, stop: checked.server.stop, duration: checked.server.duration}, checked.server)) continue;
          }
          const desired=peer.value && {...stoppedCreation(peer.value),id:inspected.entryId};
          if(desired ? !checked.server || !savedIntent(peer.entryId<0?null:peer.base,desired,checked.server) : !checked.missing)confirmed=false;
        }
        if(confirmed){
          await settle(peers);hide(peers);
          onRestored(row.entryId);
        }
        return {saved:[...saved.values()],current,missingIds};
      }}
      discard={async copies=>{
        if(copies.some(copy=>working.current.has(copy.id)))return false;
        for(const copy of copies)working.current.add(copy.id);
        hide(copies);
        try{
          await settle(copies);
          return true;
        }catch(error){
          setHiddenRows(previous=>{const next=new Set(previous);for(const copy of copies)next.delete(copy.id);return next;});
          updateRow(row.id,{error:error instanceof Error?error.message:"Could not discard this entry. Try again."});
          return false;
        }finally{for(const copy of copies)working.current.delete(copy.id);}
      }}
      choose={async(choice,snapshot)=>{
        if(choice&&unverifiedTogglCreation(choice)){
          const token=localStorage.getItem("toggl_session_token"),backend=browserTrackingBackend();
          const confirmed=await new Promise<boolean>(resolve=>setConfirmCreation(()=>resolve));
          setConfirmCreation(null);
          if(!confirmed)return false;
          if(localStorage.getItem("toggl_session_token")!==token||browserTrackingBackend()!==backend){updateRow(choice.id,{error:"The tracking account changed. Your choices are kept."});return false;}
        }
        // History and the review view must dismiss the same entire group. A
        // journal handoff can change IDs while this promise is still pending.
        const key=peers.map(peer=>peer.id).join(":");
        setResolvingGroups(previous=>new Map(previous).set(key,{ids:new Set([...peers.map(peer=>peer.entryId),...(snapshot.current?[snapshot.current.id]:[])]),keepId:choice?.entryId}));
        try{
          const success=choice?await restore(choice,snapshot,peers):await keepSaved(row,snapshot,peers);
          if(success)hide(peers);
          return success;
        }finally{setResolvingGroups(previous=>{const next=new Map(previous);next.delete(key);return next;});}
      }}/>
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
    {children&&children(renderRow,inlineVersions,hiddenEntries)}
    {children ? ((interrupted||otherBrowserOnly||remoteGroups.length>0||sync.error)&&<div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 text-sm text-muted-foreground" data-timer-sync-notice>{interrupted&&<span>Interrupted timer start kept in Device sync</span>}{otherBrowserOnly&&<span>Pending changes on another browser</span>}{missingRemote>0&&<span>{missingRemote} unsaved {missingRemote===1?"timer":"timers"} on other browsers</span>}{sync.error&&<span role="status">{sync.error}</span>}<Button variant="ghost" size="sm" onClick={()=>setOpen(true)}>View sync details</Button></div>) : reviewControls?createPortal(control,reviewControls):control&&<div className={`${count===0&&!sync.error?"hidden sm:block ":""}fixed bottom-[calc(max(0.5rem,env(safe-area-inset-bottom))+7rem)] md:bottom-16 right-4 z-40 rounded-md border bg-background p-2 shadow-sm`} data-pending-timer-fallback>{control}</div>}
    <Dialog open={!!confirmCreation} onOpenChange={value=>{if(!value){confirmCreation?.(false);setConfirmCreation(null);}}}>
      <DialogContent><DialogHeader><DialogTitle>Create another timer?</DialogTitle>
        <DialogDescription>Toggl could not confirm whether the earlier timer was saved. Check Toggl before continuing. Creating this timer may duplicate that earlier save. Choosing a running timer also stops the current timer and keeps its recorded time in history.</DialogDescription>
      </DialogHeader><div className="flex justify-end gap-2">
        <Button variant="outline" onClick={()=>confirmCreation?.(false)}>Cancel</Button>
        <Button onClick={()=>confirmCreation?.(true)}>Create another timer</Button>
      </div></DialogContent>
    </Dialog>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto p-0 sm:w-[calc(100%-3rem)] sm:max-w-3xl lg:max-w-5xl">
      <DialogHeader className="px-5 pt-6"><DialogTitle>{localCount>0&&!interrupted&&!otherBrowserOnly?"Conflicts":"Device sync"}</DialogTitle><DialogDescription>{interrupted?"Tracking can continue. A blank timer start was interrupted. Its copies are kept here and will not be sent automatically.":otherBrowserOnly?"Another browser may still be saving to Toggl. Review these copies if the save was interrupted. Choosing a running timer stops the current timer.":localCount>0?"Choose the entry to keep in each outlined group. Choosing a running timer stops the current timer; its recorded time stays in history.":sync.remote.length>0?"This browser has no local changes to review. Unsaved timers are still stored in the browsers where they were edited.":"Your changes are saved. Check sync to refresh this browser."}</DialogDescription></DialogHeader>
      {sync.error&&<p role="status" className="px-5 text-sm text-amber-700">{sync.error}</p>}
      {localCount>0&&<div className="divide-y border-y sm:space-y-3 sm:divide-y-0 sm:border-0 sm:px-5" data-pending-timer-rows>
        {groups.map(group=>renderRow(group[0]))}
      </div>}
      {remoteGroups.length>0&&<section className="mx-5 space-y-3 rounded-xl border p-4" aria-label="Changes on other browsers">
        <h3 className="text-sm font-medium">{sync.remote.length} unsaved {sync.remote.length===1?"timer":"timers"} on {remoteGroups.length} other {remoteGroups.length===1?"browser":"browsers"}</h3>
        <p className="text-sm text-muted-foreground">Return to the DeepLog or BB page where you made these edits, and reconnect it once to share these older pending copies. After that, either device can settle them.</p>
        <ul className="space-y-2">{remoteGroups.map((group,index)=><li key={group.device} className="flex items-center justify-between gap-3 text-sm"><span>Other browser {index+1}</span><span className="text-muted-foreground">{group.count} {group.count===1?"timer":"timers"}</span></li>)}</ul>
      </section>}
      {!localCount&&!sync.remote.length&&!sync.error&&<p role="status" className="px-5 text-sm text-muted-foreground">All changes are saved.</p>}
      <details className="mx-5 text-xs text-muted-foreground"><summary className="cursor-pointer">Browser sync details</summary><p className="mt-2">Compare these IDs with Browser sync details on your other browsers.</p><p className="mt-1 break-all">This browser: <code>{sync.device}</code></p>{remoteGroups.map((group,index)=><p key={group.device} className="mt-1 break-all">Other browser {index+1}: <code>{group.device}</code></p>)}{sync.waitingFor>0&&<p className="mt-2">{sync.waitingFor} registered {sync.waitingFor===1?"browser has":"browsers have"} yet to acknowledge saved changes. Saved entries are available while acknowledgments are pending.</p>}</details>
      <div className="flex items-center justify-between gap-3 px-5 pb-5">{localCount>0&&<p className="text-xs text-muted-foreground">Local copies stay here until saved or discarded.</p>}<Button variant="outline" size="sm" className="ml-auto" disabled={sync.checking||busy||sync.busy} onClick={()=>void sync.checkSync()}><RefreshCw aria-hidden className={`mr-2 h-4 w-4 ${sync.checking?"animate-spin":""}`}/>{sync.checking?"Checking…":"Check sync"}</Button></div>
    </DialogContent></Dialog>
  </>;
}
