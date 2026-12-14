export const TRACKING_BACKEND_HEADER = "x-deeplog-backend";
export const NATIVE_TRACKING_TOKEN = "deeplog-storage";
export const TRACKING_BACKEND_KEY = "deeplog.tracking-backend";
export const DEEPLOG_SIGN_IN_REQUIRED_EVENT = "deeplog-sign-in-required";
export type TrackingBackend = "toggl" | "deeplog";

export function browserTrackingBackend(): TrackingBackend {
  try {
    if (typeof localStorage === "undefined" || typeof localStorage.getItem !== "function")
      return "toggl";
    const token = localStorage.getItem("toggl_session_token");
    // A real Toggl credential takes precedence over a stale private preference.
    if (token && token !== NATIVE_TRACKING_TOKEN) return "toggl";
    return localStorage.getItem(TRACKING_BACKEND_KEY) === "deeplog" ||
      token === NATIVE_TRACKING_TOKEN
      ? "deeplog"
      : "toggl";
  } catch {
    return "toggl";
  }
}
export function selectBrowserTrackingBackend(backend: TrackingBackend) {
  localStorage.setItem(TRACKING_BACKEND_KEY, backend);
}

const TOGGL_BACKUP_KEY = "deeplog.saved-toggl-session";
/** Keep provider identities and browser draft/cache namespaces separate. */
export function activateNativeTracking() {
  const token = localStorage.getItem("toggl_session_token");
  if (token && token !== NATIVE_TRACKING_TOKEN) localStorage.setItem(TOGGL_BACKUP_KEY, token);
  localStorage.setItem("toggl_session_token", NATIVE_TRACKING_TOKEN);
  selectBrowserTrackingBackend("deeplog");
}
export function activateTogglTracking(): string | null {
  let token = localStorage.getItem("toggl_session_token");
  if (token === NATIVE_TRACKING_TOKEN) {
    token = localStorage.getItem(TOGGL_BACKUP_KEY);
    if (token && token !== NATIVE_TRACKING_TOKEN)
      localStorage.setItem("toggl_session_token", token);
    else {
      localStorage.removeItem("toggl_session_token");
      token = null;
    }
  }
  selectBrowserTrackingBackend("toggl");
  return token;
}
export function resetTrackingConnection() {
  localStorage.removeItem("toggl_session_token");
  localStorage.removeItem(TOGGL_BACKUP_KEY);
  selectBrowserTrackingBackend("toggl");
}
