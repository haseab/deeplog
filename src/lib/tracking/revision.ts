import { TrackingError, type TrackingConnection } from "./runtime";
export async function readTrackingRevision(connection: TrackingConnection) {
  const { data, error } = await connection.client.rpc("tracking_revision", { p_owner: connection.config.ownerId });
  if (error || typeof data !== "string" || !/^\d{1,18}$/.test(data)) throw new TrackingError("DeepLog changes are temporarily unavailable.");
  return data;
}
