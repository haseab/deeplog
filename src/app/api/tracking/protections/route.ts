import { type NextRequest } from "next/server";
import { setupSessionApi } from "@/app/api/time-entries/session-utils";
import { trackingRoute, TrackingError } from "@/lib/tracking/runtime";
import { protectionStore } from "@/lib/device-sync/server";
import { uuidPattern, validSharedProtection, type SharedProtection } from "@/lib/device-sync/model";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
async function handle(request: NextRequest) {
  try {
    const session = await setupSessionApi(request);
    const device = request.headers.get("x-deeplog-device-id") ?? "";
    if (!uuidPattern.test(device)) return Response.json({error:"Invalid device identity"},{status:400});
    const store = await protectionStore(session);
    let operation = "list", rows: SharedProtection[] = [], sequence=0, ledger:string|undefined;
    if (request.method === "POST") {
      if (Number(request.headers.get("content-length")) > 32_000) return Response.json({error:"Too many pending versions"},{status:413});
      const body = await request.json();
      if (!["publish","resolve","ack"].includes(body.operation) || !Array.isArray(body.rows) || body.rows.length > 100 || !body.rows.every(validSharedProtection)) return Response.json({error:"Invalid pending versions"},{status:400});
      if(!Number.isSafeInteger(body.sequence)||body.sequence<=0||(body.operation==="ack"&&(!uuidPattern.test(body.ledger??"")||body.rows.length)))return Response.json({error:"Invalid ledger acknowledgment"},{status:400});
      operation = body.operation; rows = body.rows; sequence=body.sequence;ledger=body.ledger;
      if (rows.some(row => row.device !== device)) return Response.json({error:"Device identity changed"},{status:403});
    }
    const result = await store.call(operation,device,rows,sequence,ledger);
    return Response.json({account:`${session.userId}:${session.workspaceId}`,...result},{headers:{"Cache-Control":"private, no-store"}});
  } catch (error) {
    if (error instanceof TogglRateLimitError) return error.response();
    const status = error instanceof TrackingError ? error.status : /session|authenticate/i.test(error instanceof Error ? error.message : "") ? 401 : 503;
    return Response.json({error:error instanceof TrackingError ? error.message : "Could not sync pending timer versions."},{status,headers:{"Cache-Control":"no-store"}});
  }
}
export const GET = trackingRoute(handle);
export const POST = trackingRoute(handle);
