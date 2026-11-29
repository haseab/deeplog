import {createHash} from "node:crypto";
import {validateBundle,bundleClockAnchors,flashPage,frameTicks} from "../../src/lib/collection/flash.mjs";
import {waveFromOpus,pcmWave} from "./audio.mjs";
import {transcribeAudio} from "./transcription.mjs";
import {planWindow,serialisePlan,reconcileOverlap} from "./continuous.mjs";

const hash=value=>createHash("sha256").update(value).digest("hex");
const safeError=e=>/^[a-z_]+$/.test(e?.message)?e.message:"transcription_interrupted";

export async function decodeSource(client,owner,chunk,{bucket,binary,onProcess=()=>{}}) {
 const stored=await client.storage.from(bucket).download(chunk.object_key);
 if(stored.error||!stored.data)throw new Error("storage_unavailable");
 const bytes=Buffer.from(await stored.data.arrayBuffer());
 if(hash(bytes)!==chunk.sha256)throw new Error("stored_checksum_mismatch");
 const source=JSON.parse(bytes.toString("utf8")),observed=bundleClockAnchors(source);
 if(source.pendantId!==chunk.pendant_id||source.streamId!==chunk.stream_id)throw new Error("source_identity_mismatch");
 if(observed.length) {
  const {error}=await client.from("device_clock_anchors").upsert(observed.map(a=>({owner_id:owner,
   pendant_id:chunk.pendant_id,stream_id:chunk.stream_id,run_id:a.run,boot_epoch_ms:a.bootEpochMs,
   observed_page:a.observedPage,source_chunk_id:chunk.id})),{onConflict:"owner_id,pendant_id,stream_id,run_id",ignoreDuplicates:true});
  if(error)throw new Error("database_unavailable");
 }
 const {data,error}=await client.from("device_clock_anchors").select("run_id,boot_epoch_ms")
  .eq("owner_id",owner).eq("pendant_id",chunk.pendant_id).eq("stream_id",chunk.stream_id);
 if(error)throw new Error("database_unavailable");
 const clockAnchors=(data||[]).map(a=>({run:Number(a.run_id),bootEpochMs:Number(a.boot_epoch_ms)}));
 let bundle;
 try{bundle=validateBundle(source,{clockAnchors});}
 catch(e){throw new Error(/clock anchor missing/.test(e.message)?"device_clock_anchor_pending":"audio_decode_unsupported");}
 if(bundle.first!==Number(chunk.first_page)||bundle.last!==Number(chunk.last_page))throw new Error("source_identity_mismatch");
 const updated=await client.from("audio_chunks").update({recorded_start:bundle.start,recorded_end:bundle.end,
  audio_seconds:bundle.audioSeconds}).eq("owner_id",owner).eq("id",chunk.id).is("transcribed_at",null);
 if(updated.error)throw new Error("database_unavailable");
 const pages=source.pages.map(raw=>flashPage(Buffer.from(raw,"base64"),false,clockAnchors));
 const groups=[];let offset=0;
 for(const page of pages){
  const size=page.frames.reduce((n,f)=>n+frameTicks(f)/3,0);
  if(!page.frames.length)continue;
  const preceding=groups.at(-1);
  if(preceding&&preceding.lastPage+1===page.index&&preceding.run===page.run&&preceding.session===page.session&&
    Math.abs(page.timestamp-preceding.endMs)<=1000){
   preceding.frames.push(...page.frames);preceding.lastPage=page.index;preceding.toSample+=size;
   preceding.endMs=page.timestamp+size/16;
  }else groups.push({frames:[...page.frames],firstPage:page.index,lastPage:page.index,run:page.run,session:page.session,
   startMs:page.timestamp,endMs:page.timestamp+size/16,fromSample:offset,toSample:offset+size});
  offset+=size;
 }
 const blocks=[];
 for(const group of groups) {
  const wave=await waveFromOpus(group.frames,{binary,onProcess}),pcm=wave.subarray(44,-8000);
  if(pcm.length/2!==group.toSample-group.fromSample)throw new Error("audio_sample_count_mismatch");
  const metadata={...group};delete metadata.frames;
  blocks.push({...metadata,chunkId:chunk.id,chunkSamples:offset,pcm,uploadedAt:Date.parse(chunk.uploaded_at)});
 }
 return {blocks,bundle};
}

