"use client";
import { useEffect, useRef } from "react";
import { activateRecentTimerAccount, clearRetiredRecentTimerSync, type RecentHistoryEntry } from "@/lib/recent-timers-cache";
import { backfillRecentSuggestions, BACKFILL_PAGE_DELAY } from "@/lib/recent-suggestion-backfill";

export function useLocalRecentTimers(account: string, enabled = true,
  decode?: (entry: RecentHistoryEntry) => RecentHistoryEntry) {
  const decoder = useRef(decode);
  decoder.current = decode;
  useEffect(() => {
    clearRetiredRecentTimerSync();
    activateRecentTimerAccount(account);
    if (!account || !enabled) return;
    let stopped = false, busy = false;
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController | undefined;
    const schedule = (delay: number) => { clearTimeout(timer); if (!stopped) timer = setTimeout(() => void run(), delay); };
    const run = async () => {
      if (stopped || busy || !navigator.onLine || document.visibilityState === "hidden") return;
      busy = true; request = new AbortController();
      const signal = request.signal;
      try {
        const page = () => backfillRecentSuggestions(account, signal, entry => decoder.current?.(entry) ?? entry);
        // Re-read the persisted cursor inside the cross-tab lock.
        const delay = navigator.locks?.request
          ? await navigator.locks.request(`deeplog-recent-history:${account}`, { ifAvailable: true }, lock => lock ? page() : BACKFILL_PAGE_DELAY)
          : await page();
        schedule(delay ?? 3_600_000);
      } catch { schedule(60_000); }
      finally { busy = false; }
    };
    const wake = () => {
      if (document.visibilityState === "hidden") { clearTimeout(timer); request?.abort(); }
      else schedule(BACKFILL_PAGE_DELAY);
    };
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    schedule(BACKFILL_PAGE_DELAY);
    return () => {
      stopped = true; clearTimeout(timer); request?.abort();
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [account, enabled]);
}
