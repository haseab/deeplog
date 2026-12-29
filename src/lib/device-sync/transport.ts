import { timerKeepalive } from "./keepalive";
import { redundantTogglPreview, stoppedCreation } from "./saved-version";
import { ownsRestoredCopy } from "./edit-owner";
import { rememberAction,forgetAction } from "./action-journal";
import { auditTimer } from "../timer-audit";
import { traceSaveStage } from "../save-trace";
import {pendingSnapshot,validSnapshot,snapshotContent} from "./snapshot";
import { browserTrackingBackend, TRACKING_BACKEND_HEADER } from "@/lib/tracking-backend";
import { PROTECTIONS_DIRTY, isFailedEdit, rebaseProtection, journalDamaged, baseline, captureProtection, localProtections, putProtection, removeLocalProtection, syncDevice, syncWriter, baselineReadVersion, observeEntries, observeCurrent, resolveLocal } from "./local";
import { entryVersion, sharedMetadata, validLedger, type ProtectionLedger, type SharedProtection, type ProtectedVersion, validVersion } from "./model";
import { readTimerResponse } from "./response";
import { selectDeviceAcknowledgements } from "./acknowledged-writes";
import { EntryWriteOrder } from "../entry-operation-order";
export const PROTECTIONS_CHANGED = "deeplog-protections-changed";
let writeSequence = 0;
let context: {account:string;token:string|null;backend:string} | undefined;
let shared: SharedProtection[] = [];
let copies:ProtectedVersion[]=[];
// Metadata and full copies refresh independently. A release can disappear
// from the ledger before the last cached copy or a delayed list response.
// Retain only the version boundary, scoped to this account session.
const releasedVersions = new Map<string, number>();
function recordReleases(rows: SharedProtection[]) {
  for (const row of rows) {
    if (row.state !== "resolved") continue;
    releasedVersions.set(row.id, Math.max(row.version, releasedVersions.get(row.id) ?? 0));
  }
  // Bound memory in long-lived tabs.
  while (releasedVersions.size > 2048) releasedVersions.delete(releasedVersions.keys().next().value!);
}
export const sharedPendingVersions = () =>
  copies.filter(row => row.version > (releasedVersions.get(row.id) ?? 0));
