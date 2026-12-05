import { createClient } from "@supabase/supabase-js";
import { trackingConfiguration, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";
import { validSnapshot } from "./snapshot";
import { validLedger, type SharedProtection, type ProtectionLedger } from "./model";

/** Identity comes from validated session credentials, never client account IDs. */
export async function protectionStore(session: SessionApiSetup) {
  const native = await trackingStore();
  const config = native?.config ?? trackingConfiguration.getStore();
  const url = config?.url ?? process.env.SUPABASE_URL;
  const key = config?.key ?? process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new TrackingError("Cross-device timer protection is not configured.");
  const account = native ? `deeplog:${native.config.ownerId.toLowerCase()}:${session.userId}:${session.workspaceId}` : `toggl:${session.userId}:${session.workspaceId}`;
  const client = native?.client ?? createClient(url, key, {auth:{persistSession:false,autoRefreshToken:false}});
  const call = async (operation: string, device: string, rows: SharedProtection[] = [], sequence=0, ledger?:string) => {
    const {data, error} = await client.rpc("tracking_protections", {p_account:account,p_device:device,p_operation:operation,p_rows:rows,p_sequence:sequence,p_ledger:ledger??null});
    if (error) throw new TrackingError(error.code === "P0001" ? "Timer protection was released or changed. Recheck the saved timer before retrying." : "Cross-device timer protection is temporarily unavailable.", error.code === "P0001" ? 409 : 503);
    if (!validLedger(data)) throw new TrackingError("Invalid timer protection response.");
    return data as ProtectionLedger;
  };
  const pending=async(operation:string,device:string,rows:unknown[]=[],choice:{id?:string;version?:number;newId?:string;entryId?:number}={})=>{
    const {data,error}=await client.rpc("tracking_pending_versions",{p_account:account,p_device:device,p_operation:operation,p_rows:rows,p_id:choice.id??null,p_version:choice.version??null,p_new_id:choice.newId??null,p_entry_id:choice.entryId??null});
    if(error)throw new TrackingError(error.code==="P0001"?"This pending version changed. Refresh the comparison and try again.":"Shared pending timers are temporarily unavailable.",error.code==="P0001"?409:503);
    if(!data||!Array.isArray(data.versions)||!data.versions.every(validSnapshot)||(data.claimed!==null&&!validSnapshot(data.claimed)))throw new TrackingError("Invalid shared timer response.");
    return data;
  };
  return { call,pending };
}
