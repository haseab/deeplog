import { createClient } from "@supabase/supabase-js";
import { trackingConfiguration, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";
import { validSnapshot } from "./snapshot";
import { entryVersion, validLedger, type ProtectedVersion, type SharedProtection, type ProtectionLedger } from "./model";
import { matchesSavedVersion } from "./saved-version";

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
  const publish = async (device: string, rows: ProtectedVersion[], sequence: number) => {
    const {data,error} = await client.rpc("tracking_publish_pending", {
      p_account:account,p_device:device,p_rows:rows,p_sequence:sequence,
    });
    if(error) throw new TrackingError(error.code === "P0001" || error.code === "40001"
      ? "The pending timer changed. Refresh the comparison and try again."
      : "Could not publish the pending timer. Your local copy is retained.",
      error.code === "P0001" || error.code === "40001" ? 409 : 503);
    const pendingVersions:unknown=data?.pendingVersions;
    if(!validLedger(data) || !Array.isArray(pendingVersions) || !pendingVersions.every(validSnapshot))
      throw new TrackingError("Invalid atomic pending timer response.");
    return data as ProtectionLedger & {pendingVersions:ProtectedVersion[]};
  };
  const pending=async(operation:string,device:string,rows:unknown[]=[],choice:{id?:string;version?:number;newId?:string;entryId?:number}={})=>{
    const {data,error}=await client.rpc("tracking_pending_versions",{p_account:account,p_device:device,p_operation:operation,p_rows:rows,p_id:choice.id??null,p_version:choice.version??null,p_new_id:choice.newId??null,p_entry_id:choice.entryId??null});
    if(error)throw new TrackingError(error.code==="P0001"?"This pending version changed. Refresh the comparison and try again.":"Shared pending timers are temporarily unavailable.",error.code==="P0001"?409:503);
    if(!data||!Array.isArray(data.versions)||!data.versions.every(validSnapshot)||(data.claimed!==null&&!validSnapshot(data.claimed)))throw new TrackingError("Invalid shared timer response.");
    if (native && (operation === "list" || operation === "publish")) {
      const candidates = (data.versions as ProtectedVersion[]).filter(row => row.entryId > 0 && row.value !== null).slice(0,100);
      if (candidates.length) {
        // Read authoritative storage, never the optimistic browser list.
        const saved = await native.entries(query => query
          .eq("workspace_source_id",session.workspaceId).eq("user_source_id",session.userId)
          .in("legacy_id",[...new Set(candidates.map(row=>row.entryId))]));
        for (const row of candidates) {
          const entry = saved.find(entry=>entry.id === row.entryId);
          if (!entry || !matchesSavedVersion(row.value,entryVersion(entry))) continue;
          // The RPC checks this exact snapshot version under the ledger lock.
          // A newer publication cannot be discarded by this earlier read.
          const result = await client.rpc("tracking_pending_versions",{
            p_account:account,p_device:device,p_operation:"discard",p_rows:[],
            p_id:row.id,p_version:row.version,p_new_id:null,p_entry_id:null,
          });
          if (result.error && result.error.code !== "P0001") throw new TrackingError("Saved timer cleanup is temporarily unavailable.");
        }
        const latest = await client.rpc("tracking_pending_versions",{
          p_account:account,p_device:device,p_operation:"list",p_rows:[],
          p_id:null,p_version:null,p_new_id:null,p_entry_id:null,
        });
        if (latest.error || !latest.data || !Array.isArray(latest.data.versions) || !latest.data.versions.every(validSnapshot) || latest.data.claimed !== null) throw new TrackingError("Could not confirm saved timer cleanup.");
        return latest.data;
      }
    }
    return data;
  };
  return { call,pending,publish };
}
