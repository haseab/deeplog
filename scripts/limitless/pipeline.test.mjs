import {it,expect,vi} from "vitest";
import {orderedPipeline,decodedSourceCache,concurrencyLimit} from "./pipeline.mjs";

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

it("overlaps preparation and recognition, bounds in-flight work, and commits in order",async()=>{
 const gates=Array.from({length:5},deferred),started=[],committed=[];let active=0,peak=0;
 const work=orderedPipeline([0,1,2,3,4],{concurrency:2,
  prepare:async item=>{if(item===1)expect(active).toBe(1);return item;},
  run:async item=>{started.push(item);active++;peak=Math.max(peak,active);await gates[item].promise;active--;return item;},
  commit:async item=>committed.push(item)});
 await tick();expect(started).toEqual([0,1]);
 gates[1].resolve();await tick();expect(committed).toEqual([]);expect(started).toEqual([0,1]);
 gates[0].resolve();await tick();expect(committed).toEqual([0,1]);expect(started).toEqual([0,1,2,3]);
 gates[3].resolve();gates[2].resolve();await tick();gates[4].resolve();await work;
 expect(committed).toEqual([0,1,2,3,4]);expect(peak).toBe(2);
});

it("a failed earlier recognition prevents later coverage commits and drains started work",async()=>{
 const gates=[deferred(),deferred()],committed=[];let finished=0;
 const outcome=orderedPipeline([0,1,2],{concurrency:2,run:async i=>{
  try{return await gates[i].promise;}finally{finished++;}
 },commit:async value=>committed.push(value)}).catch(e=>e);
 await tick();gates[1].resolve(1);gates[0].reject(Error("provider_rate_limit"));
 expect((await outcome).message).toBe("provider_rate_limit");expect(committed).toEqual([]);expect(finished).toBe(2);
});

it("waits for cancellation cleanup before returning a commit failure",async()=>{
 let stopped=false;const commit=vi.fn(async()=>{throw Error("database_unavailable");});
 await expect(orderedPipeline([0,1],{concurrency:2,run:async(i,index,signal)=>{
  if(!i)return 0;
  await new Promise(resolve=>signal.addEventListener("abort",()=>{stopped=true;resolve();},{once:true}));return 1;
 },commit})).rejects.toThrow("database_unavailable");
 expect(stopped).toBe(true);expect(commit).toHaveBeenCalledTimes(1);
});

it("does not start provider work for an already cancelled batch",async()=>{
 const run=vi.fn(),controller=new AbortController();controller.abort();
 await expect(orderedPipeline([0],{run,commit:vi.fn(),signal:controller.signal})).rejects.toThrow("transcription_interrupted");
 expect(run).not.toHaveBeenCalled();
});

it("validates concurrency rather than silently creating an unbounded queue",()=>{
 for(const value of [0,5,1.5,"oops",""])expect(()=>concurrencyLimit(value)).toThrow("invalid_transcription_concurrency");
 expect(concurrencyLimit()).toBe(2);expect(concurrencyLimit("4")).toBe(4);
});

it("reuses immutable decoded sources while isolating owner, checksum and byte limits",async()=>{
 const decode=vi.fn(async()=>({blocks:[{pcm:Buffer.alloc(8)}]})),cached=decodedSourceCache(decode,{maxBytes:8,maxEntries:2});
 const chunk={id:"example-source",sha256:"example-hash"},options={bucket:"example-bucket",onTiming:vi.fn()};
 await cached(null,"example-owner",chunk,options);await cached(null,"example-owner",chunk,options);
 expect(decode).toHaveBeenCalledTimes(1);expect(options.onTiming).toHaveBeenCalledWith("decodeCacheHit",1);
 await cached(null,"other-example-owner",chunk,options);await cached(null,"example-owner",chunk,options);
 expect(decode).toHaveBeenCalledTimes(3);
 await cached(null,"example-owner",{...chunk,sha256:"changed-example-hash"},options);
 expect(decode).toHaveBeenCalledTimes(4);
 cached.clear();await cached(null,"example-owner",chunk,options);expect(decode).toHaveBeenCalledTimes(5);
});

it("does not retain decoding failures or objects larger than its memory budget",async()=>{
 const decode=vi.fn().mockRejectedValueOnce(Error("device_clock_anchor_pending"))
  .mockResolvedValue({blocks:[{pcm:Buffer.alloc(16)}]});
 const cached=decodedSourceCache(decode,{maxBytes:8}),chunk={id:"example-source"},options={bucket:"example-bucket"};
 await expect(cached(null,"example-owner",chunk,options)).rejects.toThrow("device_clock_anchor_pending");
 await cached(null,"example-owner",chunk,options);await cached(null,"example-owner",chunk,options);
 expect(decode).toHaveBeenCalledTimes(3);
});

it.each([1,2,4])("runs a backlog at a configured limit of %i without changing commit coverage",async concurrency=>{
 let active=0,peak=0;const committed=[];
 await orderedPipeline(Array.from({length:24},(_,i)=>i),{concurrency,
  run:async item=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,2));active--;return item;},
  commit:async item=>committed.push(item)});
 expect(peak).toBe(concurrency);expect(active).toBe(0);
 expect(committed).toEqual(Array.from({length:24},(_,i)=>i));
});
