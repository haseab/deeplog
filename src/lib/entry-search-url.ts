import { differenceInCalendarDays, format, parseISO, subDays } from "date-fns";
import { descriptionMatch, isDescriptionMatch, searchParamsForEntries, validDescriptionConditions, type EntrySearch } from "./entry-search";

const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(parseISO(value).getTime());
const validId = (id: string) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));

export function readSearchLink(params: Pick<URLSearchParams, "get">) {
  if (params.get("view") !== "search") return null;
  const from = params.get("from_date") ?? "";
  const to = params.get("to_date") ?? "";
  const text = params.get("q") ?? "";
  const match = params.get("match") ?? "phrase";
  const combine = params.get("combine") ?? "and";
  const projects = params.get("projects")?.split(",") ?? [];
  const tags = params.get("tags")?.split(",") ?? [];
  const hasTD = params.get("hasTD");
  if (!validDate(from) || !validDate(to) || from > to || !isDescriptionMatch(match)
    || text.length > 3000 || (match !== "phrase" && descriptionMatch(match).needsText && !text.trim())
    || (combine !== "and" && combine !== "or") || (hasTD !== null && hasTD !== "1")
    || projects.some(id => id !== "none" && !validId(id)) || !tags.every(validId)) return null;

  const search: EntrySearch = { from, to, text, match, projects, tags, combine, hasTD: hasTD === "1" };
  const rules = params.get("conditions");
  if (rules !== null) {
    try {
      const conditions: unknown = JSON.parse(rules);
      if (!validDescriptionConditions(conditions)) return null;
      search.conditions = conditions;
    } catch { return null; }
  }
  const page = Number(params.get("page"));
  return { search, page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
}

// Keep the underlying timeline's from/to, context, and fragment intact.
// Browser page numbers start at one. The search API starts at zero.
export function searchLink(href: string, search: EntrySearch | null, page = 1) {
  const url = new URL(href);
  const params = url.searchParams;
  if (params.get("view") === "search") {
    for (const key of ["view", "from_date", "to_date", "page", "q", "match", "projects", "tags", "combine", "conditions", "hasTD"]) params.delete(key);
  }
  if (search) {
    params.set("view", "search");
    searchParamsForEntries(search, page).forEach((value, key) => params.set(key, value));
    if (search.hasTD) params.set("hasTD", "1");
  }
  return url.href;
}

export function previousSearchRange(search: EntrySearch) {
  const start = parseISO(search.from);
  const days = differenceInCalendarDays(parseISO(search.to), start) + 1;
  return {
    ...search,
    from: format(subDays(start, days), "yyyy-MM-dd"),
    to: format(subDays(start, 1), "yyyy-MM-dd"),
  };
}
