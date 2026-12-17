import type { TimeEntry } from "@/types";
import { getRecentTimerDescription, getTimerSignature, type RecentTimerEntry } from "./recent-timers-cache";
import { browserTrackingBackend } from "./tracking-backend";

// Store one observation per confirmed mobile start. The general history has
// no device attribution, so it must never seed these counts.
type Start = Omit<RecentTimerEntry, "usageCount">;
const limit = 500;

export function mobileHistoryKey(account: string) {
  return account ? `deeplog.mobile-starts.v1:${browserTrackingBackend()}:${account}` : "";
}

function read(key: string): Start[] {
  if (!key) return [];
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, limit).filter(row => row && Number.isSafeInteger(row.id) && row.id > 0 &&
      typeof row.description === "string" && (row.projectId === null || Number.isSafeInteger(row.projectId)) &&
      Array.isArray(row.tagIds) && row.tagIds.every(Number.isSafeInteger));
  } catch { return []; }
}

export function updateMobileStart(key: string, id: number, start?: Omit<Start, "id">) {
  if (!key) return;
  const rows = read(key);
  const next = rows.filter(row => row.id !== id);
  if (start) next.unshift({ ...start, id });
  else if (next.length === rows.length) return;
  write(key, next.slice(0, limit));
}

function write(key: string, rows: Start[]) {
  try {
    localStorage.setItem(key, JSON.stringify(rows));
    window.dispatchEvent(new Event("deeplog-recents-updated"));
  } catch { /* Optional ranking must never fail a timer operation. */ }
}

// A timer can start blank and receive its description later. Refresh only
// known mobile IDs, without moving them up or counting the read as a start.
export function refreshMobileStarts(key: string, entries: TimeEntry[]) {
  const rows = read(key);
  if (!rows.length) return;
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  let changed = false;
  for (const row of rows) {
    const entry = byId.get(row.id);
    if (!entry || typeof entry.description !== "string") continue;
    const tags = entry.tag_ids ?? [];
    if (row.description === entry.description && row.projectId === entry.project_id &&
        JSON.stringify(row.tagIds) === JSON.stringify(tags)) continue;
    Object.assign(row, { description: entry.description, projectId: entry.project_id, tagIds: tags });
    changed = true;
  }
  if (changed) write(key, rows);
}

export function frequentMobileTimers(key: string, decode: (text: string, id: number) => string, entries: TimeEntry[]) {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const ranked = new Map<string, RecentTimerEntry>();
  for (const row of read(key)) {
    const live = byId.get(row.id);
    if (live?.bulkLocked) continue;
    let description;
    try { description = getRecentTimerDescription(live?.description ?? decode(row.description, row.id)); }
    catch { continue; }
    if (!description) continue;
    const projectId = live ? live.project_id : row.projectId;
    const tagIds = live?.tag_ids ?? row.tagIds;
    const signature = getTimerSignature(description, projectId, tagIds);
    const existing = ranked.get(signature);
    if (existing) existing.usageCount++;
    else ranked.set(signature, { id: row.id, projectId, tagIds, description, usageCount: 1 });
  }
  // Stable sorting preserves newest-first order for ties.
  return [...ranked.values()].sort((a, b) => b.usageCount - a.usageCount);
}
