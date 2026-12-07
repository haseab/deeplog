"use client";
import * as React from "react";
import {deepLogFrontendHost} from "./frontend-runtime";

type Distribution={samples:number;p50:number|null;p95:number|null;max:number|null};
export type TrackerPerformanceReport={
 revision:"tracker-performance-v1";id:string;at:number;durationMs:number;
 build:string;environment:"bb"|"standalone";visible:boolean;rows:number;
 commits:{tracker:number;row:number;rowMounts:number;changed:Record<string,number>};
 input:{count:number;delivery:Distribution;nextFrame:Distribution;eventQueue:Distribution;eventHandler:Distribution};
 longTasks:{supported:boolean;count:number;totalMs:number;maxMs:number};
 frames:{supported:boolean;count:number;maxMs:number;scripts:{asset:string;durationMs:number;forcedLayoutMs:number}[]};
};
const round=(value:number)=>Math.round(value*10)/10;
export function distribution(values:number[]):Distribution {
 const sorted=values.filter(Number.isFinite).map(value=>Math.max(0,value)).sort((a,b)=>a-b);
 return {samples:sorted.length,p50:sorted.length?round(sorted[Math.ceil(sorted.length*.5)-1]):null,p95:sorted.length?round(sorted[Math.ceil(sorted.length*.95)-1]):null,max:sorted.length?round(sorted.at(-1)!):null};
}
// Keep only an asset category/hash. URLs, query parameters and script text stay out.
export function performanceAsset(source:string){
 const plugin=source.match(/\/plugin-app-assets\/([a-f0-9]{16})\//);if(plugin)return `plugin:${plugin[1]}`;
 if(source.includes("/_next/static/"))return "standalone-app";
 if(source.includes("/assets/"))return "bb-runtime";
 return "other";
}
const inputNames=["entries","selection","hover","drafts","sync","protections","projects","tags","layout","editor","callbacks","neighbors","entry"] as const;
type Inputs=Partial<Record<typeof inputNames[number],unknown>>;
type WindowData={tracker:number;row:number;rowMounts:number;changed:Record<string,number>;delivery:number[];nextFrame:number[];queue:number[];handler:number[];inputCount:number;tasks:number[];frames:number[];scripts:Map<string,{durationMs:number;forcedLayoutMs:number}>};
const fresh=():WindowData=>({tracker:0,row:0,rowMounts:0,changed:{},delivery:[],nextFrame:[],queue:[],handler:[],inputCount:0,tasks:[],frames:[],scripts:new Map()});
let collector:{active:()=>boolean;data:WindowData}|undefined;
/** Counts committed component executions, including production React builds. No state updates. */
export function useTrackerRender(scope:"tracker"|"row",inputs:Inputs){
 const previous=React.useRef<Inputs|null>(null);
 React.useLayoutEffect(()=>{
  const sample=collector;
  if(sample?.active()){
   sample.data[scope]++;
   if(scope==="row"&&!previous.current)sample.data.rowMounts++;
   for(const key of inputNames)if(key in inputs&&(!previous.current||!Object.is(inputs[key],previous.current[key])))sample.data.changed[`${scope}.${key}`]=(sample.data.changed[`${scope}.${key}`]??0)+1;
  }
  previous.current=inputs;
 });
}
export function useTrackerPerformance(root:React.RefObject<HTMLElement|null>,rows:number){
 const rowCount=React.useRef(rows);rowCount.current=rows;
 React.useEffect(()=>{
  const host=deepLogFrontendHost();
  // No geometry reads: measuring must not force the layout being investigated.
  const active=()=>document.visibilityState==="visible"&&!!root.current?.isConnected&&!root.current.closest('[hidden],[inert],[aria-hidden="true"]');
  const sample={active,data:fresh()};collector=sample;
  const owns=(target:EventTarget|null)=>target instanceof Element&&(root.current?.contains(target)||!!target.closest('.deeplog-portals'));
  const frames=new Set<number>();
  const event=(event:Event)=>{
   if(!active()||!owns(event.target)||sample.data.inputCount>=200)return;
   const now=performance.now(),stamp=event.timeStamp>1e12?event.timeStamp-performance.timeOrigin:event.timeStamp;
   sample.data.inputCount++;sample.data.delivery.push(Math.max(0,now-stamp));
   const data=sample.data,id=requestAnimationFrame(()=>{frames.delete(id);if(active()&&sample.data===data)data.nextFrame.push(performance.now()-stamp);});frames.add(id);
  };
  document.addEventListener("keydown",event,true);document.addEventListener("pointerdown",event,true);
  let tasksSupported=false,framesSupported=false;
  const observers:PerformanceObserver[]=[];
  const observe=(type:string,run:(entries:PerformanceEntry[])=>void)=>{
   try{if(!PerformanceObserver.supportedEntryTypes.includes(type))return false;const observer=new PerformanceObserver(list=>{if(active())run(list.getEntries());});observer.observe({type,...(type==="event"?{durationThreshold:16}:{})});observers.push(observer);return true;}catch{return false;}
  };
  tasksSupported=observe("longtask",entries=>{for(const entry of entries)if(sample.data.tasks.length<300)sample.data.tasks.push(entry.duration);});
  framesSupported=observe("long-animation-frame",entries=>{for(const entry of entries){
   if(sample.data.frames.length>=300)break;sample.data.frames.push(entry.duration);
   for(const script of (entry as PerformanceEntry & {scripts?:{sourceURL?:string;duration:number;forcedStyleAndLayoutDuration?:number}[]}).scripts??[]){
    const asset=performanceAsset(script.sourceURL??""),old=sample.data.scripts.get(asset)??{durationMs:0,forcedLayoutMs:0};
    old.durationMs+=script.duration;old.forcedLayoutMs+=script.forcedStyleAndLayoutDuration??0;sample.data.scripts.set(asset,old);
   }
  }});
  observe("event",entries=>{for(const entry of entries){
   const value=entry as PerformanceEntry & {target?:EventTarget;processingStart:number;processingEnd:number};
   if(!owns(value.target??null)||sample.data.queue.length>=200)continue;
   sample.data.queue.push(value.processingStart-value.startTime);sample.data.handler.push(value.processingEnd-value.processingStart);
  }});
  let started=performance.now();
  const flush=()=>{
   const now=performance.now(),data=sample.data;sample.data=fresh();
   const durationMs=round(now-started);started=now;
   if(!active())return;
   const report:TrackerPerformanceReport={revision:"tracker-performance-v1",id:crypto.randomUUID(),at:Date.now(),durationMs,
    build:host.diagnosticBuild??"unversioned-source",environment:host.viewport==="container"?"bb":"standalone",visible:true,rows:rowCount.current,
    commits:{tracker:data.tracker,row:data.row,rowMounts:data.rowMounts,changed:data.changed},
    input:{count:data.inputCount,delivery:distribution(data.delivery),nextFrame:distribution(data.nextFrame),eventQueue:distribution(data.queue),eventHandler:distribution(data.handler)},
    longTasks:{supported:tasksSupported,count:data.tasks.length,totalMs:round(data.tasks.reduce((a,b)=>a+b,0)),maxMs:round(Math.max(0,...data.tasks))},
    frames:{supported:framesSupported,count:data.frames.length,maxMs:round(Math.max(0,...data.frames)),scripts:[...data.scripts].map(([asset,value])=>({asset,durationMs:round(value.durationMs),forcedLayoutMs:round(value.forcedLayoutMs)})).sort((a,b)=>b.forcedLayoutMs-a.forcedLayoutMs).slice(0,8)}};
   // One report per ten seconds. No network call or logging in a render/input handler.
   console.info("[deeplog-performance]",report);
   try{host.reportTrackerPerformance?.(report);}catch{/* Diagnostics cannot affect the tracker. */}
   try{const key="deeplog_tracker_performance_v1",old=JSON.parse(localStorage.getItem(key)??"[]");localStorage.setItem(key,JSON.stringify([...(Array.isArray(old)?old.slice(-29):[]),report]));}catch{/* Optional bounded local history. */}
  };
  const timer=setInterval(flush,10000);
  return()=>{clearInterval(timer);document.removeEventListener("keydown",event,true);document.removeEventListener("pointerdown",event,true);for(const observer of observers)observer.disconnect();for(const frame of frames)cancelAnimationFrame(frame);if(collector===sample)collector=undefined;};
 },[root]);
}
