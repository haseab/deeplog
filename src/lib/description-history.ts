import { suggestionStorageKey } from "./suggestion-storage";
import { descriptionSuggestions, isDescriptionSuggestion, type DescriptionCompletion, type DescriptionParts } from "./description-sections";

const HISTORY_KEY = "deeplog_description_history_v1";
const MAX_HISTORY = 10000;
type Evidence = DescriptionParts & { id: number; projectId?: number | null };
const normalize = (text: string) => text.trim().toLocaleLowerCase();

export function readDescriptionHistory(): Evidence[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(suggestionStorageKey(HISTORY_KEY)) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((entry): entry is Evidence => entry && Number.isSafeInteger(entry.id)
      && typeof entry.activity === "string" && typeof entry.context === "string"
      && Array.isArray(entry.items) && entry.items.every((item: unknown) => typeof item === "string"))
      .map((entry) => ({ ...entry,
        projectId: entry.projectId === null ? null : typeof entry.projectId === "number" && Number.isSafeInteger(entry.projectId) && entry.projectId > 0 ? entry.projectId : undefined,
        activity: isDescriptionSuggestion(entry.activity) ? entry.activity : "",
        items: entry.items.filter(isDescriptionSuggestion),
        context: isDescriptionSuggestion(entry.context) ? entry.context : "",
      }));
  } catch { return []; }
}

export function rememberDescriptionHistory(entries: Array<{ id: number; description: string; project_id?: number | null }>, historical = false): void {
  try {
    const existing = readDescriptionHistory();
    const byId = new Map(existing.map((entry) => [entry.id, entry]));
    const existingIds = new Set(byId.keys());
    for (const entry of entries) {
      if (historical && byId.has(entry.id)) continue;
      // Replacing by source entry ID prevents reloads from adding evidence and
      // removes the old relationship when a description is edited.
      byId.set(entry.id, { id: entry.id, ...descriptionSuggestions(entry.description),
        projectId: entry.project_id === null ? null : typeof entry.project_id === "number" && Number.isSafeInteger(entry.project_id) && entry.project_id > 0 ? entry.project_id : undefined });
    }
    const values = historical ? [...byId.values()].filter(entry => !existingIds.has(entry.id)).concat(existing) : [...byId.values()];
    localStorage.setItem(suggestionStorageKey(HISTORY_KEY), JSON.stringify(values.slice(-MAX_HISTORY)));
  } catch (error) {
    if (historical) throw error;
    // Suggestions remain usable when optional browser storage is unavailable.
  }
}

export function descriptionAffinities(completion: DescriptionCompletion): Map<string, number> {
  return new Map([...descriptionEvidence(completion)].map(([key, evidence]) => [key, evidence.count]));
}

export function descriptionEvidence(completion: DescriptionCompletion): Map<string, { specificity: number; count: number }> {
  const scores = new Map<string, { specificity: number; count: number }>();
  const activity = normalize(completion.activity);
  const items = new Set(completion.items.map(normalize).filter(Boolean));
  for (const past of readDescriptionHistory()) {
    const sameActivity = !!activity && normalize(past.activity) === activity;
    if (completion.section === "item" && !sameActivity) continue;
    const sharedItem = past.items.some((item) => items.has(normalize(item)));
    const specificity = completion.section === "context"
      ? sharedItem ? (sameActivity ? 3 : 2) : sameActivity ? 1 : 0
      : 0;
    const candidates = completion.section === "activity" ? [past.activity]
      : completion.section === "item" ? past.items : [past.context];
    for (const key of new Set(candidates.map(normalize).filter(Boolean))) {
      // Count only the strongest relationship for each candidate. Unrelated
      // activity history must not inflate an item's context frequency.
      const current = scores.get(key);
      if (!current || specificity > current.specificity) scores.set(key, { specificity, count: 1 });
      else if (specificity === current.specificity) current.count++;
    }
  }
  return scores;
}

/** Keep distinct context/project choices, ranked by the current description. */
export function contextProjectSuggestions(completion: DescriptionCompletion, cachedTimers: Array<{ id: number; description: string; projectId: number | null }> = []): Map<string, number[]> {
  const cachedProjects = new Map(cachedTimers.map(timer => [timer.id, timer.projectId]));
  const choices = new Map<string, Map<number, { specificity: number; count: number }>>();
  const activity = normalize(completion.activity);
  const items = new Set(completion.items.map(normalize).filter(Boolean));
  const history = readDescriptionHistory();
  const knownIds = new Set(history.map(entry => entry.id));
  // Recent timers can predate the separate description-history cache entirely.
  // Preserve each cached context's own project instead of dropping its label.
  const evidence: Evidence[] = [...history, ...cachedTimers
    .filter(timer => !knownIds.has(timer.id))
    .map(timer => ({ id: timer.id, ...descriptionSuggestions(timer.description), projectId: timer.projectId }))];
  for (const past of evidence) {
    // Older history kept full descriptions without project IDs. Recover by
    // source ID, since recent timer descriptions may have been shortened.
    // An explicit null is authoritative and must not revive a stale project.
    const projectId = past.projectId === undefined ? cachedProjects.get(past.id) : past.projectId;
    if (typeof projectId !== "number" || !Number.isSafeInteger(projectId) || projectId <= 0 || !past.context) continue;
    const key = normalize(past.context);
    const projects = choices.get(key) ?? new Map<number, { specificity: number; count: number }>();
    choices.set(key, projects);
    const sameActivity = !!activity && normalize(past.activity) === activity;
    const sharedItem = past.items.some(item => items.has(normalize(item)));
    const specificity = sharedItem ? (sameActivity ? 3 : 2) : sameActivity ? 1 : 0;
    const current = projects.get(projectId);
    if (!current || specificity > current.specificity) projects.set(projectId, { specificity, count: 1 });
    else if (specificity === current.specificity) current.count++;
  }
  return new Map([...choices].map(([context, projects]) => [context, [...projects]
    .sort((a, b) => b[1].specificity - a[1].specificity || b[1].count - a[1].count)
    .map(([projectId]) => projectId)]));
}
