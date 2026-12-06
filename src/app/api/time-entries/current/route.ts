import { TRACKING_PUSH_ENABLED } from "@/lib/cross-device-sync";
import type { NextRequest } from "next/server";
import { trackingRoute, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { togglFetch } from "@/lib/toggl-fetch";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { setupSessionApi, createErrorResponse } from "../session-utils";
export const GET = trackingRoute(async (request: NextRequest) => {
  try {
    const native = await trackingStore();
    if (native && TRACKING_PUSH_ENABLED) {
      const { data, error } = await native.client.rpc("tracking_current", { p_owner: native.config.ownerId });
      if (!error && data && typeof data.revision === "string" && /^\d{1,18}$/.test(data.revision)) return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
      if (!error || !["PGRST202", "42883"].includes(error.code)) throw new TrackingError("DeepLog's current timer is temporarily unavailable.");
      // An older deployment keeps its existing read path until migrated.
    }
    const { sessionToken } = await setupSessionApi(request);
    const response = await togglFetch("https://track.toggl.com/api/v9/me/time_entries/current", {
      headers: { Authorization: `Bearer ${sessionToken}` },
      signal: request.signal,
      cache: "no-store",
    });
    if (!response.ok)
      return createErrorResponse("Could not check the current timer", response.status);
    return Response.json(
      { entry: await response.json() },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof TrackingError) throw error;
    if (error instanceof TogglRateLimitError) return error.response();
    return createErrorResponse("Could not check the current timer", 503);
  }
});
