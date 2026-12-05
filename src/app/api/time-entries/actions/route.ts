import { type NextRequest } from "next/server";
import { trackingRoute, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { protectEntryWrite } from "@/lib/device-sync/guard";
import { applyTimerAction } from "@/lib/device-sync/timer-action";
import { setupSessionApi } from "../session-utils";
/** Stop remains usable even when this browser's displayed timer has no saved ID. */
export const POST = trackingRoute(async (request: NextRequest) => {
  if (!(await trackingStore())) throw new TrackingError("DeepLog storage is required.",400);
  const session = await setupSessionApi(request);
  const body = await request.json();
  if (Object.keys(body).some(key => key !== "stop") || typeof body.stop !== "string" || !Number.isFinite(Date.parse(body.stop))) throw new TrackingError("Invalid stop action.",400);
  const protection = await protectEntryWrite(request,session,null,false,true);
  return Response.json(await applyTimerAction(request,session.workspaceId,"stop",body.stop,protection));
});
