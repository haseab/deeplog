"use client";
import {useEffect,useState} from "react";
import {Check,ChevronDown,Monitor,RefreshCw,Smartphone,Cloud} from "lucide-react";
import {apiFetch} from "@/lib/api-fetch";
import {Button} from "./ui/button";
type Exchange = {id:number;device_id:string;surface:"website"|"bb";form_factor:"desktop"|"mobile";at:string;uploaded:number;downloaded:number;revision:number;acknowledged_revision:number;last_upload_at?:string};
const name = (device:Exchange) => `${device.surface==="bb"?"BB":"DeepLog"} on ${device.form_factor}`;
function relativeTime(value:string) {
 const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(value))/60000));
 if(!Number.isFinite(minutes))return "Not checked yet";
 if(minutes<1)return "Just now";
 if(minutes<60)return `${minutes} min ago`;
 if(minutes<1440)return `${Math.floor(minutes/60)} hr ago`;
 return new Date(value).toLocaleDateString(undefined,{month:"short",day:"numeric"});
}
export function RecentTimerSyncSettings() {
 const [events,setEvents]=useState<Exchange[]>([]),[devices,setDevices]=useState<Exchange[]>([]),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError("");
  void apiFetch("/api/tracking/recent-timers",{signal:controller.signal,headers:{"x-deeplog-backend":"deeplog"}}).then(async response=>{
   if(!response.ok)throw Error("Couldn’t check sync. Try again when you’re connected.");
   const data=await response.json();if(!Array.isArray(data.events)||!Array.isArray(data.devices))throw Error("Couldn’t read sync status. Please try again.");
   if(!controller.signal.aborted){setEvents(data.events);setDevices(data.devices);}
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[refresh]);
 let deviceId:string|null=null,localStatus:{state?:string;pending?:number}={};
 try {deviceId=localStorage.getItem("deeplog_recent_device_v1");const account=localStorage.getItem("deeplog_recent_active_account");localStatus=JSON.parse(localStorage.getItem(`deeplog_recent_sync_status:${account}`)||"{}");}catch{/* Optional browser storage. */}
 const latest=Math.max(0,...devices.map(device=>device.revision));
 const current=devices.find(device=>device.device_id===deviceId);
 const ordered=[...devices].sort((a,b)=>Number(b.device_id===deviceId)-Number(a.device_id===deviceId));
 const waiting=localStatus.state==="waiting";
 const synced=!!current && current.acknowledged_revision>=latest && !waiting && !error;
 const count=current?.downloaded ?? Math.max(0,...devices.map(device=>device.downloaded));
 return <section className="space-y-6" aria-label="Recent timer sync">
  <header className="flex items-start justify-between gap-4">
   <div><h3 className="text-lg font-semibold tracking-tight">Recent timers</h3><p className="mt-1 text-sm leading-6 text-muted-foreground">Your timer history, across all your devices.</p></div>
   <Button variant="ghost" size="icon" aria-label="Refresh sync history" title="Refresh sync history" disabled={loading} onClick={()=>setRefresh(n=>n+1)} className="size-9 shrink-0 rounded-full"><RefreshCw aria-hidden="true" className={`size-4 ${loading?"animate-spin":""}`} /></Button>
  </header>
  {error && <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>}
  <div className="rounded-2xl border bg-muted/20 p-4" role="status">
   <div className="flex items-center gap-3">
    <span className={`flex size-10 shrink-0 items-center justify-center rounded-full ${synced?"bg-emerald-500/10 text-emerald-600 dark:text-emerald-400":"bg-muted text-muted-foreground"}`}>{synced?<Check aria-hidden="true" className="size-5"/>:<Cloud aria-hidden="true" className="size-5"/>}</span>
    <div className="min-w-0"><p className="text-sm font-medium">{error?"Sync status unavailable":loading&&!devices.length?"Checking your devices…":waiting?"Waiting for a connection":synced?"You’re up to date":devices.length?"Syncing across devices":"Ready to sync"}</p><p className="mt-0.5 text-xs leading-5 text-muted-foreground">{error?"Your saved timers are still available.":waiting?`${localStatus.pending ?? 0} changes will sync automatically.`:devices.length?`${count.toLocaleString()} recent timers · ${devices.length} ${devices.length===1?"device":"devices"}`:"Open DeepLog on another device to share your history."}</p></div>
   </div>
  </div>
  {ordered.length>0 && <div><h4 className="mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">Your devices</h4><ul className="divide-y rounded-xl border px-4">{ordered.map(device=>{
   const Icon=device.form_factor==="mobile"?Smartphone:Monitor;
   const confirmed=device.acknowledged_revision>=latest;
   return <li key={device.device_id} className="flex items-start gap-3 py-4">
    <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground"/>
    <div className="min-w-0 flex-1"><p className="text-sm font-medium">{name(device)}</p><p className="mt-1 text-xs text-muted-foreground">{device.device_id===deviceId?"This device · ":""}<time dateTime={device.at} title={new Date(device.at).toLocaleString()}>{relativeTime(device.at)}</time></p></div>
    <span className={`mt-0.5 shrink-0 text-xs ${confirmed?"text-emerald-600 dark:text-emerald-400":"text-muted-foreground"}`}>{confirmed?"Up to date":"Updating"}</span>
   </li>;
  })}</ul></div>}
  <p className="text-xs leading-5 text-muted-foreground">Changes sync in the background. Your recent timers stay available offline.</p>
  {(devices.length>0||events.length>0) && <details className="group border-t pt-4">
   <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">Sync details<ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180"/></summary>
   <div className="space-y-5 pt-3 text-xs text-muted-foreground">
    <p className="leading-5">Confirmation arrives on the device’s next exchange, usually within a minute. Timer descriptions are never included in these logs.</p>
    {devices.map(device=><div key={device.device_id} className="space-y-1.5"><p className="font-medium text-foreground">{name(device)} <span className="font-mono font-normal text-muted-foreground">{device.device_id.slice(0,6)}</span></p><p>{device.downloaded.toLocaleString()} timers received · {device.uploaded.toLocaleString()} changes uploaded</p><p>Revision {device.revision} · confirmed {device.acknowledged_revision}</p><p>Last checked {new Date(device.at).toLocaleString()}</p>{device.last_upload_at&&<p>Last upload {new Date(device.last_upload_at).toLocaleString()}</p>}</div>)}
    {events.length>0&&<div className="space-y-2 border-t pt-4"><p className="font-medium text-foreground">Recent exchanges</p>{events.slice(0,15).map(event=><div key={event.id} className="flex justify-between gap-3 leading-5"><span>{name(event)}<br/><time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time></span><span className="shrink-0 text-right font-mono">↑ {event.uploaded} · ↓ {event.downloaded}<br/>rev {event.revision}</span></div>)}</div>}
   </div>
  </details>}
 </section>;
}
