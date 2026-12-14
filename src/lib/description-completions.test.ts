// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { completionRange, rememberDescriptionItems, searchDescriptionItems } from "./description-completions";
import { updateRecentTimersCache } from "./recent-timers-cache";

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("retains items from full descriptions that recent timers shorten", () => {
  updateRecentTimersCache([{ id: 1, description: "Planning - A detailed task description that exceeds the old fifty character cutoff, Review navigation, Publish report", project_id: 2, tag_ids: [] }]);
  expect(searchDescriptionItems("nav").map((item) => item.description)).toEqual(["Review navigation"]);
  expect(searchDescriptionItems("publish")[0].description).toBe("Publish report");
});

it("deduplicates case-insensitively and treats matching text as plain text", () => {
  rememberDescriptionItems(["Building - Review navigation, Publish report", "Building - review navigation, <example>"]);
  expect(searchDescriptionItems("nav")).toHaveLength(1);
  expect(searchDescriptionItems("<ex")[0].description).toBe("<example>");
  expect(searchDescriptionItems("Review navigation").map((item) => item.description)).toEqual(["Review navigation"]);
});

it.each(["activity", "item", "context"] as const)("keeps a completed %s first ahead of longer and fuzzy matches", async (section) => {
  const { descriptionCompletion } = await import("./description-sections");
  const { searchDescriptionSections } = await import("./description-completions");
  const description = (value: string) => section === "activity" ? `${value} - Task - sample`
    : section === "item" ? `Building - ${value} - sample` : `Building - Task - ${value}`;
  rememberDescriptionItems(["ox", "Oxygen", "Outbox"].map(description));
  const search = (query: string) => {
    const text = section === "activity" ? query : section === "item" ? `Building - ${query}` : `Building - Task - ${query}`;
    return searchDescriptionSections(descriptionCompletion(text, text.length)!).map((item) => item.description);
  };
  expect(search("o")).toContain("ox");
  expect(search("ox")).toEqual(["ox", "Oxygen", "Outbox"]);
  expect(search("OX")[0]).toBe("ox");
});

it.each(["activity", "item", "context"] as const)("removes a %s suggestion persistently without changing history or other categories", async (section) => {
  const { removeDescriptionItem, readDescriptionItems } = await import("./description-item-cache");
  const { searchDescriptionSections } = await import("./description-completions");
  const { descriptionCompletion } = await import("./description-sections");
  const entries = [{ id: 900, description: "Sample - Sample - Sample", project_id: null, tag_ids: [] }];
  updateRecentTimersCache(entries);
  removeDescriptionItem("SAMPLE", section);
  updateRecentTimersCache(entries);
  for (const category of ["activity", "item", "context"] as const) {
    const text = category === "activity" ? "Sam" : category === "item" ? "Building - Sam" : "Building - Task - Sam";
    const results = searchDescriptionSections(descriptionCompletion(text, text.length)!);
    expect(results.some((item) => item.description === "Sample")).toBe(category !== section);
    expect(readDescriptionItems(category).some((item) => item.description === "Sample")).toBe(category !== section);
  }
  const { getRecentTimers } = await import("./recent-timers-cache");
  expect(getRecentTimers().some((entry) => entry.description === entries[0].description)).toBe(true);
});

it("replaces the item around the caret and preserves adjacent items and spacing", () => {
  const text = "Planning,  Rev nav  , Publish report";
  const range = completionRange(text, text.indexOf("nav") + 2);
  expect(range.query).toBe("Rev na");
  expect(text.slice(0, range.from) + "Review navigation" + text.slice(range.to)).toBe("Planning,  Review navigation  , Publish report");
  expect(completionRange("Plan, ", 6)).toEqual({ from: 6, to: 6, query: "" });
  expect(completionRange(", Plan", 0)).toEqual({ from: 0, to: 0, query: "" });
});

it("uses the spaced hyphen as the first item boundary and extracts reusable items", () => {
  rememberDescriptionItems(["Building - Review navigation, Publish report"]);
  expect(searchDescriptionItems("Rev")[0].description).toBe("Review navigation");
  const text = "Building - Rev, Publish report";
  const range = completionRange(text, 14);
  expect(range.query).toBe("Rev");
  expect(text.slice(0, range.from) + "Review navigation" + text.slice(range.to)).toBe("Building - Review navigation, Publish report");
  expect(completionRange("Building -", 10)).toEqual({ from: 10, to: 10, query: "" });
});

