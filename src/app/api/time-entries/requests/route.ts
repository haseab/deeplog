import type { NextRequest } from "next/server";
import { trackingRoute, trackingStore } from "@/lib/tracking/runtime";
import { uuidPattern } from "@/lib/device-sync/model";

/** Resolve a lost creation response using the authenticated owner's durable receipt. */
export const GET=trackingRoute(async(request:NextRequest)=>{
  const requestId=request.nextUrl.searchParams.get("requestId")??"";
  if(!uuidPattern.test(requestId))return Response.json({error:"Invalid save request."},{status:400});
  const store=await trackingStore();
  if(!store)return Response.json({error:"Save verification requires DeepLog storage."},{status:501});
  const receipt=await store.rpc("tracking_creation_receipt",{p_key:requestId}) as {entry_id:number|null};
  const entry=receipt.entry_id?(await store.entries(q=>q.eq("legacy_id",receipt.entry_id!).limit(1)))[0]??null:null;
  return Response.json({entry},{headers:{"Cache-Control":"no-store"}});
});