// One owner lease serializes the queue across processes. Immutable source spans
// and independently cached recognitions make a crash safe at every await.
export async function continuousCycle({client,owner,bucket,model="gpt-transcribe",binary="ffmpeg",signal,
 onStage=()=>{},onProcess=()=>{},request=defaultRequest,decode=decodeSource,apiKey,now=()=>Date.now()}) {
 async function rpc(name,params={}){
  const {data,error}=await client.rpc(name,{p_owner:owner,...params});
  if(error)throw new Error("database_unavailable");return data;
 }
 const lease=await rpc("claim_continuous_transcription");if(!lease)return {waiting:true};
 let failure=null,leaseValid=true,renewing=false;
 const renew=setInterval(async()=>{
  if(renewing)return;renewing=true;
  try{if(!await rpc("renew_continuous_transcription",{p_lease:lease}))leaseValid=false;}
  catch{leaseValid=false;}finally{renewing=false;}
 },10000);
 try {
  const sources=await rpc("continuous_transcription_sources");
  if(!sources.length)return {waiting:true};
  const first=sources[0];
  if(Date.parse(first.run_after)>now())return {waiting:true};
  let key=first.pendant_id+":"+first.stream_id;
  async function stateFor(value){
   const q=await client.from("continuous_transcription_streams").select("*").eq("owner_id",owner).eq("stream_key",value).maybeSingle();
   if(q.error)throw new Error("database_unavailable");return q.data;
  }
  let state=await stateFor(key),candidates=sources.filter(c=>c.stream_id===first.stream_id&&c.pendant_id===first.pendant_id)
   .sort((a,b)=>Number(a.first_page)-Number(b.first_page));
  // A delayed earlier source is recovered independently, without rolling back
  // the live stream's cursor or joining audio across its previously observed gap.
  if(state?.cursor_json&&state.cursor_json.chunkId!==candidates[0].id){
   const cursorChunk=candidates.find(c=>c.id===state.cursor_json.chunkId);
   if(cursorChunk&&Number(candidates[0].first_page)<Number(cursorChunk.first_page)){
    candidates=candidates.filter(c=>Number(c.last_page)<Number(cursorChunk.first_page));
    key+=":repair:"+candidates[0].id;state=await stateFor(key);
   }
  }
  const {data:checkpoint,error:checkpointError}=await client.from("device_checkpoints").select("first_page,transcribed_through_page")
   .eq("owner_id",owner).eq("pendant_id",first.pendant_id).eq("stream_id",first.stream_id).maybeSingle();
  if(checkpointError)throw new Error("database_unavailable");
  const expected=checkpoint?.transcribed_through_page==null?Number(checkpoint?.first_page??first.first_page):Number(checkpoint.transcribed_through_page)+1;
  const gapBefore=!state?.cursor_json&&Number(candidates[0].first_page)>expected;
  if(gapBefore&&now()-Date.parse(candidates[0].uploaded_at)<30000)return {waiting:true,reason:"missing_pages"};
  const blocks=[];let count=0;
  for(const chunk of candidates){
   if(signal?.aborted)throw new Error("transcription_interrupted");
   onStage(0,"Assembling continuous audio");
   const decoded=await decode(client,owner,chunk,{bucket,binary,onProcess});
   if(!decoded.blocks.length){
    // Diagnostics certify only their own stored pages and create no empty card.
    const diagnostic={id:hash("diagnostic:"+chunk.id),sourceSpans:[{chunkId:chunk.id,fromSample:0,toSample:0}],
     completeChunkIds:[chunk.id],startMs:Date.parse(decoded.bundle.start),endMs:Date.parse(decoded.bundle.start),
     cursor:null,final:true,hasNew:false,previousId:null};
    if(!await rpc("finish_continuous_transcription",{p_lease:lease,p_key:"diagnostic:"+chunk.id,p_plan:diagnostic,p_result:{text:"",diagnosticOnly:true}}))
     throw new Error("lease_expired");
    return {processed:true};
   }
   blocks.push(...decoded.blocks);
   count+=decoded.blocks.reduce((n,b)=>n+b.pcm.length/2,0);
   // A cursor can be partway through a large upload.
   const cut=state?.cursor_json?blocks.filter(b=>b.chunkId===state.cursor_json.chunkId)
    .reduce((n,b)=>n+Math.max(0,Math.min(b.toSample,state.cursor_json.sample)-b.fromSample),0):0;
   if(count-cut>=90*16000)break;
  }
  let previous=null;
  if(state?.previous_window_id){
   const q=await client.from("continuous_transcription_windows").select("id,result").eq("owner_id",owner).eq("id",state.previous_window_id).single();
   if(q.error)throw new Error("database_unavailable");previous=q.data;
  }
  const plan=planWindow(blocks,{cursor:state?.cursor_json,previous,now:now(),gapBefore:gapBefore||Boolean(state?.cursor_json?.gapBefore),model});
  if(!plan||plan.waiting)return plan||{waiting:true};
  let result;
  if(plan.hasNew){
   onStage(1,"Transcribing continuous audio");
   result=await transcribeAudio(pcmWave(plan.pcm),{
    prompt:previous?.result?.text?.slice(-1000)||"",
    request:(audio,context)=>request(audio,{...context,model,apiKey,signal}),
    cache:{
     async get(part){
      const q=await client.from("continuous_transcription_recognitions").select("result").eq("owner_id",owner).eq("id",plan.id+":"+part).maybeSingle();
      if(q.error)throw new Error("database_unavailable");return q.data?.result;
     },
     async put(part,value){if(!leaseValid||!await rpc("save_continuous_recognition",{p_lease:lease,p_id:plan.id+":"+part,p_result:value}))throw new Error("lease_expired");},
    },
    onWindow:({index})=>onStage(1,"Transcribing audio window "+(index+1)),
   });
   const joined=reconcileOverlap(previous?.result?.text||"",result.text,{overlapSeconds:plan.overlapSeconds});
   result={...result,displayText:joined.text,matchedWords:joined.matchedWords,
    needsReview:result.needsReview||joined.needsReview||!joined.text.trim(),transcriptionMethod:"continuous-90s-overlap-10s-v1"};
  }else result={text:"",displayText:"",overlapFinalized:true,needsReview:Boolean(previous?.result?.needsReview)};
  if(!leaseValid)throw new Error("lease_expired");
  onStage(2,"Saving transcript and coverage");
  if(!await rpc("finish_continuous_transcription",{p_lease:lease,p_key:key,p_plan:serialisePlan(plan),p_result:result}))throw new Error("lease_expired");
  return {processed:true,seconds:plan.seconds};
 }catch(e){failure=safeError(e);throw new Error(failure);}
 finally{clearInterval(renew);await rpc("release_continuous_transcription",{p_lease:lease,p_error:failure});}
}

async function defaultRequest(audio,{model,apiKey,signal,prompt}) {
 const form=new FormData();form.set("file",new Blob([audio],{type:"audio/wav"}),"recording.wav");
 form.set("model",model);if(prompt)form.set("prompt",prompt);
 const timeout=AbortSignal.timeout(180000);
 const response=await fetch("https://api.openai.com/v1/audio/transcriptions",{method:"POST",
  headers:{Authorization:"Bearer "+apiKey},body:form,signal:signal?AbortSignal.any([signal,timeout]):timeout});
 if(!response.ok)throw new Error(response.status===401||response.status===403?"provider_credentials":
  response.status===429?"provider_rate_limit":"provider_request_failed");
 return response.json();
}
