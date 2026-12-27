// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from "vitest";
vi.mock("@/lib/timer-audit-transport",()=>({reportTimerAudit:vi.fn()}));
vi.mock("@/lib/toast",()=>({toast:{error:vi.fn()}}));
import {apiFetch} from "@/lib/api-fetch";
import {captureProtection,putProtection,localProtections,observeEntries,selectBaselineAccount,baseline} from "./local";
import {setProtectionAccount} from "./transport";
import {entryVersion} from "./model";
const value=entryVersion({id:41,description:"Example activity",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
beforeEach(()=>{Object.defineProperty(navigator,"onLine",{configurable:true,value:true});});
afterEach(()=>{setProtectionAccount("");localStorage.clear();selectBaselineAccount("");vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
it("retries an uncertain native response with one durable version and the same request key",async()=>{
  vi.useFakeTimers();localStorage.setItem("toggl_session_token","deeplog-storage");setProtectionAccount("17:31");selectBaselineAccount("deeplog:17:31");observeEntries([value]);
  const writes:RequestInit[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url,init:RequestInit)=>{
    if(String(url).includes("/protections"))return Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:JSON.parse(String(init.body)).rows});
    writes.push(init);if(writes.length===1)throw new TypeError("Acknowledgement lost");
    return Response.json({...value,start:"2026-01-01T09:00:00Z"});
  }));
  const operation=apiFetch("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:"2026-01-01T09:00:00Z",stop:null})});
  await vi.advanceTimersByTimeAsync(0);expect(writes).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);expect((await operation).ok).toBe(true);
  expect(writes).toHaveLength(2);expect(writes[0].body).toBe(writes[1].body);
  expect(new Headers(writes[0].headers).get("x-deeplog-request-id")).toBe(new Headers(writes[1].headers).get("x-deeplog-request-id"));
  expect(localProtections("deeplog:17:31")).toHaveLength(1);
  expect(localProtections("deeplog:17:31")[0].base?.start).toBe("2026-01-01T09:00:00Z");
});
it("retains a protected version without replaying an uncertain direct Toggl write",async()=>{
  localStorage.setItem("toggl_session_token","invented-session-a");setProtectionAccount("17:31");selectBaselineAccount("toggl:17:31");observeEntries([value]);
  let writes=0;
  vi.stubGlobal("fetch",vi.fn(async(url,init:RequestInit)=>{
    if(String(url).includes("/protections"))return Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:JSON.parse(String(init.body)).rows});
    writes++;throw new TypeError("Acknowledgement lost");
  }));
  await expect(apiFetch("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:value.start})})).rejects.toThrow("Acknowledgement lost");
  expect(writes).toBe(1);expect(localProtections("toggl:17:31")[0].state).toBe("active");
});
it("does not import a previous account's late timeline into the current baseline",async()=>{
  localStorage.setItem("toggl_session_token","invented-session-a");selectBaselineAccount("toggl:17:31");
  vi.stubGlobal("fetch",vi.fn(async()=>{localStorage.setItem("toggl_session_token","invented-session-b");selectBaselineAccount("toggl:18:32");return Response.json({timeEntries:[value]});}));
  await apiFetch("/api/time-entries");expect(baseline(41)).toBeNull();
});

it("records a definite rejected creation at the actual fetch boundary",async()=>{
  localStorage.setItem("toggl_session_token","invented-session-a");setProtectionAccount("17:31");selectBaselineAccount("toggl:17:31");
  vi.stubGlobal("fetch",vi.fn(async(url,init:RequestInit)=>{
    if(String(url).includes("/protections"))return Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:JSON.parse(String(init.body)).rows});
    return Response.json({error:"Pending version on another device",code:"DEEPLOG_CREATE_NOT_APPLIED"},{status:409});
  }));
  const response=await apiFetch("/api/time-entries",{method:"POST",body:JSON.stringify({start:value.start})});
  expect(fetch).toHaveBeenCalledWith("/api/time-entries",expect.objectContaining({keepalive:true}));
  expect(response.status).toBe(409);expect(localProtections("toggl:17:31")[0].dispatched).toBe(false);
});


