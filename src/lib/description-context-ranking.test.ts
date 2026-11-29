// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { searchDescriptionSections } from "./description-completions";
import { recordDescriptionItemSelection } from "./description-item-cache";
import { descriptionCompletion } from "./description-sections";
import { updateRecentTimersCache } from "./recent-timers-cache";

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const entry = (id: number, description: string) => ({ id, description, project_id: null, tag_ids: [] });
const search = (text: string) => searchDescriptionSections(descriptionCompletion(text, text.length)!).map((item) => item.description);

it("keeps an exact item relationship above frequent activity history and global selections", () => {
  updateRecentTimersCache([
    entry(1, "Publishing - #release-2 - studio"),
    ...Array.from({ length: 1000 }, (_, i) => entry(i + 2, "Publishing - Other task - common")),
  ]);
  for (let i = 0; i < 50; i++) recordDescriptionItemSelection("common", "context");
  expect(search("Publishing - #release-2 - ").slice(0, 2)).toEqual(["studio", "common"]);
  expect(search("Publishing - #RELEASE-2 - ")[0]).toBe("studio");
});

it("uses frequency within the matching relationship, without adding unrelated activity counts", () => {
  updateRecentTimersCache([
    entry(1, "Publishing - #release-2 - studio"),
    entry(2, "Publishing - #release-2 - studio"),
    entry(3, "Publishing - #release-2 - common"),
    ...Array.from({ length: 1000 }, (_, i) => entry(i + 4, "Publishing - Other task - common")),
  ]);
  expect(search("Publishing - #release-2 - ").slice(0, 2)).toEqual(["studio", "common"]);
});

it("backs off from activity plus item to item, then activity, then global history", () => {
  updateRecentTimersCache([
    entry(1, "Publishing - Other task - activity-context"),
    entry(2, "Reviewing - #release-2 - item-context"),
    entry(3, "Reviewing - Other task - global-context"),
    entry(4, "Publishing - #release-2 - exact-context"),
  ]);
  expect(search("Publishing - #release-2 - ")).toEqual(["exact-context", "item-context", "activity-context", "global-context"]);
  expect(search("Publishing - Unseen task - ").slice(0, 2)).toEqual(["activity-context", "exact-context"]);
  expect(search("Unseen activity - Unseen task - ")).toHaveLength(4);
});

it("preserves text relevance and replaces relationship evidence when source entries change", () => {
  updateRecentTimersCache([
    entry(1, "Publishing - #release-2 - Archive notes"),
    entry(2, "Reviewing - Other task - Notes"),
    entry(3, "Reviewing - Other task - Notes extended"),
  ]);
  expect(search("Publishing - #release-2 - Notes")).toEqual(["Notes", "Notes extended", "Archive notes"]);
  updateRecentTimersCache([entry(1, "Publishing - #release-2 - updated-context")]);
  expect(search("Publishing - #release-2 - ")[0]).toBe("updated-context");
});
