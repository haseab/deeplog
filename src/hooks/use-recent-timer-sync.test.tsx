// @vitest-environment jsdom
import * as React from "react";
import {createRoot} from "react-dom/client";
import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {useRecentTimerSync} from "./use-recent-timer-sync";
import {getRecentTimers} from "@/lib/recent-timers-cache";
const fetcher=vi.hoisted(()=>vi.fn());vi.mock("@/lib/api-fetch",()=>({apiFetch:fetcher}));
let root:ReturnType<typeof createRoot>,host:HTMLDivElement;
function App({account="11:22"}:{account?:string}){useRecentTimerSync(account);return null;}
beforeEach(()=>{vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);fetcher.mockReset();localStorage.clear();sessionStorage.clear();host=document.createElement("div");document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it("keeps unpaired recents local and never calls the old plaintext cloud-sync endpoint",async()=>{
 const sample={id:1,description:"Example activity",projectId:2,tagIds:[],usageCount:5};localStorage.setItem("deeplog_recent_timers",JSON.stringify([sample]));
 await React.act(async()=>root.render(<App/>));expect(getRecentTimers()).toEqual([sample]);expect(fetcher).not.toHaveBeenCalled();
});
it("keeps different accounts' local histories separate",async()=>{
 const sample={id:1,description:"Example activity",projectId:2,tagIds:[],usageCount:5};localStorage.setItem("deeplog_recent_timers",JSON.stringify([sample]));
 await React.act(async()=>root.render(<App/>));await React.act(async()=>root.render(<App account="33:44"/>));expect(getRecentTimers()).toEqual([]);
 await React.act(async()=>root.render(<App/>));expect(getRecentTimers()).toEqual([sample]);expect(fetcher).not.toHaveBeenCalled();
});
