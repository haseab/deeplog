import { auditTimer } from "./timer-audit";
// Keep unsent writes attached to their optimistic UI transaction in this tab.
// A request that may have reached the server is retried only with native
// DeepLog's stable idempotency key. Direct Toggl writes are never replayed.
export function connectionLost(error: unknown) {
  return (error instanceof Error || error instanceof DOMException) && (error.name === "TimeoutError" ||
    /^(signal timed out|failed to fetch|load failed|networkerror|network request failed|the operation timed out)/i.test(error.message));
}

export function writeSignal(caller?: AbortSignal | null, timeoutMs = 12000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

let waiting = 0;
const listeners = new Set<() => void>();
export const subscribeOfflineWrites = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const offlineWriteCount = () => waiting;
const publish = (delta: number) => { waiting += delta; for (const listener of listeners) listener(); };
export function waitForConnection(signal?: AbortSignal | null, retryDelay?: number, requestId?: string) {
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => { window.removeEventListener("online", ready); signal?.removeEventListener("abort", abort); clearTimeout(timer); publish(-1); };
    const retryAt = Date.now() + (retryDelay ?? 0);
    const ready = () => {
      if (!navigator.onLine) return;
      const remaining = retryAt - Date.now();
      if (remaining > 0) { clearTimeout(timer); timer = setTimeout(ready, remaining); return; }
      cleanup(); auditTimer("connection-resumed", undefined, {}, requestId); resolve();
    };
    const abort = () => { cleanup(); auditTimer("connection-aborted", undefined, {}, requestId); reject(signal?.reason ?? new DOMException("Aborted", "AbortError")); };
    if (signal?.aborted) { reject(signal.reason ?? new DOMException("Aborted", "AbortError")); return; }
    publish(1);
    auditTimer("connection-wait", undefined, { retryDelay: retryDelay ?? 0, online: navigator.onLine }, requestId);
    window.addEventListener("online", ready);
    signal?.addEventListener("abort", abort, { once: true });
    if (navigator.onLine) timer = setTimeout(ready, retryDelay ?? 0);
  });
}
export async function connectedWrite(send: () => Promise<Response>, options: { native: boolean; requestId?: string; signal?: AbortSignal | null; validate: () => void; onWaiting?: () => void }) {
  let serverRetries = 0;
  let attempt = 0;
  for (;;) {
    if (!navigator.onLine) await waitForConnection(options.signal, undefined, options.requestId);
    options.validate();
    options.signal?.throwIfAborted();
    try {
      auditTimer("write-attempt", undefined, { attempt: ++attempt, native: options.native }, options.requestId);
      const response = await send();
      auditTimer("write-response", undefined, { attempt, status: response.status }, options.requestId);
      // Native writes carry a stable idempotency key. Retry temporary service
      // failures, but leave validation, authentication and conflicts to review.
      if (!options.native || ![408,425,429,500,502,503,504].includes(response.status) || serverRetries >= 3) return response;
      const retryAfter = response.headers.get("Retry-After");
      const seconds = retryAfter?.trim() ? Number(retryAfter) : NaN;
      const date = retryAfter ? Date.parse(retryAfter) : NaN;
      const delay = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 1000 * 2 ** serverRetries;
      serverRetries++;
      auditTimer("write-retry", undefined, { attempt, status: response.status, retryDelay: delay, reason: "server-response" }, options.requestId);
      options.onWaiting?.();
      await waitForConnection(options.signal, delay, options.requestId);
    }
    catch (error) {
      auditTimer("write-unconfirmed", undefined, { attempt, aborted: !!options.signal?.aborted, native: options.native }, options.requestId);
      // A permanently failing endpoint must eventually release the account
      // write lock. The protected action remains available for reconciliation.
      // The protection fetch has its own timeout. A suspended browser can
      // also abort it independently of the caller's cancellation signal.
      const interrupted = error instanceof TypeError ||
        (typeof error==="object" && error!==null && "name" in error && (error.name === "TimeoutError" || error.name === "AbortError"));
      if (options.signal?.aborted || !interrupted || !options.native || serverRetries>=3) throw error;
      serverRetries++;
      // Preserve the original request ID: the first response may have been lost.
      options.onWaiting?.();
      await waitForConnection(options.signal, 5000, options.requestId);
    }
  }
}
