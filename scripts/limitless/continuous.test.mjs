import {describe,it,expect} from "vitest";
import {planWindow,reconcileOverlap,continuous} from "./continuous.mjs";
const rate=16000;
function block(id,start,duration,page,extra={}) {return {chunkId:id,firstPage:page,lastPage:page,fromSample:0,
 toSample:duration*rate,chunkSamples:duration*rate,pcm:Buffer.alloc(duration*rate*2,id.charCodeAt(0)),
 startMs:start*1000,uploadedAt:1000000,run:1,session:1,...extra};}
describe("continuous source windows",()=>{
 it("makes a 90 second window across nine independent uploads, carrying a ten second tail",()=>{
  const blocks=Array.from({length:18},(_,i)=>block(String.fromCharCode(65+i),i*10,10,i));
  const a=planWindow(blocks,{now:1000000});
  expect(a.seconds).toBe(90);expect(a.sourceSpans).toHaveLength(9);
  expect(a.cursor).toEqual({chunkId:"I",sample:0});expect(a.completeChunkIds).toHaveLength(8);
  const b=planWindow(blocks.slice(8),{now:1000000,cursor:a.cursor,previous:a});
  expect([b.startMs,b.endMs,b.overlapSeconds]).toEqual([80000,170000,10]);
  expect(b.pcm.subarray(0,10*rate*2)).toEqual(a.pcm.subarray(80*rate*2));
 });
 it("can resume halfway through a source without dropping or duplicating audio",()=>{
  const b=block("A",0,200,0),a=planWindow([b]);
  expect(a.cursor).toEqual({chunkId:"A",sample:80*rate});
  const next=planWindow([b],{cursor:a.cursor,previous:a});
  expect([next.startMs,next.endMs]).toEqual([80000,170000]);
  expect(next.completeChunkIds).toEqual([]);
 });
 it("waits for short fresh uploads, then flushes their real tail after thirty seconds",()=>{
  const b=block("A",0,12,0);
  expect(planWindow([b],{now:1001000})).toMatchObject({waiting:true});
  expect(planWindow([b],{now:1030000})).toMatchObject({seconds:12,final:true,cursor:null,completeChunkIds:["A"]});
 });
 it("never joins missing pages, device restarts, session changes, or timestamp gaps",()=>{
  for(const extra of [{firstPage:2,lastPage:2},{run:2},{session:2},{startMs:15000}]){
   const a=block("A",0,10,0),b=block("B",10,10,1,extra);
   expect(continuous(a,b)).toBe(false);
   const plan=planWindow([a,b],{now:1030000});expect(plan.seconds).toBe(10);expect(plan.final).toBe(true);
  }
 });
 it("finalizes a retained overlap without making a duplicate provider request",()=>{
  const b=block("A",0,90,0),a=planWindow([b]);
  const end=planWindow([b],{cursor:a.cursor,previous:a,now:1030000});
  expect(end.hasNew).toBe(false);expect(end.completeChunkIds).toEqual(["A"]);expect(end.cursor).toBe(null);
 });
 it("creates stable request identities and changes them with source offsets or model",()=>{
  const b=block("A",0,100,0),a=planWindow([b]);
  expect(planWindow([b]).id).toBe(a.id);
  expect(planWindow([b],{model:"another-model"}).id).not.toBe(a.id);
 });
});
describe("overlap reconciliation",()=>{
 it("removes only a substantial matching suffix backed by shared audio",()=>{
  expect(reconcileOverlap("We saw the little amber boat.","the little amber boat was ready.",{overlapSeconds:10}))
   .toEqual({text:"was ready.",matchedWords:4,needsReview:false});
  expect(reconcileOverlap("the little amber boat","the little amber boat again")).toMatchObject({text:"the little amber boat again",matchedWords:0});
 });
 it("retains disagreements and real repeated short responses",()=>{
  expect(reconcileOverlap("Yes, yes.","Yes, yes. We can.",{overlapSeconds:10})).toMatchObject({text:"Yes, yes. We can.",needsReview:true});
  expect(reconcileOverlap("The price is fifteen.","The price is fifty.",{overlapSeconds:10})).toMatchObject({needsReview:true,matchedWords:0});
 });
});

it("retains a cursor through a session change inside the same upload",()=>{
 const a=block("A",0,10,0,{toSample:10*rate,chunkSamples:20*rate});
 const b=block("A",10,10,1,{fromSample:10*rate,toSample:20*rate,chunkSamples:20*rate,session:2});
 const first=planWindow([a,b],{now:1030000});
 expect(first.cursor).toMatchObject({chunkId:"A",sample:10*rate});
 expect(first.completeChunkIds).toEqual([]);
 const next=planWindow([a,b],{cursor:first.cursor,now:1030000});
 expect(next.seconds).toBe(10);expect(next.completeChunkIds).toEqual(["A"]);
});
