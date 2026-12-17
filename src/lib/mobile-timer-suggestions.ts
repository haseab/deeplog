import type { TimeEntry } from "@/types";
import { fuzzyMatch, getTimerSignature, searchRecentTimers, type RecentTimerEntry } from "./recent-timers-cache";
import { searchDescriptionSections } from "./description-completions";
import { descriptionCompletion } from "./description-sections";
import { isRunningTimeEntry } from "./time-entry-state";

/** Use the same section completion and frequency-ranked history as the desktop editor. */
export function mobileTimerSuggestions(description: string, caret: number, entries: TimeEntry[], projectId?: number | null, mobileStarts: RecentTimerEntry[] = []) {
  const completion = descriptionCompletion(description, caret);
  if (!completion) return { completion, suggestions: [] as RecentTimerEntry[] };
  if (completion.section !== "activity") {
    return { completion, suggestions: searchDescriptionSections(completion, Infinity) };
  }
  // Filter before paging so every matching project description stays reachable.
  const projectScoped = !description.trim() && projectId !== undefined;
  const limit = Infinity;
  const cached = searchRecentTimers(completion.query, limit);
  const past = new Map<string, RecentTimerEntry>();
  for (const entry of entries) {
    if (entry.bulkLocked || isRunningTimeEntry(entry) || !entry.description.trim()) continue;
    const key = getTimerSignature(entry.description, entry.project_id, entry.tag_ids ?? []);
    const existing = past.get(key);
    if (existing) existing.usageCount++;
    else past.set(key, { id: entry.id, description: entry.description, projectId: entry.project_id, tagIds: entry.tag_ids ?? [], usageCount: 1 });
  }
  for (const timer of mobileStarts) {
    const key = getTimerSignature(timer.description, timer.projectId, timer.tagIds);
    if (!past.has(key)) past.set(key, timer);
  }
  const fallback = [...past.values()].map(timer => ({ timer, match: fuzzyMatch(completion.query, timer.description) }))
    .filter(({ match }) => match.matches)
    .sort((a, b) => b.match.score - a.match.score || b.timer.usageCount - a.timer.usageCount)
    .map(({ timer }) => timer);
  const seen = new Set<string>();
  const suggestions = [...cached, ...fallback].filter(timer => {
    if (projectScoped && timer.projectId !== projectId) return false;
    if (!timer.description.trim()) return false;
    const key = getTimerSignature(timer.description, timer.projectId, timer.tagIds);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, limit);
  return { completion, suggestions };
}
