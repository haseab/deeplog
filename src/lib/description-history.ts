import { descriptionSuggestions, isDescriptionSuggestion, type DescriptionCompletion, type DescriptionParts } from "./description-sections";

const HISTORY_KEY = "deeplog_description_history_v1";
const MAX_HISTORY = 10000;
type Evidence = DescriptionParts & { id: number };
const normalize = (text: string) => text.trim().toLocaleLowerCase();

export function readDescriptionHistory(): Evidence[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((entry): entry is Evidence => entry && Number.isSafeInteger(entry.id)
      && typeof entry.activity === "string" && typeof entry.context === "string"
      && Array.isArray(entry.items) && entry.items.every((item: unknown) => typeof item === "string"))
      .map((entry) => ({ ...entry,
        activity: isDescriptionSuggestion(entry.activity) ? entry.activity : "",
        items: entry.items.filter(isDescriptionSuggestion),
        context: isDescriptionSuggestion(entry.context) ? entry.context : "",
      }));
  } catch { return []; }
}

export function rememberDescriptionHistory(entries: Array<{ id: number; description: string }>): void {
  try {
    const existing = readDescriptionHistory();
    const byId = new Map(existing.map((entry) => [entry.id, entry]));
    for (const entry of entries) {
      // Replacing by source entry ID prevents reloads from adding evidence and
      // removes the old relationship when a description is edited.
      byId.set(entry.id, { id: entry.id, ...descriptionSuggestions(entry.description) });
    }
    localStorage.setItem(HISTORY_KEY, JSON.stringify([...byId.values()].slice(-MAX_HISTORY)));
  } catch {
    // Suggestions remain usable when optional browser storage is unavailable.
  }
}

export function descriptionAffinities(completion: DescriptionCompletion): Map<string, number> {
  const scores = new Map<string, number>();
  const activity = normalize(completion.activity);
  const items = new Set(completion.items.map(normalize));
  for (const past of readDescriptionHistory()) {
    const sameActivity = !!activity && normalize(past.activity) === activity;
    const sharedItems = new Set(past.items.map(normalize).filter((item) => items.has(item))).size;
    const weight = completion.section === "activity" ? 1
      : completion.section === "item" ? (sameActivity ? 1 : 0)
        : (sameActivity ? 1 : 0) + sharedItems * (sameActivity ? 3 : 1);
    if (!weight) continue;
    const candidates = completion.section === "activity" ? [past.activity]
      : completion.section === "item" ? past.items : [past.context];
    for (const key of new Set(candidates.map(normalize).filter(Boolean))) {
      scores.set(key, (scores.get(key) ?? 0) + weight);
    }
  }
  return scores;
}
