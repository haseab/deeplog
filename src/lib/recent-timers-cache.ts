import { claimLegacySuggestionCaches } from "./suggestion-storage";
import { DESCRIPTION_DICTIONARY_LIMIT } from "./description-item-cache";
import { rememberDescriptionHistory } from "./description-history";
import { rememberDescriptionItems } from "./description-item-cache";

export type RecentTimerEntry = {
  id: number; // Time entry ID
  description: string;
  projectId: number | null;
  tagIds: number[];
  usageCount: number; // Track how many times this timer has been used
};

function saveTimers(timers: RecentTimerEntry[]) {
  localStorage.setItem(cacheKey(), JSON.stringify(timers));
  window.dispatchEvent(new Event("deeplog-recents-updated"));
}

/** Keep existing suggestions scoped to their account without any network exchange. */
export function activateRecentTimerAccount(account: string) {
  if (!account) return;
  claimLegacySuggestionCaches(account);
  const legacy = !localStorage.getItem("deeplog_recent_active_account") ? getRecentTimers() : [];
  localStorage.setItem("deeplog_recent_active_account", account);
  if (legacy.length && !localStorage.getItem(cacheKey())) saveTimers(legacy);
  window.dispatchEvent(new Event("deeplog-recents-updated"));
}

/** Retire pairing secrets and snapshots while preserving the local suggestion cache. */
export function clearRetiredRecentTimerSync() {
  const obsolete: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && (key.startsWith("deeplog_private_recent_v1:") ||
      key.startsWith("deeplog_recent_sync_v1:") || key.startsWith("deeplog_recent_sync_status:") ||
      key === "deeplog_private_actor_v1" || key === "deeplog_recent_device_v1")) obsolete.push(key);
  }
  for (const key of obsolete) localStorage.removeItem(key);
  sessionStorage.removeItem("deeplog_pending_private_pair");
}

const CACHE_KEY = "deeplog_recent_timers";
function cacheKey() {
  const account = localStorage.getItem("deeplog_recent_active_account");
  return account ? `${CACHE_KEY}:${account}` : CACHE_KEY;
}
const MAX_RECENT_TIMER_SEGMENT_LENGTH = 50;

