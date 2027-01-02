"use client";
import * as React from "react";
import { baselineReadVersion, observeCurrent, observeEntries } from "@/lib/device-sync/local";
import { apiFetch } from "@/lib/api-fetch";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";
import { subscribeTrackingNotifications } from "@/lib/tracking-notifications";
import { validTrackingNotification } from "@/lib/tracking-notification";
import { validTrackingChanges, type TrackingChanges } from "@/lib/tracking-changes";
import { recordSyncDiagnostic } from "@/lib/sync-diagnostics";

export function useTrackingChanges(options: {
  enabled: boolean; account: string; from?: string; to?: string; timeZone: string;
  generation: React.RefObject<number>; revision: React.RefObject<string | null>;
  apply: (data: TrackingChanges) => void; reset: () => void; checked?: () => void;
}) {
  const latest = React.useRef(options); latest.current = options;
  const [state, setState] = React.useState<"checking" | "current" | "offline" | "error">("checking");
  React.useEffect(() => {
    if (!options.enabled || !options.account || !options.from || !options.to) { setState("checking"); return; }
    let disposed = false, inflight = false, dirty = false, pushConnected = false, failures = 0;
    let pushUnavailableSince = Date.now();
    const recoveryDelay = () => pushConnected ? 60000 : Date.now() - pushUnavailableSince < 60000 ? 5000 : Date.now() - pushUnavailableSince < 300000 ? 10000 : 30000;
    let target: string | undefined, unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | undefined;
    const active = () => document.visibilityState !== "hidden" && navigator.onLine && deepLogFrontendHost().isTrackingVisible?.() !== false;
    const disconnect = () => { unsubscribe?.(); unsubscribe = undefined; pushConnected = false; };
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!disposed) timer = setTimeout(() => void read(), delay);
    };
    const requestCheck = (delay = 100) => { if (inflight) dirty = true; else schedule(delay); };
    const connect = () => {
      if (unsubscribe || disposed || !active()) return;
      unsubscribe = subscribeTrackingNotifications(event => {
        if (disposed || !validTrackingNotification(event)) return;
        const wasConnected = pushConnected;
        if (event.state) pushConnected = event.state === "connected";
        if (pushConnected) pushUnavailableSince = Date.now();
        else if (wasConnected) pushUnavailableSince = Date.now();
        if (event.state === "closed") { unsubscribe?.(); unsubscribe = undefined; }
        if (event.revision) {
          const cursor = latest.current.revision.current;
          if (cursor === null || BigInt(event.revision) > BigInt(cursor)) {
            if (!target || BigInt(event.revision) > BigInt(target)) target = event.revision;
            requestCheck();
          }
        }
        if (pushConnected && !wasConnected) requestCheck();
        else if (event.state === "closed" || event.state === "degraded") requestCheck(5000);
      });
    };
    const read = async () => {
      if (disposed || inflight) return;
      if (!active()) { disconnect(); if (!navigator.onLine) setState("offline"); schedule(1000); return; }
      inflight = true; dirty = false; controller = new AbortController();
      const signal = controller.signal;
      const generation = latest.current.generation.current;
      let after = latest.current.revision.current;
      const current = () => !disposed && !signal.aborted && generation === latest.current.generation.current && after === latest.current.revision.current;
      try {
        connect();
        setState(previous => previous === "current" ? previous : "checking");
        let remote = target; target = undefined;
        if (!remote || after !== null && BigInt(remote) <= BigInt(after)) {
          const response = await apiFetch("/api/tracking/revision", { cache: "no-store", signal });
          if (!response.ok) throw Error("Revision check unavailable");
          const data = await response.json();
          if (typeof data.revision !== "string" || !/^\d{1,18}$/.test(data.revision)) throw Error("Invalid revision");
          remote = data.revision;
          if (!current()) { dirty = true; return; }
        }
        // Only changed revisions download entry contents. Bound each drain so
        // continuous foreign writes cannot monopolize the main thread.
        let more = after === null || remote !== after;
        for (let batch = 0; more && batch < 10; batch++) {
          const params = new URLSearchParams({ from_date: options.from!, to_date: options.to!, timezone: options.timeZone, ...(after !== null ? { after } : {}) });
          const readVersion = baselineReadVersion();
          const response = await apiFetch(`/api/tracking/changes?${params}`, { cache: "no-store", signal });
          if (!response.ok) throw Error("Changes unavailable");
          const data: TrackingChanges = await response.json();
          if (!validTrackingChanges(data)) throw Error("Invalid changes");
          if (!current()) { dirty = true; return; }
          if (data.reset) { latest.current.revision.current = null; latest.current.reset(); dirty = true; return; }
          if (after !== null && BigInt(data.revision) < BigInt(after)) throw Error("Out of order changes");
          if (data.hasMoreChanges && data.revision === after) throw Error("Non-advancing changes");
          // Live updates bypass the /time-entries read path. Advance the saved
          // comparison times only for accepted batches, never pending drafts.
          observeEntries(data.timeEntries, readVersion);
          if (!data.hasMoreChanges) observeCurrent(data.current, readVersion);
          latest.current.apply(data);
          latest.current.revision.current = data.revision; after = data.revision;
          more = data.hasMoreChanges;
          if (data.timeEntries.length || data.removed.length || data.projects || data.tags) recordSyncDiagnostic({ event: "tracking.changes-applied", fields: { changed: data.timeEntries.length, removed: data.removed.length, more } });
        }
        if (more) dirty = true;
        latest.current.checked?.(); setState("current"); failures = 0;
      } catch {
        if (!disposed && !signal.aborted) { setState(navigator.onLine ? "error" : "offline"); failures++; }
      } finally {
        inflight = false;
        if (!disposed) schedule(dirty ? 100 : failures ? Math.min(60000, 5000 * 2 ** Math.min(failures - 1, 4)) : recoveryDelay());
      }
    };
    const wake = () => {
      if (!active()) { disconnect(); controller?.abort(); schedule(1000); return; }
      requestCheck(0);
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) wake();
    };
    window.addEventListener("pageshow", restore);
    window.addEventListener("focus", wake); window.addEventListener("online", wake); window.addEventListener("offline", wake);
    document.addEventListener("visibilitychange", wake); window.addEventListener("deeplog-tracking-saved", wake);
    const stopVisibility = deepLogFrontendHost().subscribeTrackingVisibility?.(wake);
    schedule(0);
    return () => {
      window.removeEventListener("pageshow", restore);
      stopVisibility?.();
      disposed = true; clearTimeout(timer); controller?.abort(); disconnect();
      window.removeEventListener("focus", wake); window.removeEventListener("online", wake); window.removeEventListener("offline", wake);
      document.removeEventListener("visibilitychange", wake); window.removeEventListener("deeplog-tracking-saved", wake);
    };
  }, [options.enabled, options.account, options.from, options.to, options.timeZone]);
  return state;
}
