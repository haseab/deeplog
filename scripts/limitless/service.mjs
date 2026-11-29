#!/usr/bin/env node
import {spawn} from "node:child_process";

let stopping=false,web=null,worker=null,restart=null,attempt=0;
function stop(signal="SIGTERM"){
  if(stopping)return;stopping=true;clearTimeout(restart);
  web?.kill(signal);worker?.kill(signal);
}
for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>stop(signal));
web=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","0.0.0.0"],{stdio:"inherit"});
web.on("error",()=>{stop();process.exitCode=1;});
web.on("exit",code=>{const expected=stopping;stop();process.exitCode=expected?(code||0):(code||1);});
const required=["SUPABASE_URL","SUPABASE_SECRET_KEY","SUPABASE_STORAGE_BUCKET","APP_OWNER_ID","OPENAI_API_KEY"];
const enabled=process.env.PENDANT_WORKER_ENABLED!=="false"&&required.every(key=>Boolean(process.env[key]));
function startWorker(){
  if(stopping)return;
  const started=Date.now();
  worker=spawn(process.execPath,["scripts/limitless/transcribe.mjs"],{stdio:"inherit"});
  let handled=false;
  const ended=()=>{
    if(handled)return;handled=true;worker=null;if(stopping)return;
    attempt=Date.now()-started>60000?0:Math.min(attempt+1,6);
    const delay=Math.min(60000,1000*2**attempt);
    console.error("pendant_worker_restarting",JSON.stringify({retryInSeconds:delay/1000}));
    restart=setTimeout(startWorker,delay);
  };
  worker.on("error",ended);worker.on("exit",ended);
}
if(enabled)startWorker();
else console.error("pendant_worker_disabled",JSON.stringify({runtimeConfigured:required.every(key=>Boolean(process.env[key]))}));