export function getRecentTimerDescription(description: string): string | null {
  const segments = description
    // A dash is a description-list separator only when surrounded by
    // whitespace. Preserve hyphenated words and channel names such as
    // "core-team" and "#core-team".
    .split(/\s+-\s+/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const eligibleSegments: string[] = [];

  for (const segment of segments) {
    if (segment.length >= MAX_RECENT_TIMER_SEGMENT_LENGTH) {
      break;
    }

    eligibleSegments.push(segment);
  }

  return eligibleSegments.length > 0 ? eligibleSegments.join(" - ") : null;
}

export function getTimerSignature(
  description: string,
  projectId: number | null,
  tagIds: number[]
): string {
  return JSON.stringify([
    description,
    projectId,
    [...tagIds].sort((a, b) => a - b),
  ]);
}

function readRecentTimersCache(): RecentTimerEntry[] {
  const cached = localStorage.getItem(cacheKey());
  if (!cached) return [];

  const timers = JSON.parse(cached);
  return Array.isArray(timers) ? (timers as RecentTimerEntry[]) : [];
}

export function getRecentTimers(): RecentTimerEntry[] {
  try {
    // Cache entries are normalized and deduplicated during reconciliation.
    // Reads stay linear so searching on each keystroke remains inexpensive.
    return readRecentTimersCache()
      .map((timer) => ({
        ...timer,
        usageCount: timer.usageCount ?? 0,
      }));
  } catch (error) {
    console.error("Failed to load recent timers cache:", error);
    return [];
  }
}

export function addToRecentTimers(entry: RecentTimerEntry): void {
  rememberDescriptionItems([entry.description]);
  rememberDescriptionHistory([{ ...entry, project_id: entry.projectId }]);
  try {
    const description = getRecentTimerDescription(entry.description);
    if (!description) return;

    const normalizedEntry = { ...entry, description };
    const normalizedSignature = getTimerSignature(
      normalizedEntry.description,
      normalizedEntry.projectId,
      normalizedEntry.tagIds
    );
    const timers = readRecentTimersCache();

    // First check if this exact combination (description, project, tags) already exists
    const duplicateIndex = timers.findIndex(
      (timer) =>
        getTimerSignature(timer.description, timer.projectId, timer.tagIds) ===
        normalizedSignature
    );

    if (duplicateIndex !== -1) {
      // Keep the existing representative ID for this suggestion. A newer time
      // entry with the same description/project/tags should not make cache
      // invalidation depend on a different, otherwise equivalent entry.
      const existingTimer = timers[duplicateIndex];
      const preservedUsageCount = Math.max(
        existingTimer.usageCount ?? 0,
        normalizedEntry.usageCount ?? 0
      );

      if (existingTimer.usageCount !== preservedUsageCount) {
        timers[duplicateIndex] = { ...existingTimer, usageCount: preservedUsageCount };
        saveTimers(timers);
      }

      return;
    }

    // Check if this entry ID already exists with different data (corrected entry)
    const existingIdIndex = timers.findIndex((t) => t.id === normalizedEntry.id);
    if (existingIdIndex !== -1) {
      // Remove the old version of this entry
      timers.splice(existingIdIndex, 1);
    }

    // Ensure usageCount is set (default to 0 if not provided)
    if (normalizedEntry.usageCount === undefined) {
      normalizedEntry.usageCount = 0;
    }

    // Add to the beginning
    timers.unshift(normalizedEntry);

    saveTimers(timers);
  } catch (error) {
    console.error("Failed to save to recent timers cache:", error);
  }
}

export function updateRecentTimersCache(
  entries: Array<{
    id: number;
    description: string;
    project_id: number | null;
    tag_ids: number[];
  }>
): void {
  try {
    rememberDescriptionItems(entries.map((entry) => entry.description));
    rememberDescriptionHistory(entries);
    const fetchedEntriesById = new Map(entries.map((entry) => [entry.id, entry]));
    const reconciledTimers: RecentTimerEntry[] = [];
    const timerIndexBySignature = new Map<string, number>();

    // Normalize and clean the existing cache in one pass. The first cached
    // entry for a signature remains its representative ID.
    for (const cachedTimer of readRecentTimersCache()) {
      const description = getRecentTimerDescription(cachedTimer.description);
      if (!description) continue;

      const normalizedTimer: RecentTimerEntry = {
        ...cachedTimer,
        description,
        usageCount: cachedTimer.usageCount ?? 0,
      };
      const signature = getTimerSignature(
        normalizedTimer.description,
        normalizedTimer.projectId,
        normalizedTimer.tagIds
      );

      const fetchedEntry = fetchedEntriesById.get(normalizedTimer.id);
      if (fetchedEntry) {
        const fetchedDescription = getRecentTimerDescription(
          fetchedEntry.description
        );
        if (!fetchedDescription) continue;

        const fetchedSignature = getTimerSignature(
          fetchedDescription,
          fetchedEntry.project_id,
          fetchedEntry.tag_ids || []
        );
        if (fetchedSignature !== signature) continue;
      }

      const existingIndex = timerIndexBySignature.get(signature);
      if (existingIndex !== undefined) {
        reconciledTimers[existingIndex].usageCount = Math.max(
          reconciledTimers[existingIndex].usageCount,
          normalizedTimer.usageCount
        );
        continue;
      }

      timerIndexBySignature.set(signature, reconciledTimers.length);
      reconciledTimers.push(normalizedTimer);
    }

    // Add previously unseen suggestions from the fetched page without calling
    // addToRecentTimers for every entry. Existing signatures retain their IDs.
    const newTimers: RecentTimerEntry[] = [];
    for (const entry of entries) {
      const description = getRecentTimerDescription(entry.description);
      if (!description) continue;

      const signature = getTimerSignature(
        description,
        entry.project_id,
        entry.tag_ids || []
      );
      if (timerIndexBySignature.has(signature)) {
        continue;
      }

      timerIndexBySignature.set(signature, reconciledTimers.length);
      newTimers.unshift({
        id: entry.id,
        description,
        projectId: entry.project_id,
        tagIds: entry.tag_ids || [],
        usageCount: 0,
      });
    }

    saveTimers([...newTimers, ...reconciledTimers]);
  } catch (error) {
    console.error("Failed to reconcile recent timers cache:", error);
  }
}

export function incrementTimerUsage(
  description: string,
  projectId: number | null,
  tagIds: number[],
  selectedId?: number
): void {
  try {
    const timers = getRecentTimers();

    // Find matching timer
    const index = timers.findIndex(
      (t) =>
        t.description === description &&
        t.projectId === projectId &&
        getTimerSignature(t.description, t.projectId, t.tagIds) ===
          getTimerSignature(description, projectId, tagIds)
    );

    if (index !== -1) {
      // Increment usage count
      timers[index].usageCount = (timers[index].usageCount || 0) + 1;
      saveTimers(timers);
    } else if (selectedId !== undefined && selectedId > 0 &&
      timers.length < RECENT_TIMER_DICTIONARY_LIMIT &&
      getRecentTimerDescription(description) === description &&
      !timers.some(timer => timer.id === selectedId)) {
      // Mobile can suggest a saved entry before history backfill reaches it.
      saveTimers([{ id: selectedId, description, projectId, tagIds, usageCount: 1 }, ...timers]);
    }
  } catch (error) {
    console.error("Failed to increment timer usage:", error);
  }
}

export function fuzzyMatch(query: string, text: string): { matches: boolean; score: number } {
  if (!query) return { matches: true, score: 0 };

  const queryLower = query.toLowerCase();
  const textLower = text.toLowerCase();

  let queryIndex = 0;
  let score = 0;
  let lastMatchIndex = -1;

  for (let i = 0; i < textLower.length && queryIndex < queryLower.length; i++) {
    if (textLower[i] === queryLower[queryIndex]) {
      // Check if this is the start of a word (after space, dash, or beginning)
      const isWordStart = i === 0 || textLower[i - 1] === ' ' || textLower[i - 1] === '-';

      if (isWordStart) {
        score += 5; // Bonus for word start
      } else {
        score += 1; // Regular match
      }

      // Bonus for consecutive matches
      if (lastMatchIndex === i - 1) {
        score += 5;
      }

      lastMatchIndex = i;
      queryIndex++;
    }
  }

  return {
    matches: queryIndex === queryLower.length,
    score: queryIndex === queryLower.length ? score : 0
  };
}

export function searchRecentTimers(
  query: string,
  limit: number = 10
): RecentTimerEntry[] {
  return rankRecentTimers(query, getRecentTimers()).slice(0, limit);
}

export function rankRecentTimers(query: string, timers: RecentTimerEntry[]): RecentTimerEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...timers].sort((a, b) => b.usageCount - a.usageCount);

  // A longer completion can have the same fuzzy score as the entire query.
  // Compare match quality first, preserving input order for remaining ties.
  return timers.flatMap(timer => {
    const text = timer.description.trim().toLowerCase();
    const match = fuzzyMatch(needle, text);
    if (!match.matches) return [];
    const tier = text === needle ? 3 : text.startsWith(needle) ? 2 : text.includes(needle) ? 1 : 0;
    return [{ timer, tier, score: match.score }];
  }).sort((a, b) => b.tier - a.tier || b.score - a.score || b.timer.usageCount - a.timer.usageCount)
    .map(({ timer }) => timer);
}

