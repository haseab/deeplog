// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {isDeepStrictEqual} from "node:util";
import {captureProtection,localProtections,resolveLocal,syncDevice,putProtection} from "./local";
import {entryVersion,type ProtectedVersion,type SharedProtection} from "./model";
import {setProtectionAccount,synchronizeProtections,exchangeProtections} from "./transport";

const account="17:31",namespace="toggl:"+account;
const value=entryVersion({id:41,description:"Synthetic activity",start:"2026-01-01T10:00:00Z",stop:"2026-01-01T10:02:00Z",duration:120});
beforeEach(()=>{localStorage.setItem("toggl_session_token","invented-session");setProtectionAccount(account);});
afterEach(()=>{setProtectionAccount("");localStorage.clear();vi.unstubAllGlobals();});

/** Model atomic publication and inject browser edits around its response. */
function cloud(afterCommit?:()=>void,afterResponse?:()=>void,beforeCommit?:()=>void){
 const records=new Map<string,SharedProtection>(),copies=new Map<string,ProtectedVersion>();
 let intercepted=false;
 vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
  const body=init.body?JSON.parse(String(init.body)):{};
  if(url.endsWith("/protections")){
   if(body.operation==="publish-pending"){
    beforeCommit?.();
    for(const row of body.snapshots){
     const record=records.get(row.id),previous=copies.get(row.id);
     if(record&&(record.state!=="active"||record.version>row.version)||previous?.version===row.version&&!isDeepStrictEqual(previous,row))return Response.json({error:"Pending version changed"},{status:409});
    }
    for(const row of body.rows)records.set(row.id,row);
    for(const row of body.snapshots)copies.set(row.id,row);
   }
   if(body.operation==="resolve")for(const row of body.rows){records.set(row.id,row);copies.delete(row.id);}
   const result=Response.json({account,ledger:"00000000-0000-4000-8000-000000000079",sequence:body.sequence??0,devices:[{id:syncDevice(),acknowledged:true}],versions:[...records.values()],pendingVersions:[...copies.values()]});
   if(body.operation==="publish-pending"){
    if(!intercepted){intercepted=true;afterCommit?.();}
    afterResponse?.();
   }
   return result;
  }
  return Response.json({account,versions:[...copies.values()],claimed:null});
 }));return {records,copies};
}

it("uploads the current revision when typing overlaps metadata publication in the same browser",async()=>{
 const row=captureProtection(namespace,41,value,value);
 const backend=cloud(()=>captureProtection(namespace,41,{...value,duration:240,stop:"2026-01-01T10:04:00Z"},value));
 await synchronizeProtections();
 expect(backend.copies.get(row.id)?.value?.duration).toBe(240);
 expect(backend.records.get(row.id)?.version).toBe(backend.copies.get(row.id)?.version);
});

it("releases a save that completes while the recovery-copy response is in flight",async()=>{
 const row=captureProtection(namespace,41,value,value);
 const backend=cloud(undefined,()=>{
  const current=localProtections(namespace).find(copy=>copy.id===row.id);
  if(current?.state==="active")resolveLocal(namespace,current);
 });
 await synchronizeProtections();
 expect(backend.records.get(row.id)?.state).toBe("resolved");
 expect(backend.copies.has(row.id)).toBe(false);
});

it("orders a queued metadata update after the matching recovery copy",async()=>{
 const row=captureProtection(namespace,41,value,value);
 let queued:Promise<unknown>|undefined;
 const backend=cloud(undefined,()=>{
  if(queued)return;
  const next=captureProtection(namespace,41,{...value,duration:240,stop:"2026-01-01T10:04:00Z"},value);
  queued=exchangeProtections("publish",[next]);
 });
 await synchronizeProtections();await queued;
 expect(backend.records.get(row.id)?.version).toBe(backend.copies.get(row.id)?.version);
 expect(backend.copies.get(row.id)?.value?.duration).toBe(240);
});

it.each(["before commit","after commit"])("retains the local draft when publication fails %s",async stage=>{
 const row=captureProtection(namespace,41,{...value,description:"Synthetic retained draft"},value);
 let interrupted=false;
 const loseResponse=()=>{if(!interrupted){interrupted=true;throw new TypeError("Synthetic lost response");}};
 const backend=cloud(stage==="after commit"?loseResponse:undefined,undefined,stage==="before commit"?loseResponse:undefined);
 await expect(synchronizeProtections()).rejects.toThrow("Synthetic lost response");
 expect(localProtections(namespace).find(copy=>copy.id===row.id)?.value?.description).toBe("Synthetic retained draft");
 expect(backend.records.has(row.id)).toBe(stage==="after commit");
 expect(backend.copies.has(row.id)).toBe(stage==="after commit");
 await synchronizeProtections();
 expect(backend.copies.get(row.id)?.value?.description).toBe("Synthetic retained draft");
 expect(backend.copies.get(row.id)?.version).toBe(backend.records.get(row.id)?.version);
});

it.each(Array.from({length:64},(_,seed)=>seed))("converges after adversarial synthetic schedule %i",async seed=>{
 let random=seed+1,budget=12;
 const pending=Array.from({length:24},(_,index)=>captureProtection(namespace,41+index,{...value,id:41+index},value));
 const perturb=()=>{
  if(budget<=0)return;
  budget--;
  random=(Math.imul(random,1664525)+1013904223)>>>0;
  const target=pending[random%pending.length];
  const current=localProtections(namespace).find(row=>row.id===target.id);
  if(!current||current.state!=="active")return;
  if(random%5===0)resolveLocal(namespace,current);
  else putProtection(namespace,{...current,version:current.version+1,value:{...current.value!,description:`Synthetic revision ${budget}`}});
 };
 const backend=cloud(perturb,perturb);
 for(let pass=0;pass<8;pass++)await synchronizeProtections();
 for(const record of backend.records.values()){
  const copy=backend.copies.get(record.id);
  if(record.state==="resolved")expect(copy).toBeUndefined();
  else {
   const local=localProtections(namespace).find(row=>row.id===record.id)!;
   expect(copy?.version).toBe(record.version);
   expect(copy?.value).toEqual(local.value);
  }
 }
});

it("does not upload a stale active copy after its save resolves during metadata publication",async()=>{
 const row=captureProtection(namespace,41,value,value);
 const backend=cloud(()=>resolveLocal(namespace,localProtections(namespace).find(copy=>copy.id===row.id)!));
 await synchronizeProtections();
 expect(backend.records.get(row.id)?.state).toBe("resolved");
 expect(backend.copies.has(row.id)).toBe(false);
});
