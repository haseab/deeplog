import type { RecentTimerEntry } from "./recent-timers-cache";
export type RecentTimerOperation = { kind: "seed" | "observe" | "increment" | "reset" | "delete"; timer: RecentTimerEntry; id: string };
export function timerKey(timer: RecentTimerEntry) {
  return JSON.stringify([timer.description, timer.projectId, [...timer.tagIds].sort((a,b) => a-b)]);
}
export function validRecentTimer(value: unknown): value is RecentTimerEntry {
  if (!value || typeof value !== "object") return false;
  const t = value as RecentTimerEntry;
  return Number.isSafeInteger(t.id) && typeof t.description === "string" && t.description.length <= 2000
    && (t.projectId === null || Number.isSafeInteger(t.projectId)) && Array.isArray(t.tagIds)
    && t.tagIds.length <= 100 && t.tagIds.every(Number.isSafeInteger)
    && Number.isSafeInteger(t.usageCount) && t.usageCount >= 0 && t.usageCount <= 2147483647;
}
/** Replay unsent edits over a server snapshot so a slow response cannot undo typing or ranking. */
export function replayRecentTimerOperations(timers: RecentTimerEntry[], operations: RecentTimerOperation[]) {
  const merged = new Map(timers.map(t => [timerKey(t), { ...t }]));
  for (const {kind,timer} of operations) {
    const key = timerKey(timer), old = merged.get(key);
    if (kind === "delete") merged.delete(key);
    else if (kind === "reset") { if(old) merged.set(key,{...old,usageCount:0}); }
    else merged.set(key,{...timer,usageCount:kind === "increment" ? (old?.usageCount ?? 0)+1 : Math.max(old?.usageCount ?? 0,timer.usageCount)});
  }
  return [...merged.values()];
}
