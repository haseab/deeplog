import {TogglRateLimitError} from "@/lib/toggl-rate-limit";
import {type NextRequest} from "next/server";
import {setupSessionApi} from "@/app/api/time-entries/session-utils";
import {trackingRoute,TrackingError} from "@/lib/tracking/runtime";
import {protectionStore} from "@/lib/device-sync/server";
import {uuidPattern} from "@/lib/device-sync/model";
import {validSnapshot} from "@/lib/device-sync/snapshot";
async function requestHandler(request:NextRequest) {
 const session=await setupSessionApi(request),device=request.headers.get("x-deeplog-device-id")??"";
 if(!uuidPattern.test(device))throw new TrackingError("Invalid device identity.",400);
 let operation="list",rows:unknown[]=[],choice={};
 if(request.method==="POST") {
  const text=await request.text();if(new TextEncoder().encode(text).length>1200000)throw new TrackingError("Pending timer batch is too large.",413);
  let body;try{body=JSON.parse(text);}catch{throw new TrackingError("Invalid pending timers.",400);}
  if(!body||typeof body!=="object"||!["publish","claim","discard"].includes(body.operation))throw new TrackingError("Invalid pending operation.",400);
  operation=body.operation;
  if(operation==="publish") {
   if(!Array.isArray(body.rows)||body.rows.length>20||!body.rows.every(validSnapshot)||body.rows.some((row:{device:string})=>row.device!==device))throw new TrackingError("Invalid pending versions.",400);
   rows=body.rows;
  }else if(Array.isArray(body.rows)){
   if(!body.rows.length||body.rows.length>100)throw new TrackingError("Invalid choice count.",400);
   rows=body.rows.map((item:Record<string,unknown>)=>{
    if(!item || !uuidPattern.test(String(item.id))||!Number.isSafeInteger(item.version)||Number(item.version)<1||
      (operation==="claim"&&(!uuidPattern.test(String(item.newId))||!Number.isSafeInteger(item.entryId)||item.entryId===0)))throw new TrackingError("Invalid pending choice.",400);
    return {id:item.id,version:item.version,...(operation==="claim"?{newId:item.newId,entryId:item.entryId}:{})};
   });
  }else{
   if(!uuidPattern.test(body.id??"")||!Number.isSafeInteger(body.version)||body.version<1||(operation==="claim"&&(!uuidPattern.test(body.newId??"")||!Number.isSafeInteger(body.entryId)||body.entryId===0)))throw new TrackingError("Invalid pending choice.",400);
   choice={id:body.id,version:body.version,...(operation==="claim"?{newId:body.newId,entryId:body.entryId}:{})};
  }
 }
 const data=await(await protectionStore(session)).pending(operation,device,rows,choice);
 return Response.json({account:`${session.userId}:${session.workspaceId}`,...data},{headers:{"Cache-Control":"private, no-store"}});
}
async function handle(request:NextRequest) {
 try{return await requestHandler(request);}catch(error){
  if(error instanceof TogglRateLimitError)return error.response();
  if(!(error instanceof TrackingError)&&error instanceof Error&&/session|reauthenticate/i.test(error.message))return Response.json({error:"Reconnect your tracking account to review pending timers."},{status:401,headers:{"Cache-Control":"no-store"}});
  throw error;
 }
}
export const GET=trackingRoute(handle);
export const POST=trackingRoute(handle);
