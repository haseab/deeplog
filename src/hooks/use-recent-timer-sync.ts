"use client";
import { useEffect } from "react";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";
import { apiFetch } from "@/lib/api-fetch";
import { getRecentTimers, observeRecentTimerChanges, replaceRecentTimers } from "@/lib/recent-timers-cache";
import { replayRecentTimerOperations, validRecentTimer, type RecentTimerOperation } from "@/lib/recent-timer-sync";

/** One debounced background exchange. No timer interaction waits for this hook. */
export function useRecentTimerSync(account: string) {
  useEffect(() => {
    if (!account) return;
    let deviceId = localStorage.getItem("deeplog_recent_device_v1");
    if (!deviceId) { deviceId=crypto.randomUUID();localStorage.setItem("deeplog_recent_device_v1",deviceId); }
    const device={id:deviceId,surface:deepLogFrontendHost().recentTimerSurface ?? "website",form:window.matchMedia?.("(max-width: 767px)").matches ? "mobile" : "desktop"};
    const key = `deeplog_recent_sync_v1:${account}`;
    let stopped = false, busy = false, timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const controller = new AbortController();
    const prefix = `${key}:operation:`;
    // Each operation has its own durable key so two tabs cannot overwrite one another's queue.
    const read = (): RecentTimerOperation[] => {
      const ops: RecentTimerOperation[] = [];
      for (let i=0;i<localStorage.length;i++) {
        const name=localStorage.key(i);
        if (!name?.startsWith(prefix)) continue;
        try { const op=JSON.parse(localStorage.getItem(name) || "null"); if(op && typeof op.id === "string" && validRecentTimer(op.timer)) ops.push(op); } catch { /* ignore malformed local data */ }
      }
      try { ops.push(...JSON.parse(localStorage.getItem(`${key}:import`) || "[]")); } catch { /* no import */ }
      return ops.sort((a,b) => ((a as RecentTimerOperation & {at:number}).at ?? 0)-((b as RecentTimerOperation & {at:number}).at ?? 0));
    };
    const enqueue = (change: Omit<RecentTimerOperation,"id">) => {
      if (!validRecentTimer(change.timer)) return;
      const op={...change,id:crypto.randomUUID(),at:Date.now()};
      localStorage.setItem(prefix+op.id,JSON.stringify(op));
    };
    // Legacy unscoped history belongs to the first account that claims it.
    const legacy = !localStorage.getItem("deeplog_recent_active_account") ? getRecentTimers() : [];
    localStorage.setItem("deeplog_recent_active_account",account);
    if (!localStorage.getItem(`${key}:imported`)) {
      localStorage.setItem(`${key}:import`,JSON.stringify([...legacy,...getRecentTimers()].filter(validRecentTimer).map(timer => ({kind:"seed",timer,id:crypto.randomUUID(),at:Date.now()}))));
      if(legacy.length) replaceRecentTimers(legacy);
      localStorage.setItem(`${key}:imported`,"1");
    }
    function schedule(delay = 1500) {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(() => void sync(),delay);
    }
    async function sync() {
      if (stopped || busy || !navigator.onLine || document.visibilityState === "hidden") return;
      busy = true;
      let ack=0;
      try { ack=JSON.parse(localStorage.getItem(`deeplog_recent_sync_status:${account}`) || "{}").revision ?? 0; } catch { /* no receipt */ }
      const sent = read().slice(0,100), sentIds = new Set(sent.map(op => op.id));
      try {
        const response = await apiFetch("/api/tracking/recent-timers",{
          method:"POST",signal:controller.signal,
          headers:{"Content-Type":"application/json","x-deeplog-backend":"deeplog","x-toggl-session-token":localStorage.getItem("toggl_session_token") || ""},
          body:JSON.stringify({account,operations:sent,device,ack}),
        });
        if (!response.ok) throw Error("recent_sync_unavailable");
        const data = await response.json();
        if (stopped || localStorage.getItem("deeplog_recent_active_account") !== account) return;
        if (!Array.isArray(data.timers) || !data.timers.every(validRecentTimer)) throw Error("invalid_recent_sync");
        const pending = read().filter(op => !sentIds.has(op.id));
        const imports = JSON.parse(localStorage.getItem(`${key}:import`) || "[]") as RecentTimerOperation[];
        localStorage.setItem(`${key}:import`,JSON.stringify(imports.filter(op => !sentIds.has(op.id))));
        for(const id of sentIds) localStorage.removeItem(prefix+id);
        replaceRecentTimers(replayRecentTimerOperations(data.timers,pending));
        localStorage.setItem(`deeplog_recent_sync_status:${account}`,JSON.stringify({at:Date.now(),state:"synced",...data.diagnostic}));
        failures = 0;
        schedule(pending.length ? 1500 : 60000);
      } catch {
        if (!stopped) { localStorage.setItem(`deeplog_recent_sync_status:${account}`,JSON.stringify({at:Date.now(),state:"waiting",pending:read().length,revision:ack})); failures++; schedule(Math.min(60000,3000 * 2 ** Math.min(failures,4))); }
      } finally { busy = false; }
    }
    observeRecentTimerChanges(change => {
      try { enqueue(change); schedule(); }
      catch { /* Suggestions must never block an entry write. */ }
    });
    const wake = () => { if (document.visibilityState !== "hidden") schedule(0); };
    window.addEventListener("online",wake);
    document.addEventListener("visibilitychange",wake);
    schedule(0);
    return () => {
      stopped = true; controller.abort(); clearTimeout(timer); observeRecentTimerChanges();
      window.removeEventListener("online",wake); document.removeEventListener("visibilitychange",wake);
    };
  },[account]);
}