export function resetRecentTimerRanking(
  description: string,
  projectId: number | null,
  tagIds: number[]
): void {
  try {
    const timers = readRecentTimersCache();
    const signature = getTimerSignature(description, projectId, tagIds);
    const timer = timers.find(
      (candidate) =>
        getTimerSignature(
          candidate.description,
          candidate.projectId,
          candidate.tagIds
        ) === signature
    );
    if (!timer || (timer.usageCount ?? 0) === 0) return;

    timer.usageCount = 0;
    saveTimers(timers);
  } catch (error) {
    console.error("Failed to reset recent timer ranking:", error);
  }
}

/** Remove only the deleted source entry, preserving other activity suggestions. */
export function forgetRecentTimerEntry(entryId: number): void {
  try {
    saveTimers(readRecentTimersCache().filter(timer => timer.id !== entryId));
  } catch { /* Optional suggestions must not interfere with a confirmed deletion. */ }
}

export type RecentHistoryEntry = { id: number; description: string; project_id: number | null; tag_ids: number[]; start: string };
export const RECENT_TIMER_DICTIONARY_LIMIT = DESCRIPTION_DICTIONARY_LIMIT;

/** Import older history without replacing newer representatives or learned rankings.
 * Full descriptions feed autocomplete before recent-timer shortening is applied.
 * Throws on storage failure so a backfill page is never acknowledged without its cache.
 */
export function accumulateRecentTimerHistory(entries: RecentHistoryEntry[]) {
  const unique = new Map<string, RecentTimerEntry>();
  for (const timer of getRecentTimers()) {
    const description = getRecentTimerDescription(timer.description);
    if (!description) continue;
    const signature = getTimerSignature(description, timer.projectId, timer.tagIds);
    const existing = unique.get(signature);
    if (existing) existing.usageCount = Math.max(existing.usageCount, timer.usageCount);
    else unique.set(signature, { ...timer, description });
  }
  const timers = [...unique.values()];
  const known = new Set(unique.keys());
  const ids = new Set(timers.map(timer => timer.id));
  for (const entry of entries) {
    const description = getRecentTimerDescription(entry.description);
    if (!description || ids.has(entry.id)) continue;
    const signature = getTimerSignature(description, entry.project_id, entry.tag_ids);
    if (known.has(signature) || timers.length >= RECENT_TIMER_DICTIONARY_LIMIT) continue;
    known.add(signature); ids.add(entry.id);
    timers.push({ id: entry.id, description, projectId: entry.project_id, tagIds: entry.tag_ids, usageCount: 0 });
  }
  // Keep this path idempotent: rereading a page must never increment usage.
  rememberDescriptionItems(entries.map(entry => entry.description), Math.max(1, ...entries.map(entry => Date.parse(entry.start))));
  rememberDescriptionHistory(entries, true);
  saveTimers(timers);
}

export function recentTimerDictionarySize(): number {
  return new Set(getRecentTimers().flatMap(timer => {
    const description = getRecentTimerDescription(timer.description);
    return description ? [getTimerSignature(description, timer.projectId, timer.tagIds)] : [];
  })).size;
}
