import { describe, expect, it } from "vitest";
import { flashPage, validateBundle, ogg, bundleClockAnchors } from "./flash.mjs";
function integer(n:number){const a=[];do{a.push((n&127)|(n>127?128:0));n=Math.floor(n/128)}while(n);return Buffer.from(a);}
function value(id:number,n:number){return Buffer.concat([integer(id*8),integer(n)]);}
function bytes(id:number,data:Buffer){return Buffer.concat([integer(id*8+2),integer(data.length),data]);}
function page(index:number,sound=true,session=1) {
 const frame=Buffer.concat([Buffer.from([0xb8]),Buffer.alloc(15,1)]);
 const record=sound?bytes(2,bytes(4,frame)):bytes(9,Buffer.from("diagnostic"));
 const body=Buffer.concat([value(1,1767225600000),bytes(3,record)]);
 return bytes(2,Buffer.concat([value(2,session),value(5,index),bytes(6,body)]));
}
const base={pendantId:"example-pendant",streamId:"11111111-1111-4111-8111-111111111111",firstPage:0};
describe("flash custody",()=>{
 it("decodes page identity and creates a bounded Opus recording",()=>{
  const decoded=flashPage(page(0));expect(decoded.index).toBe(0);expect(decoded.frames).toHaveLength(1);
  const result=validateBundle({...base,pages:[page(0).toString("base64"),page(1).toString("base64")]});
  expect(result.audioSeconds).toBeCloseTo(0.04,6);expect(result.first).toBe(0);expect(result.last).toBe(1);expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  const audio=ogg(result.frames);expect(audio.subarray(0,4).toString()).toBe("OggS");
  expect(audio.includes(Buffer.from("OpusHead"))).toBe(true);
 });
 it("does not advance through a missing page",()=>{
  expect(()=>validateBundle({...base,pages:[page(0).toString("base64"),page(2).toString("base64")]})).toThrow(/gap/);
 });
 it("keeps diagnostic pages distinct from unparseable audio",()=>{
  expect(flashPage(page(1,false)).frames).toHaveLength(0);
  expect(validateBundle({...base,pages:[page(0,false).toString("base64")]}).audioSeconds).toBe(0);
  expect(()=>flashPage(Buffer.from([0x12,0xff]))).toThrow();
 });
 it("rejects oversized, malformed and mixed identity bundles",()=>{
  expect(()=>validateBundle({...base,pages:[]})).toThrow();
  expect(()=>validateBundle({...base,firstPage:10,pages:[page(0).toString("base64")]})).toThrow();
  expect(()=>validateBundle({...base,pages:["!!!"]})).toThrow();
 });
});


describe("unknown pages and signed metadata",()=>{
 it("retains an undecodable page for retry without treating it as silence",()=>{
  const record=bytes(2,bytes(13,Buffer.alloc(24,3)));
  const body=Buffer.concat([value(1,1767225600000),bytes(3,record)]);
  const raw=bytes(2,Buffer.concat([value(5,0),bytes(6,body)]));
  expect(()=>validateBundle({...base,pages:[raw.toString("base64")]})).toThrow(/encoding/);
  const stored=validateBundle({...base,pages:[raw.toString("base64")]},{decodeAudio:false});
  expect(stored.canonical.pages[0]).toBe(raw.toString("base64"));
  expect(stored.audioSeconds).toBeNull();
  expect(flashPage(raw,true).undecoded).toBe(true);
 });
 it("accepts the signed -1 chunk offset used by protobuf int32",()=>{
  const negative=Buffer.from([8,255,255,255,255,255,255,255,255,255,1]);
  const frame=Buffer.concat([Buffer.from([0xb8]),Buffer.alloc(15,1)]);
  const record=Buffer.concat([negative,bytes(2,bytes(4,frame))]);
  const body=Buffer.concat([value(1,1767225600000),bytes(3,record)]);
  const raw=bytes(2,Buffer.concat([value(5,0),bytes(6,body)]));
  expect(flashPage(raw).frames).toHaveLength(1);
 });
 it("refuses hardware read errors even if the page contains parseable bytes",()=>{
  const body=Buffer.concat([value(1,1767225600000),bytes(3,bytes(9,Buffer.from([8,1])))]);
  const raw=bytes(2,Buffer.concat([value(5,0),value(7,1),bytes(6,body)]));
  expect(()=>flashPage(raw)).toThrow(/unreadable/);
  expect(flashPage(raw,true).undecoded).toBe(true);
 });
});