let ledger:ProtectionLedger|undefined;
export function protectionNamespace() { return context ? `${context.backend}:${context.account}` : "unverified"; }
export function setProtectionAccount(account: string) {
  const token = localStorage.getItem("toggl_session_token"), backend = browserTrackingBackend();
  if (context?.account === account && context.token === token && context.backend === backend) return;
  shared = []; copies=[]; ledger=undefined; releasedVersions.clear();
  context = account ? {account,token,backend} : undefined;
  if (context) selectDeviceAcknowledgements(`${context.backend}:${context.account}`);
}
export function sharedProtections() { return shared.filter(row=>row.state==="active"); }
export function protectionLedger() { return ledger; }
function sequenceKey(namespace:string) {return `deeplog.sync-sequence.v1:${namespace}:${syncDevice()}`;}
function nextSequence(namespace:string) {
  const key=sequenceKey(namespace),sequence=Number(localStorage.getItem(key)??0)+1;
  if(!Number.isSafeInteger(sequence)||sequence<=0)throw new Error("Invalid device sync sequence.");
  localStorage.setItem(key,String(sequence));return sequence;
}
class BackupUnavailable extends Error {}
async function performExchange(operation: "list" | "publish" | "resolve" | "ack", rows: ProtectedVersion[] = [], acknowledgedLedger?:string, refreshed=false) {
  if(operation==="publish"&&rows.length>20) {
    let result:SharedProtection[]=[];
    for(let i=0;i<rows.length;i+=20)result=await performExchange(operation,rows.slice(i,i+20));
    return result;
  }
  const selected=context;
  if(!selected)throw new Error("Connect once to verify the timer account before syncing.");
  const namespace=`${selected.backend}:${selected.account}`;
  const wire:SharedProtection[]=[];
  const snapshots:ProtectedVersion[]=[];
  for(const snapshot of rows) {
    const row=localProtections(namespace).find(d=>d.id===snapshot.id);
    if(!row)throw new Error("This pending timer was already saved or discarded.");
    if(operation==="publish"&&(row.state!=="active"||row.protectionInvalid))throw new Error("Timer protection was released. Recheck the saved timer before saving your local changes.");
    wire.push(sharedMetadata(row));
    if(operation==="publish")snapshots.push(pendingSnapshot(row));
  }
  const headers=new Headers({"x-toggl-session-token":selected.token??"",[TRACKING_BACKEND_HEADER]:selected.backend,"x-deeplog-device-id":syncDevice()});
  if(operation!=="list")headers.set("Content-Type","application/json");
  const body = operation === "list" ? undefined : JSON.stringify({operation:operation==="publish"?"publish-pending":operation,rows:wire,...(operation==="publish"?{snapshots}:{}),sequence:nextSequence(namespace),...(acknowledgedLedger?{ledger:acknowledgedLedger}:{})});
  const response=await fetch("/api/tracking/protections",{method:operation==="list"?"GET":"POST",headers,
    ...(body ? {body, keepalive:timerKeepalive(body)} : {}), cache:"no-store",signal:AbortSignal.timeout(20000)});
  if(selected!==context||selected.token!==localStorage.getItem("toggl_session_token")||selected.backend!==browserTrackingBackend())throw new Error("The timer account changed. Reopen this view.");
  if(operation==="publish" && response.status>=500 && selected.backend==="deeplog")
    throw new BackupUnavailable("Remote draft backup is temporarily unavailable.");
  const data=await readTimerResponse(response,"Pending timer sync") as ProtectionLedger & {account:string;error?:string;code?:string;pendingVersions?:ProtectedVersion[]};
  if(!response.ok) {
    if(operation==="publish" && [400,409,413,422].includes(response.status)) {
      if(data.code==="DEEPLOG_STALE_SEQUENCE" && refreshed)throw new Error("Device sync changed again. Waiting for a fresh ledger.");
      if(data.code==="DEEPLOG_STALE_SEQUENCE" && !refreshed) {
        await performExchange("list");
        if(context!==selected)throw new Error("The timer account changed.");
        return performExchange("publish",rows,undefined,true);
      }
      if(rows.length>1) {
        // The transaction rolled back. Isolate the bad snapshot without
        // suppressing publication of the other independent edits.
        const middle=Math.floor(rows.length/2);
        let failure:unknown;
        for(const part of [rows.slice(0,middle),rows.slice(middle)]) {
          if(context!==selected)throw new Error("The timer account changed.");
          try {await performExchange("publish",part,undefined,refreshed);}
          catch(error){failure=error;}
        }
        if(failure)throw failure;
        return sharedProtections();
      }
      if(response.status===409 && data.code!=="DEEPLOG_STALE_SEQUENCE") {
        const item=wire[0];
        const local=localProtections(namespace).find(d=>d.id===item?.id);
        if(local?.state==="active" && local.version===item.version)putProtection(namespace,{...local,protectionInvalid:true});
      }
    }
    throw new Error(data.error??"Could not sync timer protection.");
  }
  if(data.account!==selected.account||!validLedger(data))throw new Error("Timer sync returned a different account or invalid ledger metadata.");
  if(data.pendingVersions!==undefined) {
    if(!Array.isArray(data.pendingVersions)||!data.pendingVersions.every(validSnapshot))throw new Error("Invalid shared timer copies.");
    copies=data.pendingVersions;
  }
  for(const sent of snapshots) {
    const local=localProtections(namespace).find(row=>row.id===sent.id&&row.state==="active");
    if(local)putProtection(namespace,{...local,sharedContent:snapshotContent(sent)});
  }
  const key=sequenceKey(namespace);localStorage.setItem(key,String(Math.max(data.sequence,Number(localStorage.getItem(key)??0))));
  shared=data.versions;ledger=data;
  recordReleases(shared);
  if (operation === "resolve") recordReleases(wire);
  auditTimer("exchange-result", undefined, { exchange: operation, ledgerId: data.ledger, ledgerSequence: data.sequence, activeCount: shared.filter(row=>row.state==="active").length, resolvedCount: shared.filter(row=>row.state==="resolved").length, deviceCount: data.devices.length, waitingCount: data.devices.filter(row=>!row.acknowledged).length, copyCount: copies.length });
  if(operation==="resolve")for(const item of wire){const local=localProtections(namespace).find(d=>d.id===item.id);if(local?.state==="resolved"&&local.version===item.version)removeLocalProtection(namespace,item.id);}
  for(const local of localProtections(namespace)) {
    if(local.state!=="active")continue;
    const settled=shared.find(row=>row.id===local.id&&row.state==="resolved");
    if(settled&&(local.version<=settled.version||local.sharedContent===snapshotContent(local))){
      auditTimer("reconciled", local.entryId, { protectionId: local.id, protectionVersion: local.version, remoteVersion: settled.version, reason: "remote-settled" });
      removeLocalProtection(namespace,local.id);
      window.dispatchEvent(new CustomEvent("deeplog-protection-settled",{detail:{entryId:local.entryId,queuedWrite:local.queuedWrite}}));
      continue;
    }
    if(settled&&local.version>settled.version){
      auditTimer("reconciled", local.entryId, { protectionId: local.id, protectionVersion: local.version, remoteVersion: settled.version, reason: "newer-local-kept" });
      const {sharedAcknowledged,sharedContent,protectionInvalid,...kept}=local;void sharedAcknowledged;void sharedContent;void protectionInvalid;
      putProtection(namespace,{...kept,action:undefined,id:crypto.randomUUID(),version:1});
      resolveLocal(namespace,local);continue;
    }
    const record=shared.find(row=>row.id===local.id&&row.state==="active");
    if(record)putProtection(namespace,{...local,sharedAcknowledged:true});
    else if(local.sharedAcknowledged) {
      auditTimer("reconciled", local.entryId, { protectionId: local.id, protectionVersion: local.version, reason: "missing-shared-protection" });
      putProtection(namespace,{...local,protectionInvalid:true});
    }
  }
  window.dispatchEvent(new Event(PROTECTIONS_CHANGED));
  return sharedProtections();
}
// Keep page-local sync requests ordered. Server watermarks also reject reordered
// messages from other tabs and requests delayed across a disconnect/reload.
let exchangeQueue:Promise<unknown>=Promise.resolve();
const deviceExchanges = new EntryWriteOrder();
function queueProtectionWork<T>(selected: typeof context, run: () => Promise<T>) {
  const result=exchangeQueue.catch(()=>{}).then(()=>{
    if(context!==selected)throw new Error("The timer account changed.");
    return deviceExchanges.run(`protection:${selected?.backend}:${selected?.account}`,run);
  });
  exchangeQueue=result;return result;
}
export function exchangeProtections(operation: "list" | "publish" | "resolve" | "ack", rows:ProtectedVersion[]=[], acknowledgedLedger?:string, skipSettled=false) {
  const selected=context;
  const finishQueue=traceSaveStage(`protection.queue.${operation}`,{entryId:rows.length===1?rows[0].entryId??undefined:undefined,count:rows.length});
  return queueProtectionWork(selected,()=>{
    finishQueue();
    if(context!==selected)throw new Error("The timer account changed.");
    // A background batch can wait behind a save that resolves one of its rows.
    // Explicit timer writes keep the stricter released-protection failure.
    if(skipSettled&&selected) {
      const current=localProtections(`${selected.backend}:${selected.account}`);
      rows=rows.filter(row=>current.some(local=>local.id===row.id&&local.state==="active"&&!local.protectionInvalid));
      if(!rows.length)return Promise.resolve(sharedProtections());
    }
    if(operation==="ack"&&selected&&(localProtections(protectionNamespace()).length||journalDamaged(protectionNamespace())))throw new Error("Reconcile pending timers before confirming sync.");
    const finish=traceSaveStage(`protection.exchange.${operation}`,{entryId:rows.length===1?rows[0].entryId??undefined:undefined,count:rows.length});
    return performExchange(operation,rows,acknowledgedLedger).then(value=>{finish();return value;},error=>{finish("failed");throw error;});
  });
}
/** Fetch settled timer state before confirming the exact ledger revision.
 * A concurrent edit changes the revision, so the server refuses the old ack.
 */
