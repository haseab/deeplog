import type { NextRequest } from "next/server";
import { trackingRoute } from "@/lib/tracking/runtime";
import { togglFetch } from "@/lib/toggl-fetch";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { setupSessionApi, createErrorResponse } from "../session-utils";
export const GET = trackingRoute(async (request: NextRequest) => {
  try {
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
    if (error instanceof TogglRateLimitError) return error.response();
    return createErrorResponse("Could not check the current timer", 503);
  }
});
