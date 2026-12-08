"use client";
import * as React from "react";
import type { EntryVersion, ProtectedVersion } from "@/lib/device-sync/model";
import type { Project, Tag } from "@/types";
import { PendingTimerRow } from "./pending-timer-row";
import { PendingTimerTableRow } from "./pending-timer-table-row";
import { ConflictChoice } from "./conflict-choice";
import { TableRow, TableCell } from "./ui/table";

export type ConflictSnapshot = { saved: EntryVersion[]; current: EntryVersion | null };
type Props = {
  rows: ProtectedVersion[]; projects: Project[]; tags: Tag[]; timeZone: string;
  initialSnapshot?:ConflictSnapshot|null; fullscreen?: boolean; table?: boolean; busy: boolean; error?: string;
  inspect: () => Promise<ConflictSnapshot>;
  choose: (row: ProtectedVersion | null, snapshot: ConflictSnapshot) => Promise<boolean>;
};
/** Both choices are visible before any action. No compare dialog or discard step. */
export function EntryConflictGroup({rows,projects,tags,timeZone,fullscreen=false,table,busy,error,inspect,choose,initialSnapshot}:Props) {
  const [snapshot,setSnapshot]=React.useState<ConflictSnapshot|null>(initialSnapshot??null);
  const [loadError,setLoadError]=React.useState("");
  const [revision,reload]=React.useReducer(n=>n+1,0);
  const [choosing,setChoosing]=React.useState(false);
  const [selection,setSelection]=React.useState<string|null>(null);
  const inspectRef=React.useRef(inspect);inspectRef.current=inspect;
  const signature=JSON.stringify(rows.map(row=>[row.id,row.version,row.value]));
  React.useEffect(()=>{
    let active=true;setLoadError("");
    void inspectRef.current().then(value=>{if(active)setSnapshot(value);},failure=>{if(active)setLoadError(failure instanceof Error?failure.message:"Could not load entries.");});
    return()=>{active=false;};
  },[signature,revision]);
  const running=rows.some(row=>row.value?.stop===null);
  const saved=running&&snapshot?.current?[snapshot.current]:snapshot?.saved??[];
  const alternatives=[...rows.map(row=>({key:row.id,row,value:row.value??row.base,label:row.value?"":"Pending deletion"})),
    ...saved.map(value=>({key:`saved:${value.id}`,row:null,value,label:value.stop?"Saved entry":"Running now"}))];
  // Identical copies are one visible choice. Their journal records remain
  // separate and are all settled only after that choice succeeds.
  const content=(value:EntryVersion|null)=>value&&JSON.stringify([value.id>0?value.id:"new",value.description,Date.parse(value.start),value.stop?Date.parse(value.stop):null,value.project_id,[...value.tag_ids].sort((a,b)=>a-b)]);
  const distinct=new Map<string|null,typeof alternatives[number]>();
  for(const candidate of alternatives)distinct.set((candidate.row?.value===null?"deleted:":"")+content(candidate.value),candidate);
  const allCandidates=[...distinct.values()];
  const candidates=choosing?allCandidates.filter(candidate=>candidate.key===selection):allCandidates;
  const conflict=!choosing&&candidates.length>1;
  const showSeconds=candidates.some((candidate,index)=>candidate.value&&candidates.some((other,otherIndex)=>index!==otherIndex&&other.value&&(["start","stop"] as const).some(field=>{
    const left=candidate.value![field],right=other.value![field];
    return left&&right&&Date.parse(left)!==Date.parse(right)&&Math.floor(Date.parse(left)/60000)===Math.floor(Date.parse(right)/60000);
  })));
  const heading=<><span className="font-medium text-amber-700 dark:text-amber-400">Conflict</span><span className="ml-3 text-muted-foreground">Choose one entry to keep</span></>;
  const disabled=busy||choosing||!snapshot;
  const select=async(row:ProtectedVersion|null,key:string)=>{
    if(disabled||!snapshot)return;
    setSelection(key);setChoosing(true);
    try { if(!await choose(row,snapshot))reload(); }
    finally {setChoosing(false);setSelection(null);}
  };
  const issue=loadError||error;
  const notice=<>{!snapshot&&!loadError&&<p role="status">Loading entries…</p>}{issue&&<p role="alert">{issue}</p>}{loadError&&<button type="button" className="mt-1 underline" onClick={reload}>Try again</button>}</>;
  const cards=<section aria-label={conflict?"Conflicting time entries":"Unsaved time entry"} data-entry-conflict-group className={`overflow-hidden rounded-xl border ${conflict?"border-amber-500/40":"border-border"} bg-card`}>
    {conflict&&<div className="border-b border-amber-500/15 px-4 py-3 text-xs">{heading}</div>}
    <div className="divide-y divide-amber-500/15">{candidates.map(candidate=><div key={candidate.key} className="conflict-entry" data-conflict-candidate={candidate.key}>
      <PendingTimerRow value={candidate.value} projects={projects} tags={tags} timeZone={timeZone} label={candidate.label} showSeconds={showSeconds}/>
      {!choosing&&<div className="flex justify-end px-3 pb-2" data-desktop-recovery-actions><ConflictChoice grouped conflict={conflict} busy={choosing||busy} disabled={disabled||!!candidate.row&&!candidate.row.value} onChoose={()=>void select(candidate.row,candidate.key)}/></div>}
    </div>)}</div>
    {(!snapshot||issue)&&<div className="border-t px-4 py-3 text-sm text-muted-foreground">{notice}</div>}
  </section>;
  if(!table)return cards;
  return <>
    <TableRow className="md:hidden" data-mobile-pending-timer-row><TableCell colSpan={9} className="max-w-0 whitespace-normal p-0">{cards}</TableCell></TableRow>
    {conflict&&<>
      <TableRow aria-hidden className="hidden md:table-row border-0 hover:bg-transparent"><TableCell colSpan={9} className="h-3 p-0"/></TableRow>
      <TableRow data-conflict-group-heading data-conflict-edge="first" className="conflict-entry hidden md:table-row bg-amber-500/5 hover:bg-amber-500/5"><TableCell colSpan={9} className="px-4 py-2 text-xs">{heading}</TableCell></TableRow>
    </>}
    {candidates.map((candidate,index)=><PendingTimerTableRow key={candidate.key} protectionId={candidate.row?.id} value={candidate.value} projects={projects} tags={tags} timeZone={timeZone} fullscreen={fullscreen} label={candidate.label} busy={false} conflict={conflict} grouped showSeconds={showSeconds} edge={conflict&&index===candidates.length-1?"last":undefined}
      onUse={choosing?undefined:()=>{if(!disabled)void select(candidate.row,candidate.key);}} choiceDisabled={disabled||!!candidate.row&&!candidate.row.value}/>) }
    {conflict&&<TableRow aria-hidden className="hidden md:table-row border-0 hover:bg-transparent"><TableCell colSpan={9} className="h-3 p-0"/></TableRow>}
    {(!snapshot||issue)&&<TableRow className="hidden md:table-row"><TableCell colSpan={9} className="whitespace-normal px-4 py-2 text-sm text-muted-foreground">{notice}</TableCell></TableRow>}
  </>;
}
