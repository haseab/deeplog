import { apiFetch } from "../api-fetch";
import { getRecentTimers, observeRecentTimerChanges, replaceRecentTimers, type RecentTimerChange } from "../recent-timers-cache";
import { timerKey } from "../recent-timer-sync";
import { accountHash, capability, createPairing, openMessage, pairingCode, parsePairing, seal, UUID, type Pairing, type SealedMessage } from "./crypto";
import { applyChange, emptyDocument, materialize, mergeDocuments, validateDocument, type PeerDocument } from "./document";
export const PAIR_EVENT="deeplog-private-pairing-changed", STATUS_EVENT="deeplog-private-sync-status";
const key=(account:string)=>`deeplog_private_recent_v1:${account}`;
export type PeerStatus={state:"off"|"waiting"|"synced"|"error";at?:number;receivedAt?:number;deliveredAt?:number;message?:string};
export function readPairing(account:string):Pairing|null {
 try{const p=JSON.parse(localStorage.getItem(key(account)+":pair")||"null");return p&&/^[A-Za-z0-9_-]{43}$/.test(p.secret)&&/^[A-Za-z0-9_-]{43}$/.test(p.accountHash)&&["a","b"].includes(p.side)?p:null;}catch{return null;}
}
export function readStatus(account:string):PeerStatus {try{return JSON.parse(localStorage.getItem(key(account)+":status")||'{"state":"off"}');}catch{return {state:"off"};}}
function status(account:string,value:PeerStatus){localStorage.setItem(key(account)+":status",JSON.stringify({...readStatus(account),...value,at:Date.now()}));window.dispatchEvent(new Event(STATUS_EVENT));}
export function supportsPrivateSync(){return !!globalThis.crypto?.subtle&&typeof navigator!=="undefined"&&!!navigator.locks?.request;}
function storePairing(account:string,pair:Pairing|null){
 for(const suffix of [":wire",":ack",":delivered"])localStorage.removeItem(key(account)+suffix);
 if(pair)localStorage.setItem(key(account)+":pair",JSON.stringify(pair));else localStorage.removeItem(key(account)+":pair");
 status(account,{state:pair?"waiting":"off",message:undefined,receivedAt:undefined,deliveredAt:undefined});window.dispatchEvent(new Event(PAIR_EVENT));
}
export async function beginPairing(account:string){
 if(!supportsPrivateSync())throw Error("Private sync needs a current browser with secure storage coordination.");
 const pair=await createPairing(account);sessionStorage.removeItem("deeplog_pending_private_pair");storePairing(account,pair);return pair;
}
export async function joinPairing(account:string,code:string){
 if(!supportsPrivateSync())throw Error("Private sync needs a current browser with secure storage coordination.");
 const pair=parsePairing(code);if(pair.accountHash!==await accountHash(account))throw Error("Connect the same Toggl account and workspace on both devices first.");
 sessionStorage.removeItem("deeplog_pending_private_pair");storePairing(account,pair);
}
export function sharingLink(pair:Pairing){const link=new URL(window.location.pathname,window.location.origin);link.hash=new URLSearchParams({"private-sync":pairingCode(pair)}).toString();return link.href;}
export function capturePairingLink(){
 if(typeof window==="undefined")return;
 const params=new URLSearchParams(window.location.hash.slice(1)),code=params.get("private-sync");
 if(code){sessionStorage.setItem("deeplog_pending_private_pair",code);params.delete("private-sync");window.history.replaceState(window.history.state,"",window.location.pathname+window.location.search+(params.size?"#"+params.toString():""));}
}
export async function acceptPendingPairing(account:string){capturePairingLink();const code=sessionStorage.getItem("deeplog_pending_private_pair");if(!code)return;try{await joinPairing(account,code);sessionStorage.removeItem("deeplog_pending_private_pair");}catch(error){status(account,{state:"error",message:error instanceof Error?error.message:"Could not pair this device."});}}
export async function disconnectPairing(account:string){
 const pair=readPairing(account);storePairing(account,null);
 if(pair&&navigator.onLine){try{await relay(pair,{forget:true});}catch{/* Remaining encrypted messages expire automatically. */}}
}
async function relay(pair:Pairing,body:Record<string,unknown>,signal?:AbortSignal){
 const response=await apiFetch("/api/tracking/private-relay",{method:"POST",signal,headers:{"Content-Type":"application/json","x-deeplog-peer-capability":await capability(pair),"x-toggl-session-token":localStorage.getItem("toggl_session_token")||""},body:JSON.stringify({side:pair.side,...body})});
 if(!response.ok)throw Error(response.status===401?"Reconnect your tracking account to continue private sync.":"Waiting for the private relay. Your timers remain on this device.");
 return response.json();
}
function actor(){let id=localStorage.getItem("deeplog_private_actor_v1");if(!id||!UUID.test(id)){id=crypto.randomUUID();localStorage.setItem("deeplog_private_actor_v1",id);}return id;}
function canonical(doc:PeerDocument){return JSON.stringify({...doc,records:Object.fromEntries(Object.entries(doc.records).sort(([a],[b])=>a.localeCompare(b)).map(([id,r])=>[id,{...r,counts:Object.fromEntries(Object.entries(r.counts).sort(([a],[b])=>a.localeCompare(b)))}]))});}
async function fingerprint(doc:PeerDocument){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical(doc)));return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");}
function readDocument(account:string,skip?:string){
 const raw=localStorage.getItem(key(account)+":document");const doc:PeerDocument=raw?JSON.parse(raw):emptyDocument(account);
 if(!validateDocument(doc,account))throw Error("Private history could not be read. Your existing timer list is unchanged.");
 for(const timer of getRecentTimers())if(timerKey(timer)!==skip&&!doc.records[timerKey(timer)])applyChange(doc,actor(),{kind:"seed",timer});
 return doc;
}
function saveDocument(account:string,doc:PeerDocument){localStorage.setItem(key(account)+":document",canonical(doc));}
/** Two replicas exchange authenticated snapshots. Counters merge idempotently, even after retries. */
export function startPrivateSync(account:string,pair:Pairing|null){
 let stopped=false,busy=false,dirty=false,timer:ReturnType<typeof setTimeout>|undefined,failures=0;
 const controller=new AbortController();
 const active=()=>!stopped&&localStorage.getItem("deeplog_recent_active_account")===account;
 const locked=<T,>(work:()=>T|Promise<T>,finishLocal=false)=>navigator.locks.request(key(account),async()=>{if((!finishLocal&&stopped)||localStorage.getItem("deeplog_recent_active_account")!==account)throw Error("Sync stopped.");return work();});
 const schedule=(delay=1500)=>{clearTimeout(timer);if(active()&&pair)timer=setTimeout(()=>void sync(),delay);};
 const mutate=(change:RecentTimerChange)=>{
  if(!supportsPrivateSync())return;
  void locked(()=>{const doc=readDocument(account,timerKey(change.timer));applyChange(doc,actor(),change);saveDocument(account,doc);dirty=true;},true).then(()=>schedule()).catch(()=>{if(active()&&pair)status(account,{state:"error",message:"Device storage needs attention. Existing timer suggestions remain local."});});
 };
 async function sync(){
  if(!active()||!pair||busy)return;
  if(!navigator.onLine||document.visibilityState==="hidden"){if(!navigator.onLine)status(account,{state:"waiting",message:"Offline. Changes will sync when you reconnect."});schedule(60000);return;}
  busy=true;dirty=false;let next=60000;
  try{
   if(pair.accountHash!==await accountHash(account))throw Error("Connect the same tracking account on both paired devices.");
   const doc=await locked(()=>{const current=readDocument(account);saveDocument(account,current);return current;});
   const signature=await fingerprint(doc),delivered=localStorage.getItem(key(account)+":delivered");
   let wire: {signature:string;message:SealedMessage;createdAt:number}|null=null;
   try{wire=JSON.parse(localStorage.getItem(key(account)+":wire")||"null");}catch{/* Rebuild an unsent encrypted snapshot. */}
   if(signature!==delivered&&wire?.signature!==signature){wire={signature,message:await seal(pair,doc),createdAt:Date.now()};if(!active())return;localStorage.setItem(key(account)+":wire",JSON.stringify(wire));}
   const ack=localStorage.getItem(key(account)+":ack");
   const result=await relay(pair,{...(wire&&Date.now()-wire.createdAt<86400000?{message:wire.message}:{}),...(ack?{ack}:{})},controller.signal);
   if(!active())return;
   if(ack&&localStorage.getItem(key(account)+":ack")===ack)localStorage.removeItem(key(account)+":ack");
   if(wire&&result.outgoing?.id===wire.message.id&&result.outgoing.acknowledged){localStorage.setItem(key(account)+":delivered",wire.signature);localStorage.removeItem(key(account)+":wire");status(account,{state:"synced",deliveredAt:Date.now(),message:undefined});}
   else if(wire)status(account,{state:"waiting",message:"Encrypted history is waiting for the paired device."});
   if(result.message){
    const incoming=await openMessage(pair,result.message);
    if(!active())return;
    if(!validateDocument(incoming,account))throw Error("The paired device uses a different account or sent invalid history.");
    await locked(async()=>{
     const local=readDocument(account),merged=mergeDocuments(local,incoming);
     saveDocument(account,merged);replaceRecentTimers(materialize(merged));
     if(canonical(merged)!==canonical(incoming)){
      localStorage.removeItem(key(account)+":delivered");
      if(wire&&Date.now()-wire.createdAt>=86400000)localStorage.removeItem(key(account)+":wire");
      dirty=true;
     }else{
      localStorage.setItem(key(account)+":delivered",await fingerprint(merged));
      localStorage.removeItem(key(account)+":wire");
     }
    });
    if(!active())return;
    localStorage.setItem(key(account)+":ack",result.message.id);status(account,{state:"synced",receivedAt:Date.now(),message:undefined});next=0;
   }
   if(!wire&&delivered===signature)status(account,{state:"synced",message:undefined});
   failures=0;
  }catch(error){
   if(active()){failures++;status(account,{state:"error",message:error instanceof Error&&/same tracking|different account|could not be read|too large|Reconnect/.test(error.message)?error.message:"Private sync is waiting. Local suggestions remain available."});next=Math.min(60000,3000*2**Math.min(failures,4));}
  }finally{busy=false;if(active())schedule(dirty?1500:next);}
 }
 observeRecentTimerChanges(mutate);
 const renewExpiredOffer=()=>{try{const wire=JSON.parse(localStorage.getItem(key(account)+":wire")||"null");if(wire&&Date.now()-wire.createdAt>=86400000)localStorage.removeItem(key(account)+":wire");}catch{/* Rebuild malformed local retry state. */}};
 const wake=()=>{if(document.visibilityState!=="hidden")schedule(0);};
 const manualWake=()=>{renewExpiredOffer();wake();};
 const storage=(event:StorageEvent)=>{if(event.key===key(account)+":document"){dirty=true;schedule();}};
 window.addEventListener("online",wake);window.addEventListener("storage",storage);window.addEventListener("deeplog-private-sync-now",manualWake);document.addEventListener("visibilitychange",wake);
 if(pair){renewExpiredOffer();if(!supportsPrivateSync())status(account,{state:"error",message:"Update your browser to use private device sync."});else schedule(0);}
 return()=>{stopped=true;controller.abort();clearTimeout(timer);observeRecentTimerChanges();window.removeEventListener("online",wake);window.removeEventListener("storage",storage);window.removeEventListener("deeplog-private-sync-now",manualWake);document.removeEventListener("visibilitychange",wake);};
}
