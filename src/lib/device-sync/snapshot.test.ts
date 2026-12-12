// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {pendingSnapshot,validSnapshot} from "./snapshot";
import {captureProtection,localProtections,putProtection,removeLocalProtection,syncDevice} from "./local";
import {entryVersion,sharedMetadata,type ProtectedVersion,type SharedProtection} from "./model";
import {setProtectionAccount,synchronizeProtections,sharedPendingVersions,claimPendingVersion,exchangeProtections} from "./transport";
const namespace="toggl:17:31",phone="00000000-0000-4000-8000-000000000071",desktop="00000000-0000-4000-8000-000000000072";
const value=entryVersion({id:-41,description:"Example pending activity",start:"2026-01-01T10:00:00Z",stop:"2026-01-01T11:00:00Z",duration:3600});
beforeEach(()=>{localStorage.setItem("toggl_session_token","invented-session");localStorage.setItem("deeplog.sync-device.v1",phone);setProtectionAccount("17:31");});
afterEach(()=>{setProtectionAccount("");localStorage.clear();vi.unstubAllGlobals();vi.restoreAllMocks();});
function cloud(){
 let ledger:SharedProtection[]=[],copies:ProtectedVersion[]=[];
 const fetcher=vi.fn(async(url:string,init:RequestInit)=>{
  const body=init.body?JSON.parse(String(init.body)):{};
  if(url.endsWith("/protections")){
   if(body.operation==="publish-pending") {
    for(const row of body.rows)ledger=[...ledger.filter(item=>item.id!==row.id),row];
    for(const row of body.snapshots)copies=[...copies.filter(item=>item.id!==row.id),row];
   }
   if(body.operation==="resolve")for(const row of body.rows){ledger=[...ledger.filter(item=>item.id!==row.id),row];copies=copies.filter(item=>item.id!==row.id);}
   return Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000079",sequence:body.sequence??0,devices:[{id:syncDevice(),acknowledged:true}],versions:ledger,pendingVersions:copies});
  }
  let claimed:ProtectedVersion|null=null;
  if(body.operation==="publish")for(const row of body.rows)copies=[...copies.filter(item=>item.id!==row.id),row];
  if(body.operation==="claim"){
   const old=copies.find(row=>row.id===body.id&&row.version===body.version)!;
   claimed={...old,id:body.newId,device:syncDevice(),entryId:body.entryId,version:1,value:old.value&&{...old.value,id:body.entryId},...(old.createRequestId?{dispatched:true,creationUncertain:true}:{})};
   ledger=ledger.map(row=>row.id===old.id?{...row,state:"resolved"}:row);ledger.push(sharedMetadata(claimed));copies=[...copies.filter(row=>row.id!==old.id),claimed];
  }
  return Response.json({account:"17:31",versions:copies,claimed});
 });vi.stubGlobal("fetch",fetcher);return {fetcher,settle:(id:string)=>{ledger=ledger.map(row=>row.id===id?{...row,state:"resolved"}:row);}};
}
it("shares an explicit content allowlist, excluding credentials and browser bookkeeping",()=>{
 const row=captureProtection(namespace,-41,value,null),copy=pendingSnapshot({...row,sharedAcknowledged:true,protectionInvalid:false});
 expect(validSnapshot(copy)).toBe(true);expect(copy).not.toHaveProperty("writer");expect(copy).not.toHaveProperty("sharedAcknowledged");
 expect(validSnapshot({...copy,sessionToken:"invented-secret"})).toBe(false);
});
it("publishes an account-private copy that another device can claim without losing its save identity",async()=>{
 const {fetcher}=cloud();const row={...captureProtection(namespace,-41,value,null),createRequestId:crypto.randomUUID()};putProtection(namespace,row);
 await synchronizeProtections();expect(sharedPendingVersions()[0].value).toEqual(value);
 const upload=fetcher.mock.calls.find(([url,init])=>url.endsWith("protections")&&JSON.parse(String(init.body??"{}")).operation==="publish-pending")!;
 expect(String(upload[1].body)).not.toContain("invented-session");expect(String(upload[1].body)).not.toContain('"writer"');
 removeLocalProtection(namespace,row.id);localStorage.setItem("deeplog.sync-device.v1",desktop);
 const claimed=await claimPendingVersion(row);
 expect(claimed.device).toBe(desktop);expect(claimed.id).not.toBe(row.id);expect(claimed.createRequestId).toBe(row.createRequestId);expect(claimed.creationUncertain).toBe(true);
 expect(localProtections(namespace).some(copy=>copy.id===claimed.id&&copy.value?.description===value.description)).toBe(true);
});
it("settles the originating copy after a remote choice and preserves newer unpublished edits",async()=>{
 const backend=cloud();const row=captureProtection(namespace,-41,value,null);await synchronizeProtections();backend.settle(row.id);
 await exchangeProtections("list");expect(localProtections(namespace).some(copy=>copy.id===row.id)).toBe(false);
 const newer=captureProtection(namespace,-42,{...value,id:-42},null);await synchronizeProtections();backend.settle(newer.id);
 putProtection(namespace,{...newer,version:newer.version+1,value:{...value,id:-42,description:"Newer unpublished edit"}});
 await exchangeProtections("list");
 expect(localProtections(namespace).some(copy=>copy.state==="active"&&copy.id!==newer.id&&copy.value?.description==="Newer unpublished edit")).toBe(true);
});
it("does not resurrect a settled draft merely because its dispatch flag advanced",async()=>{
 const backend=cloud();const row=captureProtection(namespace,-41,value,null);await synchronizeProtections();
 const published=localProtections(namespace).find(copy=>copy.id===row.id)!;
 putProtection(namespace,{...published,version:published.version+1,dispatched:true});backend.settle(row.id);
 await exchangeProtections("list");expect(localProtections(namespace).some(copy=>copy.id===row.id&&copy.state==="active")).toBe(false);
});

it.each([400,413,422])("publishes later batches and resumes confirmed actions after a draft fails with %i",async status=>{
 const {fetcher}=cloud();
 const normal=fetcher.getMockImplementation()!;
 const drafts=Array.from({length:23},(_,i)=>captureProtection(namespace,-41-i,{...value,id:-41-i},null));
 const bad=drafts[0];
 fetcher.mockImplementation(async(url,init)=>{
   const body=JSON.parse(String(init.body??"{}"));
   if(body.snapshots?.some((row:ProtectedVersion)=>row.id===bad.id))
     return Response.json({error:"Invalid draft"},{status});
   return normal(url,init);
 });
 let eligible:string[]=[];
 await expect(synchronizeProtections(async confirmed=>{
   eligible=drafts.filter(confirmed).map(row=>row.id);
 })).rejects.toThrow("Invalid draft");
 expect(eligible).toEqual(drafts.slice(1).map(row=>row.id));
 expect(localProtections(namespace)).toHaveLength(23);
 expect(fetcher.mock.calls.some(([,init])=>JSON.parse(String(init.body??"{}")).operation==="ack")).toBe(false);
});
