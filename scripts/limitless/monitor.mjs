#!/usr/bin/env node
import {createClient} from "@supabase/supabase-js";
import {configuration,reporter} from "./runtime.mjs";

const env=configuration();
if(!env.SUPABASE_URL||!env.SUPABASE_SECRET_KEY||!env.APP_OWNER_ID)throw Error("Monitoring settings are incomplete");
const client=createClient(env.SUPABASE_URL,env.SUPABASE_SECRET_KEY,{auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:(url,options={})=>fetch(url,{...options,signal:AbortSignal.timeout(15000)})}});
const report=reporter("pendant-cloud-transcription","Pendant transcription",["Download","Transcribe","Save"]);
let stopping=false,wake;
for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>{stopping=true;wake?.();});
try{
  do{
    try{
      const [workers,all,done,review]=await Promise.all([
        client.from("collection_workers").select("seen_at,state,phase").eq("owner_id",env.APP_OWNER_ID).order("seen_at",{ascending:false}).limit(30),
        client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID),
        client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID).eq("state","complete").or("error_code.is.null,error_code.neq.audio_needs_review"),
        client.from("transcription_jobs").select("id",{count:"exact",head:true}).eq("owner_id",env.APP_OWNER_ID).eq("state","complete").eq("error_code","audio_needs_review")
      ]);
      if([workers,all,done,review].some(x=>x.error))throw Error("monitor_unavailable");
      const fresh=workers.data.filter(w=>Date.now()-Date.parse(w.seen_at)<90000&&["idle","processing"].includes(w.state));
      const active=fresh.find(w=>w.state==="processing");
      report.value.status=fresh.length?"running":"needs-attention";
      report.value.phase=active?"Processing saved recordings":fresh.length?"Waiting for recordings":"Server processor is not responding";
      report.value.stages.forEach((stage,index)=>stage.state=!active||active.phase===null?"pending":index<active.phase?"complete":index===active.phase?"current":"pending");
      report.value.metrics=[{label:"Transcribed recordings",done:done.count,total:all.count,unit:"recordings",detail:"Review-required speech is excluded"}];
      report.value.detail="Read-only cloud status monitor"+(review.count?"; some saved recordings need speech review":"");
      report.publish();
    }catch{
      report.value.status="needs-attention";report.value.phase="Server status unavailable";
      report.value.detail="Monitoring could not verify the worker; it did not start or change processing";
      report.value.stages.forEach(s=>s.state="pending");report.publish();
    }
    if(process.argv.includes("--once"))break;
    await new Promise(resolve=>{const timer=setTimeout(resolve,15000);wake=()=>{clearTimeout(timer);resolve();};});
  }while(!stopping);
}finally{report.finish(stopping?"not-running":"complete","Read-only cloud status check finished");}
