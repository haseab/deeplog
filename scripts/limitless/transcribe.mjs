#!/usr/bin/env node
import {createHash} from "node:crypto";
import {createClient} from "@supabase/supabase-js";
import {configuration,reporter} from "./runtime.mjs";
import {validateBundle,bundleClockAnchors,flashPage} from "../../src/lib/collection/flash.mjs";
import {waveFromOpus} from "./audio.mjs";

const env=configuration();
if(!env.SUPABASE_URL||!env.SUPABASE_SECRET_KEY||!env.SUPABASE_STORAGE_BUCKET||!env.APP_OWNER_ID||!env.OPENAI_API_KEY) {
  console.error("Collection runtime settings are incomplete");process.exit(1);
}
const client=createClient(env.SUPABASE_URL,env.SUPABASE_SECRET_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const report=reporter("pendant-transcription","Pendant transcription",["Download","Transcribe","Save"]);
let stopping=false,current=null;
for(const signal of ["SIGINT","SIGTERM"])process.on(signal,()=>{stopping=true;current?.abort();});
async function rpc(name,params) {const {data,error}=await client.rpc(name,{p_owner:env.APP_OWNER_ID,...params});if(error)throw new Error("database_unavailable");return data;}
async function progress(){
  const [all,done,retry]=await Promise.all([
    client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID),
    client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID).eq("state","complete"),
    client.from("transcription_jobs").select("run_after,error_code").eq("owner_id",env.APP_OWNER_ID).eq("state","retry").order("run_after",{ascending:true}).limit(1),
  ]);
  report.value.retryAt=retry.data?.[0]?.run_after ? Date.parse(retry.data[0].run_after) : null;
  if(retry.data?.length) report.value.detail="Saved chunks are waiting to retry";
  else report.value.detail="";
  if(all.error||done.error||retry.error)throw new Error("database_unavailable");
  report.value.metrics=[{label:"Processed chunks",done:done.count,total:all.count,unit:"chunks",detail:"Text or confirmed diagnostic pages committed"}];report.publish();
}
function stage(index,phase){report.value.phase=phase;report.value.stages.forEach((s,i)=>s.state=index===null?"pending":i<index?"complete":i===index?"current":"pending");report.publish();}
async function processJob(job,chunk) {
  try {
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
      const form=new FormData();form.set("file",new Blob([audio],{type:"audio/wav"}),"recording.wav");
      form.set("model",env.TRANSCRIPTION_MODEL||"gpt-transcribe");
      current=new AbortController();
      const timeout=setTimeout(()=>current?.abort(),180000);
      let response;
      try {response=await fetch("https://api.openai.com/v1/audio/transcriptions",{method:"POST",
        headers:{Authorization:"Bearer "+env.OPENAI_API_KEY},body:form,signal:current.signal});}
      finally {clearTimeout(timeout);current=null;}
      if(!response.ok) {
        const failure=await response.json().catch(()=>({}));
        const message=String(failure.error?.message||"");
        const kind=/too short|minimum.*duration|less than.*second/i.test(message)?"provider_audio_too_short":/format|decode|corrupt|invalid.*audio/i.test(message)?"provider_audio_invalid":"provider_request_failed";
        const safe=value=>typeof value==="string"&&/^[A-Za-z0-9_.-]{1,64}$/.test(value)?value:null;
        console.error("pendant_transcription_rejected",JSON.stringify({status:response.status,code:safe(failure.error?.code),param:safe(failure.error?.param),kind}));
        throw new Error(response.status===401||response.status===403?"provider_credentials":response.status===429?"provider_rate_limit":kind);
      }
      result=await response.json();
      if(typeof result.text!=="string")throw new Error("provider_response_invalid");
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
    report.value.detail="Current chunk retained for retry";report.publish();
    if(code==="provider_credentials")throw error;
    return false;
  }
}
let failed=false;
try {
  do {
    await progress();
    const task=await rpc("claim_transcription_job",{});
    if(task)await processJob(task.job,task.chunk);
    else {
      stage(null,"Waiting for uploads");
      if(process.argv.includes("--once"))break;
      await new Promise(resolve=>setTimeout(resolve,10000));
    }
  }while(!stopping&&!process.argv.includes("--once"));
} catch {
  failed=true;report.finish("needs-attention","Worker stopped; queued pages are retained and need runtime configuration or service recovery");process.exitCode=1;
} finally {
  if(!failed)report.finish(stopping?"not-running":"complete",stopping?"Worker stopped; unfinished pages remain queued":"Single worker check finished");
}
