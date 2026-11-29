import {describe,it,expect,vi} from "vitest";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {decodeSource,continuousCycle} from "./continuous-worker.mjs";
function integer(n){const a=[];do{a.push((n%128)|(n>127?128:0));n=Math.floor(n/128);}while(n);return Buffer.from(a);}
const field=(id,n)=>Buffer.concat([integer(id*8),integer(n)]);
const bytes=(id,b)=>Buffer.concat([integer(id*8+2),integer(b.length),b]);
function packets(file){let pos=0,partial=[],out=[];while(pos<file.length){const n=file[pos+26];let body=pos+27+n;
 for(const size of file.subarray(pos+27,pos+27+n)){partial.push(file.subarray(body,body+size));body+=size;if(size<255){out.push(Buffer.concat(partial));partial=[];}}pos=body;}return out.slice(2);}
function sourceFixture(){
 const encoded=execFileSync(process.env.FFMPEG_BIN||"ffmpeg",["-v","error","-f","lavfi","-i","sine=frequency=440:sample_rate=16000:duration=0.12","-ac","1","-c:a","libopus","-frame_duration","20","-f","ogg","pipe:1"]);
 const frames=packets(encoded),part=frames.slice(0,3);
 function page(index,session){const body=Buffer.concat([field(1,1767225600000+index*60),...part.map(f=>bytes(3,bytes(2,bytes(4,f))))]);
 return bytes(2,Buffer.concat([field(2,session),field(3,1),field(5,index),bytes(6,body)])).toString("base64");}
 const source={pendantId:"example-pendant",streamId:"11111111-1111-4111-8111-111111111111",firstPage:0,pages:[page(0,1),page(1,2)]};
 const raw=Buffer.from(JSON.stringify(source));
 return {raw,chunk:{id:"example-chunk",pendant_id:source.pendantId,stream_id:source.streamId,first_page:0,last_page:1,uploaded_at:"2026-01-01T00:00:01Z",object_key:"example-object",sha256:createHash("sha256").update(raw).digest("hex")}};
}
function decodeClient(raw){const query={select:()=>query,update:()=>query,eq:()=>query,is:async()=>({error:null}),then:resolve=>resolve({data:[],error:null})};
 return {storage:{from:()=>({download:async()=>({data:new Blob([raw]),error:null})})},from:()=>query};}
describe("source assembly",()=>{
 it("decodes all real synthetic samples while preserving internal session boundaries",async()=>{
  const {raw,chunk}=sourceFixture(),result=await decodeSource(decodeClient(raw),"example-owner",chunk,{bucket:"example-bucket"});
  expect(result.blocks).toHaveLength(2);
  expect(result.blocks.map(b=>[b.fromSample,b.toSample,b.session])).toEqual([[0,960,1],[960,1920,2]]);
  expect(result.blocks.reduce((n,b)=>n+b.pcm.length/2,0)).toBe(1920);
 });
 it("rejects a changed stored object before decoding or transcription",async()=>{
  const {raw,chunk}=sourceFixture();
  await expect(decodeSource(decodeClient(raw),"example-owner",{...chunk,sha256:"a".repeat(64)},{bucket:"example-bucket"})).rejects.toThrow("stored_checksum_mismatch");
 });
 it("does no provider work when another owner lease is active",async()=>{
  const request=vi.fn(),client={rpc:vi.fn(async()=>({data:null,error:null}))};
  expect(await continuousCycle({client,owner:"example-owner",request})).toEqual({waiting:true});
  expect(request).not.toHaveBeenCalled();
 });
});

function pipelineFixture(count=17){
 let sources=Array.from({length:count},(_,i)=>({id:"source-"+i,pendant_id:"example-pendant",stream_id:"example-stream",
  first_page:i,last_page:i,recorded_start:new Date(1767225600000+i*10000).toISOString(),uploaded_at:new Date(1000000).toISOString(),run_after:new Date(0).toISOString()}));
 const states=new Map(),windows=new Map(),recognitions=new Map();let failCommit=false;
 const rpc=vi.fn(async(name,args)=>{
  if(name==="claim_continuous_transcription")return {data:"example-lease"};
  if(name==="continuous_transcription_sources")return {data:sources};
  if(name==="save_continuous_recognition"){recognitions.set(args.p_id,args.p_result);return {data:true};}
  if(name==="finish_continuous_transcription"){
   if(failCommit){failCommit=false;return {error:{code:"example_failure"}};}
   const p=args.p_plan;windows.set(p.id,{id:p.id,result:args.p_result,plan:p});
   states.set(args.p_key,{cursor_json:p.cursor,previous_window_id:p.final?null:p.id});
   sources=sources.filter(c=>!p.completeChunkIds.includes(c.id));return {data:true};
  }
  return {data:true};
 });
 const client={rpc,from(table){const filters={};const q={select:()=>q,eq:(key,value)=>{filters[key]=value;return q;},
  maybeSingle:async()=>({data:table==="continuous_transcription_streams"?states.get(filters.stream_key)||null:
   table==="device_checkpoints"?{first_page:0,transcribed_through_page:null}:
   table==="continuous_transcription_recognitions"?recognitions.has(filters.id)?{result:recognitions.get(filters.id)}:null:null}),
  single:async()=>({data:windows.get(filters.id)})};return q;}};
 const decode=async(_client,_owner,c)=>({blocks:[{chunkId:c.id,firstPage:c.first_page,lastPage:c.last_page,run:1,session:1,
  fromSample:0,toSample:160000,chunkSamples:160000,startMs:Date.parse(c.recorded_start),pcm:Buffer.alloc(320000),uploadedAt:1000000}]});
 return {client,decode,windows,recognitions,states,failNextCommit:()=>{failCommit=true;}};
}
it("processes cross-upload windows and finalizes the retained tail without retranscribing it",async()=>{
 const f=pipelineFixture();let clock=1000000;
 const request=vi.fn().mockResolvedValueOnce({text:"An invented beginning. The little amber boat is ready."})
  .mockResolvedValueOnce({text:"The little amber boat is ready. An invented ending."});
 const options={...f,owner:"example-owner",bucket:"example-bucket",request,now:()=>clock};
 await continuousCycle(options);await continuousCycle(options);
 expect(request).toHaveBeenCalledTimes(2);
 expect([...f.windows.values()].map(w=>[w.plan.startMs,w.plan.endMs])).toEqual([
  [1767225600000,1767225690000],[1767225680000,1767225770000],
 ]);
 expect([...f.windows.values()][1].result.displayText).toBe("An invented ending.");
 clock+=30000;await continuousCycle(options);
 expect(request).toHaveBeenCalledTimes(2);expect(f.windows.size).toBe(3);
 expect(await continuousCycle(options)).toEqual({waiting:true});
});
it("does not repeat a paid recognition after the final database commit fails",async()=>{
 const f=pipelineFixture(9),request=vi.fn().mockResolvedValue({text:"A complete invented example."});
 f.failNextCommit();const options={...f,owner:"example-owner",bucket:"example-bucket",request,now:()=>1000000};
 await expect(continuousCycle(options)).rejects.toThrow("database_unavailable");
 expect(f.windows.size).toBe(0);expect(f.recognitions.size).toBe(1);
 await continuousCycle(options);expect(request).toHaveBeenCalledTimes(1);expect(f.windows.size).toBe(1);
});
