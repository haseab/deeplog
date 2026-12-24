import { trackingFetch } from "./tracking/gateway";
import { logTogglRequest, togglEndpoint, type TogglRequestDiagnostic } from "./toggl-request-diagnostics";
import { timelineSnapshots, togglCredential } from "./timeline-snapshots";
import { TogglMetadataCache } from "./toggl-metadata-cache";
import { TogglRateLimitError, retryAfterSeconds } from "./toggl-rate-limit";
import { randomUUID } from "node:crypto";
import { recordRefreshRequest } from "./refresh-timing-server";
import { TogglRequestQueue, TOGGL_HOSTS } from "./toggl-request-queue";
export { TogglRequestQueue } from "./toggl-request-queue";

/** Stable metadata is shared for five minutes; entry and conflict reads stay fresh. */
export function createTogglFetch(
  queue: TogglRequestQueue,
  metadata = new TogglMetadataCache(),
  log: (event: TogglRequestDiagnostic) => void = logTogglRequest,
) {
  return async (input: string | URL | Request, options?: RequestInit & {expectedFields?:object; authorize?:()=>Promise<void>}): Promise<Response> => {
    // Database preconditions must never be forwarded to external providers.
    const {expectedFields,authorize,...init}=options??{};
    const started = Date.now();
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input));
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? request?.headers);
    const credential = togglCredential(headers.get("authorization") ?? "anonymous");
    const signal = init?.signal ?? request?.signal;
    const isToggl = TOGGL_HOSTS.has(url.hostname);
    const event: TogglRequestDiagnostic = {
      requestId: randomUUID(), method, endpoint: togglEndpoint(url), cache: "bypass",
      upstream: false, queueWaitMs: 0, networkMs: 0, durationMs: 0, outcome: "failed",
    };
    try {
      signal?.throwIfAborted();
      const stored = await trackingFetch(input, init, expectedFields);
      if (stored) {
        if (stored.ok && method !== "GET") timelineSnapshots.invalidate(credential);
        return stored;
      }
      const metadataPath = /^\/api\/v9\/(?:me|workspaces(?:\/\d+\/(?:projects|tags))?)$/.test(url.pathname);
      const cacheable = isToggl && method === "GET" && metadataPath;
      const response = cacheable
        ? await metadata.get(`${credential}:${url.href}`, () => queue.fetch(input, {
            ...init, headers, signal: AbortSignal.timeout(15_000),
          }, event), signal, state => { event.cache = state; })
        : await queue.fetch(input, init, event, authorize);
      event.status = response.status;
      event.outcome = "completed";
      if (isToggl) {
        if (response.status === 401) {
          metadata.invalidate(credential);
          timelineSnapshots.invalidate(credential);
        } else if (response.ok && method !== "GET" && /^\/api\/v9\/workspaces\/\d+\/(?:projects|tags|time_entries)(?:\/|$)/.test(url.pathname)) {
          // Entry writes cannot invalidate profile/workspace/project/tag metadata.
          const metadataWrite = url.pathname.match(/^(\/api\/v9\/workspaces\/\d+\/(?:projects|tags))(?:\/|$)/);
          if (metadataWrite) metadata.invalidate(credential, metadataWrite[1]);
          timelineSnapshots.invalidate(credential);
        }
        if (response.status === 429) throw new TogglRateLimitError(retryAfterSeconds(response.headers.get("Retry-After")));
        if (response.status === 402 && response.headers.get("X-Toggl-Quota-Remaining") === "0") {
          throw new TogglRateLimitError(retryAfterSeconds(response.headers.get("Retry-After")), "quota");
        }
      }
      return response;
    } catch (error) {
      if (signal?.aborted) event.outcome = "aborted";
      throw error;
    } finally {
      event.durationMs = Date.now() - started;
      if (!event.upstream && (event.cache === "miss" || event.cache === "bypass")) event.queueWaitMs = event.durationMs;
      if (isToggl) {
        try { recordRefreshRequest(event); } catch { /* Timing cannot block requests. */ }
        try { log({ ...event }); } catch { /* Telemetry cannot block requests. */ }
      }
    }
  };
}

// Next route bundles share these process-wide instances, including background jobs.
const shared = globalThis as typeof globalThis & {
  deeplogTogglQueue?: TogglRequestQueue;
  deeplogTogglMetadata?: TogglMetadataCache;
};
export const togglFetch = createTogglFetch(
  shared.deeplogTogglQueue ??= new TogglRequestQueue(),
  shared.deeplogTogglMetadata ??= new TogglMetadataCache(),
);
