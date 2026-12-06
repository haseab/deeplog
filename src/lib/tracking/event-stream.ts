import type { TrackingNotification } from "./change-notifications";
type Source = { subscribe(listener: (event: TrackingNotification) => void): () => void };
/** Bounded, content-free SSE. Heartbeats touch no database; slow consumers close
 * instead of building an unbounded output queue. */
export function trackingEventStream(signal: AbortSignal, source: Source, readRevision: () => Promise<string>) {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const resources: { detach?: () => void; heartbeat?: ReturnType<typeof setInterval>; lifetime?: ReturnType<typeof setTimeout> } = {};
      const close = () => {
        if (closed) return; closed = true;
        clearInterval(resources.heartbeat); clearTimeout(resources.lifetime); resources.detach?.(); signal.removeEventListener("abort", close);
        try { controller.close(); } catch { /* Reader cancellation already closed it. */ }
      };
      cleanup = close;
      const send = (event: string, value: unknown) => {
        if (closed) return;
        if ((controller.desiredSize ?? 1) <= 0) { close(); return; }
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`));
      };
      if (signal.aborted) { close(); return; }
      signal.addEventListener("abort", close, { once: true });
      try { resources.detach = source.subscribe(event => send("revision", event)); }
      catch { close(); return; }
      if (closed) { resources.detach(); return; }
      // Subscribe before reading, so a write during connection establishment
      // is either in this read or delivered by the established subscription.
      void readRevision().then(revision => send("revision", { revision }), () => close());
      resources.heartbeat = setInterval(() => {
        if (closed) return;
        if ((controller.desiredSize ?? 1) <= 0) { close(); return; }
        controller.enqueue(encoder.encode(": heartbeat\n\n"));
      }, 20000);
      resources.lifetime = setTimeout(close, 5 * 60000);
    },
    cancel() { cleanup(); },
  }, { highWaterMark: 8 });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no" } });
}
