"use client";
import { onAppBackground } from "@/lib/app-background";
import { recoverOperations } from "@/lib/device-sync/recover-operations";
import * as React from "react";
import { connectionLost } from "@/lib/offline-writes";
import { observeDeviceAcknowledgements } from "@/lib/device-sync/acknowledged-writes";
import { observeEditOwner, recoverWithOwnerLock, restoredCopies } from "@/lib/device-sync/edit-owner";
import { canCheckEdit, reconcileEdit } from "@/lib/device-sync/reconcile-edit";
import { resumeActions } from "@/lib/device-sync/action-journal";
import { auditTimer } from "@/lib/timer-audit";
import type { SyncStatus, TimeEntry } from "@/types";
import { entrySaveFeedback, clearSaveFeedback } from "@/lib/save-feedback";
import { changedFields, savedIntent } from "@/lib/device-sync/saved-version";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { forgetFailedEdit, isFailedEdit, rememberFailedEdit, journalDamaged, baseline, captureProtection, localProtections, resolveLocal, syncDevice, syncWriter, selectBaselineAccount, PROTECTIONS_DIRTY } from "@/lib/device-sync/local";
import { entryVersion, type ProtectedVersion, type SharedProtection } from "@/lib/device-sync/model";
import { choosePendingBatch, flushPendingProtections, synchronizeProtections, sharedPendingVersions, claimPendingVersion, discardPendingVersion, PROTECTIONS_CHANGED, setProtectionAccount, sharedProtections, protectionLedger } from "@/lib/device-sync/transport";