it.each([false,true])("uses both acknowledged split segments for the next same-device edit (queued early: %s)",async(queuedEarly)=>{
  const account="17:31",namespace="deeplog:"+account;
  localStorage.setItem("toggl_session_token","deeplog-storage");setProtectionAccount(account);selectBaselineAccount(namespace);
  const original=entryVersion({...value,stop:"2026-01-01T12:00:00Z",duration:7200});
  const updated={...original,stop:"2026-01-01T11:00:00Z",duration:3600};
  const created={...updated,id:42,start:updated.stop,stop:original.stop};
  const desired={...updated,start:"2026-01-01T09:00:00Z",description:"New local draft"};
  observeEntries([original]);
  let resolveSplit!:(response:Response)=>void;
  const splitResponse=new Promise<Response>(resolve=>{resolveSplit=resolve;});
  let patch:Record<string,unknown>|undefined;
  vi.stubGlobal("fetch",vi.fn(async(url,init:RequestInit)=>{
    if(String(url).endsWith("/split"))return splitResponse;
    if(String(url).includes("/protections"))return Response.json({account,ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:JSON.parse(String(init.body)).rows});
    patch=JSON.parse(String(init.body));
    const expected=patch?._deeplog_expected as {start:string;stop:string};
    if(expected?.start!==updated.start||expected?.stop!==updated.stop)return Response.json({code:"DEEPLOG_STALE_ENTRY"},{status:409});
    return Response.json(desired);
  }));
  const split=apiFetch("/api/time-entries/split",{method:"POST",body:JSON.stringify({entryId:41,offsetMinutes:60})});
  let pending=queuedEarly?captureProtection(namespace,41,desired,original):undefined;
  // Another same-device tab follows the same acknowledged operation chain.
  const other={...captureProtection(namespace,99,{...desired,id:99},{...original,id:99}),id:crypto.randomUUID(),entryId:41,writer:crypto.randomUUID(),base:original,value:desired};
  putProtection(namespace,other);
  resolveSplit(Response.json({updatedEntry:updated,createdEntry:created}));
  expect((await split).ok).toBe(true);
  expect(baseline(41)).toEqual(updated);expect(baseline(42)).toEqual(created);
  if(!pending)pending=captureProtection(namespace,41,desired,baseline(41));
  const kept=localProtections(namespace).find(row=>row.id===pending!.id)!;
  expect(kept.base).toEqual(updated);expect(kept.value).toEqual(desired);expect(kept.state).toBe("active");
  expect(localProtections(namespace).find(row=>row.id===other.id)?.base).toEqual(updated);
  const save=await apiFetch("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:desired.start,stop:desired.stop})});
  expect(save.status).toBe(200);expect(patch?._deeplog_expected).toEqual({start:updated.start,stop:updated.stop});
});

it("does not advance either baseline when the split is rejected",async()=>{
  localStorage.setItem("toggl_session_token","deeplog-storage");setProtectionAccount("17:31");selectBaselineAccount("deeplog:17:31");observeEntries([value]);
  const pending=captureProtection("deeplog:17:31",41,{...value,description:"Retained local edit"},value);
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({code:"DEEPLOG_STALE_ENTRY",updatedEntry:{...value,stop:"2026-01-01T11:00:00Z"}},{status:409})));
  expect((await apiFetch("/api/time-entries/split",{method:"POST",body:JSON.stringify({entryId:41,offsetMinutes:60})})).status).toBe(409);
  expect(baseline(41)).toEqual(value);expect(localProtections("deeplog:17:31").find(row=>row.id===pending.id)?.base).toEqual(value);
});


it("keeps a pending edit's conflict baseline when an ordinary refresh sees a different saved version",async()=>{
  const account="17:31",namespace="deeplog:"+account;
  localStorage.setItem("toggl_session_token","deeplog-storage");setProtectionAccount(account);selectBaselineAccount(namespace);observeEntries([value]);
  const pending=captureProtection(namespace,41,{...value,description:"Pending local proposal"},value);
  const changed={...value,start:"2026-01-01T09:00:00Z"};
  vi.stubGlobal("fetch",vi.fn(async(url,init:RequestInit)=>{
    if(String(url).includes("/protections"))return Response.json({account,ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:JSON.parse(String(init.body)).rows});
    if(init?.method!=="PATCH")return Response.json({timeEntries:[changed]});
    const payload=JSON.parse(String(init.body));
    expect(payload._deeplog_expected.start).toBe(value.start);
    return Response.json({code:"DEEPLOG_STALE_ENTRY"},{status:409});
  }));
  await apiFetch("/api/time-entries");expect(baseline(41)).toEqual(changed);
  expect(localProtections(namespace).find(row=>row.id===pending.id)?.base).toEqual(value);
  expect((await apiFetch("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:value.start})})).status).toBe(409);
});

it("does not apply a split acknowledgement after the account changes",async()=>{
  localStorage.setItem("toggl_session_token","deeplog-storage");setProtectionAccount("17:31");selectBaselineAccount("deeplog:17:31");observeEntries([value]);
  vi.stubGlobal("fetch",vi.fn(async()=>{
    localStorage.setItem("toggl_session_token","invented-session-b");selectBaselineAccount("toggl:18:32");
    return Response.json({updatedEntry:{...value,stop:"2026-01-01T11:00:00Z"},createdEntry:{...value,id:42}});
  }));
  await apiFetch("/api/time-entries/split",{method:"POST",body:JSON.stringify({entryId:41,offsetMinutes:60})});
  expect(baseline(41)).toBeNull();expect(baseline(42)).toBeNull();
});

it.each([[503, true], [429, true], [503, false], [429, false]] as const)(
  "retires a Toggl split preview only on confirmed non-application (HTTP %i, confirmed %s)",
  async (status, confirmed) => {
    const { isDefinitiveRejection } = await import("../entry-operation-order");
    const { saveResponseError } = await import("../save-feedback");
    const namespace = "toggl:17:31";
    localStorage.setItem("toggl_session_token", "invented-session-a");
    setProtectionAccount("17:31");
    selectBaselineAccount(namespace);
    observeEntries([value]);
    captureProtection(namespace, -7, { ...value, id: -7, start: "2026-01-01T10:31:00Z" }, null);
    const send = vi.fn(async () => Response.json({ code: status === 429 ? "TOGGL_RATE_LIMITED" : "HTTP_503" }, {
      status, headers: confirmed ? { "x-deeplog-split": "not-applied" } : {},
    }));
    vi.stubGlobal("fetch", send);
    const failure = await apiFetch("/api/time-entries/split", {
      method: "POST", body: JSON.stringify({ entryId: 41, clientEntryId: -7, offsetMinutes: 1 }),
    }).then(response => saveResponseError(response), error => error);
    expect(isDefinitiveRejection(failure)).toBe(confirmed);
    expect(localProtections(namespace)[0].dispatched).toBe(!confirmed);
    expect(send).toHaveBeenCalledTimes(1);
    expect(baseline(41)).toEqual(value);
  }
);
