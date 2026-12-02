// @vitest-environment jsdom
import * as React from "react";
import {createRoot} from "react-dom/client";
import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {useRecentTimerSync} from "./use-recent-timer-sync";
import {getRecentTimers,incrementTimerUsage} from "@/lib/recent-timers-cache";
const fetcher=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/api-fetch",()=>({apiFetch:fetcher}));
const sample={id:1,description:"Planning",projectId:2,tagIds:[],usageCount:5};
let root:ReturnType<typeof createRoot>,host:HTMLDivElement;
function App({account="account-a"}:{account?:string}){useRecentTimerSync(account);return null;}
beforeEach(()=>{
 vi.useFakeTimers();vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);fetcher.mockReset();localStorage.clear();
 Object.defineProperty(navigator,"onLine",{configurable:true,value:true});
 Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
 host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await React.act(async()=>root.unmount());host.remove();vi.useRealTimers();vi.unstubAllGlobals();});
it("keeps local recents offline and uploads their ranking when connectivity returns",async()=>{
 localStorage.setItem("deeplog_recent_timers",JSON.stringify([sample]));
 Object.defineProperty(navigator,"onLine",{configurable:true,value:false});
 await React.act(async()=>root.render(<App/>));
 await React.act(async()=>vi.advanceTimersByTimeAsync(2000));expect(fetcher).not.toHaveBeenCalled();expect(getRecentTimers()).toEqual([sample]);
 fetcher.mockResolvedValue({ok:true,json:async()=>({timers:[sample]})});
 Object.defineProperty(navigator,"onLine",{configurable:true,value:true});
 await React.act(async()=>{window.dispatchEvent(new Event("online"));await vi.advanceTimersByTimeAsync(0);});
 const body=JSON.parse(fetcher.mock.calls[0][1].body);expect(body.operations[0].kind).toBe("seed");expect(body.operations[0].timer.usageCount).toBe(5);
});
it("preserves an increment made during an outstanding response and retries the same operation ID",async()=>{
 localStorage.setItem("deeplog_recent_timers",JSON.stringify([sample]));
 let finish!:(value:unknown)=>void;fetcher.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 await React.act(async()=>root.render(<App/>));await React.act(async()=>vi.advanceTimersByTimeAsync(0));
 incrementTimerUsage("Planning",2,[]);
 await React.act(async()=>finish({ok:true,json:async()=>({timers:[sample]})}));
 expect(getRecentTimers()[0].usageCount).toBe(6);
 fetcher.mockRejectedValueOnce(Error("offline"));await React.act(async()=>vi.advanceTimersByTimeAsync(1500));
 const first=JSON.parse(fetcher.mock.calls[1][1].body).operations[0].id;
 fetcher.mockResolvedValueOnce({ok:true,json:async()=>({timers:[{...sample,usageCount:6}]})});
 await React.act(async()=>vi.advanceTimersByTimeAsync(6000));
 expect(JSON.parse(fetcher.mock.calls[2][1].body).operations[0].id).toBe(first);
 expect(getRecentTimers()[0].usageCount).toBe(6);
});
it("does not import one account's legacy recents into another account",async()=>{
 localStorage.setItem("deeplog_recent_timers",JSON.stringify([sample]));
 Object.defineProperty(navigator,"onLine",{configurable:true,value:false});
 await React.act(async()=>root.render(<App/>));expect(getRecentTimers()).toEqual([sample]);
 await React.act(async()=>root.render(<App account="account-b"/>));expect(getRecentTimers()).toEqual([]);
 expect(localStorage.getItem("deeplog_recent_sync_v1:account-b:import")).toBe("[]");
 await React.act(async()=>root.render(<App/>));expect(getRecentTimers()).toEqual([sample]);
});
