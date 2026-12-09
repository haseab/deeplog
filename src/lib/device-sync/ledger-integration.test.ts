// @vitest-environment jsdom
// Run only through scripts/test-device-sync-db.py --frontend. The runner creates
// and removes a random local database; no deployed account or credential is used.
import {spawnSync} from "node:child_process";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const fixture=vi.hoisted(()=>({store:undefined as unknown}));
vi.mock("@/lib/tracking/runtime",async original=>{
 const runtime=await original<typeof import("@/lib/tracking/runtime")>();
 return {...runtime,trackingStore:async()=>fixture.store,trackingRoute:(handler:(request:NextRequest)=>Promise<Response>)=>async(request:NextRequest)=>
  runtime.trackingRequest.run({request,key:request.headers.get("x-deeplog-request-id")??crypto.randomUUID(),mutation:0},async()=>{
   try{return await handler(request);}catch(error){
    if(error instanceof runtime.TrackingError)return Response.json({error:error.message,code:error.code},{status:error.status});
    throw error;
   }
  })};
});
vi.mock("@/app/api/time-entries/session-utils",()=>({setupSessionApi:async()=>({userId:27,workspaceId:37,sessionToken:"deeplog-storage",organizationId:47,profileTimeZone:"UTC"}),createErrorResponse:(error:string,status:number)=>Response.json({error},{status})}));
import {TrackingStore} from "../tracking/runtime";
import {POST as protections,GET as protectionList} from "@/app/api/tracking/protections/route";
import {POST as pending,GET as pendingList} from "@/app/api/tracking/pending-versions/route";
import {POST as align} from "@/app/api/time-entries/align/route";
import {POST as combine} from "@/app/api/time-entries/combine/route";
import {EntryMutations} from "../entry-mutations";
import {apiFetch} from "../api-fetch";
import {saveTimeAlignment} from "../time-alignment";
import {captureProtection,localProtections,observeEntries,resolveLocal,selectBaselineAccount,syncDevice} from "./local";
import {entryVersion,type EntryVersion} from "./model";
import {setProtectionAccount,synchronizeProtections} from "./transport";

let owner:string;
const account="27:37",namespace="deeplog:"+account;
const database=process.env.DEEPLOG_TEST_DATABASE;
const test=it.skipIf(!database);
function sql(query:string){
 if(!database||!/^deeplog_device_sync_test_[a-f0-9]{32}$/.test(database))throw Error("Disposable test database required");
 const env={...process.env};
 for(const key of Object.keys(env))if(key.startsWith("PG")||key==="DATABASE_URL")delete env[key];
 const result=spawnSync("psql",["-X","-w","-qAt","-v","ON_ERROR_STOP=1","-d",database],{input:query,encoding:"utf8",env:{...env,PGHOST:"/tmp",PGCONNECT_TIMEOUT:"5",PGOPTIONS:"-c statement_timeout=10000"}});
 if(result.status!==0)throw Error(result.stderr.trim());
 return result.stdout.trim()?JSON.parse(result.stdout.trim()):null;
}
const quote=(value:unknown)=>"'"+String(typeof value==="object"?JSON.stringify(value):value).replaceAll("'","''")+"'";
async function rpc(name:string,args:Record<string,unknown>){
 try{return {data:sql(`SELECT public.${name}(${Object.entries(args).map(([key,value])=>`${key}=>${value==null?"NULL":quote(value)}`).join(",")});`),error:null};}
 catch(error){return {data:null,error:{code:"P0001",message:(error as Error).message.match(/ERROR:  (.*)/)?.[1]??"Test database error"}};}
}
let entries:EntryVersion[];
let metadataHook:(()=>void)|undefined;
let blockAlignment:Promise<void>|undefined;
let receivedAlign=false;
beforeEach(()=>{
 if(!database)return;
 owner=crypto.randomUUID();
 sql(`TRUNCATE auth.users CASCADE; INSERT INTO auth.users(id) VALUES(${quote(owner)});
 INSERT INTO tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES(${quote(owner)},27,'UTC','{}',true,false);
 INSERT INTO tracking_workspaces(owner_id,source_id,name,payload) VALUES(${quote(owner)},37,'Synthetic workspace','{}');
 SELECT 'null'::json;`);
 entries=[
  {start:"2026-01-01T10:00:00.125Z",stop:"2026-01-01T10:20:00.125Z"},
  {start:"2026-01-01T10:20:00.125Z",stop:"2026-01-01T10:22:00.125Z"},
  {start:"2026-01-01T10:22:00.125Z",stop:"2026-01-01T10:30:00.125Z"},
 ].map((times,index)=>entryVersion(sql(`SELECT tracking_mutate(${quote(owner)},'entry','create',NULL,37,${quote({...times,description:`Synthetic activity ${index}`})},${quote(crypto.randomUUID())});`)));
 const store=new TrackingStore({url:"https://storage.example.test",key:"invented-key",ownerId:owner},{rpc} as never,{toggl_user_id:27,timezone:"UTC",profile:{},storage_enabled:true});
 store.entries=async()=>sql(`SELECT coalesce(json_agg(tracking_private.entry_json(${quote(owner)},legacy_id)),'[]') FROM time_entries WHERE owner_id=${quote(owner)} AND deleted_at IS NULL;`);
 fixture.store=store;
 localStorage.setItem("toggl_session_token","deeplog-storage");setProtectionAccount(account);selectBaselineAccount(namespace);observeEntries(entries);
 metadataHook=undefined;blockAlignment=undefined;receivedAlign=false;
 vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit={})=>{
  const request=new NextRequest("https://example.test"+url,{...init,signal:init.signal??undefined});
  if(url.endsWith("/protections")){
   const body=init.body?JSON.parse(String(init.body)):{};
   const response=await (init.method==="POST"?protections:protectionList)(request);
   if(body.operation==="publish-pending"){const hook=metadataHook;metadataHook=undefined;hook?.();}
   return response;
  }
  if(url.endsWith("/pending-versions"))return (init.method==="POST"?pending:pendingList)(request);
  if(url.endsWith("/align")){receivedAlign=true;await blockAlignment;return align(request);}
  if(url.endsWith("/combine"))return combine(request);
  if(url.endsWith("/current"))return Response.json({entry:null});
  const id=url.match(/\/time-entries\/(\d+)$/)?.[1];
  if(id&&(!init.method||init.method==="GET")){
   const entry=sql(`SELECT coalesce((SELECT tracking_private.entry_json(${quote(owner)},legacy_id) FROM time_entries WHERE owner_id=${quote(owner)} AND legacy_id=${quote(id)} AND deleted_at IS NULL),'null');`);
   return Response.json(entry??{error:"Entry not found"},{status:entry?200:404});
  }
  throw Error("Unexpected test endpoint "+url);
 }));
});

