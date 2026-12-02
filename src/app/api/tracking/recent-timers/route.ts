import { trackingRoute, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { validRecentTimer, timerKey } from "@/lib/recent-timer-sync";
export const POST = trackingRoute(async (request: Request) => {
  const store = await trackingStore();
  if (!store) throw new TrackingError("Sign in to DeepLog to sync recent timers.",401);
  const text = await request.text();
  if (text.length > 500000) throw new TrackingError("Recent timer batch is too large.",413);
  let body;
  try { body = JSON.parse(text); } catch { throw new TrackingError("Invalid recent timer batch.",400); }
  if (!body || typeof body !== "object") throw new TrackingError("Invalid recent timer batch.",400);
  const workspaces = await store.rows("tracking_workspaces",q => q.order("source_id").limit(1));
  const expectedAccount = `${store.account.toggl_user_id}:${workspaces[0]?.source_id}`;
  if (body.account !== expectedAccount) throw new TrackingError("Tracking account changed. Refresh before syncing.",409);
  if (!Array.isArray(body.operations) || body.operations.length > 100 || body.operations.some((op: {id:string;kind:string;timer:unknown}) =>
    !op || typeof op.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(op.id) ||
    !["seed","observe","increment","reset","delete"].includes(op.kind) || !validRecentTimer(op.timer)))
    throw new TrackingError("Invalid recent timer batch.",400);
  if (!body.device || typeof body.device.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.device.id) || !["website","bb"].includes(body.device.surface) || !["desktop","mobile"].includes(body.device.form)) throw new TrackingError("Invalid sync device.",400);
  if (body.ack !== undefined && (!Number.isSafeInteger(body.ack) || body.ack<0)) throw new TrackingError("Invalid sync acknowledgement.",400);
  const operations = body.operations.map((op: {id:string;kind:string;timer:Parameters<typeof timerKey>[0]}) => ({...op,key:timerKey(op.timer)}));
  return Response.json(await store.rpc("tracking_recent_timers_exchange",{p_operations:operations,p_device:body.device.id,p_surface:body.device.surface,p_form:body.device.form,p_ack:body.ack ?? 0}),{headers:{"Cache-Control":"private, no-store"}});
});

export const GET = trackingRoute(async () => {
  const store = await trackingStore();
  if (!store) throw new TrackingError("Sign in to DeepLog to view sync history.",401);
  return Response.json(await store.rpc("tracking_recent_timer_diagnostics"),{headers:{"Cache-Control":"private, no-store"}});
});
