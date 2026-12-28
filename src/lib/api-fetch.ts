import { reviewable, reviewTogglRows, timelineReview } from "./device-sync/toggl-review";
import { timerKeepalive } from "./device-sync/keepalive";
import { command, stageOperation, retireOperation } from "./device-sync/operation-store";
import { readPair,mirrorSavedEntries,trackSharedWrite,setPair,refreshPair } from "./together";
import { TRACKING_PUSH_ENABLED } from "./cross-device-sync";
import { traceSaveStage } from "./save-trace";
import {publishSaveFeedback,responseFailure,rememberResponseFailure,setSaveFeedbackScope} from "./save-feedback";
import { reserveProtectedWrite, protectionNamespace } from "./device-sync/transport";
import { entryWriteOrder, nextEntryOperationSequence } from "./entry-operation-order";
import { deviceAcknowledgements, observeDeviceAcknowledgements, publishDeviceAcknowledgements } from "./device-sync/acknowledged-writes";
import { acknowledgeDeletions,baseline } from "./device-sync/local";
import { acknowledgeEntries, baselineReadVersion, observeEntries, observeCurrent, syncDevice, syncWriter } from "./device-sync/local";
import { connectedWrite, writeSignal } from "./offline-writes";
import { browserTrackingBackend, DEEPLOG_SIGN_IN_REQUIRED_EVENT, TRACKING_BACKEND_HEADER } from "./tracking-backend";
import { toast } from "./toast";
import { TOGGL_RATE_LIMIT_CODE, TOGGL_QUOTA_LIMIT_CODE, TogglRateLimitError, retryAfterSeconds } from "./toggl-rate-limit";

// Keep the original response available to the draft worker for a read-only check.
const unconfirmedDescriptions = new WeakSet<Response>();
function descriptionReview(url: string, init?: RequestInit) {
  if (!/\/time-entries\/\d+\/description(?:\?|$)/.test(url) || typeof init?.body !== "string") return false;
  try { return JSON.parse(init.body).reviewOnly === true; } catch { return false; }
}
const cooldowns = new Map<string, number>();
let notifiedUntil = 0;
export function togglRetryAt(sessionToken: string) { return cooldowns.get(sessionToken) ?? 0; }

