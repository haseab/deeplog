#!/usr/bin/env node
import {spawn} from "node:child_process";

let stopping=false;
const workers=new Set(),timers=new Set();
function stop(signal="SIGTERM"){
 if(stopping)return;stopping=true;
 for(const timer of timers)clearTimeout(timer);
 web?.kill(signal);for(const worker of workers)worker.kill(signal);
}
for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>stop(signal));
const web=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","0.0.0.0"],{stdio:"inherit"});
web.on("error",()=>{stop();process.exitCode=1;});
web.on("exit",code=>{const expected=stopping;stop();process.exitCode=expected?(code||0):(code||1);});
function supervise(name,script,required,enabled){
 if(!enabled||!required.every(key=>Boolean(process.env[key]))){console.error(name+"_disabled",JSON.stringify({runtimeConfigured:required.every(key=>Boolean(process.env[key]))}));return;}
 let attempt=0;
 function start(){
  if(stopping)return;
  const started=Date.now(),worker=spawn(process.execPath,[script],{stdio:"inherit"});workers.add(worker);
  let handled=false;
  function ended(){
   if(handled)return;handled=true;workers.delete(worker);if(stopping)return;
   attempt=Date.now()-started>60000?0:Math.min(attempt+1,6);
   const retry=Math.min(60000,1000*2**attempt);
   console.error(name+"_restarting",JSON.stringify({retryInSeconds:retry/1000}));
   const timer=setTimeout(()=>{timers.delete(timer);start();},retry);timers.add(timer);
  }
  worker.on("error",ended);worker.on("exit",ended);
 }
 start();
}
supervise("pendant_worker","scripts/limitless/transcribe.mjs",["SUPABASE_URL","SUPABASE_SECRET_KEY","SUPABASE_STORAGE_BUCKET","APP_OWNER_ID","OPENAI_API_KEY"],process.env.PENDANT_WORKER_ENABLED!=="false");
supervise("tracking_worker","scripts/tracking/dist/sync-worker.mjs",["SUPABASE_URL","SUPABASE_SECRET_KEY","APP_OWNER_ID"],process.env.TRACKING_WORKER_ENABLED!=="false");

supervise("task_extraction_worker","scripts/limitless/dist/task-extraction-worker.mjs",["SUPABASE_URL","SUPABASE_SECRET_KEY","APP_OWNER_ID","OPENAI_API_KEY"],process.env.TASK_EXTRACTION_WORKER_ENABLED==="true" && (process.env.TASK_EXTRACTION_DELIVERY_PAUSED==="true" || Boolean(process.env.TODOIST_API_KEY)));
