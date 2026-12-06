import type { NextRequest } from "next/server";
import { TRACKING_PUSH_ENABLED } from "@/lib/cross-device-sync";
import { trackingRoute, trackingConnection, TrackingError } from "@/lib/tracking/runtime";
import { trackingNotifications } from "@/lib/tracking/change-notifications";
import { readTrackingRevision } from "@/lib/tracking/revision";
import { trackingEventStream } from "@/lib/tracking/event-stream";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = trackingRoute(async (request: NextRequest) => {
  if (!TRACKING_PUSH_ENABLED) throw new TrackingError("Cross-device sync is disabled.");
  const connection = await trackingConnection();
  if (!connection) throw new TrackingError("DeepLog storage is required.", 400);
  // Never let a stream outlive its authentication indefinitely. The client
  // reconnects with its HttpOnly session, rechecking authorization each time.
  return trackingEventStream(request.signal, trackingNotifications(connection.client, connection.config.ownerId), () => readTrackingRevision(connection));
}, { account: false });
