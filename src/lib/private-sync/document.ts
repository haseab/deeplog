import { timerKey, validRecentTimer } from "../recent-timer-sync";
import type { RecentTimerEntry, RecentTimerChange } from "../recent-timers-cache";
import { UUID } from "./crypto";
type Stamp = [number,string];
type RecordValue = {timer:RecentTimerEntry;stamp:Stamp;deleted:boolean;epoch:Stamp;base:number;counts:Record<string,number>};
export type PeerDocument = {version:1;account:string;clock:number;records:Record<string,RecordValue>};
const compare=(a:Stamp,b:Stamp)=>a[0]-b[0] || a[1].localeCompare(b[1]);
const sum=(record:RecordValue)=>Object.values(record.counts).reduce((a,b)=>a+b,0);
export function emptyDocument(account:string):PeerDocument { return {version:1,account,clock:0,records:{}}; }
export function validateDocument(value:unknown,account:string): value is PeerDocument {
  if (!value || typeof value!=="object") return false;
  const d=value as PeerDocument;
  const stamp=(s:Stamp)=>Array.isArray(s)&&s.length===2&&Number.isSafeInteger(s[0])&&s[0]>=0&&s[0]<Number.MAX_SAFE_INTEGER&&(s[1]===""||UUID.test(s[1]));
  if(d.version!==1||d.account!==account||!Number.isSafeInteger(d.clock)||d.clock<0||d.clock>=Number.MAX_SAFE_INTEGER||!d.records||Array.isArray(d.records)||typeof d.records!=="object"||Object.keys(d.records).length>10000)return false;
  return Object.entries(d.records).every(([key,r])=>r&&validRecentTimer(r.timer)&&key===timerKey(r.timer)&&stamp(r.stamp)&&stamp(r.epoch)&&r.stamp[0]<=d.clock&&r.epoch[0]<=d.clock&&typeof r.deleted==="boolean"&&Number.isSafeInteger(r.base)&&r.base>=0&&r.base<=2147483647&&r.counts&&typeof r.counts==="object"&&!Array.isArray(r.counts)&&Object.keys(r.counts).length<=64&&Object.entries(r.counts).every(([actor,n])=>UUID.test(actor)&&Number.isSafeInteger(n)&&n>=0&&n<=2147483647));
}
export function applyChange(doc:PeerDocument,actor:string,change:RecentTimerChange) {
  if (!UUID.test(actor)||!validRecentTimer(change.timer)) throw Error("Invalid private-sync change.");
  const key=timerKey(change.timer),old=doc.records[key];
  if (!old) doc.records[key]={timer:{...change.timer,usageCount:0},stamp:[0,""],epoch:[0,""],base:change.kind==="increment"?Math.max(0,change.timer.usageCount-1):change.timer.usageCount,counts:{},deleted:false};
  const r=doc.records[key];
  if(change.kind==="seed") {if(r.epoch[0]===0)r.base=Math.max(r.base,Math.max(0,change.timer.usageCount-sum(r)));return;}
  if(doc.clock>=Number.MAX_SAFE_INTEGER-1)throw Error("Private history needs a new clock.");
  const stamp:Stamp=[++doc.clock,actor];
  if(change.kind==="reset"){r.epoch=stamp;r.base=0;r.counts={};}
  if(change.kind==="increment")r.counts[actor]=Math.min(2147483647,(r.counts[actor]??0)+1);
  if(change.kind==="delete")r.deleted=true;
  else if(!r.deleted||r.timer.id!==change.timer.id)r.deleted=false;
  r.timer={...change.timer,usageCount:0};r.stamp=stamp;
}
export function mergeDocuments(a:PeerDocument,b:PeerDocument):PeerDocument {
  if(!validateDocument(a,a.account)||!validateDocument(b,a.account))throw Error("This pairing is for a different tracking account or contains invalid data.");
  const result:PeerDocument={version:1,account:a.account,clock:Math.max(a.clock,b.clock),records:{...a.records}};
  for(const [key,next] of Object.entries(b.records)){
    const old=result.records[key];if(!old){result.records[key]=next;continue;}
    const epoch=compare(old.epoch,next.epoch),latest=compare(old.stamp,next.stamp);
    const winner=latest>0?old:latest<0?next:old.timer.id>=next.timer.id?old:next;
    const counters=epoch>0?old:next;
    result.records[key]={...winner,epoch:counters.epoch,base:epoch===0?Math.max(old.base,next.base):counters.base,counts:epoch===0?Object.fromEntries([...new Set([...Object.keys(old.counts),...Object.keys(next.counts)])].map(actor=>[actor,Math.max(old.counts[actor]??0,next.counts[actor]??0)])):counters.counts};
  }
  if(!validateDocument(result,a.account))throw Error("Private history exceeds the supported size.");
  return result;
}
export function materialize(doc:PeerDocument):RecentTimerEntry[] {
  return Object.values(doc.records).filter(r=>!r.deleted).sort((a,b)=>compare(b.stamp,a.stamp)||timerKey(a.timer).localeCompare(timerKey(b.timer))).map(r=>({...r.timer,usageCount:Math.min(2147483647,r.base+sum(r))}));
}