describe("recording-session continuity",()=>{
 it("retains contiguous pages across a session boundary",()=>{
  const pages=[page(20,true,1).toString("base64"),page(21,true,2).toString("base64")];
  const result=validateBundle({...base,firstPage:20,pages});
  expect(result.first).toBe(20);expect(result.last).toBe(21);
  expect(result.canonical.pages).toEqual(pages);
 });
});

describe("complete Opus packet retention",()=>{
 it("retains a code-0 packet above the old 200-byte limit",()=>{
  const frame=Buffer.concat([Buffer.from([0xb8]),Buffer.alloc(299,1)]);
  const body=Buffer.concat([value(1,1767225600000),bytes(3,bytes(2,bytes(4,frame)))]);
  const raw=bytes(2,Buffer.concat([value(5,0),bytes(6,body)]));
  expect(flashPage(raw).frames).toEqual([frame]);
 });
});

describe("observed collection gaps",()=>{
 const gap={previousStreamId:"22222222-2222-4222-8222-222222222222",firstMissingPage:10,lastMissingPage:19,observedAt:"2026-01-01T00:00:00Z"};
 it("retains the gap observation and original pages without changing legacy bundles",()=>{
  const pages=[page(20).toString("base64")];
  const result=validateBundle({...base,firstPage:20,pages,precedingGap:gap});
  expect(result.canonical.pages).toEqual(pages);
  expect(result.canonical.precedingGap).toEqual({...gap,observedAt:"2026-01-01T00:00:00.000Z"});
  expect(JSON.parse(result.bytes.toString()).precedingGap).toEqual(result.canonical.precedingGap);
  expect(Object.hasOwn(validateBundle({...base,pages:[page(0).toString("base64")]}).canonical,"precedingGap")).toBe(false);
 });
 it.each([
  {...gap,previousStreamId:base.streamId},
  {...gap,firstMissingPage:-1},
  {...gap,firstMissingPage:20},
  {...gap,lastMissingPage:20},
  {...gap,observedAt:"invalid"},
  {...gap,unexpected:1},
 ])("rejects an invalid or ambiguous gap observation",invalid=>{
  expect(()=>validateBundle({...base,firstPage:20,pages:[page(20).toString("base64")],precedingGap:invalid})).toThrow(/gap/);
 });
});


describe("reset clock recovery",()=>{
 const epoch=1767225600000;
 function timed(index:number,timestamp:number,uptime:number,run=7,encrypted=false){
  const sound=bytes(2,bytes(encrypted?13:4,encrypted?Buffer.alloc(24,3):Buffer.from([0xb8,1,2])));
  return bytes(2,Buffer.concat([value(3,run),value(5,index),bytes(6,Buffer.concat([
   value(1,timestamp),value(2,uptime),bytes(3,sound)
  ]))])).toString("base64");
 }
 it("recovers earlier pages using a dated page from the same boot without rewriting source",()=>{
  const input={...base,pages:[timed(0,1500,1500),timed(1,epoch+2500,2500)]};
  const result=validateBundle(input);
  expect(result.start).toBe(new Date(epoch+1500).toISOString());
  expect(result.clockCorrected).toBe(true);expect(result.frames).toHaveLength(2);
  expect(bundleClockAnchors(input)).toEqual([{run:7,bootEpochMs:epoch,observedPage:1}]);
  expect(result.canonical.pages).toEqual(input.pages);
  expect(result.sha256).toBe(validateBundle(input,{decodeAudio:false}).sha256);
 });
 it("uses a persisted anchor only for the matching boot run",()=>{
  const input={...base,pages:[timed(0,4500,4500)]};
  expect(()=>validateBundle(input)).toThrow(/clock anchor missing/);
  expect(()=>validateBundle(input,{clockAnchors:[{run:8,bootEpochMs:epoch}]})).toThrow(/clock anchor missing/);
  const result=validateBundle(input,{clockAnchors:[{run:7,bootEpochMs:epoch}]});
  expect(result.start).toBe(new Date(epoch+4500).toISOString());
  expect(result.clockCorrected).toBe(true);
 });
 it("retains encrypted or unsupported audio despite having a clock anchor",()=>{
  expect(()=>validateBundle({...base,pages:[timed(0,3500,3500,7,true)]},
   {clockAnchors:[{run:7,bootEpochMs:epoch}]})).toThrow(/encoding/);
 });
 it("does not treat a reset clock as a calendar date during durable upload",()=>{
  const before=Date.now();
  const result=validateBundle({...base,pages:[timed(0,7500,7500)]},{decodeAudio:false});
  expect(Date.parse(result.start)).toBeGreaterThanOrEqual(before);
  expect(result.frames).toHaveLength(0);
 });
});
