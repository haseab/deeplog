import type { NextRequest } from "next/server";
import { TRACKING_PUSH_ENABLED } from "@/lib/cross-device-sync";
import { trackingRoute, trackingConnection, TrackingError } from "@/lib/tracking/runtime";
import { readTrackingRevision } from "@/lib/tracking/revision";
export const GET = trackingRoute(async (request: NextRequest) => {
  void request;
  if (!TRACKING_PUSH_ENABLED) throw new TrackingError("Cross-device sync is disabled.");
  const connection = await trackingConnection();
  if (!connection) throw new TrackingError("DeepLog storage is required.", 400);
  return Response.json({ revision: await readTrackingRevision(connection) }, { headers: { "Cache-Control": "private, no-store" } });
}, { account: false });
