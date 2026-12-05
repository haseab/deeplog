"use client";
import * as React from "react";
import type { TimeEntry } from "@/types";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { baseline, captureProtection, localProtections, resolveLocal, syncDevice, syncWriter, selectBaselineAccount, PROTECTIONS_DIRTY } from "@/lib/device-sync/local";
import { entryVersion, type ProtectedVersion, type SharedProtection } from "@/lib/device-sync/model";
import { synchronizeProtections, sharedPendingVersions, claimPendingVersion, discardPendingVersion, PROTECTIONS_CHANGED, setProtectionAccount, sharedProtections, protectionLedger } from "@/lib/device-sync/transport";

export function useDeviceProtections(account: string, entries: TimeEntry[], statuses: Map<number,string>, encode: (entry: TimeEntry) => string, release?: (id:number) => void) {
  const [versions,setVersions]=React.useState<ProtectedVersion[]>([]);
  const [remoteVersions,setRemoteVersions]=React.useState<ProtectedVersion[]>([]);
  const [remote,setRemote]=React.useState<SharedProtection[]>([]);
  const [waitingFor,setWaitingFor]=React.useState(0);
  const [error,setError]=React.useState("");
  const [busy,setBusy]=React.useState(false);
  const [checking,setChecking]=React.useState(false);
  const checkingRef=React.useRef(false);
  const seen=React.useRef(new Map<number,string>());
  const live=React.useRef({account,encode,release});live.current={account,encode,release};
  const namespace=account?`${browserTrackingBackend()}:${account}`:"";
  React.useLayoutEffect(()=>{setProtectionAccount(account);selectBaselineAccount(namespace);seen.current.clear();setRemoteVersions([]);setRemote([]);},[account,namespace]);
  const refresh=React.useCallback(()=>{
    if(!namespace){setVersions([]);setRemote([]);setRemoteVersions([]);setWaitingFor(0);return;}
    try {
      setVersions(localProtections(namespace).filter(row=>row.state==="active"));
      setRemoteVersions(sharedPendingVersions().filter(row=>row.device!==syncDevice()||!localProtections(namespace).some(local=>local.id===row.id&&local.state==="active")));
      setRemote(sharedProtections().filter(row=>row.device!==syncDevice()));
      const ledger=protectionLedger();
      setWaitingFor(ledger?.versions.some(row=>row.state==="resolved")?ledger.devices.filter(d=>d.id!==syncDevice()&&!d.acknowledged).length:0);
    }catch(e){setError(e instanceof Error?e.message:"Could not read pending timers.");}
  },[namespace]);
  React.useLayoutEffect(()=>{
    if(!namespace)return;
    try {
      const active=new Set<number>();
      for(const [id,status] of statuses) {
        if(!["pending","syncing","error"].includes(status))continue;
        active.add(id);
        const entry=entries.find(e=>e.id===id);
        const signature=JSON.stringify(entry??null);
        if(seen.current.get(id)===signature)continue;
        const previous=localProtections(namespace).find(d=>d.state==="active"&&d.device===syncDevice()&&d.writer===syncWriter()&&d.entryId===id);
        if(entry)captureProtection(namespace,id,entryVersion({...entry,description:live.current.encode(entry)}),previous?.base??baseline(id));
        else if(baseline(id))captureProtection(namespace,id,null,baseline(id));
        seen.current.set(id,signature);
      }
      for(const [id] of seen.current)if(!active.has(id)) {
        for(const row of localProtections(namespace))if(row.entryId===id&&row.device===syncDevice()&&row.writer===syncWriter()&&row.state==="active")resolveLocal(namespace,row);
        seen.current.delete(id);
      }
      refresh();
    }catch(e){setError("Pending timer could not be saved locally. Keep this page open. "+(e instanceof Error?e.message:""));}
  },[entries,statuses,namespace,refresh]);
  React.useEffect(()=>{
    if(!account)return;
    let disposed=false,inflight=false,queued=false;
    const run=async()=>{
      if(disposed||!navigator.onLine||document.visibilityState==="hidden")return;
      if(inflight){queued=true;return;}
      inflight=true;
      try{await synchronizeProtections();if(!disposed){setError("");refresh();}}
      catch(e){if(!disposed)setError(e instanceof Error?e.message:"Timer protection could not sync.");}
      finally{inflight=false;if(queued&&!disposed){queued=false;queueMicrotask(()=>void run());}}
    };
    const changed=()=>refresh();
    const settled=(event:Event)=>{const id=(event as CustomEvent<{entryId:number}>).detail.entryId;seen.current.delete(id);live.current.release?.(id);refresh();};
    const visible=()=>{if(document.visibilityState==="visible")void run();};
    const localChanged=()=>{refresh();visible();};
    const timer=setInterval(()=>void run(),10000);
    window.addEventListener("deeplog-protection-settled",settled);window.addEventListener(PROTECTIONS_CHANGED,changed);window.addEventListener(PROTECTIONS_DIRTY,localChanged);
    window.addEventListener("online",visible);window.addEventListener("focus",visible);window.addEventListener("storage",changed);
    document.addEventListener("visibilitychange",visible);refresh();void run();
    return()=>{disposed=true;clearInterval(timer);window.removeEventListener("deeplog-protection-settled",settled);window.removeEventListener(PROTECTIONS_CHANGED,changed);window.removeEventListener(PROTECTIONS_DIRTY,localChanged);window.removeEventListener("online",visible);window.removeEventListener("focus",visible);window.removeEventListener("storage",changed);document.removeEventListener("visibilitychange",visible);};
  },[account,refresh]);
  const resolve=async(row:ProtectedVersion)=>{
    setBusy(true);
    try {
      const current=localProtections(namespace).find(d=>d.id===row.id&&d.state==="active");
      if(!current||current.version!==row.version)throw new Error("This local timer changed. Review it again before discarding.");
      // Discard is local and immediate, including offline. Only a content-free
      // release message remains until the server acknowledges it.
      resolveLocal(namespace,current);seen.current.delete(row.entryId);live.current.release?.(row.entryId);refresh();setError("");
      try{await synchronizeProtections();}catch{setError("Local changes discarded. Other devices will stay protected until the discard can sync.");}
    }catch(e){setError(e instanceof Error?e.message:"Could not discard this local timer.");throw e;}
    finally{setBusy(false);}
  };
  const discardSaved=async(id:string)=>{
    const row=localProtections(namespace).find(d=>d.id===id);
    if(row)resolveLocal(namespace,row);
    refresh();
    try{await synchronizeProtections();}catch{ /* Content is already deleted locally; the release will retry when connected. */ }
  };
  const checkSync=async()=>{
    if(checkingRef.current||!account)return;
    checkingRef.current=true;setChecking(true);
    try{await synchronizeProtections();setError("");refresh();}
    catch(e){setError(e instanceof Error?e.message:"Could not check device sync.");}
    finally{checkingRef.current=false;setChecking(false);}
  };
  return {account,versions,remote,remoteVersions,claim:claimPendingVersion,resolveRemote:discardPendingVersion,waitingFor,error,busy,resolve,discardSaved,checkSync,checking,device:account?syncDevice():""};
}
