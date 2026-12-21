import type { TimeEntry } from "@/types";
import { getRecentTimers, getTimerSignature, rankRecentTimers, incrementTimerUsage, type RecentTimerEntry } from "./recent-timers-cache";
import { searchDescriptionSections } from "./description-completions";
import { recordDescriptionItemSelection } from "./description-item-cache";
import { descriptionCompletion, parseDescription, type DescriptionSection } from "./description-sections";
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
  const cached = getRecentTimers();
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
  // Historical occurrences aren't selections. Keep their order as a fallback
  // without giving an unselected row a head start over a chosen suggestion.
  const fallback = [...past.values()].sort((a, b) => b.usageCount - a.usageCount)
    .map(timer => ({ ...timer, usageCount: 0 }));
  const seen = new Set<string>();
  const suggestions = rankRecentTimers(completion.query, [...cached, ...fallback]).filter(timer => {
    if (projectScoped && timer.projectId !== projectId) return false;
    if (!timer.description.trim()) return false;
    const key = getTimerSignature(timer.description, timer.projectId, timer.tagIds);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  return { completion, suggestions };
}

export function recordMobileSuggestion(suggestion: RecentTimerEntry, section: DescriptionSection) {
  if (section === "activity") {
    const { description, projectId, tagIds, id } = suggestion;
    incrementTimerUsage(description, projectId, tagIds, id);
    recordDescriptionItemSelection(parseDescription(description).activity, section);
  } else {
    recordDescriptionItemSelection(suggestion.description, section);
  }
}
