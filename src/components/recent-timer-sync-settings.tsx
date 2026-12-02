"use client";
import {useEffect,useState} from "react";
import {apiFetch} from "@/lib/api-fetch";
import {Button} from "./ui/button";
type Event = {id:number;device_id:string;surface:"website"|"bb";form_factor:"desktop"|"mobile";at:string;uploaded:number;downloaded:number;revision:number;acknowledged_revision:number;last_upload_at?:string};
export function RecentTimerSyncSettings() {
 const [events,setEvents]=useState<Event[]>([]),[devices,setDevices]=useState<Event[]>([]),[error,setError]=useState(""),[loading,setLoading]=useState(false);
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError("");
  void apiFetch("/api/tracking/recent-timers",{signal:controller.signal,headers:{"x-deeplog-backend":"deeplog"}}).then(async response=>{
   if(!response.ok)throw Error("Sync history is unavailable. Check your connection and try again.");
   const data=await response.json();if(!Array.isArray(data.events))throw Error("Invalid sync history.");
   if(!controller.signal.aborted){setEvents(data.events);setDevices(data.devices ?? []);}
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[refresh]);
 const deviceId=typeof localStorage!=="undefined"?localStorage.getItem("deeplog_recent_device_v1"):null;
 let localStatus: {state?:string;pending?:number;at?:number} = {};
 try { const account=localStorage.getItem("deeplog_recent_active_account");localStatus=JSON.parse(localStorage.getItem(`deeplog_recent_sync_status:${account}`) || "{}"); } catch { /* no local status */ }
 const latest=devices;
 const latestUpload=Math.max(0,...devices.map(event=>event.revision));
 return <section className="space-y-4">
  <div><h3 className="text-xl font-semibold">Recent timer sync</h3><p className="mt-2 text-sm text-muted-foreground">Recent timers stay available offline and sync in the background. Open DeepLog on each device to upload its existing history.</p></div>
  <Button variant="outline" disabled={loading} onClick={()=>setRefresh(n=>n+1)}>{loading?"Loading…":"Refresh sync history"}</Button>
  {localStatus.state==="waiting" && <p role="status" className="text-sm">This device is waiting to sync {localStatus.pending ?? 0} local changes. It retries automatically when connected.</p>}
  {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  {!loading && !error && !events.length && <p className="text-sm">No device has synced yet. Reload DeepLog on your desktop and phone after pending saves finish.</p>}
  {latest.map(event=><div key={event.device_id} className="rounded-lg border p-3 text-sm space-y-1">
   <p className="font-medium">{event.surface==="bb"?"BB":"DeepLog website"} · {event.form_factor} · {event.device_id.slice(0,6)}{event.device_id===deviceId?" (this device)":""}</p>
   <p>Last exchange: {new Date(event.at).toLocaleString()}</p>
   <p>{event.downloaded} recent timers received · revision {event.revision}</p>
   <p>{event.acknowledged_revision>=latestUpload?"Confirmed the latest recorded upload":"Awaiting confirmation of the latest upload"} · confirmed revision {event.acknowledged_revision}</p>
   <p>{event.uploaded} changes uploaded{event.last_upload_at?` · last upload ${new Date(event.last_upload_at).toLocaleString()}`:""}</p>
  </div>)}
  {events.length>0 && <div className="space-y-2"><h4 className="font-medium">Recent exchanges</h4>{events.slice(0,15).map(event=><p key={event.id} className="text-xs text-muted-foreground">{new Date(event.at).toLocaleString()} · {event.surface} {event.form_factor} {event.device_id.slice(0,6)} · {event.uploaded} changes uploaded · {event.downloaded} timers received · revision {event.revision}</p>)}</div>}
  <p className="text-xs text-muted-foreground">History records counts, random device labels and timestamps. Timer descriptions are excluded. A confirmed revision means the device applied that database snapshot to its local recent timers. Confirmation arrives on its next exchange, usually within a minute; it does not prove a suggestion was displayed.</p>
 </section>;
}
