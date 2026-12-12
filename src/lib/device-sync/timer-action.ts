import type { NextRequest } from "next/server";
import { trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { uuidPattern } from "./model";
/** The stable action ID and tap time survive retries and history reconciliation. */
export async function applyTimerAction(request: NextRequest, workspace: number, action: "start" | "stop", at: string, body: Record<string,unknown>, target?:number) {
  const key = request.headers.get("x-deeplog-request-id");
  if (!key || !uuidPattern.test(key)) throw new TrackingError("A stable timer action ID is required.",400);
  const store = await trackingStore();
  if (!store) throw new TrackingError("DeepLog storage is required for timer actions.",400);
  const writer=request.headers.get("x-deeplog-writer-id");
  const sequence=Number(request.headers.get("x-deeplog-operation-sequence"));
  if(writer&&!uuidPattern.test(writer))throw new TrackingError("Invalid operation writer.",400);
  const provenance=writer&&Number.isSafeInteger(sequence)&&sequence>0?{_deeplog_writer:writer,_deeplog_sequence:sequence}:{};
  return await store.rpc(target===undefined?"tracking_timer_action":"tracking_stop_entry", {...(target===undefined?{}:{p_target:target}),p_workspace:workspace,p_action:action,p_at:at,p_body:{...body,...provenance},p_key:key}) as {createdEntry:Record<string,unknown>|null;stoppedEntry:Record<string,unknown>|null};
}
