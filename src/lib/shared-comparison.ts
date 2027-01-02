import type { SharedReview } from "./together";

export type TimelineCopy = { description: string; start: string; stop: string | null };
export type Comparison = { mine: TimelineCopy; theirs: TimelineCopy; versions: Record<string,string> };
const core = ["description", "start", "stop"] as const;

export function comparableFields(item: SharedReview) {
  if (item.kind === "save" || item.kind === "share") return [...core];
  if (item.kind !== "edit" || !item.fields.length ||
      item.fields.some(field => !core.some(key => key === field))) return [];
  return core.filter(key => item.fields.includes(key));
}

export function differences(item: SharedReview, {mine, theirs}: Comparison) {
  // Toggl stores second precision. A running timer is distinct from a stopped one.
  const seconds = (time: string | null) => time === null ? null : Math.floor(Date.parse(time) / 1000);
  return comparableFields(item).filter(field => field === "description"
    ? mine.description !== theirs.description
    : seconds(mine[field]) !== seconds(theirs[field]));
}
