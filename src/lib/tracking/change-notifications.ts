import type { SupabaseClient, RealtimeChannel } from "@supabase/supabase-js";

export type TrackingNotification = { state: "connecting" | "connected" | "degraded"; revision?: string };
type Subscription = { channel: RealtimeChannel; listeners: Set<(event: TrackingNotification) => void>; event: TrackingNotification; idle?: ReturnType<typeof setTimeout> };
const subscriptions = new WeakMap<SupabaseClient, Map<string, Subscription>>();
const revision = (value: unknown) => typeof value === "string" && /^\d{1,18}$/.test(value) ? value : typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;

/** One upstream socket per owner/process, shared by streams and host adapters.
 * No polling, entry contents, or credentials are published to listeners. */
export function trackingNotifications(client: SupabaseClient, owner: string) {
  return {
    subscribe(listener: (event: TrackingNotification) => void) {
      let owners = subscriptions.get(client);
      if (!owners) subscriptions.set(client, owners = new Map());
      let active = owners.get(owner);
      if (!active) {
        active = { channel: client.channel(`tracking-changes:${owner}`), listeners: new Set(), event: { state: "connecting" } };
        owners.set(owner, active);
        const notify = (event: TrackingNotification) => {
          active!.event = event;
          for (const callback of [...active!.listeners]) { try { callback(event); } catch { /* Isolate consumers. */ } }
        };
        active.channel.on("postgres_changes", { event: "UPDATE", schema: "public", table: "tracking_changes", filter: `owner_id=eq.${owner}` }, payload => {
          const next = revision(payload.new.revision);
          if (!next) { notify({ state: "degraded" }); return; }
          if (active!.event.revision && BigInt(next) <= BigInt(active!.event.revision)) return;
          notify({ state: "connected", revision: next });
        }).subscribe(status => notify({ state: status === "SUBSCRIBED" ? "connected" : "degraded", revision: active!.event.revision }));
      }
      clearTimeout(active.idle);
      active.listeners.add(listener);
      try { listener(active.event); } catch { /* Isolate a failing consumer. */ }
      let closed = false;
      return () => {
        if (closed) return; closed = true;
        active!.listeners.delete(listener);
        if (!active!.listeners.size) active!.idle = setTimeout(() => {
          if (active!.listeners.size || owners!.get(owner) !== active) return;
          owners!.delete(owner); void client.removeChannel(active!.channel);
        }, 5000);
      };
    },
  };
}
