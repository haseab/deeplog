import { reserveProtectedWrite } from "./device-sync/transport";
import { observeEntries, observeCurrent, syncDevice } from "./device-sync/local";
import { connectedWrite } from "./offline-writes";
import { browserTrackingBackend, TRACKING_BACKEND_HEADER } from "./tracking-backend";
import { toast } from "./toast";
import { TOGGL_RATE_LIMIT_CODE, TOGGL_QUOTA_LIMIT_CODE, TogglRateLimitError, retryAfterSeconds } from "./toggl-rate-limit";

const cooldowns = new Map<string, number>();
let notifiedUntil = 0;
export function togglRetryAt(sessionToken: string) { return cooldowns.get(sessionToken) ?? 0; }

/** Keep rate-limit feedback consistent even when a caller uses a generic error message. */
export async function apiFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (/^(?:https?:\/\/[^/]+)?\/api\/(?:time-entries|projects|tags|tracking|validate-session-token|validate-api-key)(?:[/?]|$)/.test(url)) {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(TRACKING_BACKEND_HEADER)) headers.set(TRACKING_BACKEND_HEADER, browserTrackingBackend());
    init = {...init, headers};
  }
  const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
  if(!["GET","HEAD","OPTIONS"].includes(method)){
    const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
    if(typeof window!=="undefined")headers.set("x-deeplog-device-id",syncDevice());
    if(!headers.has("x-deeplog-request-id"))headers.set("x-deeplog-request-id",headers.get("x-deeplog-sync-request-id")??crypto.randomUUID());
    init={...init,headers};
  }
  const isEntryWrite = !["GET", "HEAD", "OPTIONS"].includes(method) && /^(?:https?:\/\/[^/]+)?\/api\/time-entries(?:[/?]|$)/.test(url);
  const writeHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const backend = browserTrackingBackend();
  const queuedToken = typeof localStorage === "undefined" ? null : localStorage.getItem("toggl_session_token");
  const prepared = isEntryWrite && typeof window !== "undefined" ? reserveProtectedWrite(url, init ?? {}) : null;
  const send = async () => {
    const protectedInit = prepared ? await prepared.prepare() : init;
    let result: Response;
    try { result = await fetch(input instanceof Request ? input.clone() : input, protectedInit); }
    catch(error) { prepared?.uncertain(); throw error; }
    if (prepared) { try { await prepared.complete(result); } catch { /* Retain recovery data if local acknowledgement fails. */ } }
    return result;
  };
  const response = isEntryWrite && typeof navigator !== "undefined" && typeof window !== "undefined"
    ? await connectedWrite(send, { native: writeHeaders.get(TRACKING_BACKEND_HEADER) === "deeplog", signal: init?.signal ?? (input instanceof Request ? input.signal : undefined), validate: () => {
      if (browserTrackingBackend() !== backend || localStorage.getItem("toggl_session_token") !== queuedToken) throw new Error("Your tracking account changed. Review the pending entry before retrying.");
    } })
    : await send();
  if(response.status===401){
    const data=await response.clone().json().catch(()=>null);
    if(data?.code==="DEEPLOG_SIGN_IN_REQUIRED")toast.error("Sign in to DeepLog to access your saved history.",{id:"deeplog-sign-in"});
  }
  if (response.ok && browserTrackingBackend() === backend && (typeof localStorage === "undefined" || localStorage.getItem("toggl_session_token") === queuedToken) && /\/api\/time-entries(?:[/?]|$)/.test(url)) {
    const data = await response.clone().json().catch(() => null);
    const entries = data?.timeEntries ?? (data?.entry ? [data.entry] : data?.createdEntry ? [data.createdEntry] : data?.id ? [data] : []);
    if (/\/current(?:\?|$)/.test(url) && data && "entry" in data) observeCurrent(data.entry);
    if (data?.stoppedEntry) observeEntries([data.stoppedEntry]);
    if (Array.isArray(entries)) observeEntries(entries.filter(entry => Number.isSafeInteger(entry?.id) && typeof entry.start === "string"));
  }
  if (response.status !== 429 && response.status !== 402) return response;
  const data = await response.clone().json().catch(() => null);
  // Do not mislabel another provider's rate limit as a Toggl failure.
  const quota = response.status === 402 && data?.code === TOGGL_QUOTA_LIMIT_CODE;
  if (!quota && !(response.status === 429 && data?.code === TOGGL_RATE_LIMIT_CODE)) return response;
  const error = new TogglRateLimitError(retryAfterSeconds(response.headers.get("Retry-After")), quota ? "quota" : "rate");
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const token = headers.get("x-toggl-session-token");
  const now = Date.now();
  for (const [key, until] of cooldowns) if (until <= now) cooldowns.delete(key);
  if (token) cooldowns.set(token, Math.max(togglRetryAt(token), error.retryAt));
  if (now >= notifiedUntil) {
    const url = input instanceof Request ? input.url : String(input);
    const draft = /\/api\/time-entries\/\d+\/description(?:\?|$)/.test(url);
    toast.error(`${quota ? "Toggl's API quota is exhausted." : "Toggl is rate limiting requests."} Try again in ${error.retryAfter} seconds.`, {
      id: "toggl-rate-limit", duration: 8000,
      description: draft ? "Your description draft is saved locally. Sync will retry automatically." : undefined,
    });
    notifiedUntil = error.retryAt;
  }
  throw error;
}