export async function acknowledgeLedger() {
  const readVersion = baselineReadVersion();
  const selected=context,snapshot=ledger;
  if(!selected||!snapshot||snapshot.devices.find(d=>d.id===syncDevice())?.acknowledged)return;
  const namespace=`${selected.backend}:${selected.account}`;
  if(localProtections(namespace).length||journalDamaged(namespace))return;
  const headers=new Headers({"x-toggl-session-token":selected.token??"",[TRACKING_BACKEND_HEADER]:selected.backend});
  const read=async(url:string,allowDeleted=false)=>{
    const response=await fetch(url,{headers,cache:"no-store",signal:AbortSignal.timeout(20000)});
    if(selected!==context||selected.token!==localStorage.getItem("toggl_session_token")||selected.backend!==browserTrackingBackend())throw new Error("The timer account changed.");
    if(allowDeleted&&response.status===404)return null;
    if(!response.ok)throw new Error("Read the saved timers before confirming device sync.");
    return response.json();
  };
  const entries=[];
  for(const id of new Set(snapshot.versions.filter(row=>row.state==="resolved"&&row.entryId!==null).map(row=>row.entryId))) {
    const entry=await read(`/api/time-entries/${id}`,true);
    if(entry){const value=entryVersion(entry);if(!validVersion(value))throw new Error("Invalid saved timer response.");entries.push(value);}
  }
  const current=await read("/api/time-entries/current");
  if(!current||typeof current!=="object"||!("entry" in current))throw new Error("Invalid current timer response.");
  const running=current.entry?entryVersion(current.entry):null;
  if(running&&!validVersion(running))throw new Error("Invalid current timer response.");
  // An edit can begin while the reads are in flight. It must be reconciled first.
  if(localProtections(namespace).length||context!==selected)return;
  await exchangeProtections("ack",[],snapshot.ledger);
  if(context!==selected)return;
  observeCurrent(running, readVersion);observeEntries(entries, readVersion);
  window.dispatchEvent(new Event("deeplog-timers-reconciled"));
}
async function pendingExchange(operation:"list"|"claim"|"discard",choice:Record<string,unknown>={}):Promise<{account:string;versions:ProtectedVersion[];claimed:ProtectedVersion|null;error?:string}> {
 const selected=context;if(!selected)throw new Error("Connect your timer account first.");
 const headers=new Headers({"x-toggl-session-token":selected.token??"",[TRACKING_BACKEND_HEADER]:selected.backend,"x-deeplog-device-id":syncDevice()});
 if(operation!=="list")headers.set("Content-Type","application/json");
 const response=await fetch("/api/tracking/pending-versions",{method:operation==="list"?"GET":"POST",headers,cache:"no-store",signal:AbortSignal.timeout(20000),...(operation!=="list"?{body:JSON.stringify({operation,...choice})}:{})});
 if(context!==selected||selected.token!==localStorage.getItem("toggl_session_token")||selected.backend!==browserTrackingBackend())throw new Error("The timer account changed.");
 const data=await readTimerResponse(response,"Shared timer versions") as {account:string;versions:ProtectedVersion[];claimed:ProtectedVersion|null;error?:string};
 // Server cleanup or the originating tab can settle a matching save
 // during inspection. Refresh once, never discard a replacement version.
 if(response.status===409 && operation==="discard" && typeof choice.id==="string"){
   const latest=await pendingExchange("list");
   if(!latest.versions.some(row=>row.id===choice.id))return latest;
 }
 if(!response.ok)throw new Error(data.error??"Could not sync pending timer copies. Your local copies are retained.");
 if(data.account!==selected.account||!Array.isArray(data.versions)||!data.versions.every(validSnapshot)||(data.claimed!==null&&!validSnapshot(data.claimed)))throw new Error("Invalid shared timer copies.");
 copies=data.versions;window.dispatchEvent(new Event(PROTECTIONS_CHANGED));return data;
}
export async function choosePendingBatch(operation:"claim"|"discard", versions:ProtectedVersion[]) {
  const selected=context;
  if(!selected)throw new Error("Connect your timer account first.");
  const namespace=protectionNamespace();
  const used=new Set(localProtections(namespace).map(row=>row.entryId));
  const rows=versions.map(row=>{
    let entryId=row.entryId;
    if(entryId<0){entryId=-Date.now();while(used.has(entryId))entryId--;used.add(entryId);}
    return {id:row.id,version:row.version,newId:crypto.randomUUID(),entryId};
  });
  const claimed=await queueProtectionWork(selected,async()=>{
    const response=await pendingExchange(operation,{rows});
    if(operation==="discard")return [];
    const result=rows.map(({newId})=>{
      const copy=response.versions.find(row=>row.id===newId && row.device===syncDevice());
      if(!copy)throw new Error("The pending timer handoff could not be confirmed.");
      return {...copy,writer:syncWriter()};
    });
    for(const copy of result)putProtection(namespace,copy);
    return result;
  });
  await exchangeProtections("list");
  return claimed;
}
export async function claimPendingVersion(row:ProtectedVersion):Promise<ProtectedVersion> {
 const selected=context;if(!selected)throw new Error("Connect your timer account first.");
 const namespace=`${selected.backend}:${selected.account}`;
 let entryId=row.entryId;
 if(entryId<0){entryId=-Date.now();while(localProtections(namespace).some(local=>local.entryId===entryId))entryId--;}
 const result=await queueProtectionWork(selected,()=>pendingExchange("claim",{id:row.id,version:row.version,newId:crypto.randomUUID(),entryId}));
 if(!result.claimed||result.claimed.device!==syncDevice())throw new Error("The pending timer could not be handed off.");
 const local={...result.claimed,writer:syncWriter()};putProtection(namespace,local);
 await exchangeProtections("list");return local;
}
export async function discardPendingVersion(row:ProtectedVersion) {
 const selected=context;await queueProtectionWork(selected,()=>pendingExchange("discard",{id:row.id,version:row.version}));await exchangeProtections("list");
}
// One write-only pass. Never replay a timer action or start a reconciliation
// cycle on page exit. Re-read after queued work so pagehide and visibility
// changes cannot re-publish a settled copy or send another account's data.
export function flushPendingProtections(namespace: string) {
  const selected = context;
  if (!selected || namespace !== protectionNamespace()) return Promise.resolve();
  return queueProtectionWork(selected, async () => {
    const current = () => context === selected && navigator.onLine &&
      selected.token === localStorage.getItem("toggl_session_token") &&
      selected.backend === browserTrackingBackend();
    const own = () => localProtections(namespace).filter(row => row.device === syncDevice());
    if (!current()) return;
    const releases = own().filter(row => row.state === "resolved");
    for (let i = 0; i < releases.length && current(); i += 100)
      await performExchange("resolve", releases.slice(i, i + 100));
    if (!current()) return;
    const drafts = own().filter(row => row.state === "active" && !row.protectionInvalid &&
      (row.sharedContent !== snapshotContent(row) ||
        (row.dispatched === false && row.creationUncertain === false &&
          !shared.some(record => record.id === row.id && record.version === row.version))));
    if (drafts.length) await performExchange("publish", drafts);
  });
}
export async function synchronizeProtections(resume?: (confirmed:(row:ProtectedVersion)=>boolean)=>Promise<void>) {
  if(!context)return;
  const selected=context,namespace=`${selected.backend}:${selected.account}`;
  await exchangeProtections("list");
  const rows=()=>localProtections(namespace).filter(row=>row.device===syncDevice());
  const signature=()=>JSON.stringify(rows().map(pendingSnapshot));
  // UI edits and save acknowledgements can change the journal while network
  // requests await responses. Reconcile those changes before declaring this
  // pass finished, without keeping an actively edited page in an endless loop.
  let failure:unknown;
  const attempt=async(work:()=>Promise<unknown>)=>{
    if(context!==selected)throw new Error("The timer account changed.");
    try { await work(); }
    catch(error){ failure??=error; }
  };
  for(let pass=0;pass<4;pass++) {
    if(context!==selected)throw new Error("The timer account changed.");
    const before=signature();
    const releases=rows().filter(row=>row.state==="resolved");
    for(let i=0;i<releases.length;i+=100)await attempt(()=>exchangeProtections("resolve",releases.slice(i,i+100)));
    const active=rows().filter(row=>row.state==="active"&&!row.protectionInvalid);
    for(let i=0;i<active.length;i+=20)await attempt(()=>exchangeProtections("publish",active.slice(i,i+20),undefined,true));
    // Publication is already complete. This read discovers other browsers'
    // copies and retains authoritative cleanup of drafts that are already saved.
    await attempt(()=>queueProtectionWork(selected,()=>pendingExchange("list")));
    if(failure || signature()===before)break;
  }
  // A refused draft must not starve unrelated actions. Only resume the exact
  // version whose publication the server confirmed, including after lock wait.
  if(resume)await attempt(()=>resume(row=>context===selected && shared.some(v=>
    v.id===row.id && v.device===row.device && v.version===row.version && v.state==="active")));
  if(failure)throw failure;
  // Reconcile old overlays even if their original browser never returns.
  // Use only a confirmed, account-scoped stopped entry, never the rendered
  // timeline. The batch RPC rejects a changed revision atomically.
  if (context === selected && selected.backend === "toggl") {
    const stale = copies.filter(row => {
      if (row.device === syncDevice() || row.entryId <= 0) return false;
      const saved = baseline(row.entryId, namespace);
      return saved && redundantTogglPreview(row, saved) && shared.some(record =>
        record.state === "active" && record.id === row.id && record.device === row.device &&
        record.version === row.version && record.entryId === row.entryId);
    });
    if (stale.length) await choosePendingBatch("discard", stale.slice(0, 20));
  }
  if(context===selected)await acknowledgeLedger();
}
/** Called at the network boundary, including immediate actions without an Undo delay. */
export function reserveProtectedWrite(url: string, init: RequestInit) {
  if (/^https?:\/\//.test(url)) {
    const target = new URL(url);
    if (typeof window === "undefined" || target.origin !== window.location.origin) return {prepare:async()=>init,complete:async(_response?:Response)=>{void _response;},uncertain:()=>{}};
    url = target.pathname + target.search;
  }
  const structural = url.match(/^\/api\/time-entries\/(split|combine)$/);
  if (structural && init.method?.toUpperCase() === "POST") {
    const selected = context;
    if (!selected) throw new Error("Verify your timer account before saving.");
    const body = JSON.parse(String(init.body ?? "{}"));
    const ids: number[] = structural[1] === "split" ? [body.entryId] : body.entryIds ?? [body.currentEntryId, body.olderEntryId];
    const namespace=`${selected.backend}:${selected.account}`;
    const requestId=new Headers(init.headers).get("x-deeplog-request-id");
    const output=()=>localProtections(namespace).find(row=>row.state==="active"&&row.device===syncDevice()&&row.writer===syncWriter()&&row.entryId===body.clientEntryId);
    const preview=output();
    if(preview && requestId && !preview.createRequestId)
      putProtection(namespace,{...preview,createRequestId:requestId,version:preview.version+1});
    const mark=(uncertain:boolean)=>{const row=output();if(row)putProtection(namespace,{...row,...(requestId?{createRequestId:requestId}:{}),dispatched:true,creationUncertain:row.creationUncertain||uncertain,version:row.version+1});};
    let dispatched: RequestInit | undefined;
    return { prepare: async () => {
      if (context !== selected || selected.token !== localStorage.getItem("toggl_session_token") || selected.backend !== browserTrackingBackend()) throw new Error("The timer account changed. Your draft is retained.");
      if (!dispatched) {
        const expected = Object.fromEntries(ids.flatMap(id => { const saved = baseline(id); return saved ? [[id, { start: saved.start, stop: saved.stop }]] : []; }));
        dispatched = { ...init, body: JSON.stringify({ ...body, expected, at: body.at ?? new Date().toISOString() }) };
      }
      mark(false);
      return dispatched;
    }, complete: async (response?: Response) => {
      const row=output();if(!row||!response)return;
      if(response.ok){
        const data=await response.clone().json().catch(()=>null);
        if(data?.createdEntry&&validVersion(entryVersion(data.createdEntry)))putProtection(namespace,{...row,base:entryVersion(data.createdEntry),creationUncertain:false,version:row.version+1});
      } else if(!row.creationUncertain && (response.headers.get("x-deeplog-split") === "not-applied" ||
          (response.status>=400&&response.status<500&&![408,429].includes(response.status)))) {
        putProtection(namespace,{...row,dispatched:false,creationUncertain:false,version:row.version+1});
      } else mark(true);
    }, uncertain: () => mark(true) };
  }
  const match = url.match(/^\/api\/time-entries(?:\/(\d+)|\/(reconcile))?$/);
  const method = (init.method ?? "GET").toUpperCase();
  if (!match || !["POST","PATCH","DELETE"].includes(method)) return {prepare:async()=>init, complete:async(_response?:Response)=>{void _response;},uncertain:()=>{}};
  const selected = context;
  if (!selected || localStorage.getItem("toggl_session_token") !== selected.token || browserTrackingBackend() !== selected.backend) throw new Error("Verify your timer account before saving. Your local version is retained.");
  const namespace = `${selected.backend}:${selected.account}`;
  const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
  if (method === "PATCH" && !body._deeplog_action) {
    body._deeplog_writer = syncWriter();
    const sequence=Number(new Headers(init.headers).get("x-deeplog-operation-sequence"));
    body._deeplog_sequence = Number.isSafeInteger(sequence)&&sequence>0 ? sequence : ++writeSequence;
  }
  const entryId = match[1] ? Number(match[1]) : match[2] ? body.entry_id??null : null;
  const base = entryId ? baseline(entryId) : null;
  const requestedId=new Headers(init.headers).get("x-deeplog-protection-id");
  const clientId=Number(new Headers(init.headers).get("x-deeplog-client-entry"));
  const hasClientId=Number.isSafeInteger(clientId)&&clientId<0;
  const resumeVersion = new Headers(init.headers).get("x-deeplog-protection-version");
  const resumed = (d:ProtectedVersion) => requestedId === d.id && method === "PATCH" &&
    resumeVersion === String(d.version) && (isFailedEdit(namespace,d) || ownsRestoredCopy(namespace,d));
  let row = localProtections(namespace).find(d => (!requestedId||d.id===requestedId) && d.state === "active" && d.device === syncDevice() && (d.writer === syncWriter() || resumed(d)) && (entryId ? d.entryId === entryId : hasClientId ? d.entryId===clientId : d.entryId < 0 && d.value?.start === body.start));
  if(requestedId&&!row)throw new Error("The selected pending version changed. Refresh the comparison.");
  if (!row) {
    if (entryId && !base) throw new Error("Refresh this timer before saving. Its saved version is unavailable.");
    let id = entryId ?? (hasClientId?clientId:-Date.now());
    // Resolved previews have independent protection UUIDs. Reusing the
    // caller's temporary ID keeps the delayed POST attached to its UI owner.
    if (!entryId) {
      const reserved = new Set(localProtections(namespace)
        .filter(copy => !hasClientId || copy.state === "active").map(copy => copy.entryId));
      while (reserved.has(id)) id--;
    }
    const value = entryVersion({...base,...body,id});
    row = captureProtection(namespace,id,method === "DELETE" ? null : stoppedCreation(value),base);
  }
  if (!entryId && !row.createRequestId) {
    row = {...row,createRequestId:new Headers(init.headers).get("x-deeplog-request-id") ?? crypto.randomUUID(),version:row.version+1};
    putProtection(namespace,row);
  }
  // Older journals only recorded that a request might have been dispatched.
  // Preserve that uncertainty rather than inferring it was never saved.
  if(!entryId&&row.dispatched&&row.creationUncertain===undefined) {
    row={...row,creationUncertain:true,version:row.version+1};putProtection(namespace,row);
  }
  const submitted = row;
  const headers = new Headers(init.headers);
  const expectedVersion = resumeVersion;
  headers.delete("x-deeplog-protection-version");
  const verifyVersion = () => {
    if (expectedVersion === null) return;
    const latest = localProtections(namespace).find(copy => copy.id === submitted.id);
    if (latest?.state !== "active" || String(latest.version) !== expectedVersion ||
        String(submitted.version) !== expectedVersion || latest.protectionInvalid ||
        (latest.writer !== syncWriter() && !resumed(latest)))
      throw new Error("The edit changed during reconciliation. Recheck the latest version.");
  };
  verifyVersion();
  headers.delete("x-deeplog-client-entry");
  headers.set("x-deeplog-device-id",syncDevice());
  headers.set("x-deeplog-protection-id",row.id);
  // Manual retries must use the same native idempotency key as the first send.
  if (!entryId && row.createRequestId) headers.set("x-deeplog-request-id",row.createRequestId);
  if (!entryId && !body.stop && !match[2]) body._deeplog_current = row.runningBase ?? null;
  const timerAction = selected.backend === "deeplog" && ["start","stop"].includes(body._deeplog_action);
  const actionId=headers.get("x-deeplog-request-id");
  if(timerAction){
    delete body._deeplog_current;
    if(actionId)rememberAction(namespace,row,{id:actionId,writer:syncWriter(),protection:row.id,
      sequence:Number(headers.get("x-deeplog-operation-sequence")),body});
  }
  const timing = !timerAction && ["start","stop","duration"].some(field => field in body);
  if (entryId && timing) {
    if (!row.base) throw new Error("Refresh the saved timer before syncing. Your pending version is retained.");
    body._deeplog_expected = {...body._deeplog_expected,start:row.base.start,stop:row.base.stop};
  }
  if((selected.backend==="deeplog" || method==="PATCH") && row.base && entryId && !timerAction){
    const expected:Record<string,unknown>={};
    for(const field of ["description","project_id","tag_ids","start","stop"] as const){
      if(method==="DELETE" || (field!=="start" && field!=="stop" && (field in body || (field==="project_id" && "project_name" in body))))expected[field]=row.base[field];
    }
    if(Object.keys(expected).length)body._deeplog_fields=expected;
    if(method==="DELETE")headers.set("Content-Type","application/json");
  }
  const request = {...init,headers,...(method !== "DELETE" || body._deeplog_fields ? {body:JSON.stringify(body)} : {})};
  let dispatchedRequest:RequestInit|undefined;
  return {prepare:async()=>{
    if (context !== selected || localStorage.getItem("toggl_session_token") !== selected.token || browserTrackingBackend() !== selected.backend) throw new Error("The timer account changed. Your pending version is retained.");
    const current = localProtections(namespace).find(d=>d.id===submitted.id);
    if (!current || current.state !== "active") throw new Error("This pending timer was discarded or saved. Recheck before making another edit.");
    const outgoing = current;
    const backedUp = !requestedId && outgoing.sharedContent===snapshotContent(outgoing) &&
      shared.some(d=>d.id===outgoing.id && d.version===outgoing.version && d.device===outgoing.device && d.state==="active");
    if (!backedUp) {
      try {
        const versions = await exchangeProtections("publish",[outgoing]);
        if (!versions.some(d=>d.id===submitted.id&&d.state==="active")) throw new Error("This timer protection was released. Your unsaved timer stays on this device.");
      } catch (error) {
        // The primary transaction still checks its receipt or original fields
        // and inspects the ledger. Never relax a known or restored protection.
        const conditional = method==="PATCH" && !timing && !!body._deeplog_fields;
        const latest = localProtections(namespace).find(d=>d.id===outgoing.id);
        if (!(error instanceof BackupUnavailable) || context!==selected || requestedId ||
            selected.backend!=="deeplog" || (!timerAction && !conditional) ||
            !latest || latest.state!=="active" || latest.version!==outgoing.version ||
            latest.protectionInvalid || latest.sharedAcknowledged || latest.sharedContent ||
            latest.dispatched || latest.queuedWrite || latest.writer!==syncWriter()) throw error;
        headers.set("x-deeplog-backup","unpublished");
      }
    }
    verifyVersion();
    if(!dispatchedRequest) {
      const preparedBody={...body};
      if(!timerAction&&!match[2]&&!entryId&&(!body.stop||body.previous_entry_id!==undefined))preparedBody._deeplog_current=outgoing.runningBase??null;
      if(entryId&&timing&&outgoing.base)preparedBody._deeplog_expected={...preparedBody._deeplog_expected,start:outgoing.base.start,stop:outgoing.base.stop};
      dispatchedRequest={...request,...(method!=="DELETE"?{body:JSON.stringify(preparedBody)}:{})};
    }
    // A failed metadata exchange never sent the timer. Only mark uncertainty
    // after that exchange succeeds, immediately before returning to fetch.
    if (!entryId) {
      const latest=localProtections(namespace).find(d=>d.id===submitted.id);
      if(!latest||latest.state!=="active")throw new Error("This pending timer was discarded or saved. Recheck before making another edit.");
      if(!latest.dispatched)putProtection(namespace,{...latest,dispatched:true,creationUncertain:latest.creationUncertain??false,version:latest.version+1});
    }
    return dispatchedRequest;
  },complete:async(response?:Response)=>{
    if(timerAction && actionId && response && (response.ok || [400,404,409,422].includes(response.status)))forgetAction(namespace,submitted.id,actionId);
    if(response&&!response.ok) {
      // Only the server can confirm it rejected before attempting creation.
      // A status alone cannot distinguish a conflict from a lost earlier save.
      const rejected=await response.clone().json().catch(()=>null);
      if(!entryId&&rejected?.code==="DEEPLOG_CREATE_NOT_APPLIED") {
        const latest=localProtections(namespace).find(d=>d.id===submitted.id);
        if(latest?.state==="active"&&!latest.creationUncertain&&!latest.base) {
          putProtection(namespace,{...latest,dispatched:false,version:latest.version+1});
          if (document.visibilityState === "hidden")
            window.dispatchEvent(new Event(PROTECTIONS_DIRTY));
        }
      }
      if(!entryId&&rejected?.code!=="DEEPLOG_CREATE_NOT_APPLIED") {
        const latest=localProtections(namespace).find(d=>d.id===submitted.id);
        if(latest?.state==="active")putProtection(namespace,{...latest,creationUncertain:true,version:latest.version+1});
      }
      window.dispatchEvent(new Event(PROTECTIONS_CHANGED));
      return;
    }
    if (response) {
      const data=await response.clone().json().catch(()=>null);
      // Starting another timer can stop this tab's previous timer. Advance
      // dependent edits from that acknowledged stop, keeping their local values.
      const stopped = data?.stoppedEntry && entryVersion(data.stoppedEntry);
      if (stopped && validVersion(stopped)) {
        for (const current of localProtections(namespace)) {
          if (current.state === "active" && current.writer === syncWriter() && current.entryId === stopped.id) {
            putProtection(namespace,rebaseProtection(current,stopped));
          }
        }
      }
      const raw=data?.createdEntry??data;
      if(!entryId&&(!raw||!Number.isSafeInteger(raw.id)||raw.id<=0||!validVersion(entryVersion(raw)))) {
        const latest=localProtections(namespace).find(d=>d.id===submitted.id);
        if(latest?.state==="active")putProtection(namespace,{...latest,creationUncertain:true,version:latest.version+1});
      }
      if (raw && Number.isSafeInteger(raw.id) && typeof raw.start==="string") {
        const acknowledged=entryVersion(raw);
        if (validVersion(acknowledged)) {
          for (const current of localProtections(namespace)) {
            if(current.state!=="active"||current.writer!==syncWriter())continue;
            if(current.id===submitted.id)putProtection(namespace,rebaseProtection(current,acknowledged));
            // A later start in this tab follows this acknowledged start, rather
            // than the older timer observed before either optimistic action.
            else if(!entryId && !acknowledged.stop && current.entryId<0 && current.value && Date.parse(current.value.start)>Date.parse(acknowledged.start))putProtection(namespace,{...current,runningBase:acknowledged,version:current.version+1});
          }
        }
      }
    }
    // The UI transaction owns acknowledgement: several queued requests may
    // contribute to one protected version. A single request cannot release it.
    window.dispatchEvent(new Event(PROTECTIONS_CHANGED));
  },uncertain:()=>{
    if(entryId)return;
    const latest=localProtections(namespace).find(d=>d.id===submitted.id);
    if(latest?.state==="active")putProtection(namespace,{...latest,creationUncertain:true,version:latest.version+1});
  }};
}
