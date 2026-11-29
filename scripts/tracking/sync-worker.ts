import { createClient } from "@supabase/supabase-js";
import { TogglRequestQueue } from "../../src/lib/toggl-request-queue";
import { synchronize } from "./sync-core.mjs";
import { setTimeout as delay } from "node:timers/promises";
const required=["SUPABASE_URL","SUPABASE_SECRET_KEY","APP_OWNER_ID"];
if(!required.every(key=>process.env[key]))throw Error("Tracking worker configuration is incomplete");
const client=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_SECRET_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
const queue=new TogglRequestQueue();let stopping=false;
for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>{stopping=true;});
async function rpc(name:string,args:Record<string,unknown>={}){
 const {data,error}=await client.rpc(name,{...args,p_owner:process.env.APP_OWNER_ID});
 if(error)throw Error("tracking_database_unavailable");return data;
}
while(!stopping){
 try{
  await rpc("tracking_sync_heartbeat");
  const job=await rpc("tracking_sync_claim");
  if(job){await synchronize(job,{rpc,request:(endpoint:string,init:RequestInit={})=>queue.fetch("https://track.toggl.com"+endpoint,{...init,headers:{Authorization:`Bearer ${job.token}`,"Content-Type":"application/json",Accept:"application/json"},signal:AbortSignal.timeout(30000)})});continue;}
 }catch{console.error("tracking_sync_unavailable");}
 await delay(5000);
}
