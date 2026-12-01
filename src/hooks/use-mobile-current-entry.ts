"use client";
import * as React from "react";
import { trackerCacheScope, readTrackerCache, writeTrackerCache } from "@/lib/local-tracker-cache";
import { apiFetch } from "@/lib/api-fetch";
import { isRunningTimeEntry } from "@/lib/time-entry-state";
import type { TimeEntry, Project, Tag } from "@/types";
type Current = {
  id: number;
  description: string;
  start: string;
  stop: string | null;
  duration: number;
  project_id: number | null;
  tag_ids: number[];
};
/** A separate current read keeps Stop available while viewing old dates or search results. */
export function useMobileCurrentEntry(
  entries: TimeEntry[],
  projects: Project[],
  tags: Tag[],
  generation: React.RefObject<number>,
  account: string,
) {
  const [isMobile, setIsMobile] = React.useState(false);
  const [remote, setRemote] = React.useState<Current | null>(null);
  const [unavailable, setUnavailable] = React.useState(false);
  const [checkedAccount, setCheckedAccount] = React.useState<string | null>(null);
  const [attempt, retry] = React.useReducer(value => value + 1, 0);
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    setRemote(null);
    setUnavailable(false);
    const media = window.matchMedia("(max-width: 767px)");
    let disposed = false,
      inflight = false;
    let controller: AbortController | undefined;
    let cacheScope: string | null = null;
    const cacheReady = trackerCacheScope().then(scope => {
      cacheScope = scope;
      const cached = readTrackerCache<{ entry: Current | null }>(scope, "current");
      if (!disposed && cached && generation.current === initialGeneration) {
        setRemote(cached.entry);
        setCheckedAccount(account);
      }
    });
    const initialGeneration = generation.current;
    const read = async () => {
      if (
        !account ||
        disposed ||
        inflight ||
        !media.matches ||
        document.visibilityState === "hidden"
      )
        return;
      inflight = true;
      controller = new AbortController();
      const started = generation.current;
      try {
        await cacheReady;
        if (disposed) return;
        const response = await apiFetch("/api/time-entries/current", {
          headers: { "x-toggl-session-token": localStorage.getItem("toggl_session_token") ?? "" },
          signal: controller.signal,
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (
          data.entry !== null &&
          (!data.entry ||
            !Number.isSafeInteger(data.entry.id) ||
            !Number.isFinite(Date.parse(data.entry.start)))
        )
          throw Error("Invalid current timer");
        if (!disposed && started === generation.current) {
          writeTrackerCache(cacheScope, "current", { entry: data.entry });
          setCheckedAccount(account);
          setRemote(data.entry);
          setUnavailable(false);
        }
      } catch {
        if (!disposed && !controller.signal.aborted) setUnavailable(true);
      } finally {
        inflight = false;
      }
    };
    const refresh = () => {
      setIsMobile(media.matches);
      void read();
    };
    media.addEventListener("change", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, 30000);
    refresh();
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(timer);
      media.removeEventListener("change", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [generation, account, attempt]);
  const localRunning = entries.find(isRunningTimeEntry);
  const localRemote =
    remote && entries.find((entry) => entry.id === remote.id || entry.tempId === remote.id);
  const current: TimeEntry | null =
    localRunning ??
    (localRemote
      ? isRunningTimeEntry(localRemote)
        ? localRemote
        : null
      : remote
        ? {
            ...remote,
            description: remote.description ?? "",
            stop: remote.stop ?? "",
            project_name:
              projects.find((p) => p.id === remote.project_id)?.name ??
              (remote.project_id ? "Project" : "No Project"),
            project_color: projects.find((p) => p.id === remote.project_id)?.color ?? "#6b7280",
            tag_ids: remote.tag_ids ?? [],
            tags: (remote.tag_ids ?? []).flatMap((id) => {
              const tag = tags.find((t) => t.id === id);
              return tag ? [tag.name] : [];
            }),
          }
        : null);
  return {
    current,
    unavailable,
    checking: !current && checkedAccount !== account,
    retry,
    isMobile,
    clear: () => setRemote(null),
    restore: (entry: TimeEntry) => setRemote(entry),
  };
}
