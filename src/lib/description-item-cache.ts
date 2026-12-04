import { suggestionStorageKey } from "./suggestion-storage";
import { descriptionSuggestions, isDescriptionSuggestion, descriptionSeparators, type DescriptionSection } from "./description-sections";

export const DESCRIPTION_DICTIONARY_LIMIT = 2000;

const CACHE_KEYS: Record<DescriptionSection, string> = {
  activity: "deeplog_description_activities",
  item: "deeplog_description_items",
  context: "deeplog_description_contexts",
};

export function removedDescriptionItems(section: DescriptionSection): Set<string> {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(suggestionStorageKey(`${CACHE_KEYS[section]}_removed`)) || "[]");
    return new Set(Array.isArray(values) ? values.filter((value): value is string => typeof value === "string") : []);
  } catch {
    return new Set();
  }
}

export function removeDescriptionItem(description: string, section: DescriptionSection = "item"): void {
  const removed = removedDescriptionItems(section);
  removed.add(description.trim().toLocaleLowerCase());
  localStorage.setItem(suggestionStorageKey(`${CACHE_KEYS[section]}_removed`), JSON.stringify([...removed]));
  writeItems(readDescriptionItems(section), section);
}

export function descriptionItemStart(text: string): number | null {
  return descriptionSeparators(text)[0]?.to ?? null;
}

export function descriptionItems(description: string): string[] {
  return descriptionSuggestions(description).items;
}

export type DescriptionItem = {
  description: string;
  usageCount: number;
  firstSeenAt: number;
};

export function readDescriptionItems(section: DescriptionSection = "item"): DescriptionItem[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(suggestionStorageKey(CACHE_KEYS[section])) || "[]");
    if (!Array.isArray(items)) return [];
    const removed = removedDescriptionItems(section);
    const unique = new Map<string, DescriptionItem>();
    for (const value of items) {
      // Existing string-only caches migrate without losing their descriptions.
      const raw = typeof value === "string" ? { description: value } : value;
      if (!raw || typeof raw.description !== "string") continue;
      const description = (section === "item" ? raw.description.split(/[ \t]+-(?:[ \t]+|$)/, 1)[0] : raw.description).trim();
      if (!isDescriptionSuggestion(description)) continue;
      const item = {
        description,
        usageCount: Number.isSafeInteger(raw.usageCount) && raw.usageCount > 0 ? raw.usageCount : 0,
        firstSeenAt: Number.isFinite(raw.firstSeenAt) && raw.firstSeenAt > 0 ? raw.firstSeenAt : 0,
      };
      const key = description.toLocaleLowerCase();
      if (removed.has(key)) continue;
      const existing = unique.get(key);
      if (existing) {
        existing.usageCount = Math.max(existing.usageCount, item.usageCount);
        existing.firstSeenAt = Math.min(existing.firstSeenAt, item.firstSeenAt);
      } else unique.set(key, item);
    }
    return [...unique.values()];
  } catch {
    return [];
  }
}

export function readItems(): string[] {
  return readDescriptionItems().map((item) => item.description);
}

function writeItems(items: DescriptionItem[], section: DescriptionSection = "item"): void {
  const protectedItems = items.filter((item) => item.usageCount > 0);
  const unusedItems = items.filter((item) => item.usageCount === 0)
    .sort((a, b) => b.firstSeenAt - a.firstSeenAt);
  // The limit applies only while there are never-selected items to evict.
  // Explicit selections are protected even if they eventually exceed the cap.
  const kept = [...protectedItems, ...unusedItems.slice(0, Math.max(0, DESCRIPTION_DICTIONARY_LIMIT - protectedItems.length))];
  localStorage.setItem(suggestionStorageKey(CACHE_KEYS[section]), JSON.stringify(kept));
}

// Capture full descriptions before the recent-timer cache shortens them.
export function rememberDescriptionItems(descriptions: string[], historicalAt?: number): void {
  try {
    const parts = descriptions.map(descriptionSuggestions);
    for (const section of ["activity", "item", "context"] as const) {
      const existing = readDescriptionItems(section);
      const known = new Set(existing.map((item) => item.description.toLocaleLowerCase()));
      const removed = removedDescriptionItems(section);
      const added: DescriptionItem[] = [];
      const firstSeenAt = historicalAt ?? Date.now();
      const candidates = section === "item" ? descriptions.flatMap(descriptionItems)
        : parts.map((part) => section === "activity" ? part.activity : part.context);
      for (const description of candidates) {
        if (!isDescriptionSuggestion(description)) continue;
        const key = description.toLocaleLowerCase();
        if (known.has(key) || removed.has(key)) continue;
        known.add(key);
        added.push({ description, usageCount: 0, firstSeenAt });
      }
      writeItems([...added, ...existing], section);
    }
  } catch (error) {
    if (historicalAt !== undefined) throw error;
    // Completion is optional when browser storage is unavailable.
  }
}

export function recordDescriptionItemSelection(description: string, section: DescriptionSection = "item"): void {
  if (!isDescriptionSuggestion(description)) return;
  try {
    const items = readDescriptionItems(section);
    const key = description.toLocaleLowerCase();
    const item = items.find((candidate) => candidate.description.toLocaleLowerCase() === key);
    if (item) item.usageCount = Math.min(Number.MAX_SAFE_INTEGER, item.usageCount + 1);
    else items.unshift({ description, usageCount: 1, firstSeenAt: Date.now() });
    writeItems(items, section);
  } catch {
    // A storage failure must not interrupt insertion into the editor.
  }
}
