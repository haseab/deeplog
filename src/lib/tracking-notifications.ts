import { deepLogFrontendHost } from "./frontend-runtime";
import { validTrackingNotification, type TrackingNotification } from "./tracking-notification";
export function subscribeTrackingNotifications(listener: (event: TrackingNotification) => void): () => void {
  const host = deepLogFrontendHost().subscribeTrackingNotifications;
  if (host) return host(listener);
  if (typeof EventSource === "undefined") { queueMicrotask(() => listener({ state: "closed" })); return () => {}; }
  const source = new EventSource("/api/tracking/events");
  let closed = false;
  source.addEventListener("revision", event => {
    if (closed) return;
    try { const value: unknown = JSON.parse((event as MessageEvent).data); if (validTrackingNotification(value)) listener(value); }
    catch { /* Invalid messages never move a cursor. */ }
  });
  source.onerror = () => { if (!closed) { closed = true; source.close(); listener({ state: "closed" }); } };
  return () => { closed = true; source.close(); };
}
