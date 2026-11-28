import * as chrono from "chrono-node";

export function initialArchiveQuery(query: string, from?: string, to?: string) {
  if (from || to) return { query, from: from || "", to: to || "" };
  if (/^\d{4}-\d{2}-\d{2}/.test(query) && /\b(from|to)\b/i.test(query)) {
    const parsed = chrono.parse(query)[0];
    if (parsed?.end && parsed.start.isCertain("hour")) {
      return { query: "", from: parsed.start.date().toISOString(), to: parsed.end.date().toISOString() };
    }
  }
  return { query, from: "", to: "" };
}