/** Keep rate-limit feedback consistent even when a caller uses a generic error message. */
async function performApiFetch(input: string | URL | Request, init?: RequestInit, progress?: (phase:"sending"|"waiting")=>void): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (/^(?:https?:\/\/[^/]+)?\/api\/(?:time-entries|projects|tags|tracking|validate-session-token|validate-api-key)(?:[/?]|$)/.test(url)) {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(TRACKING_BACKEND_HEADER)) headers.set(TRACKING_BACKEND_HEADER, browserTrackingBackend());
    init = {...init, headers};
  }
  const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
  if(!["GET","HEAD","OPTIONS"].includes(method)){
    const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
    if(typeof window!=="undefined"){ headers.set("x-deeplog-device-id",syncDevice()); headers.set("x-deeplog-writer-id",syncWriter()); }
    if(!headers.has("x-deeplog-request-id"))headers.set("x-deeplog-request-id",headers.get("x-deeplog-sync-request-id")??crypto.randomUUID());
    init={...init,headers};
  }
  const isEntryWrite = !descriptionReview(url, init) && !["GET", "HEAD", "OPTIONS"].includes(method) && /^(?:https?:\/\/[^/]+)?\/api\/time-entries(?:[/?]|$)/.test(url);
  const writeHeaders = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const readVersion = baselineReadVersion();
  const backend = browserTrackingBackend();
  const queuedToken = typeof localStorage === "undefined" ? null : localStorage.getItem("toggl_session_token");
  const account = protectionNamespace();
  const review = backend === "toggl" && account.startsWith("toggl:") && method === "GET" &&
    /^\/api\/time-entries(?:\?|$)/.test(url) && !new URLSearchParams(url.split("?")[1]).has("snapshot")
    ? await timelineReview(account) : undefined;
  if (review?.ids) {
    const headers = new Headers(init?.headers);
    headers.set("x-deeplog-recheck", review.ids);
    init = { ...init, headers };
  }
  function refreshUncertain() {
    if (!operation || !reviewable(operation)) return;
    reviewTogglRows(account, operation.targets);
    // Let optimistic rollback and dependency cancellation settle first.
    setTimeout(() => {
      if (protectionNamespace() === account && localStorage.getItem("toggl_session_token") === queuedToken)
        window.dispatchEvent(new Event("deeplog-timers-reconciled"));
    }, 0);
  }
  const prepared = isEntryWrite && typeof window !== "undefined" ? reserveProtectedWrite(url, init ?? {}) : null;
  const operation = prepared && init ? command(protectionNamespace(), url, init) : undefined;
  if (operation) await stageOperation(operation,"queued");
  const traceDetails = { requestId: writeHeaders.get("x-deeplog-request-id") ?? undefined,
    entryId: Number(url.match(/\/time-entries\/(\d+)/)?.[1]) || undefined };
  let saveAttempt = 0;
  let acknowledged = false;
  let lostStartResponse = false;
  const send = async () => {
    saveAttempt++;
    // Reconciliation can retire the protection while the phone sleeps. Check
    // the original authenticated receipt before trying to publish it again.
    if (lostStartResponse && traceDetails.requestId) {
      const receipt = await fetch("/api/time-entries/requests?requestId=" + encodeURIComponent(traceDetails.requestId), {
        headers: { [TRACKING_BACKEND_HEADER]: backend, "x-toggl-session-token": queuedToken ?? "" },
        cache: "no-store", signal: writeSignal(init?.signal),
      });
      if (receipt.ok) {
        const { entry } = await receipt.json();
        if (Number.isSafeInteger(entry?.id) && entry.id > 0 && entry.start) {
          const recovered = Response.json({ createdEntry: entry });
          await prepared?.complete(recovered.clone()).catch(() => undefined);
          acknowledged=true;
          return recovered;
        }
      }
    }
    const finishPrepare = isEntryWrite ? traceSaveStage("write.prepare", {...traceDetails, count: saveAttempt}) : undefined;
    let protectedInit: RequestInit | undefined;
    try { protectedInit = prepared ? await prepared.prepare() : init; finishPrepare?.(); }
    catch (error) { finishPrepare?.("failed"); throw error; }
    if (operation) {
      await stageOperation(operation, "sending", protectedInit);
      if (browserTrackingBackend() !== backend || localStorage.getItem("toggl_session_token") !== queuedToken ||
          protectionNamespace() !== operation.account) throw new Error("The tracking account changed.");
    }
    let result: Response;
    progress?.("sending");
    const finishNetwork = isEntryWrite ? traceSaveStage("write.network", {...traceDetails, count: saveAttempt}) : undefined;
    if (isEntryWrite && typeof window !== "undefined") {
      const caller = protectedInit?.signal ?? (input instanceof Request ? input.signal : undefined);
      // A paired transform also verifies and writes the counterpart before replying.
      const paired = /\/time-entries\/(split|combine)$/.test(url) &&
        typeof protectedInit?.body === "string" && !!JSON.parse(protectedInit.body)._deeplog_pair;
      // A request already in flight cannot opt into keepalive at pagehide.
      protectedInit = { ...protectedInit,
        keepalive: protectedInit?.keepalive ?? timerKeepalive(protectedInit?.body),
        signal: writeSignal(caller, paired ? 45000 : undefined) };
    }
    try { result = await fetch(input instanceof Request ? input.clone() : input, protectedInit); finishNetwork?.("response", result.status); }
    catch(error) {
      lostStartResponse = backend === "deeplog" && method === "POST" && url === "/api/time-entries" &&
        typeof init?.body === "string" && JSON.parse(init.body)._deeplog_action === "start";
      finishNetwork?.("failed"); prepared?.uncertain();progress?.("waiting"); throw error; }
    if (prepared) {
      const finishAck = traceSaveStage("write.local-ack", traceDetails);
      try {
        await prepared.complete(result);
        acknowledged=true;
        finishAck();
      }
      catch { finishAck("failed"); /* Retain recovery data if local acknowledgement fails. */ }
    }
    return result;
  };
  const finishWrite = isEntryWrite ? traceSaveStage("write.total", traceDetails) : undefined;
  let response: Response;
  try { response = isEntryWrite && typeof navigator !== "undefined" && typeof window !== "undefined"
    ? await connectedWrite(send, { requestId: traceDetails.requestId, native: writeHeaders.get(TRACKING_BACKEND_HEADER) === "deeplog", onWaiting: () => { progress?.("waiting"); traceSaveStage("write.retry-wait", {...traceDetails, count: saveAttempt})("scheduled"); }, signal: init?.signal ?? (input instanceof Request ? input.signal : undefined), validate: () => {
      if (browserTrackingBackend() !== backend || localStorage.getItem("toggl_session_token") !== queuedToken) throw new Error("Your tracking account changed. Review the pending entry before retrying.");
    } })
    : await send();
    finishWrite?.("response", response.status);
  } catch(error) {
    if (operation?.phase === "sending") await stageOperation(operation,"checking").catch(()=>undefined);
    else if(operation && init?.signal?.aborted) await retireOperation(operation).catch(()=>undefined);
    if (operation?.phase === "checking") refreshUncertain();
    finishWrite?.("failed"); throw error;
  }
  if (operation) {
    // A local cleanup failure must never turn an accepted write into a retry.
    if(response.ok && ["start","edit","stop","split","combine"].includes(operation.kind)){
      const data=await response.clone().json().catch(()=>null);
      const saved=operation.kind==="split"?data?.createdEntry:data?.createdEntry??data?.updatedEntry??data;
      acknowledged=acknowledged && Number.isSafeInteger(saved?.id) && saved.id>0 && !!saved.start;
    }
    if ((response.ok && acknowledged) || response.headers.get("x-deeplog-split")==="not-applied" ||
        [400,403,404,422].includes(response.status)) await retireOperation(operation).catch(()=>undefined);
    else {
      await stageOperation(operation,"checking").catch(()=>undefined);
      if (![401,402,429].includes(response.status)) refreshUncertain();
    }
  }
  if (TRACKING_PUSH_ENABLED && isEntryWrite && response.ok && (backend === "deeplog" || response.headers.get("x-deeplog-storage") === "supabase") && typeof window !== "undefined" && browserTrackingBackend() === backend && localStorage.getItem("toggl_session_token") === queuedToken) window.dispatchEvent(new Event("deeplog-tracking-saved"));
  if(response.status===401){
    const data=await response.clone().json().catch(()=>null);
    if (data?.code === "DEEPLOG_SIGN_IN_REQUIRED" && typeof window !== "undefined"
      && backend === "deeplog" && browserTrackingBackend() === backend
      && localStorage.getItem("toggl_session_token") === queuedToken) {
      window.dispatchEvent(new Event(DEEPLOG_SIGN_IN_REQUIRED_EVENT));
    }
  }
  if (response.ok && browserTrackingBackend() === backend && (typeof localStorage === "undefined" || localStorage.getItem("toggl_session_token") === queuedToken) && /\/api\/time-entries(?:[/?]|$)/.test(url)) {
    // A write from a different tab can finish during this read. Apply its
    // acknowledgement first so readVersion cannot replace it with older data.
    if (typeof window !== "undefined" && backend === "deeplog") observeDeviceAcknowledgements(protectionNamespace());
    const data = await response.clone().json().catch(() => null);
    const entries = data?.timeEntries ?? [data?.entry, data?.updatedEntry, data?.createdEntry, data?.stoppedEntry, ...(data?.id ? [data] : [])].filter(Boolean);
    const currentRead=/\/current(?:\?|$)/.test(url) && data && "entry" in data;
    if (currentRead) observeCurrent(data.entry, readVersion);
    if (Array.isArray(entries)) {
      const valid = entries.filter(entry => Number.isSafeInteger(entry?.id) && typeof entry.start === "string");
      if (method === "GET") {if(!currentRead)observeEntries(valid, readVersion);}
      else {
        const accepted=acknowledgeEntries(valid);
        const removed=method==="DELETE"?Number(url.match(/\/time-entries\/(\d+)(?:\?|$)/)?.[1]):undefined;
        const deleted=Array.isArray(data?.deletedEntryIds)?data.deletedEntryIds:data?.deletedEntryId?[data.deletedEntryId]:removed?[removed]:[];
        if(deleted.length)acknowledgeDeletions(deleted);
        publishDeviceAcknowledgements(protectionNamespace(),accepted,deleted);
      }
    }
    if (review && account === protectionNamespace() && Array.isArray(data?.timeEntries))
      await review.complete(response);
    const descriptionId = method !== "GET" && url.match(/\/time-entries\/(\d+)\/description(?:\?|$)/)?.[1];
    const saved = descriptionId ? baseline(Number(descriptionId)) : null;
    if (descriptionId && typeof init?.body === "string") {
      const body = JSON.parse(init.body);
      if (!body.reviewOnly && typeof body.local === "string" && data?.description !== body.local)
        unconfirmedDescriptions.add(response);
    }
    if (saved && typeof data?.description === "string" && !descriptionReview(url, init) && !unconfirmedDescriptions.has(response)) {
      const acknowledged = { ...saved, description: data.description };
      acknowledgeEntries([acknowledged]); publishDeviceAcknowledgements(protectionNamespace(), [acknowledged]);
    }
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
  if (response.headers.get("x-deeplog-split") === "not-applied") {
    throw Object.assign(error, { definitive: true });
  }
  throw error;
}

