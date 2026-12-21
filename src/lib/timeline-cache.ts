import type { Project, Tag, TimeEntry } from "@/types";
import { readTrackerCache, updateTimeline } from "./local-tracker-cache";
import { mergeTrackingChanges, type TrackingChanges } from "./tracking-changes";
import { parseTimeEntryRange } from "./time-entry-range";

type Timeline = {
  timeEntries: TimeEntry[];
  projects: Project[];
  tags?: Tag[];
  pagination: { hasMore: boolean; total?: number };
  revision?: string;
  loadedPage?: number;
};

export function validTimeline(data: Timeline) {
  return Array.isArray(data?.projects) && Array.isArray(data.timeEntries) &&
    data.timeEntries.every(row => Number.isSafeInteger(row?.id) && Number.isFinite(Date.parse(row.start))) &&
    typeof data.pagination?.hasMore === "boolean";
}

// Reject truncated "success" responses before touching the rendered rows
// or the last good copy. An authoritative smaller total can reflect deletions.
export function completeRefresh(data: Timeline, limit: number) {
  if (!validTimeline(data)) return false;
  const { total, hasMore } = data.pagination;
  if (hasMore && data.timeEntries.length < limit) return false;
  return total === undefined || data.timeEntries.length === Math.min(total, limit);
}

function depth(data: Timeline) {
  if (typeof data.loadedPage === "number" && Number.isSafeInteger(data.loadedPage) && data.loadedPage >= 0) {
    return data.loadedPage;
  }
  return Math.max(0, Math.ceil(data.timeEntries.length / 100) - 1);
}

export async function restoreTimeline(scope: string | null, from: string, to: string, zone: string) {
  const key = JSON.stringify([from, to, zone]);
  let data = await readTrackerCache<Timeline>(scope, key);
  if (data && validTimeline(data)) return { ...data, loadedPage: depth(data) };

  // A rolling range may have advanced overnight. Old caches stored the
  // latest snapshot inline, new caches point at a single range record.
  const latest = await readTrackerCache<string | Timeline>(scope, "latest-timeline");
  data = typeof latest === "string" ? await readTrackerCache<Timeline>(scope, latest) : latest;
  const range = parseTimeEntryRange(from, to, zone);
  if (!data || !validTimeline(data) || !range) return null;
  const timeEntries = data.timeEntries.filter(entry => {
    const start = Date.parse(entry.start);
    return start >= range.start.getTime() && start < range.endExclusive.getTime();
  });
  if (!timeEntries.length) return null;
  return { ...data, timeEntries, loadedPage: depth(data), pagination: { hasMore: false } };
}

function newer(previous: Timeline, revision?: string) {
  return previous.revision && revision && /^\d+$/.test(previous.revision) &&
    /^\d+$/.test(revision) && BigInt(previous.revision) > BigInt(revision);
}

// Persist only server fields, before optimistic filtering or decryption.
export function saveTimelinePage(scope: string | null, key: string, data: Timeline, page: number, loadedPage: number) {
  const { timeEntries, projects, tags, pagination, revision } = data;
  return updateTimeline<Timeline>(scope, key, previous => {
    const next = { timeEntries, projects, tags, pagination, revision, loadedPage };
    if (!previous || !validTimeline(previous)) return next;
    if (newer(previous, revision)) return;
    // A second tab refreshing just page zero cannot evict deeper history.
    if (page === 0 && (!pagination.hasMore || loadedPage >= depth(previous))) return next;
    const byId = new Map(previous.timeEntries.map(entry => [entry.id, entry]));
    for (const entry of timeEntries) byId.set(entry.id, entry);
    return {
      ...next, loadedPage: Math.max(depth(previous), loadedPage),
      timeEntries: [...byId.values()].sort((a,b) => Date.parse(b.start) - Date.parse(a.start) || b.id - a.id),
    };
  });
}

export function saveTimelineChanges(scope: string | null, key: string, changes: TrackingChanges) {
  return updateTimeline<Timeline>(scope, key, previous => {
    if (!previous || !validTimeline(previous) || newer(previous, changes.revision)) return;
    const last = previous.timeEntries.at(-1);
    const oldest = previous.pagination.hasMore && last ? Date.parse(last.start) : undefined;
    return {
      ...previous, revision: changes.revision,
      projects: changes.projects ?? previous.projects, tags: changes.tags ?? previous.tags,
      timeEntries: mergeTrackingChanges(previous.timeEntries, changes, new Map(), new Set(), oldest),
    };
  });
}