test("retains an atomic alignment and blocks its dependent combine for a real foreign protection",async()=>{
 const foreign=crypto.randomUUID(),id=crypto.randomUUID();
 sql(`SELECT tracking_publish_pending(${quote(`deeplog:${owner}:27:37`)},${quote(foreign)},${quote([{id,device:foreign,entryId:entries[0].id,version:1,state:"active",value:entries[0],base:entries[0],updatedAt:1}])},1);`);
 const queue=new EntryMutations(),send=vi.fn();
 const alignment=queue.reserve(entries.map(row=>row.id),()=>saveTimeAlignment(entries.map(row=>({id:row.id,start:row.start,stop:row.stop})),"deeplog-storage"));
 const next=queue.reserve([entries[0].id,entries[1].id],send,undefined,{kind:"combine"});
 await expect(next.run()).rejects.toMatchObject({code:"DEEPLOG_OPERATION_DEPENDENCY"});
 await expect(alignment.completion).rejects.toThrow();expect(send).not.toHaveBeenCalled();
 expect(localProtections(namespace).filter(row=>row.state==="active")).toHaveLength(3);
 expect(sql(`SELECT count(*)::int FROM time_entries WHERE owner_id=${quote(owner)} AND deleted_at IS NULL;`)).toBe(3);
});
afterEach(()=>{setProtectionAccount("");selectBaselineAccount("");localStorage.clear();vi.unstubAllGlobals();});

test("reproduces and repairs a same-browser metadata/edit race against PostgreSQL",async()=>{
 const row=captureProtection(namespace,entries[1].id,{...entries[1],description:"First synthetic draft"},entries[1]);
 metadataHook=()=>captureProtection(namespace,entries[1].id,{...entries[1],description:"Later synthetic draft"},entries[1]);
 await synchronizeProtections();
 const copy=sql(`SELECT snapshot FROM tracking_private.pending_versions WHERE id=${quote(row.id)};`);
 expect(copy.value.description).toBe("Later synthetic draft");
 expect(copy.device).toBe(syncDevice());
});

test("queues three-row time alignment then combine while the first response is delayed",async()=>{
 const device=syncDevice(),queue=new EntryMutations();
 let release!:()=>void;blockAlignment=new Promise(resolve=>{release=resolve;});
 const patches=[{id:entries[0].id,start:entries[0].start,stop:"2026-01-01T10:10:00.125Z"},{id:entries[1].id,start:"2026-01-01T10:10:00.125Z",stop:"2026-01-01T10:14:00.125Z"},{id:entries[2].id,start:"2026-01-01T10:14:00.125Z",stop:entries[2].stop}];
 const alignment=queue.reserve(entries.map(row=>row.id),()=>saveTimeAlignment(patches,"deeplog-storage"));
 let combined:unknown;
 const next=queue.reserve([entries[1].id,entries[2].id],async()=>{
  const response=await apiFetch("/api/time-entries/combine",{method:"POST",body:JSON.stringify({entryIds:[entries[1].id,entries[2].id],reverse:false})});
  expect(response.status).toBe(200);combined=await response.json();
 },undefined,{kind:"combine"});
 await vi.waitFor(()=>expect(receivedAlign).toBe(true));
 expect(combined).toBeUndefined();release();await next.run();await alignment.completion;
 expect(syncDevice()).toBe(device);
 const saved=sql(`SELECT coalesce(json_agg(tracking_private.entry_json(${quote(owner)},legacy_id)),'[]') FROM time_entries WHERE owner_id=${quote(owner)} AND deleted_at IS NULL;`);
 expect(saved).toHaveLength(2);
 const merged=saved.find((row:EntryVersion)=>row.id!==entries[0].id);
 expect(Date.parse(merged.start)).toBe(Date.parse(patches[1].start));expect(Date.parse(merged.stop)).toBe(Date.parse(entries[2].stop!));
 for(const row of localProtections(namespace).filter(row=>row.state==="active"))resolveLocal(namespace,row);
 await synchronizeProtections();
 expect(sql(`SELECT count(*)::int FROM tracking_private.protected_versions WHERE account=${quote(`deeplog:${owner}:27:37`)} AND state='active';`)).toBe(0);
});
