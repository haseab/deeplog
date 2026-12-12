import { type NextRequest } from "next/server";
import { setupSessionApi } from "@/app/api/time-entries/session-utils";
import { trackingRoute, TrackingError } from "@/lib/tracking/runtime";
import { protectionStore } from "@/lib/device-sync/server";
import { uuidPattern, validSharedProtection, type SharedProtection } from "@/lib/device-sync/model";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { validSnapshot } from "@/lib/device-sync/snapshot";
async function handle(request: NextRequest) {
  try {
    const session = await setupSessionApi(request);
    const device = request.headers.get("x-deeplog-device-id") ?? "";
    if (!uuidPattern.test(device)) return Response.json({error:"Invalid device identity"},{status:400});
    const store = await protectionStore(session);
    let operation = "list", rows: SharedProtection[] = [], sequence=0, ledger:string|undefined;
    if (request.method === "POST") {
      const text=await request.text();
      if(new TextEncoder().encode(text).length>1_200_000)return Response.json({error:"Pending timer batch is too large"},{status:413});
      let body;try{body=JSON.parse(text);}catch{return Response.json({error:"Invalid pending versions"},{status:400});}
      if(body?.operation === "publish")return Response.json({code:"DEEPLOG_ATOMIC_PUBLISH_REQUIRED",error:"Update or reload DeepLog to sync this pending timer. Your local copy is retained."},{status:426});
      if(body?.operation === "publish-pending") {
        if(!Number.isSafeInteger(body.sequence)||body.sequence<=0||!Array.isArray(body.snapshots)||body.snapshots.length>20||!body.snapshots.every(validSnapshot))return Response.json({error:"Invalid pending versions"},{status:400});
        if(body.snapshots.some((row:{device:string})=>row.device!==device))return Response.json({error:"Device identity changed"},{status:403});
        const result=await store.publish(device,body.snapshots,body.sequence);
        return Response.json({account:`${session.userId}:${session.workspaceId}`,...result},{headers:{"Cache-Control":"private, no-store"}});
      }
      if(!body||typeof body!=="object")return Response.json({error:"Invalid pending versions"},{status:400});
      if (!["resolve","ack"].includes(body.operation) || !Array.isArray(body.rows) || body.rows.length > 100 || !body.rows.every(validSharedProtection)) return Response.json({error:"Invalid pending versions"},{status:400});
      if(!Number.isSafeInteger(body.sequence)||body.sequence<=0||(body.operation==="ack"&&(!uuidPattern.test(body.ledger??"")||body.rows.length)))return Response.json({error:"Invalid ledger acknowledgment"},{status:400});
      operation = body.operation; rows = body.rows; sequence=body.sequence;ledger=body.ledger;
      if (rows.some(row => row.device !== device)) return Response.json({error:"Device identity changed"},{status:403});
    }
    const result = await store.call(operation,device,rows,sequence,ledger);
    return Response.json({account:`${session.userId}:${session.workspaceId}`,...result},{headers:{"Cache-Control":"private, no-store"}});
  } catch (error) {
    if (error instanceof TogglRateLimitError) return error.response();
    const status = error instanceof TrackingError ? error.status : /session|authenticate/i.test(error instanceof Error ? error.message : "") ? 401 : 503;
    return Response.json({code:error instanceof TrackingError?error.code:undefined,error:error instanceof TrackingError ? error.message : "Could not sync pending timer versions."},{status,headers:{"Cache-Control":"no-store"}});
  }
}
export const GET = trackingRoute(handle);
export const POST = trackingRoute(handle);
