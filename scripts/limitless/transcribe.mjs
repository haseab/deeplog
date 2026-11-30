#!/usr/bin/env node
import {createHash,randomUUID} from "node:crypto";
import {createClient} from "@supabase/supabase-js";
import {configuration,reporter} from "./runtime.mjs";
import {validateBundle,bundleClockAnchors,flashPage} from "../../src/lib/collection/flash.mjs";
import {waveFromOpus} from "./audio.mjs";
import {continuousCycle,decodeSource} from "./continuous-worker.mjs";
import {decodedSourceCache,concurrencyLimit} from "./pipeline.mjs";
import {transcribeAudio} from "./transcription.mjs";

const env=configuration();
const concurrency=concurrencyLimit(env.PENDANT_TRANSCRIPTION_CONCURRENCY??2);
const decode=decodedSourceCache(decodeSource);
if(!env.SUPABASE_URL||!env.SUPABASE_SECRET_KEY||!env.SUPABASE_STORAGE_BUCKET||!env.APP_OWNER_ID||!env.OPENAI_API_KEY) {
  console.error("Collection runtime settings are incomplete");process.exit(1);
}
const client=createClient(env.SUPABASE_URL,env.SUPABASE_SECRET_KEY,{auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:(url,options={})=>fetch(url,{...options,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)})}});
const report=reporter("pendant-transcription","Pendant transcription",["Download","Transcribe","Save"]);
let activeRecognitions=0;
let stopping=false,current=null,workerState="idle",workerPhase=null,sendingHeartbeat=false;
const workerID=(env.RAILWAY_DEPLOYMENT_ID||"local")+"-"+randomUUID();
async function heartbeat(){
  if(sendingHeartbeat)return;sendingHeartbeat=true;
  try{await client.from("collection_workers").upsert({owner_id:env.APP_OWNER_ID,id:workerID,seen_at:new Date().toISOString(),state:workerState,phase:workerPhase});}
  catch{}finally{sendingHeartbeat=false;}
}
const heartbeatTimer=setInterval(()=>heartbeat(),10000);
await heartbeat();
for(const signal of ["SIGINT","SIGTERM"])process.on(signal,()=>{stopping=true;current?.abort();});
async function rpc(name,params) {const {data,error}=await client.rpc(name,{p_owner:env.APP_OWNER_ID,...params});if(error)throw new Error("database_unavailable");return data;}
async function progress(){
  const [all,done,retry,review,pipeline]=await Promise.all([
    client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID),
    client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID).eq("state","complete").or("error_code.is.null,error_code.neq.audio_needs_review"),
    client.from("transcription_jobs").select("run_after,error_code").eq("owner_id",env.APP_OWNER_ID).eq("state","retry").order("run_after",{ascending:true}).limit(1),
    client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID).eq("state","complete").eq("error_code","audio_needs_review"),
    env.PENDANT_TRANSCRIPTION_MODE === "chunks" ? Promise.resolve({data:null,error:null}) :
      client.from("continuous_transcription_control").select("run_after,error_code").eq("owner_id",env.APP_OWNER_ID).maybeSingle(),
  ]);
  report.value.retryAt=retry.data?.[0]?.run_after ? Date.parse(retry.data[0].run_after) : null;
  if(pipeline.data?.error_code && Date.parse(pipeline.data.run_after)>Date.now()) report.value.retryAt=Date.parse(pipeline.data.run_after);
  if(pipeline.data?.error_code || retry.data?.length) report.value.detail="Saved recordings are waiting to retry";
  else report.value.detail=review.count ? "Saved recordings with no recognized speech need rechecking":"";
  if(all.error||done.error||retry.error||review.error||pipeline.error)throw new Error("database_unavailable");
  report.value.metrics=[{label:"Transcribed recordings",done:done.count,total:all.count,unit:"recordings",detail:"Transcript or confirmed device diagnostics committed"}];report.publish();
}
function stage(index,phase){workerPhase=index;void heartbeat();report.value.phase=phase;report.value.stages.forEach((s,i)=>s.state=index===null?"pending":i<index?"complete":i===index?"current":"pending");if(activeRecognitions>0)report.value.stages[1].state="current";report.publish();}
async function processJob(job,chunk) {
  try {
    workerState="processing";await heartbeat();
    stage(0,"Reading durable pages");
    const stored=await client.storage.from(env.SUPABASE_STORAGE_BUCKET).download(chunk.object_key);
    if(stored.error||!stored.data)throw new Error("storage_unavailable");
    const bytes=Buffer.from(await stored.data.arrayBuffer());
    if(createHash("sha256").update(bytes).digest("hex")!==chunk.sha256)throw new Error("stored_checksum_mismatch");
    let bundle;
    const source=JSON.parse(bytes.toString("utf8"));
    const observed=bundleClockAnchors(source);
    if(observed.length){
      const rows=observed.map(a=>({owner_id:env.APP_OWNER_ID,pendant_id:chunk.pendant_id,
        stream_id:chunk.stream_id,run_id:a.run,boot_epoch_ms:a.bootEpochMs,observed_page:a.observedPage,source_chunk_id:chunk.id}));
      const {error}=await client.from("device_clock_anchors").upsert(rows,
        {onConflict:"owner_id,pendant_id,stream_id,run_id",ignoreDuplicates:true});
      if(error)throw new Error("database_unavailable");
    }
    const runs=[...new Set(source.pages.map(page=>flashPage(Buffer.from(page,"base64"),true).run).filter(Number.isSafeInteger))];
    let anchors=[];
    if(runs.length){
      const {data,error}=await client.from("device_clock_anchors").select("run_id,boot_epoch_ms")
        .eq("owner_id",env.APP_OWNER_ID).eq("pendant_id",chunk.pendant_id).eq("stream_id",chunk.stream_id).in("run_id",runs);
      if(error)throw new Error("database_unavailable");
      anchors=(data||[]).map(a=>({run:Number(a.run_id),bootEpochMs:Number(a.boot_epoch_ms)}));
    }
    try {bundle=validateBundle(source,{clockAnchors:anchors});}
    catch(error){throw new Error(/clock anchor missing/.test(error.message)?"device_clock_anchor_pending":"audio_decode_unsupported");}
    // The original object/hash stays immutable; only derived calendar ranges
    // are corrected before the leased transcript transaction consumes them.
    if(Date.parse(chunk.recorded_start)!==Date.parse(bundle.start)||Date.parse(chunk.recorded_end)!==Date.parse(bundle.end)){
      const {error}=await client.from("audio_chunks").update({recorded_start:bundle.start,recorded_end:bundle.end})
        .eq("owner_id",env.APP_OWNER_ID).eq("id",chunk.id).is("transcribed_at",null);
      if(error)throw new Error("database_unavailable");
    }
    const {error:durationError}=await client.from("audio_chunks")
      .update({audio_seconds:bundle.audioSeconds}).eq("owner_id",env.APP_OWNER_ID).eq("id",chunk.id).is("audio_seconds",null);
    if(durationError)throw new Error("database_unavailable");
    let audio=Buffer.alloc(0);
    if(bundle.frames.length) {
      stage(0,"Preparing saved audio");
      audio=await waveFromOpus(bundle.frames,{binary:env.FFMPEG_BIN||"ffmpeg",onProcess:pid=>{
        report.value.pids=pid?[process.pid,pid]:[process.pid];report.publish();
      }});
    }
    let result={text:"",diagnosticOnly:true};
    if(audio.length) {
      stage(1,"Transcribing saved audio");
      current=new AbortController();
      const jobSignal=current.signal;
      const timeout=setTimeout(()=>current?.abort(),420000);
      try {
        result=await transcribeAudio(audio,{request:async bytes=>{
          const form=new FormData();form.set("file",new Blob([bytes],{type:"audio/wav"}),"recording.wav");
          form.set("model",env.TRANSCRIPTION_MODEL||"gpt-transcribe");
          const response=await fetch("https://api.openai.com/v1/audio/transcriptions",{method:"POST",
            headers:{Authorization:"Bearer "+env.OPENAI_API_KEY},body:form,signal:jobSignal});
          if(!response.ok)throw new Error(response.status===401||response.status===403?"provider_credentials":
            response.status===429?"provider_rate_limit":"provider_request_failed");
          return response.json();
        },onWindow:({index})=>{
          report.value.phase="Transcribing audio window "+(index+1);report.publish();
        }});
      }finally{clearTimeout(timeout);current=null;}
    }
    result={...result,recordingClock:{corrected:bundle.clockCorrected,
      runs:anchors.filter(a=>runs.includes(a.run))}};
    stage(2,"Committing transcript");
    const accepted=await rpc("finish_transcription_job",{p_job:job.id,p_lease:job.lease_id,p_text:result.text,p_result:result});
    if(!accepted)throw new Error("lease_expired");
    // Original page objects remain available for recovery. Never delete on inference alone.
    await progress();
    return true;
  } catch(error) {
    const code=/^[a-z_]+$/.test(error.message)?error.message:"transcription_interrupted";
    try {await rpc("retry_transcription_job",{p_job:job.id,p_lease:job.lease_id,p_code:code});}catch{}
    report.value.detail="Saved recording retained for retry";report.publish();
    if(code==="provider_credentials")throw error;
    return false;
  }
}
let failed=false;
try {
  do {
    await progress();
    let active=false;
    if(env.PENDANT_TRANSCRIPTION_MODE==="chunks") {
      const task=await rpc("claim_transcription_job",{});active=Boolean(task);
      if(task)await processJob(task.job,task.chunk);
    }else{
      current=new AbortController();workerState="processing";await heartbeat();
      try {
        const outcome=await continuousCycle({client,owner:env.APP_OWNER_ID,bucket:env.SUPABASE_STORAGE_BUCKET,
          model:env.TRANSCRIPTION_MODEL||"gpt-transcribe",apiKey:env.OPENAI_API_KEY,binary:env.FFMPEG_BIN||"ffmpeg",
          signal:current.signal,concurrency,decode,onStage:stage,
          onMetrics:m=>{
            activeRecognitions=m.inFlight;
            if(activeRecognitions>0)report.value.stages[1].state="current";
            report.value.detail=`${m.inFlight}/${m.concurrency} recognitions active; ${m.committedWindows} windows committed this batch. `+
              `Download ${Math.round(m.downloadMs)}ms; validation ${Math.round(m.validationMs)}ms; decode ${Math.round(m.decodeMs)}ms; `+
              `provider ${Math.round(m.providerMs)}ms across ${m.providerRequests} requests; commit ${Math.round(m.commitMs)}ms. `+
              `${m.decodeCacheHit} decoded sources reused; ${m.recognitionCacheHits} saved recognitions reused.`;
            report.publish();
          },onProcess:pid=>{report.value.pids=pid?[process.pid,pid]:[process.pid];report.publish();}});
        active=Boolean(outcome?.processed);
      }catch(error){
        if(error.message==="provider_credentials")throw error;
        report.value.detail="Continuous audio retained; retry scheduled";report.publish();
      }finally{current=null;}
    }
    if(!active) {
      workerState="idle";await heartbeat();
      stage(null,env.PENDANT_TRANSCRIPTION_MODE === "chunks" ? "Waiting for uploads" : "Waiting for continuous audio");
      if(process.argv.includes("--once"))break;
      await new Promise(resolve=>setTimeout(resolve,10000));
    }
  }while(!stopping&&!process.argv.includes("--once"));
} catch {
  workerState="error";failed=true;report.finish("needs-attention","Worker stopped; queued pages are retained and need runtime configuration or service recovery");process.exitCode=1;
} finally {
  decode.clear();clearInterval(heartbeatTimer);if(!failed)workerState="stopped";await heartbeat();
  if(!failed)report.finish(stopping?"not-running":"complete",stopping?"Worker stopped; unfinished pages remain queued":"Single worker check finished");
}