/** Save feedback observes requests without changing response or retry semantics. */
async function observedApiFetch(input:string|URL|Request,init?:RequestInit):Promise<Response> {
 const url=input instanceof Request?input.url:String(input),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
 if(typeof window!=="undefined")setSaveFeedbackScope(`${browserTrackingBackend()}:${localStorage.getItem("toggl_session_token")??""}`);
 const match=url.match(/\/api\/time-entries\/(\d+)(?:\/description)?(?:\?|$)/);
 let reviewOnly=false;
 try{reviewOnly=typeof init?.body==="string"&&JSON.parse(init.body).reviewOnly===true;}catch{/* Malformed input remains the server's responsibility. */}
 if(!match||["GET","HEAD","OPTIONS"].includes(method)||reviewOnly){
  const response=await performApiFetch(input,init);
  if(!response.ok&&!["GET","HEAD","OPTIONS"].includes(method)&&url.includes("/api/time-entries")){
   const data=await response.clone().json().catch(()=>null);
   rememberResponseFailure(response,responseFailure(response.status,data).message,data);
  }
  return response;
 }
 const entryId=Number(match[1]),headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
 const requestId=headers.get("x-deeplog-request-id")??headers.get("x-deeplog-sync-request-id")??crypto.randomUUID();headers.set("x-deeplog-request-id",requestId);init={...init,headers};
 const selectedBackend=browserTrackingBackend(),selectedToken=typeof localStorage!=="undefined"?localStorage.getItem("toggl_session_token"):null;
 let beginning=true;
 const update=(phase:Parameters<typeof publishSaveFeedback>[0]["phase"],message:string,extra:Record<string,unknown>={})=>{
  if(browserTrackingBackend()!==selectedBackend||(typeof localStorage!=="undefined"&&localStorage.getItem("toggl_session_token")!==selectedToken))return;
  publishSaveFeedback({entryId,requestId,phase,message,...extra},beginning);beginning=false;
 };
 update(typeof navigator!=="undefined"&&!navigator.onLine?"waiting":"preparing",typeof navigator!=="undefined"&&!navigator.onLine?"Offline. Your local edit is kept; waiting for a connection.":"Checking pending versions before saving…");
 try{
  const response=await performApiFetch(input,init,phase=>update(phase,phase==="sending"?"Saving your changes…":"Connection interrupted. Waiting to confirm the save; your local edit is kept."));
  if(unconfirmedDescriptions.has(response))update("conflict","Checking the saved description. Your draft is kept.",{status:response.status,code:"DEEPLOG_DESCRIPTION_CONFLICT"});
  else if(response.ok)update("saved",browserTrackingBackend()==="deeplog"?"Saved to DeepLog.":"Saved to Toggl.",{status:response.status});
  else{
   const data=await response.clone().json().catch(()=>null);
   const conflict=response.status===409&&url.includes("/description")&&(typeof data?.description==="string"||data?.deleted===true);
   const failure=conflict?{code:"DEEPLOG_DESCRIPTION_CONFLICT",message:"The saved description differs from your draft. Your draft is kept; compare the versions before applying it."}:responseFailure(response.status,data);
   rememberResponseFailure(response,failure.message,data);update(conflict?"conflict":"failed",failure.message,{status:response.status,code:failure.code});
  }
  return response;
 }catch(error){
  if(error instanceof TogglRateLimitError)update("failed",error.reason==="quota"?"Toggl's quota is exhausted. Your local edit is kept until the quota resets.":"Toggl is limiting requests. Your local edit is kept; wait before retrying.",{status:error.status,code:error.code,retryAt:error.retryAt});
  else{const network=error instanceof TypeError||error instanceof DOMException;
   const failure=responseFailure(409,{error:error instanceof Error?error.message:""});
   update("failed",network?"The server did not confirm this save. Your local edit is kept. Check the saved entry before retrying.":failure.code!=="HTTP_409"?failure.message:"The save could not be started. Your local edit is kept; check the pending versions and connection.",{code:network?"SAVE_UNCONFIRMED":failure.code});
  }
  throw error;
 }
}

