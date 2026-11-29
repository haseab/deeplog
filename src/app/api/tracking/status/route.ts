import { trackingRoute, trackingStore } from "@/lib/tracking/runtime";
export const GET=trackingRoute(async()=>{
 const store=await trackingStore();
 return Response.json(store?await store.rpc("tracking_sync_status"):{storage_enabled:false,sync_enabled:false},{headers:{"Cache-Control":"private, no-store"}});
});
