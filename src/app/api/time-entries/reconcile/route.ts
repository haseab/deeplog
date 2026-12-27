import { reconcileToggl } from "@/lib/device-sync/reconcile-toggl";
import type { NextRequest } from "next/server";
import { trackingRoute, trackingStore, trackingRequest, TrackingError } from "@/lib/tracking/runtime";
import { setupSessionApi } from "../session-utils";
import { protectEntryWrite, expectedTiming } from "@/lib/device-sync/guard";
import { validVersion, uuidPattern } from "@/lib/device-sync/model";

export const POST=trackingRoute(async(request:NextRequest)=>{
  try {
    const store=await trackingStore();
    const session=await setupSessionApi(request);
    const body=await request.json();
    const id=body.entry_id??null;
    if(id!==null&&(!Number.isSafeInteger(id)||id<=0))return Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED",error:"Invalid timer identity."},{status:400});
    if(!validVersion({...body,id:id??-1,stop:null})||body.stop!==null||typeof body.stopped_at!=="string"||!Number.isFinite(Date.parse(body.stopped_at)))return Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED",error:"Invalid local timer."},{status:400});
    if((body.project_id!==null&&(!Number.isSafeInteger(body.project_id)||body.project_id<=0))||body.tag_ids.some((id:number)=>id<=0))return Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED",error:"Invalid project or tags."},{status:400});
    const current=body._deeplog_current;
    if(current!==null&&(!current||!Number.isSafeInteger(current.id)||current.id<=0||typeof current.start!=="string"||!Number.isFinite(Date.parse(current.start))||current.stop!==null))return Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED",error:"Read the current timer before choosing a local version."},{status:400});
    const protection=request.headers.get("x-deeplog-protection-id")??"";
    if(!uuidPattern.test(protection))return Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED",error:"Review this pending timer before applying it."},{status:400});
    // A recovered creation only stops its predecessor. Restoring an existing
    // entry can overwrite its project, so it still needs the full guard.
    const guarded=await protectEntryWrite(request,session,id,!store && id===null ? { start: body.start } : !store);
    const expected=expectedTiming(body);
    if(id!==null&&!expected)return Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED",error:"Read the saved timer before choosing a local version."},{status:400});
    if(!store)return reconcileToggl(session,{...body,entry_id:id},guarded.settleCreation);
    const desired={description:body.description,start:body.start,stop:null,project_id:body.project_id,tag_ids:body.tag_ids,...(expected?{_deeplog_expected:expected}:{})};
    const result=await store.rpc("tracking_reconcile_timer",{p_id:id,p_workspace:session.workspaceId,p_body:desired,p_key:trackingRequest.getStore()!.key,p_device:guarded._deeplog_device,p_protection:protection,p_current:current,p_stopped_at:body.stopped_at});
    return Response.json(result,{headers:{"Cache-Control":"no-store"}});
  }catch(error){
    return Response.json({...(error instanceof TrackingError&&error.status<500?{code:"DEEPLOG_CREATE_NOT_APPLIED"}:{}),error:error instanceof TrackingError?error.message:"Could not apply the local timer. Your pending copy is retained."},{status:error instanceof TrackingError?error.status:503});
  }
});
