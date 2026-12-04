import { trackingRoute, trackingStore, TrackingError } from "@/lib/tracking/runtime";
/** Plain cloud-sync uploads are retired; existing copies remain removable. */
export const POST = trackingRoute(async (request: Request) => {
  void request; // Retired uploads deliberately never read the body.
  return Response.json(
  {error:"Recent timer sync has been removed. Suggestions are stored locally on each device."},
  {status:410,headers:{"Cache-Control":"private, no-store"}},
);
});

export const GET = POST;

export const DELETE = trackingRoute(async () => {
  const store = await trackingStore();
  if (!store) throw new TrackingError("Sign in to DeepLog to remove the earlier cloud copy.",401);
  await store.rpc("tracking_remove_recent_timer_cloud_copy");
  return Response.json({removed:true},{headers:{"Cache-Control":"private, no-store"}});
});
