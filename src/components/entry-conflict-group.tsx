"use client";
import * as React from "react";
import { timerHandoff, followsRunningTimer, matchesSavedVersion, mergeEntryIntent } from "@/lib/device-sync/saved-version";
import { LocalSavesContext } from "@/contexts/sync-activity-context";
import { auditTimer } from "@/lib/timer-audit";
import type { EntryVersion, ProtectedVersion } from "@/lib/device-sync/model";
import type { Project, Tag } from "@/types";
import { PendingTimerRow } from "./pending-timer-row";
import { PendingTimerTableRow } from "./pending-timer-table-row";
import { ConflictChoice } from "./conflict-choice";
import { TableRow, TableCell } from "./ui/table";

export type ConflictSnapshot = { missingIds?:number[]; saved: EntryVersion[]; current: EntryVersion | null };
type Props = {
  preview?: ReturnType<typeof timerHandoff>;
  rows: ProtectedVersion[]; projects: Project[]; tags: Tag[]; timeZone: string;
  competingStarts:boolean; comparisonKey:string; initialSnapshot?:ConflictSnapshot|null; fullscreen?: boolean; table?: boolean; busy: boolean; error?: string;
  inspect: () => Promise<ConflictSnapshot>;
  discard: (rows: ProtectedVersion[]) => Promise<boolean>;
  choose: (row: ProtectedVersion | null, snapshot: ConflictSnapshot) => Promise<boolean>;
};
/** Show competing choices together; standalone drafts can also be discarded. */
export function EntryConflictGroup({preview,rows,competingStarts,comparisonKey,projects,tags,timeZone,fullscreen=false,table,busy,error,inspect,choose,discard,initialSnapshot}:Props) {
  const localSaves = React.useContext(LocalSavesContext);
  const localOnly = rows.every(row => localSaves.copies.has(row.id)) && !busy && !error;
  const [snapshot,setSnapshot]=React.useState<ConflictSnapshot|null>(initialSnapshot??null);
  const [loadError,setLoadError]=React.useState("");
  const [revision,reload]=React.useReducer(n=>n+1,0);
  const [choosing,setChoosing]=React.useState(false);
  const [selection,setSelection]=React.useState<string|null>(null);
  const inspectRef=React.useRef(inspect);inspectRef.current=inspect;
  const signature=JSON.stringify(rows.map(row=>[row.id,row.version,row.value]));
  React.useEffect(()=>{
    if (localOnly) return;
    let active=true;setLoadError("");
    void inspectRef.current().then(value=>{if(active)setSnapshot(value);},failure=>{if(active)setLoadError(failure instanceof Error?failure.message:"Could not load entries.");});
    return()=>{active=false;};
  },[signature,revision,comparisonKey,localOnly]);
  const running=rows.some(row=>row.value?.stop===null);
  const verifiedHandoff = React.useMemo(() => !competingStarts && rows.length === 1
    ? timerHandoff(rows[0], snapshot) : null, [competingStarts, rows, snapshot]);
  const handoff = snapshot ? verifiedHandoff : preview;
  const saved=React.useMemo(()=>{
    if (!snapshot && preview) return [preview.current];
    const alternatives=running&&snapshot?.current?[snapshot.current]:snapshot?.saved??[];
    const [row]=rows;
    const [previous]=alternatives;
    // A queued timer switch can arrive as separate stop and start drafts.
    // Keep the full snapshot for the pre-write check even when the unchanged
    // predecessor is not a competing choice.
    if(!competingStarts && rows.length===1 && alternatives.length===1 && previous.stop===null && row.value){
      const stop=row.entryId===previous.id && row.value.stop &&
        Date.parse(row.value.stop)>=Date.parse(previous.start) && matchesSavedVersion(row.base,previous);
      if(stop || followsRunningTimer(row,previous))return [];
    }
    return alternatives;
  },[rows,running,snapshot,competingStarts,preview]);
  const allCandidates=React.useMemo(()=>{
  const alternatives=[...rows.map(row=>({key:row.id,row,value:handoff?.pending ?? (row.value?mergeEntryIntent(row.base,row.value,snapshot?.saved.find(entry=>entry.id===row.entryId)):row.base),label:row.value?"":"Pending deletion"})),
    ...saved.map(value=>({key:`saved:${value.id}`,row:null,value:handoff?.current ?? value,label:handoff?.current.stop?"Ends at the next start":value.stop?"Saved entry":"Running now"}))];
  // Identical copies are one visible choice. Their journal records remain
  // separate and are all settled only after that choice succeeds.
  const content=(value:EntryVersion|null)=>value&&JSON.stringify([value.id,value.stop?value.duration:null,value.description,Date.parse(value.start),value.stop?Date.parse(value.stop):null,value.project_id,[...value.tag_ids].sort((a,b)=>a-b)]);
  const distinct=new Map<string|null,typeof alternatives[number]>();
  for(const candidate of alternatives)distinct.set((candidate.row?.value===null?"deleted:":"")+content(candidate.value),candidate);
  return [...distinct.values()];
  },[rows,saved,snapshot,handoff]);
  const auditSignature=JSON.stringify(allCandidates.map(candidate=>[candidate.key,candidate.row?.version,candidate.value?.id,candidate.value?.start,candidate.value?.stop,candidate.value?.duration,candidate.value?.description,candidate.value?.project_id,candidate.value?.tag_ids]));
  const audited=React.useRef("");
  React.useEffect(()=>{
    if (!snapshot || audited.current===auditSignature) return;
    audited.current=auditSignature;
    let groupId:string;
    try { groupId=crypto.randomUUID(); } catch { return; }
    for (const candidate of allCandidates.slice(0,50)) {
      const reference=saved[0]??allCandidates[0]?.value;
      const value=candidate.value;
      const comparable=value&&reference;
      auditTimer("conflict-candidate", candidate.value?.id??candidate.row?.entryId, {
      groupId, candidateCount: allCandidates.length, detailLimit: 50,
      protectionId: candidate.row?.id, protectionVersion: candidate.row?.version,
      originDevice: candidate.row?.device, originWriter: candidate.row?.writer,
      running: candidate.value?.stop===null, saved: !candidate.row,
      currentEntryId: snapshot.current?.id, runningBaseId: candidate.row?.runningBase?.id,
      identityMatches: comparable ? value.id===reference.id : undefined,
      startDiffers: comparable ? Date.parse(value.start)!==Date.parse(reference.start) : undefined,
      stopDiffers: comparable ? (value.stop?Date.parse(value.stop):null)!==(reference.stop?Date.parse(reference.stop):null) : undefined,
      durationDiffers: comparable ? (value.stop!==null || reference.stop!==null) && value.duration!==reference.duration : undefined,
      descriptionDiffers: comparable ? value.description!==reference.description : undefined,
      projectDiffers: comparable ? value.project_id!==reference.project_id : undefined,
      tagsDiffer: comparable ? JSON.stringify([...value.tag_ids].sort())!==JSON.stringify([...reference.tag_ids].sort()) : undefined,
    }); }
  },[auditSignature,snapshot,allCandidates,saved]);
  const candidates=choosing?allCandidates.filter(candidate=>candidate.key===selection):allCandidates;
  const conflict=!handoff&&!choosing&&candidates.length>1;
  const showSeconds=candidates.some((candidate,index)=>candidate.value&&candidates.some((other,otherIndex)=>index!==otherIndex&&other.value&&(["start","stop"] as const).some(field=>{
    const left=candidate.value![field],right=other.value![field];
    return left&&right&&Date.parse(left)!==Date.parse(right)&&Math.floor(Date.parse(left)/60000)===Math.floor(Date.parse(right)/60000);
  })));
  const unconfirmed=rows.some(row=>row.creationUncertain);
  const heading=<><span className="font-medium text-amber-700 dark:text-amber-400">{unconfirmed?"Unconfirmed save":"Conflict"}</span><span className="ml-3 text-muted-foreground">{unconfirmed?"Check the saved timer before choosing a version":"Choose one entry to keep"}</span></>;
  const disabled=busy||choosing||!snapshot;
  const select=async(row:ProtectedVersion|null,key:string)=>{
    if(disabled||!snapshot)return;
    auditTimer("choice", row?.entryId, { protectionId: row?.id, protectionVersion: row?.version, saved: !row, candidateCount: allCandidates.length });
    setSelection(key);setChoosing(true);
    try { const accepted=await choose(row,snapshot); auditTimer("choice-result", row?.entryId, { protectionId: row?.id, accepted }); if(!accepted)reload(); }
    catch (failure) { auditTimer("choice-result", row?.entryId, { protectionId: row?.id, accepted: false }); throw failure; }
    finally {setChoosing(false);setSelection(null);}
  };
  const discardPending=async()=>{
    if(disabled)return;
    setChoosing(true);
    try {if(!await discard(rows))reload();}
    finally {setChoosing(false);}
  };
  if (localOnly && !snapshot && !choosing) {
    return <>{rows.map(row => {
      const label = row.value ? "Saved locally" : "Deletion saved locally";
      const value = row.value ?? row.base;
      const mobile = <PendingTimerRow key={row.id} {...{value,projects,tags,timeZone,label}}/>;
      return table ? <React.Fragment key={row.id}>
        <TableRow className="md:hidden"><TableCell colSpan={9} className="max-w-0 whitespace-normal p-0">{mobile}</TableCell></TableRow>
        <PendingTimerTableRow protectionId={row.id} {...{value,projects,tags,timeZone,fullscreen,label}} busy={false} conflict={false}/>
      </React.Fragment> : mobile;
    })}</>;
  }
  const onDiscard=(!handoff||unconfirmed)&&!conflict&&!choosing?()=>void discardPending():undefined;
  const issue=loadError||error;
  const missing=!!snapshot?.missingIds?.length && !!rows[0]?.value && !conflict && !issue;
  const notice=<>{verifiedHandoff&&<p role="status">{unconfirmed?"Check whether the earlier save succeeded before saving again. ":""}Save both entries with the newer timer running.</p>}{missing&&<p role="status">The saved entry is missing. Choose Save entry to create a new copy or Discard to leave it deleted.</p>}{!snapshot&&!loadError&&<p role="status">{preview ? "Verifying timer split…" : "Loading entries…"}</p>}{issue&&<p role="alert">{issue}</p>}{loadError&&<button type="button" className="mt-1 underline" onClick={reload}>Try again</button>}</>;
  const cards=<section aria-label={conflict?"Conflicting time entries":"Unsaved time entry"} data-entry-conflict-group className={`overflow-hidden rounded-xl border ${conflict?"border-amber-500/40":"border-border"} bg-card`}>
    {conflict&&<div className="border-b border-amber-500/15 px-4 py-3 text-xs">{heading}</div>}
    <div className="divide-y divide-amber-500/15">{candidates.map(candidate=><div key={candidate.key} className="conflict-entry" data-conflict-candidate={candidate.key}>
      <PendingTimerRow value={candidate.value} projects={projects} tags={tags} timeZone={timeZone} label={candidate.label} showSeconds={showSeconds}/>
      {!choosing&&(!handoff||candidate.row)&&<div className="flex justify-end px-3 pb-2" data-desktop-recovery-actions><ConflictChoice onDiscard={candidate.row?onDiscard:undefined} grouped conflict={conflict} busy={choosing||busy} disabled={disabled||!!candidate.row&&!candidate.row.value} onChoose={()=>void select(candidate.row,candidate.key)}/></div>}
    </div>)}</div>
    {(handoff||!snapshot||issue||missing)&&<div className="border-t px-4 py-3 text-sm text-muted-foreground">{notice}</div>}
  </section>;
  if(!table)return cards;
  return <>
    <TableRow className="md:hidden" data-mobile-pending-timer-row><TableCell colSpan={9} className="max-w-0 whitespace-normal p-0">{cards}</TableCell></TableRow>
    {conflict&&<>
      <TableRow aria-hidden className="hidden md:table-row border-0 hover:bg-transparent"><TableCell colSpan={9} className="h-3 p-0"/></TableRow>
      <TableRow data-conflict-group-heading data-conflict-edge="first" className="conflict-entry hidden md:table-row bg-amber-500/5 hover:bg-amber-500/5"><TableCell colSpan={9} className="px-4 py-2 text-xs">{heading}</TableCell></TableRow>
    </>}
    {candidates.map((candidate,index)=><PendingTimerTableRow key={candidate.key} protectionId={candidate.row?.id} value={candidate.value} projects={projects} tags={tags} timeZone={timeZone} fullscreen={fullscreen} label={candidate.label} busy={false} conflict={conflict} grouped showSeconds={showSeconds} edge={conflict&&index===candidates.length-1?"last":undefined}
      onDiscard={candidate.row?onDiscard:undefined} onUse={choosing||(handoff&&!candidate.row)?undefined:()=>{if(!disabled)void select(candidate.row,candidate.key);}} choiceDisabled={disabled||!!candidate.row&&!candidate.row.value}/>) }
    {conflict&&<TableRow aria-hidden className="hidden md:table-row border-0 hover:bg-transparent"><TableCell colSpan={9} className="h-3 p-0"/></TableRow>}
    {(handoff||!snapshot||issue||missing)&&<TableRow className="hidden md:table-row"><TableCell colSpan={9} className="whitespace-normal px-4 py-2 text-sm text-muted-foreground">{notice}</TableCell></TableRow>}
  </>;
}
