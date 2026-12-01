import { browserTrackingBackend } from "./tracking-backend";

/** Browser-only read snapshots. Never store credentials or decrypted entries. */
export async function trackerCacheScope(): Promise<string | null> {
  try {
    const token = localStorage.getItem("toggl_session_token");
    if (!token) return null;
    const backend = browserTrackingBackend();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${backend}:${token}`));
    if (localStorage.getItem("toggl_session_token") !== token || browserTrackingBackend() !== backend) return null;
    return "deeplog.tracker-cache.v1:" + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
  } catch { return null; }
}
export function readTrackerCache<T>(scope: string | null, key: string): T | null {
  if (!scope) return null;
  try { return JSON.parse(localStorage.getItem(scope) ?? "{}")[key]?.value ?? null; }
  catch { return null; }
}
export function writeTrackerCache(scope: string | null, key: string, value: unknown) {
  if (!scope) return;
  try {
    const cached = JSON.parse(localStorage.getItem(scope) ?? "{}");
    cached[key] = { at: Date.now(), value };
    const recent = Object.entries(cached).sort((a, b) => (b[1] as {at:number}).at - (a[1] as {at:number}).at).slice(0, 6);
    const serialized = JSON.stringify(Object.fromEntries(recent));
    if (serialized.length <= 1_500_000) localStorage.setItem(scope, serialized);
  } catch { /* Storage limits must not block tracking or network refreshes. */ }
}
