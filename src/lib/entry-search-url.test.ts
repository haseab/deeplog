import test from "node:test";
import assert from "node:assert/strict";
import { previousSearchRange, readSearchLink, searchLink } from "./entry-search-url";
import { searchParamsForEntries, type EntrySearch } from "./entry-search";

const search: EntrySearch = {
  from: "2024-03-01", to: "2024-03-08", text: "notes & plans + #1", match: "exact",
  projects: ["none", "42"], tags: ["3", "4"], combine: "or", hasTD: true,
  conditions: [{ match: "empty", text: "" }, { match: "not-contains", text: "draft" }],
};
const timeline = "https://example.com/?from=2024-01-01&to=2024-01-02&context=12#history";

test("a refreshed link restores all filters, preserving the original timeline when closed", () => {
  const href = searchLink(timeline, search, 3);
  const params = new URL(href).searchParams;
  assert.equal(params.get("page"), "3");
  assert.equal(params.get("view"), "search");
  const restored = readSearchLink(params)!;
  assert.deepEqual(restored, { search, page: 3 });
  const api = searchParamsForEntries(restored.search, restored.page - 1);
  assert.equal(api.get("page"), "2");
  assert.equal(api.has("hasTD"), false);
  assert.equal(searchLink(href, null), timeline);
});

test("new searches clear old criteria and reset the page, including date-only searches", () => {
  const href = searchLink(searchLink(timeline, search, 4), {
    from: search.from, to: search.to, text: "", match: "phrase", projects: [], tags: [],
  });
  const params = new URL(href).searchParams;
  for (const key of ["q", "conditions", "match", "combine", "projects", "tags", "hasTD"]) assert.equal(params.has(key), false);
  assert.equal(readSearchLink(params)?.page, 1);
});

test("invalid links do not apply broken filters, and bad page numbers default to one", () => {
  for (const [key, value] of Object.entries({ view: "other", from_date: "2024-02-30", to_date: "2023-01-01", conditions: "{", tags: "none", match: "bad" })) {
    const params = new URL(searchLink(timeline, search)).searchParams;
    params.set(key, value);
    assert.equal(readSearchLink(params), null);
  }
  for (const value of ["0", "-1", "1.5", "Infinity"]) {
    const params = new URL(searchLink(timeline, search)).searchParams;
    params.set("page", value);
    assert.equal(readSearchLink(params)?.page, 1);
  }
});

test("previous windows are adjacent, inclusive and retain filters across calendar boundaries", () => {
  for (const [from, to, previousFrom, previousTo] of [
    ["2024-03-01", "2024-03-08", "2024-02-22", "2024-02-29"],
    ["2025-01-01", "2025-01-01", "2024-12-31", "2024-12-31"],
    ["2024-03-09", "2024-03-11", "2024-03-06", "2024-03-08"],
  ]) {
    assert.deepEqual(previousSearchRange({ ...search, from, to }), { ...search, from: previousFrom, to: previousTo });
  }
});
