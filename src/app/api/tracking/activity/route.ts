import { trackingRoute, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { currentTrackingActivity } from "@/lib/tracking/activity";

export const GET = trackingRoute(async () => {
  const store = await trackingStore();
  if (!store) throw new TrackingError("Sign in to DeepLog to access your saved history.", 401);
  return Response.json(
    { activity: await currentTrackingActivity(store) },
    {
      headers: { "Cache-Control": "private, no-store" },
    },
  );
});
