// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {configureDeepLogFrontend} from "./frontend-runtime";
import {distribution,performanceAsset,useTrackerPerformance,useTrackerRender} from "./tracker-performance";
let root:Root,node:HTMLDivElement;
const report=vi.fn();
function Tracker({entries}:{entries:unknown[]}){
 const ref=React.useRef<HTMLElement|null>(null);useTrackerPerformance(ref,entries.length);useTrackerRender("tracker",{entries});
 return <section ref={ref}><input defaultValue="Example private draft"/><Row value={entries}/></section>;
}
function Row({value}:{value:unknown[]}){useTrackerRender("row",{entry:value});return <span/>;}
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});vi.useFakeTimers();report.mockClear();vi.spyOn(console,"info").mockImplementation(()=>{});configureDeepLogFrontend({viewport:"container",diagnosticBuild:"0.1.57-example.1",reportTrackerPerformance:report});node=document.createElement("div");document.body.append(node);root=createRoot(node);});
afterEach(async()=>{await act(async()=>root.unmount());node.remove();configureDeepLogFrontend({});localStorage.clear();vi.useRealTimers();vi.restoreAllMocks();});
it("counts production-compatible commits and changed references without retaining values",async()=>{
 const entries=["Example private draft"];await act(async()=>root.render(<Tracker entries={entries}/>));
 await act(async()=>root.render(<Tracker entries={entries}/>));
 await act(async()=>root.render(<Tracker entries={[...entries]}/>));
 await act(async()=>vi.advanceTimersByTime(10000));
 expect(report).toHaveBeenCalledOnce();const value=report.mock.calls[0][0];
 expect(value).toMatchObject({build:"0.1.57-example.1",environment:"bb",rows:1,commits:{tracker:2,row:2,changed:{"tracker.entries":1,"row.entry":1}}});
 expect(JSON.stringify(value)).not.toContain("Example private draft");
 expect(value.input.eventQueue.samples).toBe(0);
 await act(async()=>vi.advanceTimersByTime(10000));expect(report.mock.calls[1][0].commits.tracker).toBe(0);
});
it("does not publish while the tracker is hidden or after disposal",async()=>{
 await act(async()=>root.render(<Tracker entries={[]}/>));node.inert=true;node.setAttribute("inert","");
 await act(async()=>vi.advanceTimersByTime(10000));expect(report).not.toHaveBeenCalled();
 node.removeAttribute("inert");node.inert=false;
 await act(async()=>root.render(null));await act(async()=>vi.advanceTimersByTime(10000));expect(report).not.toHaveBeenCalled();
});
it("summarizes timings and reduces script URLs to content-free categories",()=>{
 expect(distribution([10,20,30,40,100])).toEqual({samples:5,p50:30,p95:100,max:100});
 expect(distribution([]).max).toBeNull();
 expect(performanceAsset("https://example.com/api/v1/plugin-app-assets/0123456789abcdef/app.js?private=value")).toBe("plugin:0123456789abcdef");
 expect(performanceAsset("https://example.com/_next/static/chunks/app.js")).toBe("standalone-app");
 expect(performanceAsset("https://example.com/assets/app.js")).toBe("bb-runtime");
 expect(performanceAsset("https://example.com/private/data")).toBe("other");
});
it("attributes document stalls separately from tracker input and strips script URLs",async()=>{
 const callbacks=new Map<string,(list:{getEntries:()=>unknown[]})=>void>();
 class Observer {
  static supportedEntryTypes=["longtask","long-animation-frame","event"];
  constructor(private callback:(list:{getEntries:()=>unknown[]})=>void){}
  observe(options:{type:string}){callbacks.set(options.type,this.callback);}
  disconnect(){}
 }
 vi.stubGlobal("PerformanceObserver",Observer);
 await act(async()=>root.render(<Tracker entries={[]}/>));
 const target=node.querySelector("input")!;
 callbacks.get("longtask")!({getEntries:()=>[{duration:75}]});
 callbacks.get("long-animation-frame")!({getEntries:()=>[{duration:90,scripts:[{sourceURL:"https://example.com/api/v1/plugin-app-assets/0123456789abcdef/app.js?private=value",duration:65,forcedStyleAndLayoutDuration:55}]}]});
 callbacks.get("event")!({getEntries:()=>[{target,startTime:10,processingStart:60,processingEnd:65},{target:document.body,startTime:10,processingStart:500,processingEnd:600}]});
 await act(async()=>vi.advanceTimersByTime(10000));const value=report.mock.calls[0][0];
 expect(value.longTasks).toEqual({supported:true,count:1,totalMs:75,maxMs:75});
 expect(value.frames.scripts).toEqual([{asset:"plugin:0123456789abcdef",durationMs:65,forcedLayoutMs:55}]);
 expect(value.input.eventQueue).toEqual({samples:1,p50:50,p95:50,max:50});
 expect(JSON.stringify(value)).not.toContain("private=value");
 vi.unstubAllGlobals();
});
