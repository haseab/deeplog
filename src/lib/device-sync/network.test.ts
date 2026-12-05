// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from "vitest";
vi.mock("@/lib/toast",()=>({toast:{error:vi.fn()}}));
import {apiFetch} from "@/lib/api-fetch";
import {localProtections,observeEntries,selectBaselineAccount,baseline} from "./local";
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
  expect(response.status).toBe(409);expect(localProtections("toggl:17:31")[0].dispatched).toBe(false);
});