/** All entry writers share ordering, even outside the tracker/Undo queue. */
export function apiFetch(input:string|URL|Request,init?:RequestInit, sharingNextWith?:string):Promise<Response> {
 const url=input instanceof Request?input.url:String(input);
 const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
 const write=!["GET","HEAD","OPTIONS"].includes(method)&&/^(?:https?:\/\/[^/]+)?\/api\/time-entries(?:[/?]|$)/.test(url);
 if(!write)return observedApiFetch(input,init);
 const namespace=protectionNamespace();
 const token=typeof localStorage==="undefined"?null:localStorage.getItem("toggl_session_token");
 const identity=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
 if(!identity.has("x-deeplog-request-id"))identity.set("x-deeplog-request-id",identity.get("x-deeplog-sync-request-id")??crypto.randomUUID());
 init={...init,headers:identity};
 const pair=readPair();
 return entryWriteOrder.run(namespace,async()=>{
  if(protectionNamespace()!==namespace||(typeof localStorage!=="undefined"&&localStorage.getItem("toggl_session_token")!==token))throw new Error("Your tracking account changed before the operation started. Your draft is retained.");
  const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
  headers.set("x-deeplog-operation-sequence",String(nextEntryOperationSequence(namespace)));
  init={...init,headers};
  if(typeof window!=="undefined"&&browserTrackingBackend()==="deeplog") {
   const confirmed=deviceAcknowledgements(namespace);
   observeDeviceAcknowledgements(namespace);
   // The description worker owns its causal base. A cached transition
   // from another tab must never silently approve an overwrite.
   if(typeof init?.body==="string"&&/\/time-entries\/(align|bulk)(?:\?|$)/.test(url)) {
    try {
     const body=JSON.parse(init.body);
     const acknowledged=(id:number)=>{const saved=confirmed.find(row=>row.id===id);return saved&&JSON.stringify(baseline(id))===JSON.stringify(saved)?saved:null;};
     if(url.includes("/align")&&Array.isArray(body.rows)) {
      body.rows=body.rows.map((row:Record<string,unknown>)=>{const saved=acknowledged(Number(row.id));return {...row,_deeplog_sequence:Number(headers.get("x-deeplog-operation-sequence")),...(saved?{_deeplog_expected:{start:saved.start,stop:saved.stop}}:{})};});
     } else if(!body.reviewOnly&&body.expected&&typeof body.expected==="object") {
      const saved=acknowledged(Number(body.id));
      if(saved)for(const field of Object.keys(body.expected))if(field in saved)body.expected[field]=saved[field as keyof typeof saved];
     }
     init={...init,body:JSON.stringify(body)};
    } catch {/* The server validates malformed inputs. */}
   }
  }
  if (pair?.connected && readPair()?.pair === pair.pair && typeof init.body === "string" &&
      /\/time-entries\/(split|combine)$/.test(url)) {
    const body = JSON.parse(init.body);
    if (!body.entryIds || body.entryIds.length === 2)
      init = { ...init, body: JSON.stringify({ ...body, _deeplog_pair: pair.pair }) };
  }
  const action = url.match(/\/time-entries\/(split|combine)$/)?.[1];
  const body = typeof init.body === "string" && pair?.connected ? JSON.parse(init.body) : {};
  const candidates = [Number(url.match(/\/time-entries\/(\d+)/)?.[1]), body.entryId, body.currentEntryId, body.olderEntryId,
    ...(Array.isArray(body.entryIds) ? body.entryIds : []), ...(Array.isArray(body.rows) ? body.rows.map((row:{id:number}) => row.id) : [])];
  const source = !descriptionReview(url, init) && pair?.connected && candidates.find(id => pair.entries.includes(id));
  const original = source ? baseline(source) : null;
  const operation = headers.get("x-deeplog-request-id") ?? headers.get("x-deeplog-sync-request-id") ?? crypto.randomUUID();
  if (source) headers.set("x-deeplog-request-id",operation);
  const finish = source && pair ? trackSharedWrite(pair, source, action ?? (method === "DELETE" ? "delete" : "save"), [],
    operation, original ? { start:original.start,stop:original.stop } : undefined) : undefined;
  const response=await observedApiFetch(input,init);
  if(response.ok && !descriptionReview(url, init) && !unconfirmedDescriptions.has(response) && pair?.connected && readPair()?.pair===pair.pair){
    try {
      if (method !== "DELETE") await mirrorSavedEntries(pair,url,response,init?.body,original,sharingNextWith);
      const uncertain = (action || method === "DELETE") && response.status !== 204 &&
        (await response.clone().json().catch(() => null))?.together === "unconfirmed";
      if (!uncertain) finish?.();
      else if (method === "DELETE") toast.error("Deleted here. Check your partner’s copy before continuing.");
      if (method === "DELETE" && source) await refreshPair();
    } catch { toast.error("Check your partner’s copy. Shared save unconfirmed."); }
  } else if (!action && response.status < 500) finish?.();
  if (finish && readPair()?.pair===pair?.pair) setPair({...readPair()!});
  return response;
 },init?.signal??(input instanceof Request?input.signal:undefined));
}
