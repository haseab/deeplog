"use client";
import * as React from "react";
import { LocalSavesContext } from "@/contexts/sync-activity-context";
import {AlertCircle} from "lucide-react";
import {entrySaveFeedback,subscribeSaveFeedback,clearSaveFeedback} from "@/lib/save-feedback";
import {useDescriptionDrafts} from "@/contexts/description-drafts-context";
import {TableRow,TableCell} from "./ui/table";
import {Button} from "./ui/button";
import {PendingTimerTableRow} from "./pending-timer-table-row";
import {ConflictChoice} from "./conflict-choice";
import {entryVersion} from "@/lib/device-sync/model";
import type {TimeEntry,Project,Tag} from "@/types";
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function comparisonLabel(label: string, description: string) {
 let count = 0;
 for (const part of segmenter?.segment(description) ?? description) {
  if (part) count++;
 }
 return `${label} · ${count} ${count === 1 ? "char" : "chars"}`;
}

export function EntrySaveFeedbackRow({entryId,onRetry,onRefresh,onReconnect,entry,projects=[],tags=[],timeZone="UTC",fullscreen=false}:{entry?:TimeEntry;projects?:Project[];tags?:Tag[];timeZone?:string;fullscreen?:boolean;entryId:number;onRetry:()=>void;onReview:()=>void;onRefresh:()=>void;onReconnect:()=>void}){
 const feedback=React.useSyncExternalStore(subscribeSaveFeedback,()=>entrySaveFeedback(entryId),()=>null);
 const descriptions=useDescriptionDrafts(),draft=descriptions?.drafts.get(entryId);
 const [now,setNow]=React.useState(Date.now);
 const [choosing,setChoosing]=React.useState(false),[choiceError,setChoiceError]=React.useState("");
 React.useEffect(()=>{if(!feedback)return;if(feedback.phase==="saved"){
  const timeout=setTimeout(()=>{if(entrySaveFeedback(entryId)===feedback)clearSaveFeedback(entryId);},Math.max(0,5000-(Date.now()-feedback.updatedAt)));return()=>clearTimeout(timeout);
 }if(feedback.retryAt){const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);}},[feedback,entryId]);
 const draftFailure=draft?.status==="error"||draft?.status==="conflict";
 const failed=draftFailure||feedback?.phase==="failed"||feedback?.phase==="conflict";
 // Routine progress and acknowledgments already have an icon in the entry row.
 const local = React.useContext(LocalSavesContext).ids.has(entryId);
 if(!failed)return null;
 if (local && draft?.status !== "conflict" &&
     (feedback?.phase !== "failed" || feedback.code === "SAVE_UNCONFIRMED") &&
     feedback?.phase !== "conflict") return null;
 const message=draftFailure?(draft.error??"The saved description differs from your local draft. Your draft is kept for comparison."):feedback?.message;
 const code=feedback?.code??"",needsReview=code.includes("PENDING")||code.includes("STALE")||code.includes("RELEASED")||code.includes("CONFLICT");
 const reconnect=feedback?.status===401,unknown=code==="SAVE_UNCONFIRMED";
 const retry=()=>{if(draft?.status==="error")descriptions?.commit(entryId);else onRetry();};

 const choose=async(choice:"mine"|"toggl")=>{setChoosing(true);setChoiceError("");try{await descriptions?.resolveInline?.(entryId,choice);if(feedback?.code==="DEEPLOG_DESCRIPTION_CONFLICT")clearSaveFeedback(entryId);}catch(error){setChoiceError(error instanceof Error?error.message:"Could not apply this choice. Your draft is kept.");}finally{setChoosing(false);}};
 // Identity conflicts are represented by their entry group, including released
 // protections. Do not expose transport bookkeeping as a second warning.
 if(needsReview&&draft?.status!=="conflict")return null;
 if(draft?.status==="conflict"){
  const choices = [
   { description: draft.local, choice: "mine" as const, label: "Your change" },
   { description: draft.remote, choice: "toggl" as const, label: "Saved entry" },
  ].map(({ description, choice, label }) => {
   if (description === undefined) return { choice, label, description: "No description" };
   try {
    const text = descriptions?.decode(description, entryId) ?? description;
    return { choice, label: comparisonLabel(label, text), description: text || "No description" };
   } catch {
    return { choice, label, description: "Unlock encryption to compare this description." };
   }
  });
  return <>
   {entry&&choices.map((candidate,index)=><PendingTimerTableRow key={candidate.choice} value={entryVersion({...entry,description:candidate.description})} projects={projects} tags={tags} timeZone={timeZone} fullscreen={fullscreen} label={candidate.label} busy={choosing} choiceDisabled={!descriptions?.resolveInline} edge={index===0?"first":"last"} onUse={()=>void choose(candidate.choice)}/>)}
   <TableRow className={entry?"md:hidden":undefined}><TableCell colSpan={9} className="whitespace-normal p-0"><section aria-label="Conflicting time entries" className="overflow-hidden rounded-lg border border-amber-500/40">{choices.map(candidate=><div key={candidate.choice} className="conflict-entry flex items-start justify-between gap-3 border-b px-4 py-3 last:border-b-0"><div><p className="text-xs text-muted-foreground">{candidate.label}</p><p className="mt-1 whitespace-pre-wrap">{candidate.description}</p></div><ConflictChoice onChoose={()=>void choose(candidate.choice)} busy={choosing} disabled={!descriptions?.resolveInline}/></div>)}</section></TableCell></TableRow>
   {choiceError&&<TableRow><TableCell colSpan={9} role="alert">{choiceError}</TableCell></TableRow>}
  </>;
 }
 const seconds=feedback?.retryAt?Math.max(0,Math.ceil((feedback.retryAt-now)/1000)):0;
 return <TableRow data-entry-save-feedback={entryId} className="bg-amber-500/5"><TableCell colSpan={9} className="max-w-0 whitespace-normal break-words px-4 py-2">
  <div className="flex flex-wrap items-start gap-2 text-sm" role="alert" aria-live="polite">
   <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600"/>
   <span className="min-w-0 flex-1 basis-[calc(100%-2rem)] sm:basis-0">{message}{seconds>0&&<span className="ml-1 text-muted-foreground">Retry available in {seconds}s.</span>}</span>
   {failed&&<Button size="sm" variant="outline" className="ml-6 h-10 shrink-0 sm:ml-0 sm:h-7" disabled={seconds>0} onClick={reconnect?onReconnect:unknown?onRefresh:retry}>{reconnect?"Reconnect":unknown?"Check saved entry":"Retry save"}</Button>}
  </div>
  {feedback?.requestId&&failed&&<details className="mt-1 text-xs text-muted-foreground"><summary className="cursor-pointer">Save details</summary><p>Request {feedback.requestId}{feedback.status?` · HTTP ${feedback.status}`:""}{code?` · ${code}`:""}</p></details>}
 </TableCell></TableRow>;
}
