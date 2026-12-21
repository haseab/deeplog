"use client";
import * as React from "react";
import { trackerCacheScope, readTrackerCache, writeTrackerCache } from "@/lib/local-tracker-cache";
import { apiFetch } from "@/lib/api-fetch";
import { isRunningTimeEntry } from "@/lib/time-entry-state";
import type { TimeEntry, Project, Tag } from "@/types";
const mobileQuery = "(max-width: 767px)";
export function isMobileTrackingLayout() {
  return typeof window !== "undefined" && window.matchMedia?.(mobileQuery)?.matches === true;
}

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
  native = false,
  pending: boolean | ReadonlySet<number> = false,
) {
  const [isMobile, setIsMobile] = React.useState(false);
  const remoteRevision = React.useRef<string | null>(null);
  const [remoteGeneration, setRemoteGeneration] = React.useState(-1);
  const [remote, setRemote] = React.useState<Current | null>(null);
  const [unavailable, setUnavailable] = React.useState(false);
  const [checkedAccount, setCheckedAccount] = React.useState<string | null>(null);
  const [attempt, retry] = React.useReducer(value => value + 1, 0);
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    setRemote(null);
    setRemoteGeneration(-1);
    remoteRevision.current = null;
    setUnavailable(false);
    const media = window.matchMedia(mobileQuery);
    let disposed = false,
      inflight = false;
    let controller: AbortController | undefined;
    let cacheScope: string | null = null;
    let receivedChange = false;
    const scopeReady = trackerCacheScope();
    const cacheReady = scopeReady.then(async scope => {
      cacheScope = scope;
      const cached = await readTrackerCache<{ entry: Current | null }>(scope, "current");
      if (!disposed && !receivedChange && cached && generation.current === initialGeneration) {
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
          if (native && typeof data.revision === "string" && /^\d+$/.test(data.revision)) {
            if (remoteRevision.current !== null && BigInt(data.revision) < BigInt(remoteRevision.current)) return;
            remoteRevision.current = data.revision;
          }
          void writeTrackerCache(cacheScope, "current", { entry: data.entry });
          setCheckedAccount(account);
          setRemote(data.entry);
          setRemoteGeneration(started);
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
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ entry: Current | null; revision?: string; generation: number }>).detail;
      if (!native || !detail || detail.generation !== generation.current) return;
      if (detail.revision && /^\d+$/.test(detail.revision)) {
        if (remoteRevision.current !== null && BigInt(detail.revision) < BigInt(remoteRevision.current)) return;
        remoteRevision.current = detail.revision;
      }
      receivedChange = true;
      void scopeReady.then(scope => writeTrackerCache(scope, "current", { entry: detail.entry }));
      setRemote(detail.entry); setRemoteGeneration(detail.generation);
      setCheckedAccount(account); setUnavailable(false);
    };
    window.addEventListener("deeplog-tracking-current", changed);
    media.addEventListener("change", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = native ? undefined : setInterval(refresh, 30000);
    refresh();
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(timer);
      window.removeEventListener("deeplog-tracking-current", changed);
      media.removeEventListener("change", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [generation, account, attempt, native]);
  const localRunning = entries.find(isRunningTimeEntry);
  const localRemote =
    remote && entries.find((entry) => entry.id === remote.id || entry.tempId === remote.id);
  const protectsCurrent = typeof pending === "boolean" ? pending :
    !!(localRunning && pending.has(localRunning.id)) || !!(remote && pending.has(remote.id));
  const preferRemote = native && !protectsCurrent && remoteGeneration === generation.current;
  const projected: TimeEntry | null = remote ? {
    ...remote, stop: remote.stop ?? "", description: remote.description ?? "",
    project_name: projects.find(p => p.id === remote.project_id)?.name ?? "No Project",
    project_color: projects.find(p => p.id === remote.project_id)?.color ?? "#6b7280",
    tags: (remote.tag_ids ?? []).flatMap(id => tags.filter(t => t.id === id).map(t => t.name)),
  } : null;
  const current: TimeEntry | null = preferRemote ? projected :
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
