export type TrackingNotification = {
  state?: "connecting" | "connected" | "degraded" | "closed";
  revision?: string;
};
export function validTrackingNotification(value: unknown): value is TrackingNotification {
  if (!value || typeof value !== "object") return false;
  const event = value as TrackingNotification;
  return (event.state === undefined || ["connecting", "connected", "degraded", "closed"].includes(event.state)) &&
    (event.revision === undefined || typeof event.revision === "string" && /^\d{1,18}$/.test(event.revision)) &&
    (event.state !== undefined || event.revision !== undefined);
}