export function useDeviceProtections(account: string, entries: TimeEntry[], statuses: Map<number,SyncStatus>, encode: (entry: TimeEntry) => string, release?: (id:number) => void, hasDependents?: (id:number) => boolean, creationKey?: (id:number) => string|undefined) {
  const [versions,setVersions]=React.useState<ProtectedVersion[]>([]);
  const [remoteVersions,setRemoteVersions]=React.useState<ProtectedVersion[]>([]);
  const [remote,setRemote]=React.useState<SharedProtection[]>([]);
  const [waitingFor,setWaitingFor]=React.useState(0);
  const [unavailable,setUnavailable]=React.useState(true);
  const [error,setError]=React.useState("");
  const [busy,setBusy]=React.useState(false);
  const [checking,setChecking]=React.useState(false);
  const checkingRef=React.useRef(false);
  const seen=React.useRef(new Map<number,{signature:string;rendered?:ReturnType<typeof entryVersion>}>());
  const published=React.useRef(new Map<string,string>());
  const live=React.useRef({account,encode,release,statuses,hasDependents,creationKey});live.current={account,encode,release,statuses,hasDependents,creationKey};
  const namespace=account?`${browserTrackingBackend()}:${account}`:"";
  React.useLayoutEffect(()=>{setUnavailable(true);setProtectionAccount(account);selectBaselineAccount(namespace);seen.current.clear();setRemoteVersions([]);setRemote([]);published.current.clear();},[account,namespace]);
  const refresh=React.useCallback(()=>{
    if(!namespace){setVersions([]);setRemote([]);setRemoteVersions([]);setWaitingFor(0);return;}
    try {
      // Unchanged polling results must not schedule a render of the tracker.
      const publish=<T,>(key:string,value:T,set:React.Dispatch<React.SetStateAction<T>>)=>{
        const signature=namespace+JSON.stringify(value);
        if(published.current.get(key)===signature)return;
        published.current.set(key,signature);set(value);
      };
      const local=localProtections(namespace);
      if(journalDamaged(namespace))setError("A damaged pending timer was retained for recovery. Other timers can still sync.");
      const ledger=protectionLedger();
      publish("local",local.filter(row=>row.state==="active"),setVersions);
      // A stale full-copy response can outlive local settlement and its later
      // ledger acknowledgement. Neither may resurrect an already resolved copy.
      publish("copies",sharedPendingVersions().filter(row=>
        !local.some(copy=>copy.id===row.id&&(copy.state==="active"||copy.version>=row.version))&&
        !ledger?.versions.some(copy=>copy.id===row.id&&copy.state==="resolved"&&copy.version>=row.version)
      ),setRemoteVersions);
      publish("remote",sharedProtections().filter(row=>row.device!==syncDevice()),setRemote);
      publish("waiting",ledger?.versions.some(row=>row.state==="resolved")?ledger.devices.filter(d=>d.id!==syncDevice()&&!d.acknowledged).length:0,setWaitingFor);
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
        // Recovery owns a frozen journal already. Its temporary start and
        // predecessor stop must never become independent user edits.
        if (entry?.recoverySaving) {
          seen.current.delete(id);
          continue;
        }
        const signature=JSON.stringify(entry??null);
        if(seen.current.get(id)?.signature===signature)continue;
        const previous=localProtections(namespace).find(d=>d.state==="active"&&d.device===syncDevice()&&d.writer===syncWriter()&&d.entryId===id&&!d.queuedWrite);
        const rendered=entry?entryVersion({...entry,description:live.current.encode(entry)}):undefined;
        if(rendered)captureProtection(namespace,id,rendered,previous?.base??baseline(id),seen.current.get(id)?.rendered,live.current.creationKey?.(id));
        else if(baseline(id))captureProtection(namespace,id,null,baseline(id));
        seen.current.set(id,{signature,rendered});
      }
      for(const [id] of seen.current)if(!active.has(id)) {
        for(const row of localProtections(namespace))if(row.entryId===id&&row.device===syncDevice()&&row.writer===syncWriter()&&!row.queuedWrite&&row.state==="active")resolveLocal(namespace,row);
        seen.current.delete(id);
      }
      // Earlier multi-entry saves could leave a neighbor journal without an
      // in-memory owner. Only a full saved-content match can retire that copy.
      // Pending and failed writes, deletions and uncertain creations stay kept.
      for (const row of localProtections(namespace)) {
        const feedback = entrySaveFeedback(row.entryId);
        const released = feedback?.code === "DEEPLOG_PROTECTION_RELEASED";
        if (namespace.startsWith("deeplog:") && row.writer === syncWriter() && canCheckEdit(namespace, row)) {
          const status = statuses.get(row.entryId);
          const rendered = seen.current.get(row.entryId)?.rendered;
          if (status === "error" && rendered && savedIntent(row.base, row.value, rendered) &&
              feedback?.code !== "DEEPLOG_OLDER_EDIT" &&
              !(feedback?.status && feedback.status >= 400 && feedback.status < 500 && ![408,409].includes(feedback.status))) {
            rememberFailedEdit(namespace, row);
          } else if (status) forgetFailedEdit(namespace, row.id);
        }
        if (row.queuedWrite || row.state !== "active" || row.device !== syncDevice() ||
            ["pending", "syncing", ...(released?[]:["error"])].includes(statuses.get(row.entryId) ?? "")) continue;
        const saved = baseline(row.entryId);
        if (saved && savedIntent(row.base,row.value, saved)) {
          auditTimer("reconciled", row.entryId, { protectionId: row.id, protectionVersion: row.version, reason: "saved-match" });
          resolveLocal(namespace, row);
          if(released){clearSaveFeedback(row.entryId);seen.current.delete(row.entryId);live.current.release?.(row.entryId);}
        }
      }
      refresh();
    }catch(e){setError("Pending timer could not be saved locally. Keep this page open. "+(e instanceof Error?e.message:""));}
  },[entries,statuses,namespace,refresh]);
  // Keep the row in its ordinary saving state until the first comparison
  // finishes. A later edit has a different version and needs a new decision.
  const [reviewed, setReviewed] = React.useState("");
  const candidates = React.useMemo(() => versions.filter(row => {
    const status = statuses.get(row.entryId);
    if (status && status !== "error") return false;
    if (row.device === syncDevice() && row.dispatched && row.createRequestId && !row.protectionInvalid) return true;
    return namespace.startsWith("deeplog:") && (status === "error" || isFailedEdit(namespace,row)) &&
      canCheckEdit(namespace,row);
  }), [namespace,versions,statuses]);
  const checkKey = candidates.map(row => row.id + ":" + row.version).join(",");
  const checkingEdits = React.useRef(checkKey);
  checkingEdits.current = checkKey;
  const displayStatuses = React.useMemo(() => {
    if (!checkKey || reviewed === checkKey || error || !navigator.onLine) return statuses;
    const next = new Map(statuses);
    for (const row of candidates) next.set(row.entryId, "syncing");
    return next;
  }, [statuses, checkKey, reviewed, error, candidates]);
  React.useEffect(()=>{
    if(!account)return;
    let disposed=false,inflight=false,queued=false;
    auditTimer("lifecycle", undefined, { reason: "mounted", online: navigator.onLine });
    const lifecycle=(event:Event)=>auditTimer("lifecycle", undefined, { reason: event.type==="visibilitychange" ? (document.visibilityState==="visible"?"visible":"hidden") : event.type, online: navigator.onLine });
    for (const event of ["online","offline","focus"]) window.addEventListener(event,lifecycle);
    document.addEventListener("visibilitychange",lifecycle);
    const controller = new AbortController();
    const submittedEdits = new Map<string,string>();
    let restored = new Map<string, ProtectedVersion>();
    if (namespace.startsWith("deeplog:")) {
      observeEditOwner(controller.signal);
      try { restored = restoredCopies(localProtections(namespace)); }
      catch { /* The sync worker reports unavailable storage. */ }
    }
    const checked = new Map<string, { until: number; delay: number }>();
    const run=async()=>{
      if(disposed||!navigator.onLine||document.visibilityState==="hidden")return;
      if(inflight){queued=true;return;}
      inflight=true;
      const checkingKey = checkingEdits.current;
      try{
        await synchronizeProtections(async confirmed=>{
          try {
            await recoverOperations(namespace,()=>!disposed && live.current.account===account,
            controller.signal,id=>{
              seen.current.delete(id);
              clearSaveFeedback(id);
              live.current.release?.(id);
            },confirmed,(row,request)=>{
              restored.set(row.id,row);
              submittedEdits.set(row.id,request);
            },id=>live.current.hasDependents?.(id) ?? false);
          } finally {
            await resumeActions(namespace,()=>!disposed && live.current.account===account,confirmed);
          }
        });
        if (!disposed && namespace.startsWith("deeplog:") && !journalDamaged(namespace)) {
          for (const row of localProtections(namespace)) {
            const original = restored.get(row.id);
            const marked = isFailedEdit(namespace, row);
            const legacy = original?.version === row.version && !marked && !live.current.statuses.has(row.entryId);
            const resumed = legacy || (marked && !live.current.statuses.has(row.entryId));
            const stillFailed = () => !disposed && live.current.account === account &&
              (resumed ? !live.current.statuses.has(row.entryId) : live.current.statuses.get(row.entryId) === "error");
            const rendered = seen.current.get(row.entryId)?.rendered;
            if (!stillFailed() || (!legacy && !canCheckEdit(namespace, row)) ||
                (!resumed && (!rendered || !savedIntent(row.base, row.value, rendered)))) continue;
            // Ledger changes can wake this worker several times per save.
            const key = row.id + ":" + row.version;
            const previous = checked.get(key);
            if (previous && previous.until > Date.now()) continue;
            const delay = Math.min(60000, previous ? previous.delay * 2 : 9000);
            checked.set(key, { until: Date.now() + delay, delay });
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
            const runCheck = () => reconcileEdit(namespace, row, stillFailed, signal,legacy?submittedEdits.get(row.id):undefined);
            const settled = legacy
              ? await recoverWithOwnerLock(namespace, original, runCheck)
              : await runCheck();
            if (settled && stillFailed()) {
              auditTimer("reconciled", row.entryId, { protectionId: row.id, protectionVersion: row.version, reason: "saved-match" });
              clearSaveFeedback(row.entryId);
              seen.current.delete(row.entryId);
              live.current.release?.(row.entryId);
            }
          }
          const active = new Set(checkingEdits.current.split(","));
          const remaining = localProtections(namespace);
          for (const row of restored.values()) {
            if (remaining.some(copy => copy.id === row.id && copy.version === row.version && copy.state === "active"))
              active.add(row.id + ":" + row.version);
            else restored.delete(row.id);
          }
          for (const key of checked.keys()) if (!active.has(key)) checked.delete(key);
        }
        if(!disposed){setUnavailable(false);setError("");refresh();}
      }
      catch(e){
        if (!disposed) {
          setUnavailable(connectionLost(e));
          if (!connectionLost(e)) setError(e instanceof Error ? e.message : "Timer protection could not sync.");
        }
      }
      finally{if(!disposed)setReviewed(checkingKey);inflight=false;if(queued&&!disposed){queued=false;queueMicrotask(()=>void run());}}
    };
    const changed=()=>refresh();
    const storageChanged=()=>{
      if(!disposed && live.current.account===account && namespace.startsWith("deeplog:"))
        observeDeviceAcknowledgements(namespace);
      refresh();
    };
    const settled=(event:Event)=>{const {entryId,queuedWrite}=(event as CustomEvent<{entryId:number;queuedWrite?:boolean}>).detail;if(!queuedWrite){seen.current.delete(entryId);live.current.release?.(entryId);}refresh();};
    const visible=()=>{if(document.visibilityState==="visible")void run();};
    const flush = () => {
      if (disposed || !navigator.onLine) return;
      // Failures leave the journal intact for the next foreground sync.
      void flushPendingProtections(namespace).catch(() => {
        if (!disposed) setUnavailable(true);
      });
    };
    const stopBackground = onAppBackground(flush);
    const localChanged=()=>{
      refresh();
      if (document.visibilityState === "hidden") flush();
      else visible();
    };
    const timer=setInterval(()=>void run(),10000);
    window.addEventListener("deeplog-protection-settled",settled);window.addEventListener(PROTECTIONS_CHANGED,changed);window.addEventListener(PROTECTIONS_DIRTY,localChanged);
    window.addEventListener("online",visible);window.addEventListener("focus",visible);window.addEventListener("storage",storageChanged);
    document.addEventListener("visibilitychange",visible);refresh();void run();
    return()=>{ stopBackground(); auditTimer("lifecycle", undefined, { reason: "disposed" }); for (const event of ["online","offline","focus"]) window.removeEventListener(event,lifecycle); document.removeEventListener("visibilitychange",lifecycle); disposed=true;controller.abort();clearInterval(timer);window.removeEventListener("deeplog-protection-settled",settled);window.removeEventListener(PROTECTIONS_CHANGED,changed);window.removeEventListener(PROTECTIONS_DIRTY,localChanged);window.removeEventListener("online",visible);window.removeEventListener("focus",visible);window.removeEventListener("storage",storageChanged);document.removeEventListener("visibilitychange",visible);};
  },[account,namespace,refresh]);
  React.useEffect(() => {
    if (checkKey) window.dispatchEvent(new Event(PROTECTIONS_DIRTY));
  }, [checkKey]);
  const resolve=async(row:ProtectedVersion)=>{
    setBusy(true);
    try {
      const current=localProtections(namespace).find(d=>d.id===row.id&&d.state==="active");
      if(!current||current.version!==row.version)throw new Error("This local timer changed. Review it again before discarding.");
      // Discard is local and immediate, including offline. Only a content-free
      // release message remains until the server acknowledges it.
      auditTimer("reconciled", current.entryId, { protectionId: current.id, protectionVersion: current.version, reason: "user-discard" });
      resolveLocal(namespace,current);seen.current.delete(row.entryId);live.current.release?.(row.entryId);refresh();setError("");
      // resolveLocal wakes the existing, coalescing sync worker. Do not run
      // another full ledger exchange for every alternative in one choice.
      // The durable release record remains available if the worker is offline.
    }catch(e){setError(e instanceof Error?e.message:"Could not discard this local timer.");throw e;}
    finally{setBusy(false);}
  };
  const cancelSplitPreview = React.useCallback((child: TimeEntry) => {
    if (!namespace || live.current.account !== account || child.id >= 0) return;
    // Removing the pending status normally settles every draft for this ID.
    // Detach first so an edited or uncertain child survives for review.
    if (!seen.current.delete(child.id)) return;
    try {
      const row = localProtections(namespace).find(item =>
        item.entryId === child.id && item.state === "active" && !item.queuedWrite &&
        item.device === syncDevice() && item.writer === syncWriter()
      );
      if (!row?.value || row.value.id !== child.id || row.base || row.dispatched ||
          row.creationUncertain || row.createRequestId || row.action || row.protectionInvalid) return;
      const preview = entryVersion({ ...child, description: live.current.encode(child) });
      if (changedFields(preview, row.value).length === 0) resolveLocal(namespace, row);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not clear the split preview.");
    }
  }, [account, namespace]);
  const discardSaved=async(id:string)=>{
    const row=localProtections(namespace).find(d=>d.id===id);
    if(row){auditTimer("reconciled", row.entryId, { protectionId: row.id, protectionVersion: row.version, reason: "write-acknowledged" });resolveLocal(namespace,row);}
    refresh();
    // resolveLocal already wakes the existing synchronization worker. The server
    // save is acknowledged; unrelated ledger work must not hold the entry queue.
  };
  const checkSync=async()=>{
    if(checkingRef.current||!account)return;
    checkingRef.current=true;setChecking(true);
    try{await synchronizeProtections();setError("");refresh();}
    catch(e){setError(e instanceof Error?e.message:"Could not check device sync.");}
    finally{checkingRef.current=false;setChecking(false);}
  };
  return {account,unavailable,cancelSplitPreview,displayStatuses,versions,remote,remoteVersions,chooseBatch:choosePendingBatch,claim:claimPendingVersion,resolveRemote:discardPendingVersion,waitingFor,error,busy,resolve,discardSaved,checkSync,checking,device:account?syncDevice():""};
}