it("omits the second hyphen and suffix from suggestions, including cached items", () => {
  rememberDescriptionItems(["Building - Review navigation, Fix sign-in - example-project, internal label"]);
  expect(searchDescriptionItems("sign").map((item) => item.description)).toEqual(["Fix sign-in"]);
  expect(searchDescriptionItems("example-project")).toEqual([]);
  expect(searchDescriptionItems("internal label")).toEqual([]);
  localStorage.setItem("deeplog_description_items", JSON.stringify(["Publish report - example-project"]));
  expect(searchDescriptionItems("Publish")[0].description).toBe("Publish report");
  expect(searchDescriptionItems("example-project")).toEqual([]);
});

it("keeps an existing suffix when completing the final item", () => {
  const text = "Building - Planning, Rev - example-project";
  const range = completionRange(text, text.indexOf("Rev") + 3);
  expect(range.query).toBe("Rev");
  expect(text.slice(0, range.from) + "Review navigation" + text.slice(range.to)).toBe("Building - Planning, Review navigation - example-project");
});

it("evicts the oldest never-selected items and preserves selected items", async () => {
  const { readDescriptionItems, recordDescriptionItemSelection } = await import("./description-item-cache");
  localStorage.setItem("deeplog_description_items", JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({
    description: `Task ${i}`, usageCount: 0, firstSeenAt: i + 1,
  }))));
  recordDescriptionItemSelection("Task 0");
  recordDescriptionItemSelection("TASK 0");
  // Re-encountering an old item must not renew its age or count as selection.
  rememberDescriptionItems(["Building - Task 1", "Building - New task"]);
  const items = readDescriptionItems();
  expect(items).toHaveLength(2000);
  expect(items.find((item) => item.description === "Task 0")?.usageCount).toBe(2);
  expect(items.some((item) => item.description === "Task 1")).toBe(false);
  expect(items.some((item) => item.description === "New task")).toBe(true);
});

it("migrates string caches and never evicts selected items when all slots are protected", async () => {
  const { readDescriptionItems, recordDescriptionItemSelection } = await import("./description-item-cache");
  localStorage.setItem("deeplog_description_items", JSON.stringify(["Existing task"]));
  recordDescriptionItemSelection("existing TASK");
  expect(readDescriptionItems()).toEqual([{ description: "Existing task", usageCount: 1, firstSeenAt: 0 }]);
  localStorage.setItem("deeplog_description_items", JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({
    description: `Task ${i}`, usageCount: 1, firstSeenAt: i + 1,
  }))));
  rememberDescriptionItems(["Building - Unused newcomer"]);
  expect(readDescriptionItems()).toHaveLength(2000);
  recordDescriptionItemSelection("Explicitly chosen newcomer");
  expect(readDescriptionItems()).toHaveLength(2001);
  expect(readDescriptionItems().every((item) => item.usageCount > 0)).toBe(true);
});

it("keeps separate activity, item, and context pools with hyphenated words intact", async () => {
  const { readDescriptionItems } = await import("./description-item-cache");
  rememberDescriptionItems(["Building - Fix sign-in, Review navigation - alpha-project", "Investigating"]);
  expect(readDescriptionItems("activity").map((item) => item.description)).toEqual(["Building", "Investigating"]);
  expect(readDescriptionItems("item").map((item) => item.description)).toEqual(["Fix sign-in", "Review navigation"]);
  expect(readDescriptionItems("context").map((item) => item.description)).toEqual(["alpha-project"]);
});

it("ranks by the typed activity and then by activity plus items, without inflating reloads", async () => {
  const { descriptionCompletion } = await import("./description-sections");
  const { descriptionAffinities, readDescriptionHistory } = await import("./description-history");
  const { searchDescriptionSections } = await import("./description-completions");
  const entries = [
    { id: 1, description: "Building - Analyze layout - alpha-project", project_id: null, tag_ids: [] },
    { id: 2, description: "Investigating - Analyze traces - beta-project", project_id: null, tag_ids: [] },
    { id: 3, description: "Building - Fix sign-in - gamma-project", project_id: null, tag_ids: [] },
  ];
  updateRecentTimersCache(entries);
  const query = "Investigating - Analyze";
  const completion = descriptionCompletion(query, query.length)!;
  const once = [...descriptionAffinities(completion)];
  updateRecentTimersCache(entries);
  expect([...descriptionAffinities(completion)]).toEqual(once);
  expect(readDescriptionHistory()).toHaveLength(3);
  expect(searchDescriptionSections(completion)[0].description).toBe("Analyze traces");
  const contextQuery = "Building - Fix sign-in - ";
  const context = descriptionCompletion(contextQuery, contextQuery.length)!;
  expect(searchDescriptionSections(context)[0].description).toBe("gamma-project");
  // Editing a source replaces its evidence instead of retaining both versions.
  updateRecentTimersCache([{ ...entries[1], description: "Building - Analyze traces - beta-project" }]);
  expect(descriptionAffinities(completion).get("analyze traces")).toBeUndefined();
});

