#!/usr/bin/env node
import {createHash} from "node:crypto";
import {createClient} from "@supabase/supabase-js";
import {configuration,reporter} from "./runtime.mjs";
import {validateBundle} from "../../src/lib/collection/flash.mjs";

const env=configuration();
for(const name of ["SUPABASE_URL","SUPABASE_SECRET_KEY","SUPABASE_STORAGE_BUCKET","APP_OWNER_ID"])
  if(!env[name])throw Error("Audio measurement settings are incomplete");
const client=createClient(env.SUPABASE_URL,env.SUPABASE_SECRET_KEY,{auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:(url,options={})=>fetch(url,{...options,signal:AbortSignal.timeout(30000)})}});
const report=reporter("pendant-audio-measurement","Pendant audio measurement",["Inventory","Measure","Verify"]);
let stopped=false;
for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>{stopped=true;});
const selected=[],cutoff=new Date().toISOString(),anchors=new Map();
let measured=0,unreadable=0;
try{
 report.value.phase="Finding recordings without measured audio time";report.value.stages[0].state="current";report.publish();
 for(let offset=0;!stopped;offset+=500){
  const {data,error}=await client.from("audio_chunks").select("id,pendant_id,stream_id,object_key,sha256")
    .eq("owner_id",env.APP_OWNER_ID).is("audio_seconds",null).lte("created_at",cutoff).order("id").range(offset,offset+499);
  if(error)throw Error("measurement_inventory_unavailable");
  selected.push(...data);
  if(data.length<500)break;
 }
 const unique=[...new Map(selected.map(x=>[x.id,x])).values()];
 report.value.stages[0].state="complete";report.value.stages[1].state="current";
 for(const chunk of unique){
  if(stopped)break;
  report.value.phase="Measuring saved audio";report.value.metrics=[{label:"Measured recordings",done:measured,total:unique.length,unit:"recordings"}];report.publish();
  try{
   const key=chunk.pendant_id+":"+chunk.stream_id;
   if(!anchors.has(key)){
    const {data,error}=await client.from("device_clock_anchors").select("run_id,boot_epoch_ms")
      .eq("owner_id",env.APP_OWNER_ID).eq("pendant_id",chunk.pendant_id).eq("stream_id",chunk.stream_id);
    if(error)throw Error("measurement_anchors_unavailable");
    anchors.set(key,(data||[]).map(a=>({run:Number(a.run_id),bootEpochMs:Number(a.boot_epoch_ms)})));
   }
   const {data,error}=await client.storage.from(env.SUPABASE_STORAGE_BUCKET).download(chunk.object_key);
   if(error||!data)throw Error("measurement_source_unavailable");
   const bytes=Buffer.from(await data.arrayBuffer());
   if(createHash("sha256").update(bytes).digest("hex")!==chunk.sha256)throw Error("measurement_checksum_mismatch");
   const bundle=validateBundle(JSON.parse(bytes.toString("utf8")),{decodeAudio:false,clockAnchors:anchors.get(key)});
   if(bundle.audioSeconds===null){unreadable++;continue;}
   const {error:updateError}=await client.from("audio_chunks").update({audio_seconds:bundle.audioSeconds})
     .eq("owner_id",env.APP_OWNER_ID).eq("id",chunk.id).is("audio_seconds",null);
   if(updateError)throw Error("measurement_save_unavailable");
   measured++;
  }catch{unreadable++;}
 }
 report.value.stages[1].state=stopped?"pending":"complete";report.value.stages[2].state=stopped?"pending":"current";report.publish();
 const {count,error}=await client.from("audio_chunks").select("id",{count:"exact",head:true})
   .eq("owner_id",env.APP_OWNER_ID).is("audio_seconds",null);
 if(error)throw Error("measurement_verification_unavailable");
 report.value.metrics=[{label:"Measured recordings",done:measured,total:unique.length,unit:"recordings"}];
 report.finish(stopped?"not-running":unreadable?"needs-attention":"complete",
   stopped?"Measurement stopped; original recordings retained":unreadable?"Measured available audio; some source durations remain unknown":"Saved audio durations measured without replaying transcription");
 console.log(JSON.stringify({selected:unique.length,measured,unmeasured:unreadable,remainingUnknown:count,stopped}));
}catch(error){report.finish("needs-attention","Audio measurement interrupted; original recordings retained");console.error(error.message);process.exitCode=1;}

