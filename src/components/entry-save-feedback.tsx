"use client";
import * as React from "react";
import {AlertCircle,Check,Loader2,WifiOff} from "lucide-react";
import {entrySaveFeedback,subscribeSaveFeedback,clearSaveFeedback} from "@/lib/save-feedback";
import {useDescriptionDrafts} from "@/contexts/description-drafts-context";
import {TableRow,TableCell} from "./ui/table";
import {Button} from "./ui/button";
export function EntrySaveFeedbackRow({entryId,onRetry,onReview,onRefresh,onReconnect}:{entryId:number;onRetry:()=>void;onReview:()=>void;onRefresh:()=>void;onReconnect:()=>void}){
 const feedback=React.useSyncExternalStore(subscribeSaveFeedback,()=>entrySaveFeedback(entryId),()=>null);
 const descriptions=useDescriptionDrafts(),draft=descriptions?.drafts.get(entryId);
 const [now,setNow]=React.useState(Date.now);
 const [compareDescription,setCompareDescription]=React.useState(false),[choosing,setChoosing]=React.useState(false),[choiceError,setChoiceError]=React.useState("");
 React.useEffect(()=>{if(!feedback)return;if(feedback.phase==="saved"){
  const timeout=setTimeout(()=>{if(entrySaveFeedback(entryId)===feedback)clearSaveFeedback(entryId);},Math.max(0,5000-(Date.now()-feedback.updatedAt)));return()=>clearTimeout(timeout);
 }if(feedback.retryAt||["preparing","sending","waiting"].includes(feedback.phase)){const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);}},[feedback,entryId]);
 const draftFailure=draft?.status==="error"||draft?.status==="conflict";
 if(!feedback&&!draftFailure)return null;
 if(feedback?.phase==="saved"&&Date.now()-feedback.updatedAt>5000&&!draftFailure)return null;
 const failed=draftFailure||feedback?.phase==="failed"||feedback?.phase==="conflict";
 const message=draftFailure?(draft.error??"The saved description differs from your local draft. Your draft is kept for comparison."):feedback?.message;
 const code=feedback?.code??"",needsReview=code.includes("PENDING")||code.includes("STALE")||code.includes("RELEASED")||code.includes("CONFLICT");
 const reconnect=feedback?.status===401,unknown=code==="SAVE_UNCONFIRMED";
 const retry=()=>{if(draft?.status==="error")descriptions?.commit(entryId);else onRetry();};
 const review=()=>{if(draft?.status==="conflict")setCompareDescription(value=>!value);else onReview();};
 const decode=(text:string|undefined)=>{try{return descriptions?.decode(text??"",entryId)??text??"No description";}catch{return "Unlock encryption to compare this description.";}};
 const choose=async(choice:"mine"|"toggl")=>{setChoosing(true);setChoiceError("");try{await descriptions?.resolveInline?.(entryId,choice);if(feedback?.code==="DEEPLOG_DESCRIPTION_CONFLICT")clearSaveFeedback(entryId);setCompareDescription(false);}catch(error){setChoiceError(error instanceof Error?error.message:"Could not apply this choice. Your draft is kept.");}finally{setChoosing(false);}};
 const Icon=failed?AlertCircle:feedback?.phase==="saved"?Check:feedback?.phase==="waiting"?WifiOff:Loader2;
 const seconds=feedback?.retryAt?Math.max(0,Math.ceil((feedback.retryAt-now)/1000)):0;
 return <TableRow data-entry-save-feedback={entryId} className={failed?"bg-amber-500/5":"bg-muted/20"}><TableCell colSpan={8} className="px-4 py-2">
  <div className="flex flex-wrap items-start gap-2 text-sm" role={failed?"alert":"status"} aria-live="polite">
   <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${failed?"text-amber-600":feedback?.phase==="saved"?"text-emerald-600":feedback?.phase==="sending"||feedback?.phase==="preparing"?"animate-spin text-blue-500":"text-muted-foreground"}`}/>
   <span className="min-w-0 flex-1">{message}{feedback?.phase==="sending"&&now-feedback.updatedAt>10000&&<span className="ml-1 text-muted-foreground">Still waiting for confirmation ({Math.floor((now-feedback.updatedAt)/1000)}s).</span>}{seconds>0&&<span className="ml-1 text-muted-foreground">Retry available in {seconds}s.</span>}</span>
   {failed&&<Button size="sm" variant="outline" className="h-7" disabled={seconds>0} onClick={reconnect?onReconnect:unknown?onRefresh:needsReview||draft?.status==="conflict"?review:retry}>{reconnect?"Reconnect":unknown?"Check saved entry":needsReview||draft?.status==="conflict"?"Compare versions":"Retry save"}</Button>}
  </div>
  {compareDescription&&draft?.status==="conflict"&&<section className="mt-3 space-y-2" aria-label="Description versions"><div className="grid gap-3 md:grid-cols-2"><div className="rounded-lg border bg-background p-3"><p className="text-xs text-muted-foreground">Saved description</p><p className="mt-1 whitespace-pre-wrap break-words">{decode(draft.remote)}</p></div><div className="rounded-lg border border-amber-500/30 bg-background p-3"><p className="text-xs text-muted-foreground">Your draft</p><p className="mt-1 whitespace-pre-wrap break-words">{decode(draft.local)}</p></div></div>{descriptions?.resolveInline&&<div className="flex justify-end gap-2"><Button size="sm" disabled={choosing} onClick={()=>void choose("mine")}>{choosing?"Applying…":"Use draft"}</Button><Button size="sm" variant="outline" disabled={choosing} onClick={()=>void choose("toggl")}>Keep saved</Button></div>}{choiceError&&<p role="alert" className="text-sm text-amber-700">{choiceError}</p>}</section>}
  {feedback?.requestId&&failed&&<details className="mt-1 text-xs text-muted-foreground"><summary className="cursor-pointer">Save details</summary><p>Request {feedback.requestId}{feedback.status?` · HTTP ${feedback.status}`:""}{code?` · ${code}`:""}</p></details>}
 </TableCell></TableRow>;
}
