import { providerReceipt } from "@/lib/device-sync/provider-steps";
import { togglFetch } from "@/lib/toggl-fetch";
import { setupSessionApi } from "../session-utils";
import type { NextRequest } from "next/server";
import { trackingRoute, trackingSession, trackingStore } from "@/lib/tracking/runtime";
import { uuidPattern } from "@/lib/device-sync/model";

/** Resolve a lost creation response using the authenticated owner's durable receipt. */
export const GET=trackingRoute(async(request:NextRequest)=>{
  const requestId=request.nextUrl.searchParams.get("requestId")??"";
  if(!uuidPattern.test(requestId))return Response.json({error:"Invalid save request."},{status:400});
  const store=await trackingStore();
  if(request.nextUrl.searchParams.get("verify")==="operation"){
    const session=await setupSessionApi(request);
    const headers={"Cache-Control":"private, no-store"};
    if(store) {
      const receipt=await store.rpc("tracking_transform_receipt",{p_key:requestId,p_workspace:session.workspaceId});
      return Response.json(receipt??{}, {headers});
    }
    const receipt=await providerReceipt(session,requestId);
    if(receipt.phase!=="confirmed"||!receipt.result||receipt.kind==="delete")
      return Response.json(receipt,{headers});
    const saved=await togglFetch("https://track.toggl.com/api/v9/me/time_entries/"+receipt.result,{
      headers:{Authorization:"Bearer "+session.sessionToken},cache:"no-store",signal:request.signal
    });
    if(!saved.ok)return Response.json({},{status:503,headers});
    const entry=await saved.json();
    if(entry?.id!==receipt.result||(entry.workspace_id??entry.wid)!==session.workspaceId||
        (entry.user_id??entry.uid)!==session.userId)return Response.json({},{status:409,headers});
    return Response.json({...receipt,entry},{headers});
  }
  if(!store)return Response.json({error:"Save verification requires DeepLog storage."},{status:501});
  const receipt=await store.rpc("tracking_creation_receipt",{p_key:requestId}) as {entry_id:number|null};
  const entry=receipt.entry_id?(await store.entries(q=>q.eq("legacy_id",receipt.entry_id!).limit(1)))[0]??null:null;
  // A draft may have changed after its first send. Recover its actual initial
  // values separately from the current saved row, which may already be stopped.
  let original;
  // A deleted row still has a durable receipt. Never replay its original create.
  const workspace = entry?.workspace_id ?? (!entry && receipt.entry_id ? (await trackingSession())?.workspaceId : undefined);
  if(workspace){
    const receipts=await store.rpc("tracking_creation_results",{p_workspace:workspace,p_keys:[requestId]}) as Record<string,typeof entry & {boundedStart?:boolean}>;
    const created=receipts[requestId.toLowerCase()];
    if(created && created.id===receipt.entry_id)original=created.boundedStart?{...created,stop:null,duration:-1}:created;
  }
  return Response.json({entry,original},{headers:{"Cache-Control":"no-store"}});
});