it("keeps a clear prefix match above a context-favored fuzzy match", async () => {
  const { descriptionCompletion } = await import("./description-sections");
  const { searchDescriptionSections } = await import("./description-completions");
  updateRecentTimersCache(Array.from({ length: 100 }, (_, id) => ({
    id, description: "Building - Alpha navigation - alpha-project", project_id: null, tag_ids: [],
  })));
  rememberDescriptionItems(["Investigating - Navigation review - beta-project"]);
  const text = "Building - Nav";
  expect(searchDescriptionSections(descriptionCompletion(text, text.length)!)[0].description).toBe("Navigation review");
});

it("identifies all three cursor sections and replaces only the active range", async () => {
  const { descriptionCompletion } = await import("./description-sections");
  const text = "Build - Planning, Rev - alpha";
  for (const [partial, section, replacement] of [["Build", "activity", "Building"], ["Rev", "item", "Review navigation"], ["alpha", "context", "alpha-project"]] as const) {
    const completion = descriptionCompletion(text, text.indexOf(partial) + partial.length)!;
    expect(completion.section).toBe(section);
    expect(completion.query).toBe(partial);
    expect(text.slice(0, completion.from) + replacement + text.slice(completion.to)).toBe(text.replace(partial, replacement));
  }
});

it("maps multiline rich-text completions back to the correct document positions", async () => {
  const { Schema } = await import("@tiptap/pm/model");
  const { documentDescriptionCompletion } = await import("./description-completions");
  const schema = new Schema({
    nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*", group: "block" }, text: { group: "inline" } },
    marks: { strong: {} },
  });
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, schema.text("Building -", [schema.mark("strong")])),
    schema.node("paragraph", null, [schema.text("Planning, "), schema.text("Rev", [schema.mark("strong")]), schema.text(" - alpha")]),
  ]);
  let caret = 0;
  doc.descendants((node, pos) => { if (node.text === "Rev") caret = pos + 3; });
  const completion = documentDescriptionCompletion(doc, caret)!;
  expect(completion.section).toBe("item");
  expect(completion.activity).toBe("Building");
  expect(completion.items).toEqual(["Planning"]);
  expect(doc.textBetween(completion.from, completion.to)).toBe("Rev");
});

it.each(["activity", "context"] as const)("preserves selected %s suggestions and evicts old unused ones", async (section) => {
  const { readDescriptionItems, recordDescriptionItemSelection } = await import("./description-item-cache");
  const key = section === "activity" ? "deeplog_description_activities" : "deeplog_description_contexts";
  localStorage.setItem(key, JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({
    description: `Choice ${i}`, usageCount: 0, firstSeenAt: i + 1,
  }))));
  recordDescriptionItemSelection("Choice 0", section);
  rememberDescriptionItems([section === "activity" ? "New activity - Task - known-context" : "Building - Task - new-context"]);
  const items = readDescriptionItems(section);
  expect(items).toHaveLength(2000);
  expect(items.find((item) => item.description === "Choice 0")?.usageCount).toBe(1);
  expect(items.some((item) => item.description === "Choice 1")).toBe(false);
});

it("never caches or suggests more than ten words in any category or historical relationship", async () => {
  const { descriptionCompletion } = await import("./description-sections");
  const { searchDescriptionSections } = await import("./description-completions");
  const { readDescriptionItems, recordDescriptionItemSelection } = await import("./description-item-cache");
  const { readDescriptionHistory } = await import("./description-history");
  const ten = "one two three four five six seven eight nine ten";
  const eleven = `${ten} eleven`;
  updateRecentTimersCache([
    { id: 1, description: `${eleven} - Valid item - good-context`, project_id: null, tag_ids: [] },
    { id: 2, description: `Building - ${eleven}, Valid item - ${eleven}`, project_id: null, tag_ids: [] },
    { id: 3, description: `${ten} - ${ten} - ${ten}`, project_id: null, tag_ids: [] },
  ]);
  for (const section of ["activity", "item", "context"] as const) {
    recordDescriptionItemSelection(eleven, section);
    const items = readDescriptionItems(section).map((item) => item.description);
    expect(items).not.toContain(eleven);
    expect(items).toContain(ten);
    const text = section === "activity" ? "one" : section === "item" ? "Building - one" : "Building - Valid item - one";
    const suggestions = searchDescriptionSections(descriptionCompletion(text, text.length)!);
    expect(suggestions.some((item) => item.description === ten)).toBe(true);
    expect(suggestions.some((item) => item.description === eleven)).toBe(false);
  }
  expect(JSON.stringify(readDescriptionHistory())).not.toContain(eleven);
  expect(localStorage.getItem("deeplog_description_history_v1")).not.toContain(eleven);
});

