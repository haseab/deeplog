import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";
import { togglFetch } from "@/lib/toggl-fetch";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { serializeTimerStart } from "@/lib/serialize-timer-start";
import { entryVersion, validVersion, type EntryVersion } from "./model";
import { expectedTiming } from "./guard";
import { TrackingError } from "@/lib/tracking/runtime";

/** Explicit session-key recovery. Toggl has no atomic stop-and-save or receipts.
 * Never replay either write, and retain the local version on any partial result. */
export async function reconcileToggl(session:SessionApiSetup,body:Record<string,unknown>,settleCreation?:(created:EntryVersion)=>Promise<void>) {
  return serializeTimerStart(session.userId,async()=>{
    let saveAttempted=false;
    const headers={Accept:"application/json",Authorization:`Bearer ${session.sessionToken}`,"Content-Type":"application/json"};
    const read=async(id:number|"current")=>{
      const response=await togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${id}`,{headers,cache:"no-store"});
      if(!response.ok)throw new TrackingError("Could not read the Toggl timer. Your local copy is retained.",response.status);
      const raw=await response.json();if(raw===null&&id==="current")return null;
      if(!raw||!validVersion(entryVersion(raw))||raw.id<=0||(id!=="current"&&raw.id!==id))throw new TrackingError("The Toggl timer could not be verified.");
      if((raw.workspace_id??raw.wid)!==session.workspaceId||(raw.user_id??raw.uid)!==session.userId)throw new TrackingError("Timer belongs to another account.",403);
      return raw;
    };
    try {
      const current=await read("current");
      const expectedCurrent=body._deeplog_current as {id:number;start:string;stop:null}|null;
      if((current===null)!==(expectedCurrent===null)||(current&&(!expectedCurrent||current.id!==expectedCurrent.id||Date.parse(current.start)!==Date.parse(expectedCurrent.start)||current.stop!==null)))throw new TrackingError("The running timer changed. Review the entries again.",409);
      const id=body.entry_id as number|null;
      const target=id===null?null:current?.id===id?current:await read(id);
      const expected=expectedTiming(body);
      if(target&&expected&&(Date.parse(target.start)!==Date.parse(expected.start)||(target.stop?Date.parse(target.stop):null)!==(expected.stop?Date.parse(expected.stop):null)||(expected.description!==undefined&&(target.description??"")!==expected.description)||(expected.project_id!==undefined&&(target.project_id??null)!==expected.project_id)||(expected.tag_ids!==undefined&&JSON.stringify([...(target.tag_ids??[])].sort())!==JSON.stringify([...expected.tag_ids].sort()))))throw new TrackingError("The saved timer changed. Review the entries again.",409);
      const write=async(entryId:number|null,data:object)=>{
        const response=await togglFetch(`https://track.toggl.com/api/v9/workspaces/${session.workspaceId}/time_entries${entryId===null?"":`/${entryId}`}`,{method:entryId===null?"POST":"PUT",headers,body:JSON.stringify(data)});
        if(!response.ok)throw new TrackingError("Toggl did not confirm the timer change. Check Toggl before retrying; your local copy is retained.",response.status);
        const raw=await response.json();if(!raw||!validVersion(entryVersion(raw))||raw.id<=0||(entryId!==null&&raw.id!==entryId))throw new TrackingError("Toggl returned an unverified timer. Check Toggl before retrying.");
        return raw;
      };
      let stoppedEntry=null;
      if(current&&current.id!==id){
        const stop=body.stopped_at as string;
        if(Date.parse(stop)<Date.parse(current.start))throw new TrackingError("The current timer starts after this recovery action. Review it again.",409);
        stoppedEntry=await write(current.id,{stop});
        if(stoppedEntry.stop===null)throw new TrackingError("Toggl did not confirm stopping the current timer.");
      }
      const desired={description:body.description,start:body.start,stop:null,project_id:body.project_id,tag_ids:body.tag_ids};
      saveAttempted=true;
      const createdEntry=await write(id,id===null?{...desired,workspace_id:session.workspaceId,user_id:session.userId,created_with:"DeepLog",duration:-Math.floor(Date.parse(body.start as string)/1000)}:desired);
      if(createdEntry.stop!==null)throw new TrackingError("Toggl did not confirm a running timer. Your local copy is retained.");
      if (id === null) await settleCreation?.(createdEntry);
      return Response.json({createdEntry,stoppedEntry},{headers:{"Cache-Control":"no-store"}});
    }catch(error){
      if(error instanceof TogglRateLimitError)return error.response();
      const status=error instanceof TrackingError?error.status:503;
      return Response.json({isSessionExpired:status===401,error:error instanceof TrackingError?error.message:"The Toggl connection ended. Check Toggl before retrying; your local copy is retained.",...(!saveAttempted?{code:"DEEPLOG_CREATE_NOT_APPLIED"}:{})},{status,headers:{"Cache-Control":"no-store"}});
    }
  });
}
