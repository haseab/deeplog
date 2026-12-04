import { deepLogFrontendHost } from "./frontend-runtime";
import { apiFetch, togglRetryAt } from "./api-fetch";
import { browserTrackingBackend, TRACKING_BACKEND_HEADER } from "./tracking-backend";
import { TogglRateLimitError, retryAfterSeconds } from "./toggl-rate-limit";
import { accumulateRecentTimerHistory, recentTimerDictionarySize, RECENT_TIMER_DICTIONARY_LIMIT, type RecentHistoryEntry } from "./recent-timers-cache";

export const BACKFILL_PAGE_DELAY = 15_000;
export type HistoryCoverage = {
  version: 1; from: string; to: string; page: number;
  oldestAccumulatedDate: string | null;
  coveredFrom: string | null; coveredTo: string | null;
  status: "loading" | "complete" | "full";
};
const coverageKey = (account: string) => `deeplog_recent_coverage_v1:${browserTrackingBackend()}:${account}`;
export function readHistoryCoverage(account: string): HistoryCoverage | null {
  try {
    const state = JSON.parse(localStorage.getItem(coverageKey(account)) || "null");
    const validDate = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
    return state?.version === 1 && validDate(state.from) && validDate(state.to) && state.from <= state.to &&
      Number.isSafeInteger(state.page) && state.page >= 0 && ["loading", "complete", "full"].includes(state.status) &&
      [state.oldestAccumulatedDate, state.coveredFrom, state.coveredTo].every(value => value === null || validDate(value)) &&
      (state.coveredFrom === null) === (state.coveredTo === null) ? state : null;
  } catch { return null; }
}
function threeMonthsBefore(today: string) {
  const date = new Date(`${today}T12:00:00Z`), day = date.getUTCDate();
  date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() - 3);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}
const encrypted = (description: string) => /^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(description);
function validEntry(value: unknown): value is RecentHistoryEntry {
  const entry = value as RecentHistoryEntry;
  return !!entry && Number.isSafeInteger(entry.id) && typeof entry.description === "string" &&
    (entry.project_id === null || Number.isSafeInteger(entry.project_id)) && Array.isArray(entry.tag_ids) &&
    entry.tag_ids.every(Number.isSafeInteger) && typeof entry.start === "string" && Number.isFinite(Date.parse(entry.start));
}

/** One bounded, read-only page. Checkpoint only after every local cache has saved. */
export async function backfillRecentSuggestions(account: string, signal: AbortSignal,
  decode: (entry: RecentHistoryEntry) => RecentHistoryEntry = entry => entry,
  today = new Date().toISOString().slice(0, 10)): Promise<number | null> {
  const token = localStorage.getItem("toggl_session_token"), backend = browserTrackingBackend();
  const active = () => !signal.aborted && localStorage.getItem("deeplog_recent_active_account") === account &&
    localStorage.getItem("toggl_session_token") === token && browserTrackingBackend() === backend;
  if (!account || !token || !active()) return null;
  if (!navigator.onLine || document.visibilityState === "hidden" || deepLogFrontendHost().isActive?.() === false) return BACKFILL_PAGE_DELAY;
  const cooldown = togglRetryAt(token) - Date.now();
  if (cooldown > 0) return cooldown;
  const key = coverageKey(account), target = threeMonthsBefore(today);
  let state = readHistoryCoverage(account);
  if (state && state.to < target) state = null; // Discard a cursor for an entirely expired window.
  if (!state || state.status !== "loading") {
    if (state?.coveredFrom && state.coveredFrom <= target && state.coveredTo === today) return null;
    const continuous = !!state?.coveredTo && state.coveredTo >= target;
    state = { version: 1,
      from: continuous && state?.coveredFrom && state.coveredFrom <= target ? state.coveredTo! : target,
      to: today, page: 0, oldestAccumulatedDate: state?.oldestAccumulatedDate ?? null,
      coveredFrom: continuous ? state?.coveredFrom ?? null : null,
      coveredTo: continuous ? state?.coveredTo ?? null : null, status: "loading" };
  }
  if (recentTimerDictionarySize() >= RECENT_TIMER_DICTIONARY_LIMIT) {
    localStorage.setItem(key, JSON.stringify({ ...state, status: "full" }));
    return null;
  }
  // Persist the fixed date range before requesting, so reopening resumes the same page.
  localStorage.setItem(key, JSON.stringify(state));
  const params = new URLSearchParams({ from_date: state.from, to_date: state.to, page: String(state.page), limit: "100" });
  try {
    const response = await apiFetch(`/api/time-entries/search?${params}`, { signal, cache: "no-store",
      headers: { "x-toggl-session-token": token, [TRACKING_BACKEND_HEADER]: backend } });
    if (!active()) return null;
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) return retryAfterSeconds(response.headers.get("Retry-After"), response.status === 402 ? 3600 : 60) * 1000;
    const data = await response.json();
    if (!active()) return null;
    if (!Array.isArray(data.timeEntries) || !data.timeEntries.every(validEntry) ||
      typeof data.pagination?.hasMore !== "boolean" || (data.pagination.hasMore && !data.timeEntries.length)) return 60_000;
    const entries: RecentHistoryEntry[] = data.timeEntries.map(decode);
    // Locked/undecodable ciphertext must never become an autocomplete candidate.
    if (entries.some(entry => encrypted(entry.description))) return null;
    accumulateRecentTimerHistory(entries);
    const oldest = entries.map(entry => entry.start.slice(0, 10)).sort()[0];
    state.oldestAccumulatedDate = oldest && (!state.oldestAccumulatedDate || oldest < state.oldestAccumulatedDate) ? oldest : state.oldestAccumulatedDate;
    const full = recentTimerDictionarySize() >= RECENT_TIMER_DICTIONARY_LIMIT;
    if (!data.pagination.hasMore) {
      state.coveredFrom = state.coveredFrom && state.coveredFrom < state.from ? state.coveredFrom : state.from;
      state.coveredTo = state.to;
    }
    state.status = full ? "full" : data.pagination.hasMore ? "loading" : "complete";
    state.page++;
    localStorage.setItem(key, JSON.stringify(state));
    return state.status === "loading" || (!full && state.to < today) ? BACKFILL_PAGE_DELAY : null;
  } catch (error) {
    if (!active()) return null;
    return error instanceof TogglRateLimitError ? Math.max(BACKFILL_PAGE_DELAY, error.retryAt - Date.now()) : 60_000;
  }
}