it("filters previously cached overlong suggestions even when they were selected", async () => {
  const { readDescriptionItems } = await import("./description-item-cache");
  const tooLong = "one two three four five six seven eight nine ten eleven";
  for (const [section, key] of [["activity", "activities"], ["item", "items"], ["context", "contexts"]] as const) {
    localStorage.setItem(`deeplog_description_${key}`, JSON.stringify([{ description: tooLong, usageCount: 5, firstSeenAt: 1 }]));
    expect(readDescriptionItems(section)).toEqual([]);
  }
});


it("offers distinct projects for a context and ranks the matching description first", async () => {
  const { descriptionCompletion } = await import("./description-sections");
  const { searchDescriptionSections } = await import("./description-completions");
  updateRecentTimersCache([
    { id: 11, description: "Writing - Release notes - alpha", project_id: 7, tag_ids: [8] },
    { id: 12, description: "Planning - Roadmap - ALPHA", project_id: 9, tag_ids: [] },
    { id: 13, description: "Planning - Roadmap - alpha", project_id: 9, tag_ids: [] },
  ]);
  const text = "Writing - Release notes - al";
  const search = () => searchDescriptionSections(descriptionCompletion(text, text.length)!);
  expect(search().map(item => item.projectId)).toEqual([7, 9]);
  expect(search().every(item => item.tagIds.length === 0)).toBe(true);
  // Editing a source entry replaces its old project association.
  updateRecentTimersCache([{ id: 11, description: "Writing - Release notes - alpha", project_id: 10, tag_ids: [] }]);
  expect(search().map(item => item.projectId)).toEqual([10, 9]);
});

it("keeps the project for newly remembered timers and full descriptions with long items", async () => {
  const { addToRecentTimers } = await import("./recent-timers-cache");
  const { descriptionCompletion } = await import("./description-sections");
  const { searchDescriptionSections } = await import("./description-completions");
  addToRecentTimers({ id: 51, description: `Writing - ${"Detailed task ".repeat(8)} - alpha`, projectId: 7, tagIds: [], usageCount: 1 });
  const text = "Writing - Task - al";
  expect(searchDescriptionSections(descriptionCompletion(text, text.length)!)[0].projectId).toBe(7);
});

it("recovers legacy context projects by source ID even when recent descriptions were shortened", async () => {
  const { descriptionCompletion } = await import("./description-sections");
  const { searchDescriptionSections } = await import("./description-completions");
  const { rememberDescriptionHistory } = await import("./description-history");
  localStorage.setItem("deeplog_description_history_v1", JSON.stringify([
    { id: 71, activity: "Building", items: ["Review layout"], context: "sample-context" },
  ]));
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([
    { id: 71, description: "Building", projectId: 7, tagIds: [], usageCount: 1 },
  ]));
  rememberDescriptionItems(["Building - Review layout - sample-context"]);
  const text = "Building - Review layout - sample";
  const search = () => searchDescriptionSections(descriptionCompletion(text, text.length)!);
  expect(search().map(item => item.projectId)).toEqual([7]);
  // Newer source data wins over the older recent-timer snapshot.
  rememberDescriptionHistory([{ id: 71, description: "Building - Review layout - sample-context", project_id: 9 }]);
  expect(search().map(item => item.projectId)).toEqual([9]);
  rememberDescriptionHistory([{ id: 71, description: "Building - Review layout - sample-context", project_id: null }]);
  expect(search().map(item => item.projectId)).toEqual([null]);
});


it("associates every cached third-section context with its project before history is populated", async () => {
  const { descriptionCompletion } = await import("./description-sections");
  const { searchDescriptionSections } = await import("./description-completions");
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([
    { id: 81, description: "Building - Review layout - alpha", projectId: 7, tagIds: [], usageCount: 1 },
    { id: 82, description: "Planning - Review roadmap - beta", projectId: 7, tagIds: [], usageCount: 1 },
    { id: 83, description: "Writing - Draft report - gamma", projectId: 9, tagIds: [], usageCount: 1 },
    { id: 84, description: "Reviewing - Read report - alpha", projectId: 9, tagIds: [], usageCount: 1 },
  ]));
  const text = "Building - New task - ";
  const suggestions = searchDescriptionSections(descriptionCompletion(text, text.length)!);
  expect(suggestions.filter(item => item.description === "alpha").map(item => item.projectId)).toEqual([7, 9]);
  expect(suggestions.find(item => item.description === "beta")?.projectId).toBe(7);
  expect(suggestions.find(item => item.description === "gamma")?.projectId).toBe(9);
});
