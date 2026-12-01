// Keep unsent writes attached to their optimistic UI transaction in this tab.
// A request that may have reached the server is retried only with native
// DeepLog's stable idempotency key. Direct Toggl writes are never replayed.
let waiting = 0;
const listeners = new Set<() => void>();
export const subscribeOfflineWrites = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const offlineWriteCount = () => waiting;
const publish = (delta: number) => { waiting += delta; for (const listener of listeners) listener(); };
export function waitForConnection(signal?: AbortSignal | null, retryDelay?: number) {
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => { window.removeEventListener("online", ready); signal?.removeEventListener("abort", abort); clearTimeout(timer); publish(-1); };
    const ready = () => { if (!navigator.onLine) return; cleanup(); resolve(); };
    const abort = () => { cleanup(); reject(signal?.reason ?? new DOMException("Aborted", "AbortError")); };
    if (signal?.aborted) { reject(signal.reason ?? new DOMException("Aborted", "AbortError")); return; }
    publish(1);
    window.addEventListener("online", ready);
    signal?.addEventListener("abort", abort, { once: true });
    if (navigator.onLine) timer = setTimeout(ready, retryDelay ?? 0);
  });
}
export async function connectedWrite(send: () => Promise<Response>, options: { native: boolean; signal?: AbortSignal | null; validate: () => void }) {
  for (;;) {
    if (!navigator.onLine) await waitForConnection(options.signal);
    options.validate();
    options.signal?.throwIfAborted();
    try { return await send(); }
    catch (error) {
      if (options.signal?.aborted || !(error instanceof TypeError) || !options.native) throw error;
      // Preserve the original request ID: the first response may have been lost.
      await waitForConnection(options.signal, 5000);
    }
  }
}
