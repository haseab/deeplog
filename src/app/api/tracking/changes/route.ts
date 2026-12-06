import { TRACKING_PUSH_ENABLED } from "@/lib/cross-device-sync";
import type { NextRequest } from "next/server";
import { trackingRoute, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { isValidTimeZone } from "@/lib/timezone";
import { parseTimeEntryRange } from "@/lib/time-entry-range";

export const GET = trackingRoute(async (request: NextRequest) => {
  if (!TRACKING_PUSH_ENABLED) return Response.json({ error: "Cross-device sync is temporarily disabled." }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  const store = await trackingStore();
  if (!store) throw new TrackingError("DeepLog storage is required.", 400);
  const params = request.nextUrl.searchParams;
  const after = params.get("after");
  if (after !== null && !/^(0|[1-9]\d{0,17})$/.test(after)) throw new TrackingError("Invalid revision.", 400);
  const zone = params.get("timezone") ?? store.account.timezone;
  if (!isValidTimeZone(zone)) throw new TrackingError("Invalid timezone.", 400);
  const range = parseTimeEntryRange(params.get("from_date"), params.get("to_date"), zone);
  if (!range) throw new TrackingError("Invalid time range.", 400);
  const read = () => store.rpc("tracking_read", { p_from: range.start.toISOString(), p_to: range.endExclusive.toISOString(), p_after: after, p_limit: 500 });
  return Response.json(await read(), { headers: { "Cache-Control": "private, no-store" } });
});
